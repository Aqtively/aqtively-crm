#!/usr/bin/env bash
# Creates a Hetzner Cloud server, installs Postiz with Docker and HTTPS on
# postiz.aqtively.com, creates the Postiz owner and API key, and saves the
# connection in the CRM database (Turso growth_settings).
#
# Run from this workspace (Freebuff) only when HETZNER_API_TOKEN is saved:
#   bash server/scripts/postiz-hetzner.sh
#
# Safe to run more than once: it reuses an existing server, DNS record, SSH key,
# Postiz install and Postiz login file.
#
# Needed in the environment (Freebuff -> Settings -> Project settings -> Secrets):
#   HETZNER_API_TOKEN          Hetzner Cloud API token with Read & Write
#   CLOUDFLARE_API_TOKEN_CRM   Cloudflare token that can edit DNS for aqtively.com
#   TURSO_DATABASE_URL         CRM database
#   TURSO_AUTH_TOKEN           CRM database token
#
# Optional overrides:
#   POSTIZ_DOMAIN (postiz.aqtively.com), POSTIZ_ZONE (aqtively.com),
#   POSTIZ_SERVER_NAME (aqtively-postiz), POSTIZ_LOCATIONS ("ash hil fsn1 nbg1 hel1"),
#   POSTIZ_VERSION (v2.31.0), POSTIZ_OWNER_EMAIL, CRM_TENANT_ID
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
STATE_DIR="$APP_DIR/.data/postiz-hetzner"

DOMAIN="${POSTIZ_DOMAIN:-postiz.aqtively.com}"
ZONE_NAME="${POSTIZ_ZONE:-aqtively.com}"
SERVER_NAME="${POSTIZ_SERVER_NAME:-aqtively-postiz}"
LOCATION_PREF="${POSTIZ_LOCATIONS:-ash hil fsn1 nbg1 hel1}"
POSTIZ_VERSION="${POSTIZ_VERSION:-v2.31.0}"
OWNER_EMAIL="${POSTIZ_OWNER_EMAIL:-postiz-owner@aqtively.com}"
FIREWALL_NAME="aqtively-postiz"
HZ="https://api.hetzner.cloud/v1"
CF="https://api.cloudflare.com/client/v4"

log() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

# ---------- prerequisites ----------

for bin in curl jq openssl ssh ssh-keygen dig; do
  command -v "$bin" >/dev/null 2>&1 || fail "Missing command: $bin"
done
[ -n "${HETZNER_API_TOKEN:-}" ] || fail "HETZNER_API_TOKEN is not set. Save it in Freebuff -> Settings -> Project settings -> Secrets first."
[ -n "${CLOUDFLARE_API_TOKEN_CRM:-}" ] || fail "CLOUDFLARE_API_TOKEN_CRM is not set."
[ -n "${TURSO_DATABASE_URL:-}" ] || fail "TURSO_DATABASE_URL is not set."
[ -n "${TURSO_AUTH_TOKEN:-}" ] || fail "TURSO_AUTH_TOKEN is not set."

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

# ---------- API helpers ----------

hz_api() {
  local method="$1" path="$2" data="${3:-}" out code body
  if [ -n "$data" ]; then
    out="$(curl -sS -w $'\n%{http_code}' -X "$method" -H "Authorization: Bearer $HETZNER_API_TOKEN" -H "Content-Type: application/json" -d "$data" "$HZ$path")"
  else
    out="$(curl -sS -w $'\n%{http_code}' -X "$method" -H "Authorization: Bearer $HETZNER_API_TOKEN" -H "Content-Type: application/json" "$HZ$path")"
  fi
  code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  if [[ "$code" != 2* ]]; then
    printf 'Hetzner API error (HTTP %s) on %s %s: %s\n' "$code" "$method" "$path" "$body" >&2
    return 1
  fi
  printf '%s' "$body"
}

cf_api() {
  local method="$1" path="$2" data="${3:-}" out code body
  if [ -n "$data" ]; then
    out="$(curl -sS -w $'\n%{http_code}' -X "$method" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN_CRM" -H "Content-Type: application/json" -d "$data" "$CF$path")"
  else
    out="$(curl -sS -w $'\n%{http_code}' -X "$method" -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN_CRM" -H "Content-Type: application/json" "$CF$path")"
  fi
  code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  if [[ "$code" != 2* ]] || ! jq -e '.success == true' >/dev/null 2>&1 <<<"$body"; then
    printf 'Cloudflare API error (HTTP %s) on %s %s: %s\n' "$code" "$method" "$path" "$body" >&2
    return 1
  fi
  printf '%s' "$body"
}

