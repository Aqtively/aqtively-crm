import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { normalizeEmail, normalizePhone, isEmail } from './normalize.js';
import { createLead } from './leads.js';
import { enqueueNewMessagePush } from './push.js';
import type { ChatStartInput } from './schemas.js';

const uuid = () => crypto.randomUUID();
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

function splitName(raw: string): { first: string; last: string } {
  const parts = raw.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  const first = parts[0] ?? 'Website';
  const last = parts.slice(1).join(' ') || 'Visitor';
  return { first: first.slice(0, 120), last: last.slice(0, 120) };
}

async function findPersonId(client: Db, tenantId: string, emailNorm: string | null, phoneE164: string | null): Promise<string | null> {
  if (emailNorm) {
    const r = await client.query(
      "select person_id from person_identities where tenant_id = $1 and kind = 'email' and value_normalized = $2 limit 1",
      [tenantId, emailNorm],
    );
    if (r.rows[0]) return r.rows[0].person_id;
  }
  if (phoneE164) {
    const r = await client.query(
      "select person_id from person_identities where tenant_id = $1 and kind = 'phone' and value_normalized = $2 limit 1",
      [tenantId, phoneE164],
    );
    if (r.rows[0]) return r.rows[0].person_id;
  }
  return null;
}

export interface ChatStartResult {
  conversationId: string;
  token: string;
  leadId: string | null;
}

/**
 * Start a website chat. Finds an existing person by email or phone, or creates a lead
 * with first-source "website_main". Returns a visitor token (only its hash is stored).
 */
export async function startChat(
  client: Db,
  tenantId: string,
  input: ChatStartInput,
  opts: { ip?: string | null; userAgent?: string | null },
): Promise<ChatStartResult> {
  const rawEmail = input.email?.trim() || null;
  const rawPhone = input.phone?.trim() || null;
  if (!rawEmail && !rawPhone) {
    throw new DomainError('contact_required', 422, 'Provide an email or a phone number.');
  }
  const emailNorm = normalizeEmail(rawEmail);
  if (rawEmail && (!emailNorm || !isEmail(rawEmail))) {
    throw new DomainError('invalid_email', 422, 'Email is not valid.');
  }
  const phoneE164 = normalizePhone(rawPhone);
  if (rawPhone && !phoneE164) {
    throw new DomainError('invalid_phone', 422, 'Phone is not valid.');
  }

  const { first, last } = splitName(input.name);
  let personId = await findPersonId(client, tenantId, emailNorm, phoneE164);
  let leadId: string | null = null;

  if (personId) {
    const lead = await client.query(
      'select id from leads where person_id = $1 and tenant_id = $2 order by created_at desc limit 1',
      [personId, tenantId],
    );
    leadId = lead.rows[0]?.id ?? null;
  }

  if (!personId || !leadId) {
    const owner = await client.query(
      "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
      [tenantId],
    );
    const created = await createLead(
      client,
      tenantId,
      {
        first_name: first,
        last_name: last,
        email: emailNorm ?? undefined,
        phone: rawPhone ?? undefined,
        attribution: { landing_page_url: input.page_url ?? null, utm_source: 'website_chat' },
        metadata: { created_via: 'web_chat' },
      },
      {
        sourceKey: 'website_main',
        assignedUserId: owner.rows[0]?.id ?? null,
        actorType: 'system',
        ip: opts.ip ?? null,
        userAgent: opts.userAgent ?? null,
      },
    );
    personId = created.personId;
    leadId = created.leadId;
  }

  const conversationId = uuid();
  const token = crypto.randomBytes(32).toString('hex');
  await client.query(
    `insert into conversations (id, tenant_id, person_id, lead_id, channel, subject, visitor_token_hash, page_url, last_message_at)
     values ($1, $2, $3, $4, 'web_chat', $5, $6, $7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    [conversationId, tenantId, personId, leadId, `Website chat · ${input.page_url ? safeHost(input.page_url) : 'website'}`, sha256(token), input.page_url ?? null],
  );

  await addMessage(client, tenantId, { conversationId, leadId, personId, direction: 'inbound', senderName: input.name, body: input.message });
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'api', null, 'chat.started', 'conversation', $2, $3, $4)`,
    [tenantId, conversationId, JSON.stringify({ person_id: personId, lead_id: leadId }), opts.ip ?? null],
  );
  return { conversationId, token, leadId };
}

