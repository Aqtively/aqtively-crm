#!/usr/bin/env python3
"""Aqtively CRM - self-hosted voice worker.

Polls the CRM for Media Studio jobs and runs them on a machine with the voice
model installed (your PC with a GPU, or a rented GPU server).

Engines (open source, MIT licensed):
  chatterbox            Resemble AI Chatterbox TTS (default, English + more)
  chatterbox-multilingual  Chatterbox multilingual (set VOICE_LANGUAGE=es for Spanish)

Environment:
  CRM_URL              CRM base URL, e.g. https://crm.aqtively.com
  CRM_WORKER_TOKEN     same value as MEDIA_WORKER_TOKEN in the CRM environment
  WORKER_ID            name shown in job rows (default voice-worker-1)
  WORKER_DATA_DIR      where voice samples and output are kept
  VOICE_ENGINE         chatterbox | chatterbox-multilingual (default chatterbox)
  VOICE_LANGUAGE       language id for multilingual mode (default en)
  WORKER_DEVICE        cuda | cpu (default cuda, falls back to cpu when no GPU)
  WORKER_POLL_SECONDS  wait time between polls when the queue is empty (default 5)

Install on the worker machine:
  python -m venv .venv && source .venv/bin/activate
  pip install chatterbox-tts torch torchaudio
  export CRM_URL=https://crm.aqtively.com
  export CRM_WORKER_TOKEN=...        # same value as MEDIA_WORKER_TOKEN
  python voice_worker.py
"""
from __future__ import annotations

import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

CRM_URL = os.environ.get("CRM_URL", "https://crm.aqtively.com").rstrip("/")
TOKEN = os.environ.get("CRM_WORKER_TOKEN", "").strip()
WORKER_ID = os.environ.get("WORKER_ID", "voice-worker-1")
DATA_DIR = Path(os.environ.get("WORKER_DATA_DIR", str(Path.home() / ".aqtively_worker")))
ENGINE = os.environ.get("VOICE_ENGINE", "chatterbox").strip()
LANGUAGE = os.environ.get("VOICE_LANGUAGE", "en").strip()
DEVICE = os.environ.get("WORKER_DEVICE", "cuda").strip()
POLL_SECONDS = float(os.environ.get("WORKER_POLL_SECONDS", "5"))

MIME_EXT = {
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/mp4": "m4a",
    "audio/m4a": "m4a",
    "audio/x-m4a": "m4a",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
    "audio/flac": "flac",
    "audio/aac": "aac",
}

_engine = None


def log(*args: object) -> None:
    print(time.strftime("%H:%M:%S"), *args, flush=True)


def request(method: str, path: str, payload: dict | None = None, timeout: float = 90) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        CRM_URL + path,
        data=data,
        method=method,
        headers={
            "content-type": "application/json",
            "x-worker-token": TOKEN,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            text = res.read().decode("utf-8")
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", "replace")
        raise RuntimeError(f"CRM {method} {path} failed: {err.code} {body[:300]}") from err


def claim_job() -> dict | None:
    return request("POST", "/api/media/worker/claim", {"worker_id": WORKER_ID}).get("job")


def complete_job(job_id: str, payload: dict) -> None:
    request("POST", f"/api/media/worker/jobs/{job_id}/complete", payload, timeout=180)


def fail_job(job_id: str, message: str) -> None:
    try:
        request("POST", f"/api/media/worker/jobs/{job_id}/fail", {"error": message[:480]})
    except Exception as exc:  # noqa: BLE001 - keep the worker alive
        log("could not report failure:", exc)


def load_engine():
    """Load the TTS model once and keep it in memory."""
    global _engine
    if _engine is not None:
        return _engine
    import torch  # imported here so --help style checks do not need the packages

    device = DEVICE
    if device == "cuda" and not torch.cuda.is_available():
        log("CUDA is not available. Using CPU (slow).")
        device = "cpu"
    if ENGINE == "chatterbox-multilingual":
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS as Engine  # type: ignore

        log("loading Chatterbox multilingual on", device)
        _engine = Engine.from_pretrained(device=device)
    else:
        from chatterbox.tts import ChatterboxTTS as Engine  # type: ignore

        log("loading Chatterbox TTS on", device)
        _engine = Engine.from_pretrained(device=device)
    return _engine


def save_sample(voice: dict) -> Path:
    voice_id = str(voice.get("id") or "voice")
    raw = voice.get("sample_audio") or ""
    bytes_ = base64.b64decode(raw)
    if len(bytes_) < 64:
        raise RuntimeError("voice sample is empty")
    ext = MIME_EXT.get(str(voice.get("sample_mime") or "audio/wav").lower(), "wav")
    target = DATA_DIR / "voices" / f"{voice_id}.{ext}"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(bytes_)
    return target


def generate_speech(text: str, reference: Path) -> Path:
    import torchaudio as ta  # type: ignore

    if not reference.exists():
        raise RuntimeError("voice sample is missing on the worker machine")
    model = load_engine()
    kwargs: dict = {"audio_prompt_path": str(reference)}
    if ENGINE == "chatterbox-multilingual":
        kwargs["language_id"] = LANGUAGE
    wav = model.generate(text, **kwargs)
    out_dir = DATA_DIR / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{uuid.uuid4().hex}.wav"
    ta.save(str(out), wav, model.sr)
    return out


def handle(job: dict) -> None:
    job_id = job["id"]
    kind = job["kind"]
    voice = job.get("voice") or {}
    log("job", job_id[:8], kind)

    if kind == "voice_clone":
        reference = save_sample(voice)
        # Load the model now so a broken setup fails at clone time, not later.
        load_engine()
        complete_job(job_id, {"model_voice_id": str(voice.get("id") or job_id)})
        log("voice ready:", reference)
        return

    if kind == "speech":
        text = (job.get("text") or "").strip()
        if not text:
            raise RuntimeError("speech job has no text")
        reference = save_sample(voice)
        out = generate_speech(text, reference)
        audio_b64 = base64.b64encode(out.read_bytes()).decode("ascii")
        complete_job(job_id, {"output_mime": "audio/wav", "output_audio": audio_b64})
        log("speech ready:", out.name)
        return

    raise RuntimeError(f"unsupported job kind: {kind}")


def main() -> int:
    if not TOKEN:
        print("CRM_WORKER_TOKEN is missing. Set it to the same value as MEDIA_WORKER_TOKEN in the CRM.", file=sys.stderr)
        return 2
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    log(f"voice worker {WORKER_ID} -> {CRM_URL} (engine: {ENGINE}, device: {DEVICE})")
    while True:
        try:
            job = claim_job()
        except Exception as exc:  # noqa: BLE001 - network can come and go
            log("claim failed:", exc)
            time.sleep(POLL_SECONDS)
            continue
        if not job:
            time.sleep(POLL_SECONDS)
            continue
        try:
            handle(job)
        except KeyboardInterrupt:
            raise
        except Exception as exc:  # noqa: BLE001 - report the error and keep going
            log("job failed:", exc)
            fail_job(job["id"], str(exc))


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print("stopped")
