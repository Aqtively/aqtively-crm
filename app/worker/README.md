## Message worker (texts and voice drops)

`message_worker.mjs` sends queued texts (SMS) and voice drops for the CRM with Telnyx or Twilio.
It uses `fetch` (Node 20 or later). Provider keys stay on this machine, not in the CRM.

Telnyx is used when all four Telnyx variables are set. Otherwise Twilio is used when its three variables are set.

```bash
cd app
export CRM_URL="https://crm.aqtively.com"
export CRM_MESSAGE_WORKER_TOKEN="same value as MESSAGE_WORKER_TOKEN on the CRM"

# Option A: Telnyx
export TELNYX_API_KEY="KEY..."
export TELNYX_ACCOUNT_SID="your Telnyx account UUID"
export TELNYX_TEXML_APP_ID="your TeXML application ID"
export TELNYX_PHONE_NUMBER="+1813..."
export TELNYX_MESSAGING_PROFILE_ID="optional, used for SMS"

# Option B: Twilio (used only when the Telnyx variables are not complete)
# export TWILIO_ACCOUNT_SID="AC..."
# export TWILIO_AUTH_TOKEN="..."
# export TWILIO_FROM_NUMBER="+1813..."

# Optional voice drop voice and language:
export VOICE_NAME="Polly.Joanna"
export VOICE_LANG="en-US"
node worker/message_worker.mjs
```

- The worker claims one job at a time, sends it, then reports `ok` or the error. When the queue is empty it waits `MESSAGE_POLL_MS` (default 15000) and asks again.
- A voice drop calls the lead and reads the text aloud with `<Say>` (TeXML on Telnyx, TwiML on Twilio).
- The CRM checks consent, the DNC flag and the suppression list before it queues a job, and checks consent again when the worker claims the job. Do not send to a lead that has no consent.
- The `from` number must be SMS-capable for texts and voice-capable for voice drops. A2P 10DLC registration is needed for US SMS in most cases on both providers. For Spanish on Telnyx, pick a Spanish Polly voice such as `VOICE_NAME="Polly.Lupe"`.
- Telnyx needs a TeXML application and an account with an outbound voice profile. Create the API key in the Telnyx portal under Auth.

## Email worker (warm-up and blasts)

`email_worker.mjs` sends warm-up email and blasts for the CRM. It uses `nodemailer`
and `fetch` (Node 20 or later). SMTP passwords stay on this machine, not in the CRM.

```bash
cd app
npm install
export CRM_URL="https://crm.aqtively.com"
export CRM_EMAIL_WORKER_TOKEN="same value as EMAIL_WORKER_TOKEN on the CRM"
export EMAIL_ACCOUNTS='{"walter@yourdomain.com":{"smtp_host":"smtp.yourprovider.com","smtp_port":587,"smtp_secure":false,"smtp_user":"walter@yourdomain.com","smtp_pass":"app-password"}}'
node worker/email_worker.mjs
```

- Every mailbox you add in the CRM **Email** page must have an entry in `EMAIL_ACCOUNTS` (key = mailbox address).
- The worker claims one job at a time, sends it, then reports `ok` or the error. When the queue is empty it waits `EMAIL_POLL_MS` (default 15000) and asks again.
- Warm-up is off in the CRM until you turn it on. Warm-up only sends from a sender mailbox to your seed mailboxes. Reply by hand from the seed inboxes.
- Use an app password, not your normal login password, where your provider offers one.
- **Automatic reply detection (optional):** add `IMAP_ACCOUNTS` to the email worker.
  ```bash
  export IMAP_ACCOUNTS='{"walter@yourdomain.com":{"imap_host":"imap.yourprovider.com","imap_port":993,"imap_secure":true,"imap_user":"walter@yourdomain.com","imap_pass":"app-password"}}'
  export IMAP_POLL_MS=600000
  ```
  The worker checks unread mail every 10 minutes by default. A message with `In-Reply-To`,
  `References` or a `Re:` subject posts `POST /api/email/events` with `type: "reply"` and is
  marked as read. Auto-replies, newsletters and mail from the sender address are skipped.
  The CRM stops active sequences and cancels queued email for that address. It does not add the
  address to the suppression list. Use port 993 with TLS, or port 143 with STARTTLS. Password
  login must be allowed by your mail host; Microsoft 365 needs OAuth and is not supported by
  this password login.