function safeHost(url: string): string {
  try {
    return new URL(url).host.slice(0, 80);
  } catch {
    return 'website';
  }
}

async function addMessage(
  client: Db,
  tenantId: string,
  m: {
    conversationId: string;
    leadId: string | null;
    personId: string | null;
    direction: 'inbound' | 'outbound';
    senderName?: string | null;
    body: string;
    actorUserId?: string | null;
  },
): Promise<Record<string, unknown>> {
  const id = uuid();
  const { rows } = await client.query(
    `insert into messages (id, tenant_id, conversation_id, direction, sender_name, body, actor_user_id)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id, direction, sender_name, body, created_at`,
    [id, tenantId, m.conversationId, m.direction, m.senderName ?? null, m.body, m.actorUserId ?? null],
  );
  await client.query(
    "update conversations set last_message_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = $1 and tenant_id = $2",
    [m.conversationId, tenantId],
  );
  if (m.direction === 'inbound') {
    // Queue a phone alert for users who turned on new-message notifications.
    try {
      await enqueueNewMessagePush(client, tenantId, {
        name: m.senderName ?? null,
        preview: m.body.length > 140 ? m.body.slice(0, 140) + '…' : m.body,
      });
    } catch {
      // Push alerts are best effort; the message must still be saved.
    }
  }
  if (m.leadId && m.personId) {
    const body = m.direction === 'inbound' ? (m.body.length > 500 ? m.body.slice(0, 500) + '…' : m.body) : `You: ${m.body.length > 480 ? m.body.slice(0, 480) + '…' : m.body}`;
    await client.query(
      `insert into lead_activities (id, tenant_id, lead_id, person_id, type, body, metadata, actor_user_id)
       values ($1, $2, $3, $4, 'web_chat', $5, $6, $7)`,
      [uuid(), tenantId, m.leadId, m.personId, body, JSON.stringify({ conversation_id: m.conversationId, message_id: id, direction: m.direction }), m.actorUserId ?? null],
    );
    if (m.direction === 'inbound') {
      await client.query(
        `update leads
            set last_contacted_at = coalesce(last_contacted_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                status = case when status = 'new' then 'contacted' else status end,
                updated_at = updated_at
          where id = $1 and tenant_id = $2`,
        [m.leadId, tenantId],
      );
    }
  }
  return rows[0];
}

async function conversationByToken(client: Db, tenantId: string, token: string) {
  if (!token || token.length < 20) return null;
  const res = await client.query(
    `select c.id, c.person_id, c.lead_id, c.channel, c.status, c.subject, p.first_name, p.last_name
       from conversations c join persons p on p.id = c.person_id
      where c.visitor_token_hash = $1 and c.tenant_id = $2 limit 1`,
    [sha256(token), tenantId],
  );
  return res.rows[0] ?? null;
}

/** Visitor (widget) side: read messages after a given ISO time. */
export async function visitorMessages(client: Db, tenantId: string, token: string, after?: string | null) {
  const conv = await conversationByToken(client, tenantId, token);
  if (!conv) throw new DomainError('not_found', 404, 'Conversation not found.');
  const afterDate = after && !Number.isNaN(new Date(after).getTime()) ? new Date(after).toISOString() : null;
  const res = await client.query(
    `select id, direction, body, created_at
       from messages
      where conversation_id = $1 and tenant_id = $2 and ($3 is null or created_at > $3)
      order by created_at asc limit 200`,
    [conv.id, tenantId, afterDate],
  );
  return { conversationId: conv.id as string, status: conv.status as string, messages: res.rows };
}

