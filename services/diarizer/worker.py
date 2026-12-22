#!/usr/bin/env python3
"""
ontherecord-diarizer — standalone 24/7 idle-aware speaker diarization & voiceprint worker.

Polls POST /api/worker/speakers/claim for transcribed chunks, decodes the Opus/OGG audio
in memory via ffmpeg (zero disk writes), runs pure-ONNX sherpa-onnx diarization + WeSpeaker
voiceprint extraction, aligns local speakers to existing transcript segments, and posts
results back to PostgreSQL via POST /api/worker/chunks/{id}/speakers.
"""

from __future__ import annotations

import logging
import os
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from zoneinfo import ZoneInfo

import numpy as np
import requests

from diarize import SAMPLE_RATE, SpeakerDiarizer

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s level=%(levelname)s msg=%(message)s",
)
log = logging.getLogger("diarizer")


class DiarizerConfig:
    def __init__(self) -> None:
        is_mac = sys.platform == "darwin"
        self.api_url = os.getenv("ONTHERECORD_API_URL", "http://ontherecord:8080").rstrip("/")
        self.token = os.getenv("WORKER_TOKEN", "").strip()
        self.worker_id = os.getenv("WORKER_ID", "").strip() or f"{socket.gethostname()}-diarizer"
        default_models_dir = "~/.cache/ontherecord-models" if is_mac else "/models"
        self.models_dir = Path(os.path.expanduser(os.getenv("MODELS_DIR", default_models_dir)))
        audio_dir_raw = os.getenv("AUDIO_DIR", "").strip()
        self.audio_dir: Optional[Path] = (
            Path(os.path.expanduser(audio_dir_raw)) if audio_dir_raw else None
        )
        self.poll_sec = max(2.0, float(os.getenv("POLL_INTERVAL_SEC", "5" if is_mac else "10")))
        self.ping_interval_sec = max(10.0, float(os.getenv("PING_INTERVAL_SEC", "60")))
        self.lease_minutes = max(5, int(os.getenv("LEASE_MINUTES", "20")))
        self.submit_timeout_sec = max(30.0, float(os.getenv("SUBMIT_TIMEOUT_SEC", "120")))
        self.submit_retries = max(1, int(os.getenv("SUBMIT_RETRIES", "3")))
        self.threads = max(1, int(os.getenv("DIARIZE_THREADS", "4" if is_mac else "2")))
        self.cluster_threshold = float(os.getenv("DIARIZE_CLUSTER_THRESHOLD", "0.62"))
        self.sequence_smoothing = os.getenv("DIARIZE_SEQUENCE_SMOOTHING", "true").lower() in (
            "1",
            "true",
            "yes",
        )
        self.stay_prob_max = float(os.getenv("DIARIZE_STAY_PROB_MAX", "0.82"))
        self.stay_gap_tau_sec = float(os.getenv("DIARIZE_STAY_GAP_TAU", "2.0"))
        self.emission_scale = float(os.getenv("DIARIZE_EMISSION_SCALE", "10.0"))
        self.max_load_avg = float(os.getenv("MAX_LOAD_AVG", "0" if is_mac else "2.5"))
        self.drain_only = os.getenv("DRAIN_ONLY", "false").lower() in ("1", "true", "yes")
        self.blackout_windows = os.getenv("BLACKOUT_WINDOWS", "").strip()
        self.timezone = os.getenv("TZ", "UTC").strip() or "UTC"


def in_blackout_window(spec: str, tz_name: str, now: Optional[datetime] = None) -> bool:
    if not spec:
        return False
    tz = ZoneInfo(tz_name)
    cur = (now or datetime.now(tz)).astimezone(tz)
    cur_min = cur.hour * 60 + cur.minute
    for part in spec.split(","):
        win = part.strip()
        if "-" not in win:
            continue
        start_s, end_s = [p.strip() for p in win.split("-", 1)]
        try:
            sh, sm = [int(x) for x in start_s.split(":", 1)]
            eh, em = [int(x) for x in end_s.split(":", 1)]
        except ValueError:
            continue
        s_min = sh * 60 + sm
        e_min = eh * 60 + em
        if s_min <= e_min:
            if s_min <= cur_min < e_min:
                return True
        else:
            if cur_min >= s_min or cur_min < e_min:
                return True
    return False


def host_load_too_high(max_load_avg: float) -> Tuple[bool, float]:
    if max_load_avg <= 0:
        return False, 0.0
    try:
        _, load5, _ = os.getloadavg()
        return load5 > max_load_avg, load5
    except (AttributeError, OSError):
        return False, 0.0


