## Message worker (texts and voice drops)

`message_worker.mjs` sends queued texts (SMS) and voice drops for the CRM with Twilio.
It uses `fetch` (Node 20 or later). Twilio keys stay on this machine, not in the CRM.

```bash
cd app
export CRM_URL="https://crm.aqtively.com"
export CRM_MESSAGE_WORKER_TOKEN="same value as MESSAGE_WORKER_TOKEN on the CRM"
export TWILIO_ACCOUNT_SID="AC..."
export TWILIO_AUTH_TOKEN="..."
export TWILIO_FROM_NUMBER="+1813..."
# Optional voice drop voice (Twilio voice name, language):
export VOICE_NAME="Polly.Joanna"
export VOICE_LANG="en-US"
node worker/message_worker.mjs
```

- The worker claims one job at a time, sends it, then reports `ok` or the error. When the queue is empty it waits `MESSAGE_POLL_MS` (default 15000) and asks again.
- A voice drop calls the lead and reads the text aloud with `<Say>`.
- The CRM checks consent, the DNC flag and the suppression list before it queues a job, and checks consent again when the worker claims the job. Do not send to a lead that has no consent.
- `TWILIO_FROM_NUMBER` must be an SMS-capable number in your Twilio account for texts, and a voice-capable number for voice drops. A2P 10DLC registration is needed for US SMS in most cases. Check Twilio rules before a large send.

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

# Aqtively Media Studio voice worker

This small program runs on the machine with the voice model. It takes voice clone
and speech jobs from the CRM and sends the audio back. The CRM only queues jobs and
stores the results; it does not run the AI model.

The first engine is **Chatterbox** (Resemble AI, MIT license, open source):
https://github.com/resemble-ai/chatterbox . You can swap the engine later in
`voice_worker.py` (`load_engine` and `generate_speech`).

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
pip install chatterbox-tts torch torchaudio

export CRM_URL=https://crm.aqtively.com
export CRM_WORKER_TOKEN=<same value as MEDIA_WORKER_TOKEN>
export VOICE_ENGINE=chatterbox              # or chatterbox-multilingual
export VOICE_LANGUAGE=en                    # use es for Spanish in multilingual mode
export WORKER_DEVICE=cuda                   # falls back to cpu when no GPU is found

python voice_worker.py
```

You should see `voice worker voice-worker-1 -> https://crm.aqtively.com`.

## How a job flows

1. In the CRM, open **Media Studio**. Upload a voice sample with the consent box
   ticked. The CRM queues a `voice_clone` job.
2. The worker claims the job, saves the sample, loads the model, and marks the voice
   **Ready**.
3. Type a message in **Make speech**. The CRM queues a `speech` job.
4. The worker makes a WAV file, sends it back, and the CRM shows an audio player in
   the job list.

If the worker stops in the middle of a job, the CRM puts the job back in the queue
after 20 minutes (and marks it failed after 3 tries). Errors in a job appear in the
job row in Media Studio.

## Avatar video (lip sync)

Avatar video jobs need one more open-source engine on the worker machine. The worker
makes the speech audio with Chatterbox, then runs your lip sync command with the
avatar photo and the audio. The result is an MP4.

Open-source lip sync options (checked 2026-12-30):

| Engine | Stars | License | Active | Input | Notes |
|---|---|---|---|---|---|
| **MuseTalk** (TMElyralab/MuseTalk) | 7.4k | MIT | yes (Dec 2026) | short talking-head video + audio | Best pick for lip sync quality and speed. Real time. Needs a face video, not one photo. |
| **EchoMimic** (antgroup/echomimic) | 4.4k | Apache-2.0 | yes (Nov 2026) | one portrait photo + audio | Best pick for avatar video from a single photo. Friendly license. |
| **SadTalker** (OpenTalker/SadTalker) | 14.3k | custom (check it) | yes (Dec 2026) | one portrait photo + audio | Most popular and easy to run. Check the license before commercial use. |
| **LatentSync** (bytedance/LatentSync) | 6.5k | Apache-2.0 | older (Jun 2025) | video + audio | High quality, less active. |
| Wav2Lip (Rudrabha/Wav2Lip) | 13.3k | research only (check it) | older (2025) | video + audio | Old, low resolution. Not the first pick. |

Start with **MuseTalk** if you have a short talking-head video clip, or **EchoMimic**
if you only have a photo. Both have commercial-friendly licenses.

Set `LIPSYNC_COMMAND` to any shell command that reads the photo and the audio and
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
