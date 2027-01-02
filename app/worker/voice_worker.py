#!/usr/bin/env python3
"""Aqtively CRM - self-hosted voice worker.

Polls the CRM for Media Studio jobs and runs them on a machine with the voice
model installed (your PC with a GPU, or a rented GPU server).

Engines (open source, highest quality first):
  qwen3-tts               Qwen3-TTS (Apache-2.0, cloning; runs through QWEN_TTS_COMMAND)
  chatterbox-multilingual Chatterbox multilingual (MIT, clones; set VOICE_LANGUAGE=es for Spanish)
  chatterbox              Resemble AI Chatterbox TTS (MIT, clones from the voice sample)
  kokoro                  Kokoro-82M (Apache-2.0, CPU friendly, preset voices, no cloning)
  piper                   Piper (MIT, very fast on CPU, preset voices, no cloning)

The CRM sends the engine chosen in Media Studio with each job. When a job has no
engine, VOICE_ENGINE is used.

Environment:
  CRM_URL              CRM base URL, e.g. https://crm.aqtively.com
  CRM_WORKER_TOKEN     same value as MEDIA_WORKER_TOKEN in the CRM environment
  WORKER_ID            name shown in job rows (default voice-worker-1)
  WORKER_DATA_DIR      where voice samples and output are kept
  VOICE_ENGINE         qwen3-tts | chatterbox-multilingual | chatterbox | kokoro | piper (default chatterbox)
  VOICE_LANGUAGE       language id for multilingual mode (default en)
  KOKORO_VOICE         preset voice for kokoro mode (default af_heart)
  KOKORO_LANG_CODE     kokoro language code: a = English US, b = English UK, e = Spanish (default a)
  QWEN_TTS_COMMAND     shell command for Qwen3-TTS. Uses {text_file} (UTF-8 text) and {out} (WAV file).
  PIPER_BIN            piper binary (default piper)
  PIPER_MODEL          path to the Piper voice model (.onnx)
  WORKER_DEVICE        cuda | cpu (default cuda, falls back to cpu when no GPU)
  WORKER_POLL_SECONDS  wait time between polls when the queue is empty (default 5)

Avatar video (lip sync) engines (highest quality first):
  echomimic-v3         ECHOMIMIC_COMMAND
  infinitetalk         INFINITETALK_COMMAND
  musetalk             MUSETALK_COMMAND (works best with a short video clip)
  sadtalker            SADTALKER_COMMAND or SADTALKER_DIR
Each command is a shell command with {image}, {audio} and {out} placeholders.
  Example: python SadTalker/scripts/inference.py --driven_audio {audio} --source_image {image} --result_dir {out} --still
  SADTALKER_DIR        shortcut: builds the SadTalker command for you.
  LIPSYNC_COMMAND      fallback command when the chosen avatar engine has no command set.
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
QWEN_TTS_COMMAND = os.environ.get("QWEN_TTS_COMMAND", "").strip()
PIPER_BIN = os.environ.get("PIPER_BIN", "piper").strip() or "piper"
PIPER_MODEL = os.environ.get("PIPER_MODEL", "").strip()
LIPSYNC_ENGINE_COMMANDS = {
    "echomimic-v3": os.environ.get("ECHOMIMIC_COMMAND", "").strip(),
    "infinitetalk": os.environ.get("INFINITETALK_COMMAND", "").strip(),
    "musetalk": os.environ.get("MUSETALK_COMMAND", "").strip(),
    "sadtalker": os.environ.get("SADTALKER_COMMAND", "").strip(),
}
VOICE_ENGINE_KEYS = {"qwen3-tts", "chatterbox-multilingual", "chatterbox", "kokoro", "piper"}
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

_engine: dict = {}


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


def job_input(job: dict) -> dict:
    raw = job.get("input")
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}
    return {}


def voice_engine_for(job: dict) -> str:
    chosen = str(job_input(job).get("engine") or "").strip()
    return chosen if chosen in VOICE_ENGINE_KEYS else ENGINE


def avatar_engine_for(job: dict) -> str:
    return str(job_input(job).get("engine") or "").strip()


def kokoro_lang_code(voice: str) -> str:
    """Kokoro voice ids start with the language: a = US English, b = UK English, e = Spanish."""
    first = (voice or "").strip()[:1].lower()
    return first if first in ("a", "b", "e", "f", "h", "i", "j", "p", "z") else KOKORO_LANG_CODE


def load_kokoro(lang_code: str):
    key = f"kokoro:{lang_code}"
    if key in _engine:
        return _engine[key]
    from kokoro import KPipeline  # type: ignore

    log("loading Kokoro-82M (lang code", lang_code, ")")
    model = KPipeline(lang_code=lang_code)
    _engine[key] = model
    return model


def load_engine(engine: str, preset_voice: str = ""):
    """Load a TTS model once per engine and keep it in memory."""
    if engine in ("piper", "qwen3-tts"):
        # These engines run through a command, so there is no model to load here.
        return engine
    if engine == "kokoro":
        return load_kokoro(kokoro_lang_code(preset_voice or KOKORO_VOICE))
    if engine in _engine:
        return _engine[engine]
    import torch  # imported here so --help style checks do not need the packages

    device = DEVICE
    if device == "cuda" and not torch.cuda.is_available():
        log("CUDA is not available. Using CPU (slow).")
        device = "cpu"
    if engine == "chatterbox-multilingual":
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS as Engine  # type: ignore

        log("loading Chatterbox multilingual on", device)
        model = Engine.from_pretrained(device=device)
    else:
        from chatterbox.tts import ChatterboxTTS as Engine  # type: ignore

        log("loading Chatterbox TTS on", device)
        model = Engine.from_pretrained(device=device)
    _engine[engine] = model
    return model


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


def generate_speech(text: str, reference: Path | None, engine: str, preset_voice: str = "") -> Path:
    out_dir = DATA_DIR / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{uuid.uuid4().hex}.wav"

    if engine == "kokoro":
        # Kokoro uses preset voices. The sample is not used as a voice clone.
        import numpy as np  # type: ignore
        import soundfile as sf  # type: ignore

        voice = preset_voice or KOKORO_VOICE
        pipeline = load_kokoro(kokoro_lang_code(voice))
        chunks = []
        for _gs, _ps, audio in pipeline(text, voice=voice):
            chunks.append(audio.reshape(-1).cpu().numpy() if hasattr(audio, "cpu") else np.asarray(audio).reshape(-1))
        if not chunks:
            raise RuntimeError("Kokoro returned no audio")
        sf.write(str(out), np.concatenate(chunks), 24000)
        return out

    if engine == "piper":
        # Piper uses preset voices. It reads text on stdin and writes a WAV file.
        if not PIPER_MODEL:
            raise RuntimeError("Piper is not set up on this worker. Set PIPER_MODEL to the .onnx voice model file.")
        cmd = [PIPER_BIN, "--model", PIPER_MODEL, "--output_file", str(out)]
        proc = subprocess.run(cmd, input=text, capture_output=True, text=True, timeout=900)
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise RuntimeError("Piper failed: " + " | ".join(tail)[-300:])
        if not out.exists() or out.stat().st_size == 0:
            raise RuntimeError("Piper finished but wrote no audio file")
        return out

    if engine == "qwen3-tts":
        if not QWEN_TTS_COMMAND:
            raise RuntimeError(
                "Qwen3-TTS is not set up on this worker. Install Qwen3-TTS and set QWEN_TTS_COMMAND "
                "with {text_file} and {out}."
            )
        text_file = out_dir / f"{out.stem}.txt"
        text_file.write_text(text, encoding="utf-8")
        cmd = QWEN_TTS_COMMAND.replace("{text_file}", shlex.quote(str(text_file))).replace("{out}", shlex.quote(str(out)))
        proc = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=1800)
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise RuntimeError("Qwen3-TTS failed: " + " | ".join(tail)[-300:])
        if not out.exists() or out.stat().st_size == 0:
            raise RuntimeError("Qwen3-TTS finished but wrote no audio file in {out}")
        return out

    import torchaudio as ta  # type: ignore

    if reference is None or not reference.exists():
        raise RuntimeError("voice sample is missing on the worker machine")
    model = load_engine(engine)
    kwargs: dict = {"audio_prompt_path": str(reference)}
    if engine == "chatterbox-multilingual":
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


def lipsync_command(image: Path, audio: Path, out_dir: Path, engine: str = "") -> str:
    template = LIPSYNC_ENGINE_COMMANDS.get(engine, "")
    if not template and engine == "sadtalker" and SADTALKER_DIR:
        template = (
            'python "$SADTALKER_DIR/scripts/inference.py" --driven_audio {audio} '
            "--source_image {image} --result_dir {out} --still --preprocess full"
        )
    if not template:
        template = LIPSYNC_COMMAND
    if not template and SADTALKER_DIR:
        template = (
            'python "$SADTALKER_DIR/scripts/inference.py" --driven_audio {audio} '
            "--source_image {image} --result_dir {out} --still --preprocess full"
        )
    if not template:
        env_name = {
            "echomimic-v3": "ECHOMIMIC_COMMAND",
            "infinitetalk": "INFINITETALK_COMMAND",
            "musetalk": "MUSETALK_COMMAND",
            "sadtalker": "SADTALKER_DIR or SADTALKER_COMMAND",
        }.get(engine, "LIPSYNC_COMMAND")
        raise RuntimeError(
            f"This avatar engine is not set up on the worker. Install it and set {env_name} "
            "with {image}, {audio} and {out} (see app/worker/README.md)."
        )
    cmd = (
        template.replace("{image}", shlex.quote(str(image)))
        .replace("{audio}", shlex.quote(str(audio)))
        .replace("{out}", shlex.quote(str(out_dir)))
    )
    if SADTALKER_DIR:
        cmd = cmd.replace("$SADTALKER_DIR", shlex.quote(SADTALKER_DIR))
    return cmd


def run_lipsync(image: Path, audio: Path, out_dir: Path, engine: str = "") -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = lipsync_command(image, audio, out_dir, engine)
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
    engine = voice_engine_for(job)
    log("job", job_id[:8], kind, "engine:", engine)

    if kind == "voice_clone":
        reference = save_sample(voice)
        # Load the model now so a broken setup fails at clone time, not later.
        load_engine(engine)
        if engine == "kokoro":
            log("kokoro uses the preset voice", KOKORO_VOICE, "; the sample is kept for reference only")
        if engine == "piper":
            log("piper uses the preset voice model", PIPER_MODEL, "; the sample is kept for reference only")
        if engine == "qwen3-tts" and not QWEN_TTS_COMMAND:
            raise RuntimeError("Qwen3-TTS is not set up on this worker. Set QWEN_TTS_COMMAND (see app/worker/README.md).")
        complete_job(job_id, {"model_voice_id": str(voice.get("id") or job_id)})
        log("voice ready:", reference)
        return

    if kind == "speech":
        text = (job.get("text") or "").strip()
        if not text:
            raise RuntimeError("speech job has no text")
        # Preset engines (Kokoro, Piper) need no voice sample. A quick speech job for the
        # AI Coach live call sends the preset voice name in the job input.
        reference = save_sample(voice) if voice.get("sample_audio") else None
        preset_voice = str(job_input(job).get("voice") or "").strip()
        if engine not in ("kokoro", "piper") and reference is None:
            raise RuntimeError("speech job has no voice sample")
        out = generate_speech(text, reference, engine, preset_voice)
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
        audio = generate_speech(text, reference, engine)
        image = save_avatar_image(job)
        out_dir = DATA_DIR / "avatar" / safe_name(job_id)
        video = run_lipsync(image, audio, out_dir, avatar_engine_for(job))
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