# ---------- SSH key ----------

KEY_FILE="$STATE_DIR/id_ed25519"
if [ ! -f "$KEY_FILE" ]; then
  ssh-keygen -q -t ed25519 -N '' -C "aqtively-postiz-setup" -f "$KEY_FILE"
fi
PUB_KEY="$(cat "$KEY_FILE.pub")"

log "Checking the SSH key in Hetzner"
SSH_KEY_ID="$(hz_api GET "/ssh_keys?per_page=50" | jq -r --arg pub "$PUB_KEY" '[.ssh_keys[] | select(.public_key == $pub) | .id] | first // empty')"
if [ -z "$SSH_KEY_ID" ]; then
  SSH_KEY_ID="$(hz_api POST "/ssh_keys" "$(jq -n --arg pub "$PUB_KEY" '{name:"aqtively-postiz-setup", public_key:$pub, labels:{app:"postiz"}}')" | jq -r '.ssh_key.id')"
fi
echo "SSH key id: $SSH_KEY_ID"

# ---------- firewall ----------

log "Checking the firewall in Hetzner"
FIREWALL_ID="$(hz_api GET "/firewalls?name=$FIREWALL_NAME" | jq -r '.firewalls[0].id // empty')"
if [ -z "$FIREWALL_ID" ]; then
  FIREWALL_BODY="$(jq -n --arg name "$FIREWALL_NAME" '{
    name: $name,
    rules: [
      {direction: "in", protocol: "tcp", port: "22", source_ips: ["0.0.0.0/0", "::/0"], description: "SSH"},
      {direction: "in", protocol: "tcp", port: "80", source_ips: ["0.0.0.0/0", "::/0"], description: "HTTP for HTTPS certificate"},
      {direction: "in", protocol: "tcp", port: "443", source_ips: ["0.0.0.0/0", "::/0"], description: "HTTPS"}
    ]
  }')"
  FIREWALL_ID="$(hz_api POST "/firewalls" "$FIREWALL_BODY" | jq -r '.firewall.id')"
fi
echo "Firewall id: $FIREWALL_ID"

# ---------- server ----------

