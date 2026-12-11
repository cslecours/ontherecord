#!/usr/bin/env python3
"""
ontherecord-transcriber — 24/7 idle-aware OpenVINO GenAI Whisper worker.

Pulls pending chunks from the ontherecord Go API, runs Silero VAD (ONNX) +
OpenVINO WhisperPipeline (large-v3-turbo-int4-ov on Intel /dev/dri iGPU),
and submits timestamped transcript segments back to PostgreSQL.
"""

from __future__ import annotations

import logging
import os
import signal
import socket
import subprocess
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

import numpy as np
import openvino as ov
import openvino_genai as ov_genai
import requests
from huggingface_hub import snapshot_download

from vad import SAMPLE_RATE, SileroVAD

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s level=%(levelname)s msg=%(message)s",
)
log = logging.getLogger("transcriber")

WEEKDAY_MAP = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}


class WorkerConfig:
    def __init__(self) -> None:
        self.api_url = os.getenv("ONTHERECORD_API_URL", "http://ontherecord:8080").rstrip("/")
        self.token = os.getenv("WORKER_TOKEN", "").strip()
        self.worker_id = os.getenv("WORKER_ID", "").strip() or socket.gethostname()
        self.model_id = os.getenv("WHISPER_MODEL", "OpenVINO/whisper-large-v3-turbo-int4-ov").strip()
        self.device = os.getenv("WHISPER_DEVICE", "GPU").strip()
        self.models_dir = Path(os.getenv("MODELS_DIR", "/models"))
        self.poll_sec = float(os.getenv("POLL_INTERVAL_SEC", "20"))
        self.lease_minutes = int(os.getenv("LEASE_MINUTES", "30"))
        self.max_load_avg = float(os.getenv("MAX_LOAD_AVG", "2.5"))
        self.overlap_sec = float(os.getenv("OVERLAP_SEC", "10"))
        self.enable_vad = os.getenv("ENABLE_VAD", "true").lower() in ("1", "true", "yes")
        self.timezone = os.getenv("TZ", "America/Toronto")
        # Example: "sun 01:00-02:45,daily 03:00-03:15"
        self.blackout_windows = os.getenv("BLACKOUT_WINDOWS", "sun 01:00-02:45").strip()


def in_blackout_window(spec: str, tz_name: str, now: Optional[datetime] = None) -> bool:
    if not spec:
        return False
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo("UTC")
    dt = (now or datetime.now(tz)).astimezone(tz)
    cur_min = dt.hour * 60 + dt.minute

    for entry in spec.split(","):
        entry = entry.strip().lower()
        if not entry:
            continue
        parts = entry.split()
        if len(parts) != 2 or "-" not in parts[1]:
            continue
        day_token, range_str = parts
        if day_token != "daily" and WEEKDAY_MAP.get(day_token) != dt.weekday():
            continue
        start_s, end_s = range_str.split("-", 1)
        try:
            sh, sm = [int(x) for x in start_s.split(":")]
            eh, em = [int(x) for x in end_s.split(":")]
        except ValueError:
            continue
        start_min = sh * 60 + sm
        end_min = eh * 60 + em
        if start_min <= end_min:
            if start_min <= cur_min < end_min:
                return True
        else:
            if cur_min >= start_min or cur_min < end_min:
                return True
    return False


def host_load_too_high(max_load: float) -> Tuple[bool, float]:
    if max_load <= 0:
        return False, 0.0
    try:
        _, load5, _ = os.getloadavg()
        return load5 > max_load, load5
    except OSError:
        return False, 0.0


def decode_audio_to_f32(path: Path, tail_sec: float = 0.0) -> np.ndarray:
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error"]
    if tail_sec > 0:
        cmd += ["-sseof", f"-{tail_sec:.2f}"]
    cmd += [
        "-i",
        str(path),
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=True)
    return np.frombuffer(proc.stdout, dtype=np.float32)


def build_glossary_prompt(terms: List[str], max_chars: int = 750) -> str:
    if not terms:
        return ""
    chosen: List[str] = []
    total = 0
    for term in terms:
        t = term.strip()
        if not t:
            continue
        if total + len(t) + 2 > max_chars:
            break
        chosen.append(t)
        total += len(t) + 2
    return ", ".join(chosen)