## Signal worker (Business Protection: Signals & Outbound, phase 0)

`signal_worker.mjs` reads public records for the Signals & Outbound screen in Business Protection.
It covers Florida (DBPR), Washington (L&I), Oregon (CCB), Virginia (DPOR), Texas (TDLR), Ohio
(OCILB) and California (CSLB). States are not added on their own: the owner picks a state from
**Add New State** on the screen, adds it, sets a city or ZIP code, and turns it on. The owner can
also remove a state. The feed shows each business once. Extra license rows for the same business
update the stored signal only when they carry better details. The worker sends no messages and
uses only Node 20 `fetch` (no extra packages).

```bash
cd app
export CRM_URL="https://crm.aqtively.com"
export CRM_SIGNAL_WORKER_TOKEN="same value as SIGNAL_WORKER_TOKEN on the CRM"
# Optional: pick the agency when one worker serves several agencies.
# export SIGNAL_TENANT_ID="tenant uuid"
node worker/signal_worker.mjs
```

- The worker polls `POST /api/signals/worker/claim` every `SIGNAL_POLL_MS` (default 60000). A job
  appears only when a source is on and due (weekly) or the owner pressed **Run now**.
- It downloads the public CSV, keeps rows for the agency's cities or 5-digit ZIP codes, and posts
  up to 200 candidates to `POST /api/signals/worker/runs/:id/complete`.
- The CRM removes repeats, matches or creates Business Protection records, and stores the proof
  link. Source settings (cities, ZIP codes, days, years, record cap) live in the CRM.
- New Business Protection records are not created automatically by default. Every match appears
  in the signal feed, and a user clicks **Add to Business Protection** on the signals they want.
  The owner can turn on **Create Business Protection records automatically** in the source settings.
- The source does not turn on without at least one city or ZIP code. Nothing is sent to leads.
- Texas (TDLR) and Ohio (OCILB) files have no original license date. The worker sends every
  license id in the state file with each run. The first run stores the full baseline and sends
  no signals. Later runs send only licenses not seen before. A city or ZIP code added later
  does not make old licenses look new. Ohio builds its current roster from the eLicense form on
  each run.
- Contact enrichment uses only the public file. When a state file has a phone or email (VA, WA,
  OR, TX, OH, CA), the signal shows it. Adding the signal to a business fills empty phone and
  email fields on the business record and the licensee person. Existing values are never
  overwritten. FL and VA have no phone; FL has no email.
- The signals feed on the Business Protection screen has checkboxes and **Dismiss selected**, so
  many signals can be dismissed at once.
- **SBA 7(a) and 504 loans** (`sba_7a_504_loans`) is a national source. It reads the current
  quarterly FOIA CSV files from `data.sba.gov`, streams rows, and keeps new loan approvals in
  the chosen cities or ZIP codes. Default window is 120 days. You can set a minimum or maximum
  loan amount. Scores are 80 for loan protection and 60 for buy-sell. The file has no phone or
  email.
- **Public job boards** (`public_job_boards`) reads free public JSON from Greenhouse, Ashby and
  Lever. Add boards with a token or full URL in the source settings, for example
  `greenhouse:stripe`, `ashby:openai|OpenAI` or `lever:company`. Only official ATS hosts are
  allowed. It keeps new executive job posts in the last 30 days and scores key person 75,
  buy-sell 35. City and ZIP filters are optional.
- **GDELT business news** (`gdelt_business_news`) reads the official GDELT 2.0 GKG archive files
  from `https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/` (no key, no API rate
  limit). Add at least one city. It scans the 15-minute files for up to the last 14 days and
  keeps headlines about new executives, acquisitions, funding and expansion in your cities.
  GDELT locations in each GKG row and the headline are used for the city filter.
