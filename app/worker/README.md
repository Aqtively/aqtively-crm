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

## Notes

- The CRM stores samples and output audio in its database. Each file must be 8 MB or
  smaller. Use a 30 to 60 second sample.
- Get written consent before you clone a voice. Do not use a cloned voice to mislead
  anyone. Insurance marketing must not pretend an AI voice is a real person or a
  testimonial.
- This worker script has not been run on a GPU in the build environment. The CRM side
  is tested with a fake worker. Test one clone and one sentence on your machine
  before real use.