def decode_audio_to_f32(audio_path: Path, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Decode any audio file in memory to 16 kHz mono float32 PCM via ffmpeg."""
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(audio_path),
        "-ac",
        "1",
        "-ar",
        str(sample_rate),
        "-f",
        "f32le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"ffmpeg decode failed (rc={proc.returncode}): {err}")
    if not proc.stdout:
        return np.empty(0, dtype=np.float32)
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


class DiarizerWorker:
    def __init__(self, cfg: DiarizerConfig) -> None:
        self.cfg = cfg
        self.stop_event = threading.Event()
        self.session = requests.Session()
        if cfg.token:
            self.session.headers["Authorization"] = f"Bearer {cfg.token}"
        self.diarizer: Optional[SpeakerDiarizer] = None
        self._last_ping_mono = 0.0
        self._last_ping_key: Tuple[str, str, str] = ("", "", "")

    def ping_presence(
        self,
        state: str,
        detail: str = "",
        current_chunk_id: str = "",
        force: bool = False,
    ) -> None:
        now = time.monotonic()
        key = (state, detail, current_chunk_id)
        if not force and key == self._last_ping_key and (now - self._last_ping_mono) < self.cfg.ping_interval_sec:
            return
        host_load: Optional[float] = None
        try:
            _, load5, _ = os.getloadavg()
            host_load = round(load5, 2)
        except (AttributeError, OSError):
            pass
        payload: Dict[str, Any] = {
            "worker_id": self.cfg.worker_id,
            "backend": "diarizer",
            "model_id": self.diarizer.embedding_model if self.diarizer else "wespeaker_en_voxceleb_resnet34_LM",
            "device": f"CPU ({self.cfg.threads}T)",
            "state": state,
            "state_detail": detail,
            "current_chunk_id": current_chunk_id,
            "drain_only": self.cfg.drain_only,
        }
        if host_load is not None:
            payload["host_load"] = host_load
        try:
            resp = self.session.post(
                f"{self.cfg.api_url}/api/worker/ping",
                json=payload,
                timeout=10,
            )
            if resp.ok:
                self._last_ping_mono = now
                self._last_ping_key = key
        except Exception as exc:
            log.debug("Presence ping failed (state=%s): %s", state, exc)

    def init_models(self) -> None:
        try:
            os.nice(19)
        except (AttributeError, OSError):
            pass
        t0 = time.monotonic()
        self.diarizer = SpeakerDiarizer(
            models_dir=self.cfg.models_dir,
            num_threads=self.cfg.threads,
            cluster_threshold=self.cfg.cluster_threshold,
            sequence_smoothing=self.cfg.sequence_smoothing,
            stay_prob_max=self.cfg.stay_prob_max,
            stay_gap_tau_sec=self.cfg.stay_gap_tau_sec,
            emission_scale=self.cfg.emission_scale,
        )
        log.info(
            "Speaker diarizer ready in %.1fs (model=%s threads=%d threshold=%.2f seq_smooth=%s stay_max=%.2f tau=%.1fs beta=%.1f)",
            time.monotonic() - t0,
            self.diarizer.embedding_model,
            self.cfg.threads,
            self.cfg.cluster_threshold,
            self.cfg.sequence_smoothing,
            self.cfg.stay_prob_max,
            self.cfg.stay_gap_tau_sec,
            self.cfg.emission_scale,
        )

    def resolve_chunk_file(self, chunk: Dict[str, Any], dest: Path) -> Path:
        obj_key = str(chunk.get("object_key") or "").lstrip("/")
        if self.cfg.audio_dir is not None and obj_key:
            direct = self.cfg.audio_dir / obj_key
            if direct.is_file():
                return direct
        chunk_id = chunk["id"]
        with self.session.get(
            f"{self.cfg.api_url}/audio/{chunk_id}", stream=True, timeout=120
        ) as resp:
            resp.raise_for_status()
            with dest.open("wb") as fh:
                for block in resp.iter_content(chunk_size=1 << 16):
                    if block:
                        fh.write(block)
        return dest

    def claim_job(self) -> Optional[Dict[str, Any]]:
        resp = self.session.post(
            f"{self.cfg.api_url}/api/worker/speakers/claim",
            json={
                "worker_id": self.cfg.worker_id,
                "lease_minutes": self.cfg.lease_minutes,
            },
            timeout=30,
        )
        if resp.status_code == 204:
            return None
        resp.raise_for_status()
        return resp.json()

    def submit_speakers(self, chunk_id: str, payload: Dict[str, Any]) -> None:
        url = f"{self.cfg.api_url}/api/worker/chunks/{chunk_id}/speakers"
        retryable_statuses = {408, 429, 500, 502, 503, 504}
        attempts = self.cfg.submit_retries
        for attempt in range(1, attempts + 1):
            try:
                resp = self.session.post(
                    url,
                    json=payload,
                    timeout=self.cfg.submit_timeout_sec,
                )
                if resp.status_code in retryable_statuses and attempt < attempts:
                    delay = min(15.0, 2.0 * (2 ** (attempt - 1)))
                    log.warning(
                        "Submit speakers attempt %d/%d got HTTP %d for chunk=%s; retrying in %.0fs",
                        attempt,
                        attempts,
                        resp.status_code,
                        chunk_id,
                        delay,
                    )
                    if self.stop_event.wait(delay):
                        resp.raise_for_status()
                    continue
                resp.raise_for_status()
                return
            except (requests.Timeout, requests.ConnectionError) as exc:
                if attempt >= attempts or self.stop_event.is_set():
                    raise
                delay = min(15.0, 2.0 * (2 ** (attempt - 1)))
                log.warning(
                    "Submit speakers attempt %d/%d failed for chunk=%s (%s); retrying in %.0fs",
                    attempt,
                    attempts,
                    chunk_id,
                    exc,
                    delay,
                )
                if self.stop_event.wait(delay):
                    raise

    def process_job(self, job: Dict[str, Any]) -> None:
        assert self.diarizer is not None
        chunk = job["chunk"]
        chunk_id = chunk["id"]
        station_id = chunk["station_id"]
        segments = job.get("segments") or []

        log.info(
            "Diarizing chunk=%s station=%s dur=%.1fs segments=%d",
            chunk_id,
            station_id,
            chunk.get("duration_sec", 0.0),
            len(segments),
        )
        t0 = time.monotonic()
        hb_done = threading.Event()
        hb_interval = min(45.0, self.cfg.ping_interval_sec)

        def heartbeat_loop() -> None:
            while not hb_done.wait(hb_interval):
                if self.stop_event.is_set():
                    break
                elapsed_s = int(time.monotonic() - t0)
                self.ping_presence(
                    "working",
                    detail=f"diarizing ({elapsed_s}s)",
                    current_chunk_id=chunk_id,
                    force=True,
                )

        threading.Thread(target=heartbeat_loop, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory(prefix="otr-diar-") as tmp:
                audio_file = self.resolve_chunk_file(chunk, Path(tmp) / "chunk.ogg")
                samples = decode_audio_to_f32(audio_file)

            result = self.diarizer.diarize_segments(samples, segments, SAMPLE_RATE)
            assignments = result.assignments
            elapsed = time.monotonic() - t0

            payload = {
                "worker_id": self.cfg.worker_id,
                "wall_sec": round(elapsed, 2),
                "embedding_model": result.embedding_model,
                "speakers": [
                    {
                        "local_id": sp.local_id,
                        "speech_sec": sp.speech_sec,
                        "embedding": sp.embedding,
                    }
                    for sp in result.speakers
                ],
                "assignments": assignments,
            }
            self.submit_speakers(chunk_id, payload)
            log.info(
                "Completed diarization chunk=%s station=%s speakers=%d assigned=%d/%d wall=%.1fs (%.2fx RT)",
                chunk_id,
                station_id,
                len(result.speakers),
                len(assignments),
                len(segments),
                elapsed,
                float(chunk.get("duration_sec", 0.0)) / max(elapsed, 0.01),
            )
        except Exception as exc:
            log.error("Diarization failed chunk=%s: %s", chunk_id, exc)
            try:
                self.session.post(
                    f"{self.cfg.api_url}/api/worker/chunks/{chunk_id}/speakers/fail",
                    json={
                        "worker_id": self.cfg.worker_id,
                        "error": str(exc)[:500],
                        "retryable": True,
                    },
                    timeout=15,
                )
            except Exception as report_exc:
                log.warning("Could not report diarization failure for %s: %s", chunk_id, report_exc)
        finally:
            hb_done.set()

    def run(self) -> None:
        self.ping_presence("starting", detail="loading sherpa-onnx diarizer", force=True)
        self.init_models()
        self.ping_presence("idle", force=True)
        log.info(
            "Diarizer %s polling %s (poll=%.1fs max_load=%.2f blackout=%r)",
            self.cfg.worker_id,
            self.cfg.api_url,
            self.cfg.poll_sec,
            self.cfg.max_load_avg,
            self.cfg.blackout_windows,
        )
        try:
            while not self.stop_event.is_set():
                if in_blackout_window(self.cfg.blackout_windows, self.cfg.timezone):
                    self.ping_presence("blackout", detail=self.cfg.blackout_windows)
                    self.stop_event.wait(self.cfg.poll_sec * 3)
                    continue
                busy, load5 = host_load_too_high(self.cfg.max_load_avg)
                if busy:
                    self.ping_presence(
                        "load_throttled",
                        detail=f"load {load5:.2f} > {self.cfg.max_load_avg:.2f}",
                    )
                    self.stop_event.wait(self.cfg.poll_sec * 2)
                    continue
                try:
                    job = self.claim_job()
                except Exception as exc:
                    log.warning("Claim error: %s", exc)
                    self.stop_event.wait(self.cfg.poll_sec)
                    continue
                if job is None:
                    if self.cfg.drain_only:
                        log.info("Queue drained (DRAIN_ONLY=true); exiting cleanly")
                        break
                    self.ping_presence("idle")
                    self.stop_event.wait(self.cfg.poll_sec)
                    continue
                self.ping_presence(
                    "working",
                    detail="diarizing",
                    current_chunk_id=job["chunk"]["id"],
                    force=True,
                )
                self.process_job(job)
                self.ping_presence("idle", force=True)
        finally:
            self.ping_presence("stopped", detail="shutdown", force=True)


def main() -> None:
    cfg = DiarizerConfig()
    worker = DiarizerWorker(cfg)

    def handle_sig(signum: int, _frame: Any) -> None:
        log.info("Received signal %d; shutting down diarizer", signum)
        worker.stop_event.set()

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)
    worker.run()


if __name__ == "__main__":
    main()