/** Visitor (widget) side: send a message. */
export async function visitorSend(client: Db, tenantId: string, token: string, body: string) {
  const conv = await conversationByToken(client, tenantId, token);
  if (!conv) throw new DomainError('not_found', 404, 'Conversation not found.');
  if (conv.status !== 'open') throw new DomainError('conversation_closed', 409, 'Conversation is closed.');
  const msg = await addMessage(client, tenantId, {
    conversationId: conv.id,
    leadId: conv.lead_id,
    personId: conv.person_id,
    direction: 'inbound',
    senderName: `${conv.first_name} ${conv.last_name}`,
    body,
  });
  return msg;
}

// ---------- agent (CRM) side ----------

export async function listConversations(client: Db, tenantId: string) {
  const { rows } = await client.query(
    `select c.id, c.channel, c.status, c.subject, c.lead_id, c.person_id, c.last_message_at, c.created_at,
            p.first_name, p.last_name,
            l.status as lead_status,
            (select m.body from messages m where m.conversation_id = c.id and m.tenant_id = c.tenant_id order by m.created_at desc limit 1) as last_body,
            (select m.direction from messages m where m.conversation_id = c.id and m.tenant_id = c.tenant_id order by m.created_at desc limit 1) as last_direction,
            (select count(*) from messages m where m.conversation_id = c.id and m.tenant_id = c.tenant_id and m.direction = 'inbound' and m.read_at is null) as unread
       from conversations c
       join persons p on p.id = c.person_id
       left join leads l on l.id = c.lead_id
      where c.tenant_id = $1
      order by c.last_message_at desc, c.created_at desc
      limit 200`,
    [tenantId],
  );
  return rows;
}

export async function getConversation(client: Db, tenantId: string, id: string) {
  const conv = await client.query(
    `select c.id, c.channel, c.status, c.subject, c.lead_id, c.person_id, c.page_url, c.last_message_at, c.created_at,
            p.first_name, p.last_name, p.email, p.phone_e164,
            l.status as lead_status, l.score as lead_score
       from conversations c
       join persons p on p.id = c.person_id
       left join leads l on l.id = c.lead_id
      where c.id = $1 and c.tenant_id = $2 limit 1`,
    [id, tenantId],
  );
  if (!conv.rows[0]) return null;
  // Opening the thread marks visitor messages as read.
  await client.query(
    "update messages set read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where conversation_id = $1 and tenant_id = $2 and direction = 'inbound' and read_at is null",
    [id, tenantId],
  );
  const messages = await client.query(
    `select m.id, m.direction, m.sender_name, m.body, m.created_at, u.full_name as actor_name
       from messages m left join users u on u.id = m.actor_user_id
      where m.conversation_id = $1 and m.tenant_id = $2
      order by m.created_at asc limit 500`,
    [id, tenantId],
  );
  return { conversation: conv.rows[0], messages: messages.rows };
}

export async function agentReply(
  client: Db,
  tenantId: string,
  id: string,
  body: string,
  userId: string,
  ip?: string | null,
) {
  const conv = await client.query(
    'select id, lead_id, person_id, status from conversations where id = $1 and tenant_id = $2',
    [id, tenantId],
  );
  const c = conv.rows[0];
  if (!c) throw new DomainError('not_found', 404, 'Conversation not found.');
  if (c.status !== 'open') throw new DomainError('conversation_closed', 409, 'Conversation is closed.');
  const msg = await addMessage(client, tenantId, {
    conversationId: c.id,
    leadId: c.lead_id,
    personId: c.person_id,
    direction: 'outbound',
    body,
    actorUserId: userId,
  });
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'inbox.message_sent', 'conversation', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ message_id: msg.id, channel: 'web_chat' }), ip ?? null],
  );
  return msg;
}