SERVER_ID="$(hz_api GET "/servers?name=$SERVER_NAME" | jq -r '.servers[0].id // empty')"
if [ -z "$SERVER_ID" ]; then
  LOCATION=""
  TYPE_JSON=""
  for loc in $LOCATION_PREF; do
    cand="$(hz_api GET "/server_types?per_page=50" | jq -c --arg loc "$loc" '
      [.server_types[]
       | select(.architecture == "x86" and .memory >= 4 and (.deprecation == null))
       | select(any(.locations[]; .name == $loc and .available == true and .deprecation == null))
       | {name: .name, cores: .cores, memory: .memory, disk: .disk,
          price: ([.prices[] | select(.location == $loc) | .price_monthly.net] | first // 999)}]
      | sort_by(.price) | first // empty')"
    if [ -n "$cand" ]; then
      LOCATION="$loc"
      TYPE_JSON="$cand"
      break
    fi
  done
  [ -n "$LOCATION" ] || fail "No Hetzner server type with 4 GB RAM is available in: $LOCATION_PREF"
  TYPE_NAME="$(jq -r '.name' <<<"$TYPE_JSON")"
  TYPE_PRICE="$(jq -r '.price' <<<"$TYPE_JSON")"
  log "Creating Hetzner server $SERVER_NAME: $TYPE_NAME ($(jq -r '.cores' <<<"$TYPE_JSON") vCPU, $(jq -r '.memory' <<<"$TYPE_JSON") GB RAM) in $LOCATION, about EUR $TYPE_PRICE per month before VAT and IPv4"
  CREATE_BODY="$(jq -n --arg name "$SERVER_NAME" --arg type "$TYPE_NAME" --arg loc "$LOCATION" --argjson key "$SSH_KEY_ID" --argjson fw "$FIREWALL_ID" '{
    name: $name,
    server_type: $type,
    image: "ubuntu-24.04",
    location: $loc,
    ssh_keys: [$key],
    firewalls: [{firewall: $fw}],
    labels: {app: "postiz", "managed-by": "aqtively-crm-script"}
  }')"
  SERVER_ID="$(hz_api POST "/servers" "$CREATE_BODY" | jq -r '.server.id')"
  echo "Server id: $SERVER_ID"
else
  echo "Using existing server: $SERVER_NAME ($SERVER_ID)"
fi

IP=""
for _ in $(seq 1 60); do
  SERVER_JSON="$(hz_api GET "/servers/$SERVER_ID")"
  STATUS="$(jq -r '.server.status' <<<"$SERVER_JSON")"
  IP="$(jq -r '.server.public_net.ipv4.ip // empty' <<<"$SERVER_JSON")"
  if [ "$STATUS" = "running" ] && [ -n "$IP" ]; then break; fi
  sleep 5
done
[ -n "$IP" ] || fail "Hetzner server $SERVER_ID did not start in time."
echo "Server IP: $IP"

jq -n --arg id "$SERVER_ID" --arg ip "$IP" --arg domain "$DOMAIN" '{id:$id, ip:$ip, domain:$domain}' > "$STATE_DIR/server.json"
chmod 600 "$STATE_DIR/server.json"

# ---------- DNS ----------

log "Pointing $DOMAIN to $IP in Cloudflare"
ZONE_ID="$(cf_api GET "/zones?name=$ZONE_NAME" | jq -r '.result[0].id // empty')"
[ -n "$ZONE_ID" ] || fail "Cloudflare zone $ZONE_NAME was not found."
EXISTING="$(cf_api GET "/zones/$ZONE_ID/dns_records?name=$DOMAIN")"
REC_ID="$(jq -r '.result[0].id // empty' <<<"$EXISTING")"
REC_TYPE="$(jq -r '.result[0].type // empty' <<<"$EXISTING")"
if [ -n "$REC_ID" ] && [ "$REC_TYPE" != "A" ]; then
  fail "There is already a $REC_TYPE record for $DOMAIN. Remove it first or set another POSTIZ_DOMAIN."
fi
DNS_BODY="$(jq -n --arg name "$DOMAIN" --arg ip "$IP" '{type:"A", name:$name, content:$ip, ttl:60, proxied:false, comment:"Postiz (set by CRM setup script)"}')"
if [ -n "$REC_ID" ]; then
  cf_api PUT "/zones/$ZONE_ID/dns_records/$REC_ID" "$DNS_BODY" >/dev/null
else
  cf_api POST "/zones/$ZONE_ID/dns_records" "$DNS_BODY" >/dev/null
fi
DNS_OK=0
for _ in $(seq 1 24); do
  if dig +short A "$DOMAIN" @1.1.1.1 | grep -qx "$IP"; then DNS_OK=1; break; fi
  sleep 5
done
[ "$DNS_OK" = 1 ] || fail "DNS for $DOMAIN does not point to $IP yet. Wait one minute and run the script again."

# ---------- wait for SSH ----------

SSH_OPTS=(-i "$KEY_FILE" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10 -o BatchMode=yes)
log "Waiting for SSH on $IP"
SSH_OK=0
for _ in $(seq 1 40); do
  if ssh "${SSH_OPTS[@]}" "root@$IP" true >/dev/null 2>&1; then SSH_OK=1; break; fi
  sleep 5
done
[ "$SSH_OK" = 1 ] || fail "SSH to $IP is not ready. Run the script again in a minute."

# ---------- install Postiz, Caddy HTTPS ----------

DB_PASS="$(openssl rand -hex 24)"
JWT_SECRET="$(openssl rand -hex 48)"
REMOTE_TMP="$STATE_DIR/remote-install.sh"
sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__DB_PASS__|$DB_PASS|g" -e "s|__JWT_SECRET__|$JWT_SECRET|g" -e "s|__POSTIZ_VERSION__|$POSTIZ_VERSION|g" > "$REMOTE_TMP" <<'REMOTE'
#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -y >/dev/null
apt-get install -y ca-certificates curl git jq >/dev/null
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable --now docker >/dev/null 2>&1 || true

if [ ! -f /opt/postiz/.crm-setup-done ]; then
  if [ ! -f /opt/postiz/docker-compose.yaml ]; then
    rm -rf /opt/postiz
    git clone --depth 1 https://github.com/gitroomhq/postiz-docker-compose.git /opt/postiz >/dev/null
  fi
  cd /opt/postiz
  DOMAIN='__DOMAIN__' DB_PASS='__DB_PASS__' JWT_SECRET='__JWT_SECRET__' POSTIZ_VERSION='__POSTIZ_VERSION__' python3 - <<'PY'
import os
p = '/opt/postiz/docker-compose.yaml'
s = open(p).read()
domain = os.environ['DOMAIN']
s = s.replace('ghcr.io/gitroomhq/postiz-app:latest', 'ghcr.io/gitroomhq/postiz-app:' + os.environ['POSTIZ_VERSION'])
s = s.replace("MAIN_URL: 'http://localhost:4007'", f"MAIN_URL: 'https://{domain}'")
s = s.replace("FRONTEND_URL: 'http://localhost:4007'", f"FRONTEND_URL: 'https://{domain}'")
s = s.replace("NEXT_PUBLIC_BACKEND_URL: 'http://localhost:4007/api'", f"NEXT_PUBLIC_BACKEND_URL: 'https://{domain}/api'")
s = s.replace("JWT_SECRET: 'random string that is unique to every install - just type random characters here!'", "JWT_SECRET: '" + os.environ['JWT_SECRET'] + "'")
s = s.replace('postiz-password', os.environ['DB_PASS'])
s = s.replace('"4007:5000"', '"127.0.0.1:4007:5000"')
s = s.replace('"7233:7233"', '"127.0.0.1:7233:7233"')
s = s.replace('"8080:8080"', '"127.0.0.1:8080:8080"')
s = s.replace('API_LIMIT: 30', 'API_LIMIT: 600')
open(p, 'w').write(s)
PY
  cat > /opt/postiz/Caddyfile <<'CADDY'
__DOMAIN__ {
	encode zstd gzip
	reverse_proxy postiz:5000
}
CADDY
  cat > /opt/postiz/docker-compose.override.yml <<'OVR'
services:
  caddy:
    image: caddy:2-alpine
    container_name: postiz-caddy
    restart: always
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    networks:
      - postiz-network
volumes:
  caddy-data:
  caddy-config:
OVR
  docker compose up -d
  touch /opt/postiz/.crm-setup-done
else
  cd /opt/postiz
  docker compose up -d
fi
echo "POSTIZ_INSTALLED"
REMOTE
chmod 600 "$REMOTE_TMP"

log "Installing Docker, Postiz and HTTPS on the server (this can take a few minutes)"
ssh "${SSH_OPTS[@]}" "root@$IP" 'bash -s' < "$REMOTE_TMP" | sed 's/^/  server: /'
rm -f "$REMOTE_TMP"

# ---------- wait for HTTPS ----------

log "Waiting for Postiz to answer on https://$DOMAIN"
READY=0
for _ in $(seq 1 90); do
  out="$(curl -sS --max-time 10 "https://$DOMAIN/api/auth/can-register" 2>/dev/null || true)"
  if jq -e '.register == true or .register == false' >/dev/null 2>&1 <<<"$out"; then
    READY=1
    break
  fi
  sleep 10
done
if [ "$READY" != 1 ]; then
  fail "Postiz did not answer on https://$DOMAIN in time. Check with: ssh -i '$KEY_FILE' root@$IP 'cd /opt/postiz && docker compose logs --tail=100'"
fi

# ---------- Postiz owner account and API key ----------

CRED_FILE="$STATE_DIR/postiz-login.txt"
if [ ! -f "$CRED_FILE" ]; then
  OWNER_PASS="$(openssl rand -hex 12)"
  (
    umask 077
    printf 'url=https://%s\nemail=%s\npassword=%s\n' "$DOMAIN" "$OWNER_EMAIL" "$OWNER_PASS" > "$CRED_FILE"
  )
else
  OWNER_EMAIL="$(sed -n 's/^email=//p' "$CRED_FILE" | tail -n1)"
  OWNER_PASS="$(sed -n 's/^password=//p' "$CRED_FILE" | tail -n1)"
  [ -n "$OWNER_EMAIL" ] && [ -n "$OWNER_PASS" ] || fail "The login file $CRED_FILE is incomplete."
fi

JAR="$STATE_DIR/cookies.txt"
rm -f "$JAR"
LOGIN_BODY="$(jq -n --arg email "$OWNER_EMAIL" --arg password "$OWNER_PASS" '{email:$email, password:$password, provider:"LOCAL"}')"
REG_BODY="$(jq -n --arg email "$OWNER_EMAIL" --arg password "$OWNER_PASS" --arg company "Aqtively Life Agency" '{email:$email, password:$password, provider:"LOCAL", company:$company}')"
post_json() {
  # post_json <url> <body> <outfile>  -> prints the HTTP status code
  curl -sS -o "$3" -w '%{http_code}' -c "$JAR" -b "$JAR" \
    -H 'Content-Type: application/json' -H "Origin: https://$DOMAIN" -X POST "$1" -d "$2" || true
}

log "Signing in to Postiz or creating the owner account"
CODE="$(post_json "https://$DOMAIN/api/auth/login" "$LOGIN_BODY" "$STATE_DIR/auth.out")"
if [ "$CODE" != "200" ]; then
  CODE="$(post_json "https://$DOMAIN/api/auth/register" "$REG_BODY" "$STATE_DIR/auth.out")"
  if [ "$CODE" != "200" ]; then
    fail "Could not create the Postiz owner account (HTTP $CODE): $(head -c 300 "$STATE_DIR/auth.out")"
  fi
fi

SELF="$(curl -sS -b "$JAR" -c "$JAR" "https://$DOMAIN/api/users/self" || true)"
API_KEY="$(jq -r '.publicApi // empty' <<<"$SELF" 2>/dev/null || true)"
if [ -z "$API_KEY" ]; then
  curl -sS -o /dev/null -b "$JAR" -c "$JAR" -X POST \
    -H 'Content-Type: application/json' -H "Origin: https://$DOMAIN" -d '{}' \
    "https://$DOMAIN/api/users/api-key/rotate" || true
  SELF="$(curl -sS -b "$JAR" "https://$DOMAIN/api/users/self" || true)"
  API_KEY="$(jq -r '.publicApi // empty' <<<"$SELF" 2>/dev/null || true)"
fi
[ -n "$API_KEY" ] || fail "Postiz did not return an API key. Response: $(printf '%s' "$SELF" | head -c 300)"

log "Checking the API key with the Postiz public API"
CODE="$(curl -sS -o "$STATE_DIR/integrations.json" -w '%{http_code}' -H "Authorization: $API_KEY" "https://$DOMAIN/api/public/v1/integrations")"
if [ "$CODE" != "200" ]; then
  fail "The Postiz API key check failed (HTTP $CODE): $(head -c 300 "$STATE_DIR/integrations.json")"
fi
echo "API key accepted. Linked channels in Postiz: $(jq 'length' "$STATE_DIR/integrations.json" 2>/dev/null || echo '?')"

log "Closing public sign-ups on Postiz"
ssh "${SSH_OPTS[@]}" "root@$IP" "sed -i \"s/DISABLE_REGISTRATION: 'false'/DISABLE_REGISTRATION: 'true'/\" /opt/postiz/docker-compose.yaml && cd /opt/postiz && docker compose up -d postiz" >/dev/null
for _ in $(seq 1 30); do
  out="$(curl -sS --max-time 10 "https://$DOMAIN/api/auth/can-register" 2>/dev/null || true)"
  if jq -e '.register == false' >/dev/null 2>&1 <<<"$out"; then break; fi
  sleep 5
done
CODE="$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: $API_KEY" "https://$DOMAIN/api/public/v1/integrations")"
[ "$CODE" = "200" ] || fail "The Postiz public API stopped answering after the restart (HTTP $CODE). Run the script again."

# ---------- save the connection in the CRM ----------

log "Saving the Postiz connection in the CRM database"
(
  cd "$APP_DIR"
  if [ ! -x node_modules/.bin/tsx ]; then
    fail "node_modules is missing. Run 'cd app && npm ci' first, then run this script again."
  fi
  POSTIZ_URL="https://$DOMAIN" POSTIZ_API_KEY="$API_KEY" CRM_TENANT_ID="${CRM_TENANT_ID:-}" \
    TURSO_DATABASE_URL="$TURSO_DATABASE_URL" TURSO_AUTH_TOKEN="$TURSO_AUTH_TOKEN" \
    npx tsx server/scripts/connect-postiz-crm.ts
)

cat <<EOF

Postiz is ready and connected to the CRM.

  Postiz address : https://$DOMAIN
  Hetzner server : $SERVER_NAME ($IP)
  CRM            : Growth -> Social tab
  Login file     : $CRED_FILE  (Postiz owner email and password)

Next step (cannot be automated): open https://$DOMAIN, sign in with the login
file, and use Add channel for each social network. Keep the login file private.
The API key is stored only in the CRM database.
EOF
