#!/usr/bin/env python3
"""Aqtively CRM - self-hosted voice worker.

Polls the CRM for Media Studio jobs and runs them on a machine with the voice
model installed (your PC with a GPU, or a rented GPU server).

Engines (open source):
  kokoro                Kokoro-82M (Apache-2.0, CPU friendly, preset voices, no cloning)
  chatterbox            Resemble AI Chatterbox TTS (MIT, clones from the voice sample)
  chatterbox-multilingual  Chatterbox multilingual (set VOICE_LANGUAGE=es for Spanish)

Environment:
  CRM_URL              CRM base URL, e.g. https://crm.aqtively.com
  CRM_WORKER_TOKEN     same value as MEDIA_WORKER_TOKEN in the CRM environment
  WORKER_ID            name shown in job rows (default voice-worker-1)
  WORKER_DATA_DIR      where voice samples and output are kept
  VOICE_ENGINE         kokoro | chatterbox | chatterbox-multilingual (default chatterbox)
  VOICE_LANGUAGE       language id for multilingual mode (default en)
  KOKORO_VOICE         preset voice for kokoro mode (default af_heart)
  KOKORO_LANG_CODE     kokoro language code: a = English US, b = English UK, e = Spanish (default a)
  WORKER_DEVICE        cuda | cpu (default cuda, falls back to cpu when no GPU)
  WORKER_POLL_SECONDS  wait time between polls when the queue is empty (default 5)

Avatar video (lip sync) jobs also need a lip sync engine on the same machine:
  LIPSYNC_COMMAND      shell command that turns {image} + {audio} into an MP4 in {out}.
                       Example:
                       python SadTalker/scripts/inference.py --driven_audio {audio} --source_image {image} --result_dir {out} --still
  SADTALKER_DIR        shortcut: when LIPSYNC_COMMAND is empty and SADTALKER_DIR is set, the SadTalker
                       command is built for you.
  LIPSYNC_TIMEOUT      max seconds for the lip sync step (default 1800)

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
import shlex
import subprocess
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
KOKORO_VOICE = os.environ.get("KOKORO_VOICE", "af_heart").strip()
KOKORO_LANG_CODE = os.environ.get("KOKORO_LANG_CODE", "a").strip()
DEVICE = os.environ.get("WORKER_DEVICE", "cuda").strip()
POLL_SECONDS = float(os.environ.get("WORKER_POLL_SECONDS", "5"))
LIPSYNC_COMMAND = os.environ.get("LIPSYNC_COMMAND", "").strip()
SADTALKER_DIR = os.environ.get("SADTALKER_DIR", "").strip()
LIPSYNC_TIMEOUT = int(os.environ.get("LIPSYNC_TIMEOUT", "1800"))

IMAGE_EXT = {"image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp"}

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
    request("POST", f"/api/media/worker/jobs/{job_id}/complete", payload, timeout=300)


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

    if ENGINE == "kokoro":
        from kokoro import KPipeline  # type: ignore

        log("loading Kokoro-82M (lang code", KOKORO_LANG_CODE, ")")
        _engine = KPipeline(lang_code=KOKORO_LANG_CODE)
        return _engine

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


def safe_name(value: object) -> str:
    return "".join(ch for ch in str(value or "") if ch.isalnum() or ch in "-_") or "item"


def save_sample(voice: dict) -> Path:
    voice_id = safe_name(voice.get("id") or "voice")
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
    out_dir = DATA_DIR / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{uuid.uuid4().hex}.wav"

    if ENGINE == "kokoro":
        # Kokoro uses preset voices. The sample is not used as a voice clone.
        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore

        pipeline = load_engine()
        chunks = []
        for _gs, _ps, audio in pipeline(text, voice=KOKORO_VOICE):
            chunks.append(audio.reshape(-1).cpu().numpy() if hasattr(audio, "cpu") else np.asarray(audio).reshape(-1))
        if not chunks:
            raise RuntimeError("Kokoro returned no audio")
        sf.write(str(out), np.concatenate(chunks), 24000)
        return out

    import torchaudio as ta  # type: ignore

    if not reference.exists():
        raise RuntimeError("voice sample is missing on the worker machine")
    model = load_engine()
    kwargs: dict = {"audio_prompt_path": str(reference)}
    if ENGINE == "chatterbox-multilingual":
        kwargs["language_id"] = LANGUAGE
    wav = model.generate(text, **kwargs)
    ta.save(str(out), wav, model.sr)
    return out


def save_avatar_image(job: dict) -> Path:
    raw = job.get("image") or ""
    bytes_ = base64.b64decode(raw)
    if len(bytes_) < 64:
        raise RuntimeError("avatar image is empty")
    ext = IMAGE_EXT.get(str(job.get("image_mime") or "image/jpeg").lower(), "jpg")
    target = DATA_DIR / "avatars" / f"{safe_name(job.get('id'))}.{ext}"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(bytes_)
    return target


def lipsync_command(image: Path, audio: Path, out_dir: Path) -> str:
    template = LIPSYNC_COMMAND
    if not template and SADTALKER_DIR:
        template = (
            'python "$SADTALKER_DIR/scripts/inference.py" --driven_audio {audio} '
            "--source_image {image} --result_dir {out} --still --preprocess full"
        )
    if not template:
        raise RuntimeError(
            "No lip sync engine is set. Install MuseTalk, EchoMimic or SadTalker on this machine and set "
            "LIPSYNC_COMMAND (see app/worker/README.md)."
        )
    cmd = (
        template.replace("{image}", shlex.quote(str(image)))
        .replace("{audio}", shlex.quote(str(audio)))
        .replace("{out}", shlex.quote(str(out_dir)))
    )
    if SADTALKER_DIR:
        cmd = cmd.replace("$SADTALKER_DIR", shlex.quote(SADTALKER_DIR))
    return cmd


def run_lipsync(image: Path, audio: Path, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = lipsync_command(image, audio, out_dir)
    log("lip sync:", cmd)
    proc = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=LIPSYNC_TIMEOUT)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-4:]
        raise RuntimeError("lip sync engine failed: " + " | ".join(tail)[-400:])
    videos = sorted(out_dir.rglob("*.mp4"), key=lambda p: p.stat().st_mtime)
    if not videos:
        raise RuntimeError("lip sync engine finished but wrote no .mp4 file in the output folder")
    return videos[-1]


def handle(job: dict) -> None:
    job_id = job["id"]
    kind = job["kind"]
    voice = job.get("voice") or {}
    log("job", job_id[:8], kind)

    if kind == "voice_clone":
        reference = save_sample(voice)
        # Load the model now so a broken setup fails at clone time, not later.
        load_engine()
        if ENGINE == "kokoro":
            log("kokoro uses the preset voice", KOKORO_VOICE, "; the sample is kept for reference only")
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

    if kind == "avatar_video":
        text = (job.get("text") or "").strip()
        if not text:
            raise RuntimeError("avatar video job has no text")
        if not job.get("image"):
            raise RuntimeError("avatar video job has no image")
        reference = save_sample(voice)
        audio = generate_speech(text, reference)
        image = save_avatar_image(job)
        out_dir = DATA_DIR / "avatar" / safe_name(job_id)
        video = run_lipsync(image, audio, out_dir)
        video_b64 = base64.b64encode(video.read_bytes()).decode("ascii")
        complete_job(job_id, {"output_mime": "video/mp4", "output_audio": video_b64})
        log("avatar video ready:", video.name)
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