- Email replies stop active signal sequences. Use `IMAP_ACCOUNTS` on the email worker for
  automatic detection, or send `POST /api/email/events` with the email token and
  `{ "email": "buyer@example.com", "type": "reply", "detail": "..." }`. A reply cancels
  queued email and stops the sequence, but it does not add the address to the suppression list.

### Weekly run with GitHub Actions (free)

The workflow at `.github/workflows/signal-worker.yml` runs the worker once every Monday at
13:00 UTC and can also be started by hand from the GitHub **Actions** tab. It sets `SIGNAL_ONCE=1`,
so the worker runs due jobs once and exits.

Add the repository secret `SIGNAL_WORKER_TOKEN` (GitHub repository → **Settings** →
**Secrets and variables** → **Actions**) with the same value as `SIGNAL_WORKER_TOKEN` on the CRM.
To run once by hand in a terminal instead:

```bash
cd app
CRM_URL="https://crm.aqtively.com" CRM_SIGNAL_WORKER_TOKEN="same value" SIGNAL_ONCE=1 node worker/signal_worker.mjs
```

# Aqtively Media Studio voice worker

This small program runs on the machine with the voice model. It takes voice clone
and speech jobs from the CRM and sends the audio back. The CRM only queues jobs and
stores the results; it does not run the AI model.

The worker is the free, open-source path. Paid cloud voices (ElevenLabs, HeyGen)
stay optional add-ons in the CRM and are never needed here.

## Open-source voice engines (checked December 2026)

| Engine | Licence | Hardware | Best for |
|---|---|---|---|
| **Kokoro-82M** | Apache-2.0 (code and weights) | CPU, no GPU | Fixed studio voices. 54 voices in 8 languages. Fast. No cloning. |
| **Qwen3-TTS** | Apache-2.0 | GPU | Cloning a voice from a 3-second clip. 10 languages. Good next step. |
| **Piper** | GPL-3.0 engine | CPU, also Raspberry Pi | Fast offline speech. Each voice has its own data rights. |
| **VoxCPM2** | Apache-2.0 | GPU, about 8 GB VRAM | Strongest quality, 48 kHz output, 30 languages. |
| **Chatterbox** | MIT | GPU, 6 GB or more | Cloning from the uploaded sample. Current default for clones. |

Check the licence of the weights before commercial use. Do not use non-commercial
weights (XTTS-v2, F5-TTS, ChatTTS) for paid work. Get written consent before you
clone a voice. Some reports say Chatterbox is no longer maintained, so test it and
keep the option to move to Qwen3-TTS or VoxCPM2.

This worker includes five voice engines. The CRM sends the engine chosen in the
Media Studio dropdown with each job. When a job has no engine, `VOICE_ENGINE` is used.

- `qwen3-tts` — install Qwen3-TTS and set `QWEN_TTS_COMMAND` to a shell command with
  `{text_file}` (UTF-8 text) and `{out}` (WAV file). Clones from the sample.
- `chatterbox-multilingual` — `pip install chatterbox-tts torch torchaudio`. Clones
  from the sample. Set `VOICE_LANGUAGE=es` for Spanish.
- `chatterbox` (default) — `pip install chatterbox-tts torch torchaudio`. Clones
  from the sample.
- `kokoro` — `pip install kokoro soundfile numpy`. Uses the preset voice
  `KOKORO_VOICE` (default `af_heart`) for Media Studio jobs. Quick speech jobs from
  AI Coach send the voice id with the job, for example `af_heart`, `bf_emma` or
  `ef_dora` for Spanish. `KOKORO_LANG_CODE` is the fallback when the voice id has no
  language prefix. No cloning; the sample is kept for reference.
- `piper` — install Piper and a voice model (.onnx). Set `PIPER_MODEL` to the model
  file (and `PIPER_BIN` if `piper` is not on PATH). Uses preset voices. No cloning.