class TranscriberWorker:
    def __init__(self, cfg: WorkerConfig) -> None:
        self.cfg = cfg
        self.stop_event = threading.Event()
        self.session = requests.Session()
        if cfg.token:
            self.session.headers["Authorization"] = f"Bearer {cfg.token}"

        self.pipe: Optional[ov_genai.WhisperPipeline] = None
        self.vad: Optional[SileroVAD] = None

    def init_models(self) -> None:
        try:
            os.nice(19)
        except OSError:
            pass

        core = ov.Core()
        log.info("OpenVINO %s devices=%s", ov.__version__, core.available_devices)

        model_slug = self.cfg.model_id.replace("/", "__")
        model_dir = self.cfg.models_dir / "hf" / model_slug
        ov_cache_dir = self.cfg.models_dir / "ov-cache"
        model_dir.mkdir(parents=True, exist_ok=True)
        ov_cache_dir.mkdir(parents=True, exist_ok=True)

        log.info("Ensuring Whisper model %s in %s", self.cfg.model_id, model_dir)
        snapshot_download(repo_id=self.cfg.model_id, local_dir=str(model_dir))

        t0 = time.monotonic()
        self.pipe = ov_genai.WhisperPipeline(
            str(model_dir), self.cfg.device, CACHE_DIR=str(ov_cache_dir)
        )
        log.info(
            "WhisperPipeline ready on %s in %.1fs",
            self.cfg.device,
            time.monotonic() - t0,
        )

        if self.cfg.enable_vad:
            try:
                self.vad = SileroVAD(self.cfg.models_dir / "silero_vad.onnx")
                log.info("Silero VAD ONNX ready")
            except Exception as exc:
                log.warning("Silero VAD init failed (%s); falling back to fixed windows", exc)
                self.vad = None

    def claim_job(self) -> Optional[Dict[str, Any]]:
        resp = self.session.post(
            f"{self.cfg.api_url}/api/worker/claim",
            json={
                "worker_id": self.cfg.worker_id,
                "lease_minutes": self.cfg.lease_minutes,
            },
            timeout=20,
        )
        if resp.status_code == 204:
            return None
        resp.raise_for_status()
        return resp.json()

    def download_chunk(self, chunk_id: str, dst: Path) -> None:
        with self.session.get(
            f"{self.cfg.api_url}/audio/{chunk_id}", stream=True, timeout=60
        ) as resp:
            resp.raise_for_status()
            with dst.open("wb") as f:
                for blk in resp.iter_content(chunk_size=65536):
                    if blk:
                        f.write(blk)

    def start_heartbeat(self, chunk_id: str, state: Dict[str, Any]) -> threading.Event:
        done = threading.Event()

        def beat() -> None:
            while not done.wait(timeout=15):
                try:
                    self.session.post(
                        f"{self.cfg.api_url}/api/worker/chunks/{chunk_id}/heartbeat",
                        json={
                            "worker_id": self.cfg.worker_id,
                            "extend_minutes": self.cfg.lease_minutes,
                            "progress_pct": round(float(state.get("pct", 0.0)), 1),
                            "stage": str(state.get("stage", "")),
                        },
                        timeout=15,
                    )
                except Exception as exc:
                    log.warning("Heartbeat failed for %s: %s", chunk_id, exc)

        threading.Thread(target=beat, daemon=True).start()
        return done

    def transcribe_window(
        self, samples: np.ndarray, language: str, prompt: str
    ) -> List[Tuple[float, float, str]]:
        assert self.pipe is not None
        gen_cfg = self.pipe.get_generation_config()
        gen_cfg.task = "transcribe"
        gen_cfg.language = language or "<|fr|>"
        gen_cfg.return_timestamps = True
        if prompt:
            try:
                gen_cfg.initial_prompt = prompt
            except Exception:
                pass

        try:
            res = self.pipe.generate(samples, gen_cfg)
        except TypeError:
            res = self.pipe.generate(samples.tolist(), gen_cfg)

        out: List[Tuple[float, float, str]] = []
        chunks = getattr(res, "chunks", None) or []
        if chunks:
            for seg in chunks:
                txt = (seg.text or "").strip()
                if txt:
                    out.append((float(seg.start_ts), float(seg.end_ts), txt))
        else:
            txt = str(res).strip()
            if txt:
                out.append((0.0, len(samples) / SAMPLE_RATE, txt))
        return out

    def process_job(self, job: Dict[str, Any]) -> None:
        chunk = job["chunk"]
        chunk_id = chunk["id"]
        station_id = chunk["station_id"]
        prev_chunk = job.get("prev_chunk")
        language = job.get("language") or "<|fr|>"
        prompt = build_glossary_prompt(job.get("glossary") or [])

        log.info(
            "Processing chunk=%s station=%s dur=%.1fs prev_overlap=%s",
            chunk_id,
            station_id,
            chunk.get("duration_sec", 0.0),
            bool(prev_chunk),
        )

        progress: Dict[str, Any] = {"pct": 2.0, "stage": "downloading"}
        hb_done = self.start_heartbeat(chunk_id, progress)
        t0 = time.monotonic()

        try:
            with tempfile.TemporaryDirectory(prefix="otr-tx-") as tmp:
                tmp_dir = Path(tmp)
                cur_file = tmp_dir / "current.ogg"
                self.download_chunk(chunk_id, cur_file)
                progress["pct"] = 5.0
                progress["stage"] = "decoding"
                cur_samples = decode_audio_to_f32(cur_file)

                overlap_sec = 0.0
                if prev_chunk and self.cfg.overlap_sec > 0:
                    try:
                        prev_file = tmp_dir / "prev.ogg"
                        self.download_chunk(prev_chunk["id"], prev_file)
                        prev_tail = decode_audio_to_f32(prev_file, tail_sec=self.cfg.overlap_sec)
                        if len(prev_tail) > 0:
                            overlap_sec = len(prev_tail) / SAMPLE_RATE
                            combined = np.concatenate([prev_tail, cur_samples])
                        else:
                            combined = cur_samples
                    except Exception as exc:
                        log.warning("Could not fetch prev_chunk overlap (%s); continuing without overlap", exc)
                        combined = cur_samples
                else:
                    combined = cur_samples

                audio_sec = len(cur_samples) / SAMPLE_RATE
                progress["pct"] = 8.0
                progress["stage"] = "vad"
                if len(combined) < SAMPLE_RATE // 2:
                    windows: List[Tuple[float, float]] = []
                elif self.vad is not None:
                    windows = self.vad.detect_speech_windows(combined)
                else:
                    # Fallback: 28s fixed windows.
                    total_s = len(combined) / SAMPLE_RATE
                    windows = [
                        (s, min(total_s, s + 28.0))
                        for s in np.arange(0.0, total_s, 28.0)
                    ]

                speech_sec = sum(e - s for s, e in windows)
                total_windows = len(windows)
                segments: List[Dict[str, Any]] = []
                for idx, (win_start, win_end) in enumerate(windows, start=1):
                    if self.stop_event.is_set():
                        raise RuntimeError("worker stopping mid-chunk")
                    progress["stage"] = f"transcribing {idx}/{total_windows}"
                    progress["pct"] = 10.0 + (88.0 * (idx - 1) / max(total_windows, 1))
                    slice_f32 = combined[int(win_start * SAMPLE_RATE) : int(win_end * SAMPLE_RATE)]
                    if len(slice_f32) < SAMPLE_RATE // 4:
                        continue
                    for rel_s, rel_e, txt in self.transcribe_window(slice_f32, language, prompt):
                        abs_s = win_start + rel_s - overlap_sec
                        abs_e = win_start + rel_e - overlap_sec
                        midpoint = (abs_s + abs_e) / 2.0
                        if midpoint < 0.0:
                            continue  # belongs to previous chunk
                        segments.append(
                            {
                                "start_sec": round(max(0.0, abs_s), 2),
                                "end_sec": round(min(audio_sec, max(abs_s, abs_e)), 2),
                                "text": txt,
                            }
                        )

            progress["pct"] = 99.0
            progress["stage"] = "saving"
            elapsed = time.monotonic() - t0
            resp = self.session.post(
                f"{self.cfg.api_url}/api/worker/chunks/{chunk_id}/transcript",
                json={
                    "worker_id": self.cfg.worker_id,
                    "wall_sec": round(elapsed, 2),
                    "segments": segments,
                },
                timeout=30,
            )
            resp.raise_for_status()
            log.info(
                "Completed chunk=%s station=%s audio=%.1fs speech=%.1fs wall=%.1fs (%.2fx RT) segments=%d",
                chunk_id,
                station_id,
                audio_sec,
                speech_sec,
                elapsed,
                audio_sec / max(elapsed, 0.01),
                len(segments),
            )
        except Exception as exc:
            log.error("Failed chunk=%s: %s", chunk_id, exc)
            try:
                self.session.post(
                    f"{self.cfg.api_url}/api/worker/chunks/{chunk_id}/fail",
                    json={
                        "worker_id": self.cfg.worker_id,
                        "error": str(exc)[:500],
                        "retryable": True,
                    },
                    timeout=15,
                )
            except Exception as report_exc:
                log.warning("Could not report failure for %s: %s", chunk_id, report_exc)
        finally:
            hb_done.set()

    def run(self) -> None:
        self.init_models()
        log.info(
            "Worker %s polling %s (model=%s device=%s max_load=%.2f blackout=%r)",
            self.cfg.worker_id,
            self.cfg.api_url,
            self.cfg.model_id,
            self.cfg.device,
            self.cfg.max_load_avg,
            self.cfg.blackout_windows,
        )

        while not self.stop_event.is_set():
            if in_blackout_window(self.cfg.blackout_windows, self.cfg.timezone):
                log.info("Inside blackout window (%s); sleeping %ss", self.cfg.blackout_windows, self.cfg.poll_sec)
                self.stop_event.wait(self.cfg.poll_sec * 3)
                continue

            busy, load5 = host_load_too_high(self.cfg.max_load_avg)
            if busy:
                log.info("Host load %.2f > max %.2f; yielding for %ss", load5, self.cfg.max_load_avg, self.cfg.poll_sec)
                self.stop_event.wait(self.cfg.poll_sec)
                continue

            try:
                job = self.claim_job()
            except Exception as exc:
                log.warning("Failed to poll worker claim endpoint: %s", exc)
                self.stop_event.wait(self.cfg.poll_sec)
                continue

            if job is None:
                self.stop_event.wait(self.cfg.poll_sec)
                continue

            self.process_job(job)


def main() -> int:
    cfg = WorkerConfig()
    worker = TranscriberWorker(cfg)

    def handle_sig(signum: int, _frame: Any) -> None:
        log.info("Received signal %d; shutting down cleanly", signum)
        worker.stop_event.set()

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    worker.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