You can add another engine in `voice_worker.py` (`load_engine` and `generate_speech`).

## What you need

- A machine with Python 3.10 or newer.
- A GPU is strongly recommended (6 GB or more). CPU works but a short sentence can
  take minutes. A free Google Colab or Kaggle notebook with a GPU can also run this
  script, but you must keep the notebook open. Hetzner does not rent GPUs; rented
  GPU servers such as RunPod or Vast.ai start at a low hourly price.
- The same token value in two places:
  - `MEDIA_WORKER_TOKEN` in the CRM environment (Render → Environment, or a Freebuff
    project secret that is copied to Render).
  - `CRM_WORKER_TOKEN` on the worker machine.

## Setup on the worker machine

```bash
git clone <your repo> aqtively-crm
cd aqtively-crm/app/worker

python -m venv .venv && source .venv/bin/activate

# Option A: Kokoro-82M (Apache-2.0, CPU friendly, preset voices, no cloning)
pip install kokoro soundfile numpy
export VOICE_ENGINE=kokoro
export KOKORO_VOICE=af_heart                # preset voice
export KOKORO_LANG_CODE=a                   # a = English US, b = English UK, e = Spanish

# Option B: Chatterbox (MIT, clones from the voice sample, needs a GPU)
# pip install chatterbox-tts torch torchaudio
# export VOICE_ENGINE=chatterbox            # or chatterbox-multilingual
# export VOICE_LANGUAGE=en                  # use es for Spanish in multilingual mode
# export WORKER_DEVICE=cuda                 # falls back to cpu when no GPU is found

export CRM_URL=https://crm.aqtively.com
export CRM_WORKER_TOKEN=<same value as MEDIA_WORKER_TOKEN>

python voice_worker.py
```

You should see `voice worker voice-worker-1 -> https://crm.aqtively.com`.

## AI Coach voice: open-source now, paid switch

AI Coach read-aloud and the live voice call use the same voice source.

- **Open-source (this computer):** Kokoro-82M preset voices. The CRM sends the voice id
  (for example `af_heart`) with each quick speech job, so you can pick Heart, Bella,
  Michael, Emma, George, Dora and others in AI Coach. You do not need a voice sample
  for these voices. Set `WORKER_POLL_SECONDS=1` for faster live calls.
- **Paid (ElevenLabs):** add `ELEVENLABS_API_KEY` in Render → Environment. Then pick
  **Paid voice (ElevenLabs)** in AI Coach → Voice source. No worker is needed for this.
- **Browser voice:** the natural voice of the browser. This is the fallback when
  neither source is ready.

Windows commands for the Kokoro worker (use Python 3.10 to 3.12):

1. Install **espeak-ng** for Windows from the releases page
   (`https://github.com/espeak-ng/espeak-ng/releases`, the `.msi` file). Kokoro
   needs it for Spanish and as an English fallback.
2. Open Command Prompt and run:

```bat
cd app\worker
py -3.12 -m venv .venv
.venv\Scripts\activate
pip install "kokoro>=0.9.4" "torch<2.16" soundfile numpy
set CRM_URL=https://crm.aqtively.com
set CRM_WORKER_TOKEN=<same value as MEDIA_WORKER_TOKEN in Render>
set VOICE_ENGINE=kokoro
set WORKER_POLL_SECONDS=1
python voice_worker.py
```

The first speech downloads the Kokoro model, so the first line can take longer.
Keep this window open while you use AI Coach. After it starts, reload the AI Coach
page. The Voice source menu then shows **Open-source voice (this computer)**.

## How a job flows

1. In the CRM, open **Media Studio**. Upload a voice sample with the consent box
   ticked. The CRM queues a `voice_clone` job.
2. The worker claims the job, saves the sample, loads the model, and marks the voice
   **Ready**. With Kokoro, the sample is kept for reference and the preset voice is
   used for speech.
3. Type a message in **Make speech**. The CRM queues a `speech` job.
4. The worker makes a WAV file, sends it back, and the CRM shows an audio player in
   the job list.
5. AI Coach read-aloud and live calls queue quick speech jobs in the same queue. They
   do not appear in the Media Studio job list. Kokoro preset voices need no sample.

If the worker stops in the middle of a job, the CRM puts the job back in the queue
after 20 minutes (and marks it failed after 3 tries). Errors in a job appear in the
job row in Media Studio.

## Avatar video (lip sync)

Avatar video jobs need one more open-source engine on the worker machine. The worker
makes the speech audio with Chatterbox, then runs your lip sync command with the
avatar photo and the audio. The result is an MP4.

Open-source lip sync options (checked December 2026):

| Engine | Licence | Input | Notes |
|---|---|---|---|
| **SadTalker** | Apache-2.0 | one photo + audio | Easiest to run. 3 to 9 GB VRAM. Worker shortcut: `SADTALKER_DIR`. |
| **InfiniteTalk** | Apache-2.0 | photo or video + audio | Long clips and dubbing. Needs a large GPU. |
| **EchoMimic V3** | Apache-2.0 | photo + audio | Portrait and half-body animation. About 12 GB VRAM. |
| **LongCat-Video-Avatar 1.6** | MIT | photo + audio | Stable for long videos (over 10 minutes). Slow: about 16 seconds of compute per second of video on an RTX 4090. |
| **MuseTalk 1.5** | MIT | short face video + audio | Best lip sync quality and real-time speed. Needs a video, not one photo. |
| **LivePortrait** | MIT code, but the InsightFace detector is non-commercial | photo + driving video | Swap the face detector before commercial use. |
| Wav2Lip | non-commercial | video + audio | Old and low resolution. Do not use for paid work. |

The CRM avatar job sends one photo. Start with **SadTalker** (light and simple),
then move to **EchoMimic V3** or **InfiniteTalk** if you have a strong GPU.
MuseTalk is the next step when the CRM adds video-clip avatar jobs.

Each avatar engine has its own command variable. The worker picks the command for
the engine chosen in the Media Studio dropdown:

- `ECHOMIMIC_COMMAND` for `echomimic-v3`
- `INFINITETALK_COMMAND` for `infinitetalk`
- `MUSETALK_COMMAND` for `musetalk`
- `SADTALKER_COMMAND` (or `SADTALKER_DIR`) for `sadtalker`
- `LIPSYNC_COMMAND` is the fallback when the chosen engine has no command set.

Set a command to any shell command that reads the photo and the audio and
writes an `.mp4` into the output folder. Use these placeholders: `{image}`, `{audio}`,
`{out}`. The worker quotes each path for you.

SadTalker shortcut (no command template needed):

```bash
git clone https://github.com/OpenTalker/SadTalker
# follow the SadTalker README to install its Python packages and models
pip install -r SadTalker/requirements.txt

export SADTALKER_DIR="$PWD/SadTalker"
```

Or with another engine: write a small wrapper script that takes the image path, the
audio path and an output folder, calls the engine's inference script, and puts the
result `.mp4` in the output folder. Then set:

```bash
export LIPSYNC_COMMAND='python /opt/echomimic_wrapper.py {image} {audio} {out}'
```

This job kind takes one photo. MuseTalk (best lip sync quality) works from a short
talking-head video clip instead, so use it after a video-source job kind is added.

The worker fails the job with a clear message when no engine is configured or when
the engine writes no `.mp4` file. The maximum result size is 16 MB.

## Notes

- The CRM stores samples and output audio in its database. Each file must be 8 MB or
  smaller. Use a 30 to 60 second sample.
- Get written consent before you clone a voice. Do not use a cloned voice to mislead
  anyone. Insurance marketing must not pretend an AI voice is a real person or a
  testimonial.
- This worker script has not been run on a GPU in the build environment. The CRM side
  is tested with a fake worker. Test one clone and one sentence on your machine
  before real use.
