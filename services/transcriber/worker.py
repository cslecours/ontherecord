#!/usr/bin/env python3
"""
ontherecord-transcriber — 24/7 idle-aware Whisper worker (OpenVINO iGPU & Apple MLX).

Pulls pending chunks from the ontherecord Go API, runs Silero VAD (ONNX) +
Whisper (OpenVINO on Intel /dev/dri iGPU, or MLX Metal GPU on Apple Silicon Macs),
and submits timestamped transcript segments back to PostgreSQL.
"""

from __future__ import annotations

import io
import logging
import os
import platform
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import wave
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

import numpy as np
import requests
from huggingface_hub import snapshot_download

from filters import FilterConfig, RawSegment, filter_segments
from vad import SAMPLE_RATE, PackedWindow, SileroVAD, pack_speech_windows

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s level=%(levelname)s msg=%(message)s",
)
log = logging.getLogger("transcriber")

WEEKDAY_MAP = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}


def detect_backend() -> str:
    raw = os.getenv("WHISPER_BACKEND", "auto").strip().lower()
    if raw in ("openvino", "mlx", "whisper_server"):
        return raw
    if os.getenv("WHISPER_SERVER_URL", "").strip():
        return "whisper_server"
    if sys.platform == "darwin" and platform.machine() == "arm64":
        return "mlx"
    return "openvino"


def normalize_lang_code(lang: str) -> Optional[str]:
    clean = (lang or "").strip()
    if clean.startswith("<|") and clean.endswith("|>"):
        clean = clean[2:-2]
    clean = clean.strip().lower()
    if not clean or clean == "auto":
        return None
    return clean


def openvino_language_token(lang: str) -> Optional[str]:
    """Maps a station language setting to an OpenVINO GenAI Whisper language token.

    Blank or ``auto`` returns None so the pipeline auto-detects.
    Explicit language codes normalize to Whisper language tokens.
    """
    if not (lang or "").strip():
        return None
    code = normalize_lang_code(lang)
    return f"<|{code}|>" if code else None


class WorkerConfig:
    def __init__(self) -> None:
        self.backend = detect_backend()
        is_remote_or_mac = self.backend in ("mlx", "whisper_server")

        self.api_url = os.getenv("ONTHERECORD_API_URL", "http://ontherecord:8080").rstrip("/")
        self.token = os.getenv("WORKER_TOKEN", "").strip()
        self.worker_id = os.getenv("WORKER_ID", "").strip() or socket.gethostname()
        self.whisper_server_url = os.getenv(
            "WHISPER_SERVER_URL", "http://127.0.0.1:8178/inference"
        ).strip()

        default_model = (
            "mlx-community/whisper-large-v3-turbo"
            if self.backend == "mlx"
            else "OpenVINO/whisper-large-v3-turbo-int8-ov"
        )
        self.model_id = os.getenv("WHISPER_MODEL", default_model).strip()
        self.device = os.getenv(
            "WHISPER_DEVICE",
            "METAL" if self.backend == "mlx" else ("SERVER" if self.backend == "whisper_server" else "GPU"),
        ).strip()

        default_models_dir = "~/.cache/ontherecord-models" if is_remote_or_mac else "/models"
        self.models_dir = Path(os.path.expanduser(os.getenv("MODELS_DIR", default_models_dir)))
        audio_dir_raw = os.getenv("AUDIO_DIR", "").strip()
        self.audio_dir: Optional[Path] = (
            Path(os.path.expanduser(audio_dir_raw)) if audio_dir_raw else None
        )

        self.poll_sec = float(os.getenv("POLL_INTERVAL_SEC", "5" if is_remote_or_mac else "20"))
        self.ping_interval_sec = max(10.0, float(os.getenv("PING_INTERVAL_SEC", "60")))
        self.lease_minutes = int(os.getenv("LEASE_MINUTES", "30"))
        self.max_load_avg = float(os.getenv("MAX_LOAD_AVG", "0" if is_remote_or_mac else "2.5"))
        self.overlap_sec = float(os.getenv("OVERLAP_SEC", "10"))
        self.enable_vad = os.getenv("ENABLE_VAD", "true").lower() in ("1", "true", "yes")
        self.pack_vad_windows = os.getenv("PACK_VAD_WINDOWS", "true").lower() in ("1", "true", "yes")
        self.vad_threads = max(1, int(os.getenv("VAD_THREADS", "2")))
        self.vad_threshold = float(os.getenv("VAD_THRESHOLD", "0.48"))
        self.vad_min_speech_sec = float(os.getenv("VAD_MIN_SPEECH_SEC", "0.45"))
        self.max_new_tokens = max(64, int(os.getenv("MAX_NEW_TOKENS", "256")))
        extra_boilerplate = tuple(
            p.strip()
            for p in os.getenv("HALLUCINATION_PATTERNS", "").split("|")
            if p.strip()
        )
        self.filter_cfg = FilterConfig(
            no_speech_threshold=float(os.getenv("NO_SPEECH_THRESHOLD", "0.60")),
            min_avg_logprob=float(os.getenv("MIN_AVG_LOGPROB", "-1.20")),
            max_compression_ratio=float(os.getenv("MAX_COMPRESSION_RATIO", "2.40")),
            extra_boilerplate=extra_boilerplate,
        )
        self.drain_only = os.getenv("DRAIN_ONLY", "false").lower() in ("1", "true", "yes")
        self.timezone = os.getenv("TZ", "UTC")
        self.blackout_windows = os.getenv("BLACKOUT_WINDOWS", "").strip()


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


def current_host_load() -> float:
    try:
        _, load5, _ = os.getloadavg()
        return round(float(load5), 2)
    except (AttributeError, OSError):
        return 0.0


def host_load_too_high(max_load: float) -> Tuple[bool, float]:
    load5 = current_host_load()
    if max_load <= 0:
        return False, load5
    return load5 > max_load, load5


def build_presence_payload(
    cfg: WorkerConfig,
    state: str,
    detail: str = "",
    current_chunk_id: str = "",
    host_load: Optional[float] = None,
) -> Dict[str, Any]:
    load_val = current_host_load() if host_load is None else round(float(host_load), 2)
    return {
        "worker_id": cfg.worker_id,
        "backend": cfg.backend,
        "model_id": cfg.model_id,
        "device": cfg.device,
        "state": state,
        "state_detail": detail[:200],
        "current_chunk_id": current_chunk_id if state == "working" else "",
        "host_load": max(0.0, load_val),
        "drain_only": cfg.drain_only,
    }


def f32_to_wav_bytes(samples: np.ndarray) -> bytes:
    pcm16 = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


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


def _opt_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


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

        self.pipe: Any = None
        self.mlx_whisper: Any = None
        self.mlx_model_dir: Optional[str] = None
        self.vad: Optional[SileroVAD] = None
        self._last_ping_mono: float = 0.0
        self._last_ping_key: Tuple[str, str, str] = ("", "", "")

    def ping_presence(
        self,
        state: str,
        detail: str = "",
        current_chunk_id: str = "",
        host_load: Optional[float] = None,
        force: bool = False,
    ) -> bool:
        now = time.monotonic()
        key = (state, detail, current_chunk_id if state == "working" else "")
        if (
            not force
            and key == self._last_ping_key
            and (now - self._last_ping_mono) < self.cfg.ping_interval_sec
        ):
            return False
        payload = build_presence_payload(
            self.cfg,
            state=state,
            detail=detail,
            current_chunk_id=current_chunk_id,
            host_load=host_load,
        )
        try:
            resp = self.session.post(
                f"{self.cfg.api_url}/api/worker/ping",
                json=payload,
                timeout=10,
            )
            resp.raise_for_status()
            self._last_ping_mono = now
            self._last_ping_key = key
            return True
        except Exception as exc:
            log.debug("Presence ping failed (state=%s): %s", state, exc)
            return False

    def init_models(self) -> None:
        if self.cfg.backend == "openvino":
            try:
                os.nice(19)
            except (AttributeError, OSError):
                pass

        if self.cfg.backend == "whisper_server":
            log.info("Backend=whisper_server endpoint=%s", self.cfg.whisper_server_url)
        else:
            model_slug = self.cfg.model_id.replace("/", "__")
            model_dir = self.cfg.models_dir / "hf" / model_slug
            model_dir.mkdir(parents=True, exist_ok=True)

            log.info(
                "Backend=%s ensuring Whisper model %s in %s",
                self.cfg.backend,
                self.cfg.model_id,
                model_dir,
            )
            snapshot_download(repo_id=self.cfg.model_id, local_dir=str(model_dir))

            t0 = time.monotonic()
            if self.cfg.backend == "mlx":
                import mlx_whisper  # type: ignore[import-not-found]

                self.mlx_whisper = mlx_whisper
                self.mlx_model_dir = str(model_dir)
                # Warm up Metal kernels once before claiming a job.
                warmup = np.zeros(SAMPLE_RATE // 2, dtype=np.float32)
                self.mlx_whisper.transcribe(
                    warmup,
                    path_or_hf_repo=self.mlx_model_dir,
                    language="fr",
                    task="transcribe",
                    condition_on_previous_text=False,
                    verbose=False,
                )
                log.info("MLX Whisper ready on Apple Silicon GPU in %.1fs", time.monotonic() - t0)
            else:
                import openvino as ov  # type: ignore[import-not-found]
                import openvino_genai as ov_genai  # type: ignore[import-not-found]

                core = ov.Core()
                log.info("OpenVINO %s devices=%s", ov.__version__, core.available_devices)
                ov_cache_dir = self.cfg.models_dir / "ov-cache"
                ov_cache_dir.mkdir(parents=True, exist_ok=True)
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
                self.cfg.models_dir.mkdir(parents=True, exist_ok=True)
                self.vad = SileroVAD(
                    self.cfg.models_dir / "silero_vad.onnx",
                    num_threads=self.cfg.vad_threads,
                )
                log.info("Silero VAD ONNX ready (threads=%d pack=%s)", self.cfg.vad_threads, self.cfg.pack_vad_windows)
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

    def resolve_chunk_file(self, chunk: Dict[str, Any], fallback_dst: Path) -> Path:
        """Read directly from a read-only local AUDIO_DIR mount when present, else download via HTTP."""
        if self.cfg.audio_dir is not None:
            obj_key = str(chunk.get("object_key") or "").strip().lstrip("/")
            if obj_key:
                rel = Path(obj_key)
                if not rel.is_absolute() and ".." not in rel.parts:
                    candidate = self.cfg.audio_dir / rel
                    if candidate.is_file():
                        return candidate
        self.download_chunk(chunk["id"], fallback_dst)
        return fallback_dst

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
    ) -> List[RawSegment]:
        if self.cfg.backend == "whisper_server":
            wav_bytes = f32_to_wav_bytes(samples)
            form: Dict[str, Any] = {
                "response_format": "verbose_json",
                "temperature": "0.0",
            }
            lang_code = normalize_lang_code(language)
            if lang_code:
                form["language"] = lang_code
            if prompt:
                form["prompt"] = prompt
            resp = requests.post(
                self.cfg.whisper_server_url,
                files={"file": ("window.wav", wav_bytes, "audio/wav")},
                data=form,
                timeout=180,
            )
            resp.raise_for_status()
            payload = resp.json()
            out: List[RawSegment] = []
            for seg in payload.get("segments") or []:
                txt = (seg.get("text") or "").strip()
                if txt:
                    out.append(
                        RawSegment(
                            start=float(seg.get("start", 0.0)),
                            end=float(seg.get("end", 0.0)),
                            text=txt,
                            avg_logprob=_opt_float(seg.get("avg_logprob")),
                            no_speech_prob=_opt_float(seg.get("no_speech_prob")),
                            compression_ratio=_opt_float(seg.get("compression_ratio")),
                        )
                    )
            if not out:
                txt = (payload.get("text") or "").strip()
                if txt:
                    out.append(RawSegment(start=0.0, end=len(samples) / SAMPLE_RATE, text=txt))
            return out

        if self.cfg.backend == "mlx":
            assert self.mlx_whisper is not None and self.mlx_model_dir is not None
            res = self.mlx_whisper.transcribe(
                samples,
                path_or_hf_repo=self.mlx_model_dir,
                language=normalize_lang_code(language),
                task="transcribe",
                initial_prompt=prompt or None,
                condition_on_previous_text=False,
                verbose=False,
            )
            out = []
            for seg in res.get("segments") or []:
                txt = (seg.get("text") or "").strip()
                if txt:
                    out.append(
                        RawSegment(
                            start=float(seg.get("start", 0.0)),
                            end=float(seg.get("end", 0.0)),
                            text=txt,
                            avg_logprob=_opt_float(seg.get("avg_logprob")),
                            no_speech_prob=_opt_float(seg.get("no_speech_prob")),
                            compression_ratio=_opt_float(seg.get("compression_ratio")),
                        )
                    )
            if not out:
                txt = (res.get("text") or "").strip()
                if txt:
                    out.append(RawSegment(start=0.0, end=len(samples) / SAMPLE_RATE, text=txt))
            return out

        assert self.pipe is not None
        gen_cfg = self.pipe.get_generation_config()
        gen_cfg.task = "transcribe"
        gen_cfg.language = openvino_language_token(language)
        gen_cfg.return_timestamps = True
        # Force single-pass greedy decoding with capped tokens and no multi-temperature
        # fallback retries (hallucinations on music/jingles are filtered post-decode).
        for attr, val in (
            ("num_beams", 1),
            ("do_sample", False),
            ("temperature", 0.0),
            ("max_new_tokens", self.cfg.max_new_tokens),
            ("condition_on_prev_tokens", False),
            ("compression_ratio_threshold", None),
            ("logprob_threshold", None),
        ):
            if hasattr(gen_cfg, attr):
                try:
                    setattr(gen_cfg, attr, val)
                except Exception:
                    pass
        if prompt:
            try:
                gen_cfg.initial_prompt = prompt
            except Exception:
                pass

        pcm = np.ascontiguousarray(samples, dtype=np.float32)
        try:
            res = self.pipe.generate(pcm, gen_cfg)
        except TypeError:
            res = self.pipe.generate(pcm.tolist(), gen_cfg)

        out = []
        chunks = getattr(res, "chunks", None) or []
        if chunks:
            for seg in chunks:
                txt = (seg.text or "").strip()
                if txt:
                    out.append(
                        RawSegment(
                            start=float(seg.start_ts),
                            end=float(seg.end_ts),
                            text=txt,
                            avg_logprob=_opt_float(getattr(seg, "avg_logprob", None)),
                            no_speech_prob=_opt_float(getattr(seg, "no_speech_prob", None)),
                            compression_ratio=_opt_float(getattr(seg, "compression_ratio", None)),
                        )
                    )
        else:
            txt = str(res).strip()
            if txt:
                out.append(RawSegment(start=0.0, end=len(samples) / SAMPLE_RATE, text=txt))
        return out

    def process_job(self, job: Dict[str, Any]) -> None:
        chunk = job["chunk"]
        chunk_id = chunk["id"]
        station_id = chunk["station_id"]
        prev_chunk = job.get("prev_chunk")
        language = job.get("language") or "auto"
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
                cur_file = self.resolve_chunk_file(chunk, tmp_dir / "current.ogg")
                progress["pct"] = 5.0
                progress["stage"] = "decoding"
                cur_samples = decode_audio_to_f32(cur_file)

                overlap_sec = 0.0
                if prev_chunk and self.cfg.overlap_sec > 0:
                    try:
                        prev_file = self.resolve_chunk_file(prev_chunk, tmp_dir / "prev.ogg")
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
                    raw_spans: List[Tuple[float, float]] = []
                elif self.vad is not None:
                    raw_spans = self.vad.detect_speech_windows(
                        combined,
                        threshold=self.cfg.vad_threshold,
                        min_speech_sec=self.cfg.vad_min_speech_sec,
                    )
                else:
                    # Fallback: 28s fixed windows.
                    total_s = len(combined) / SAMPLE_RATE
                    raw_spans = [
                        (s, min(total_s, s + 28.0))
                        for s in np.arange(0.0, total_s, 28.0)
                    ]

                speech_sec = sum(e - s for s, e in raw_spans)
                if self.cfg.pack_vad_windows and self.vad is not None:
                    packed_windows: List[PackedWindow] = pack_speech_windows(
                        raw_spans, max_window_sec=29.0, separator_sec=0.25
                    )
                else:
                    packed_windows = [
                        pack_speech_windows([(s, e)], max_window_sec=29.0)[0]
                        for s, e in raw_spans
                        if e > s
                    ]

                total_windows = len(packed_windows)
                raw_segments: List[RawSegment] = []
                for idx, pwin in enumerate(packed_windows, start=1):
                    if self.stop_event.is_set():
                        raise RuntimeError("worker stopping mid-chunk")
                    progress["stage"] = f"transcribing {idx}/{total_windows}"
                    progress["pct"] = 10.0 + (88.0 * (idx - 1) / max(total_windows, 1))
                    slice_f32 = pwin.build_audio(combined, SAMPLE_RATE)
                    if len(slice_f32) < SAMPLE_RATE // 4:
                        continue
                    for seg in self.transcribe_window(slice_f32, language, prompt):
                        orig_s, orig_e = pwin.map_segment(seg.start, seg.end)
                        abs_s = orig_s - overlap_sec
                        abs_e = orig_e - overlap_sec
                        midpoint = (abs_s + abs_e) / 2.0
                        if midpoint < 0.0:
                            continue  # belongs to previous chunk
                        raw_segments.append(
                            RawSegment(
                                start=round(max(0.0, abs_s), 2),
                                end=round(min(audio_sec, max(abs_s, abs_e)), 2),
                                text=seg.text,
                                avg_logprob=seg.avg_logprob,
                                no_speech_prob=seg.no_speech_prob,
                                compression_ratio=seg.compression_ratio,
                            )
                        )

                kept_segments, dropped_count = filter_segments(raw_segments, self.cfg.filter_cfg)
                segments: List[Dict[str, Any]] = []
                for seg in kept_segments:
                    item: Dict[str, Any] = {
                        "start_sec": seg.start,
                        "end_sec": seg.end,
                        "text": seg.text,
                    }
                    if seg.avg_logprob is not None:
                        item["avg_logprob"] = round(seg.avg_logprob, 3)
                    segments.append(item)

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
                "Completed chunk=%s station=%s audio=%.1fs speech=%.1fs spans=%d packed=%d wall=%.1fs (%.2fx RT) segments=%d filtered=%d",
                chunk_id,
                station_id,
                audio_sec,
                speech_sec,
                len(raw_spans),
                total_windows,
                elapsed,
                audio_sec / max(elapsed, 0.01),
                len(segments),
                dropped_count,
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
        self.ping_presence("starting", detail=f"loading {self.cfg.model_id}", force=True)
        self.init_models()
        self.ping_presence("idle", force=True)
        log.info(
            "Worker %s polling %s (model=%s device=%s max_load=%.2f blackout=%r)",
            self.cfg.worker_id,
            self.cfg.api_url,
            self.cfg.model_id,
            self.cfg.device,
            self.cfg.max_load_avg,
            self.cfg.blackout_windows,
        )

        try:
            while not self.stop_event.is_set():
                if in_blackout_window(self.cfg.blackout_windows, self.cfg.timezone):
                    self.ping_presence("blackout", detail=self.cfg.blackout_windows)
                    log.info(
                        "Inside blackout window (%s); sleeping %ss",
                        self.cfg.blackout_windows,
                        self.cfg.poll_sec,
                    )
                    self.stop_event.wait(self.cfg.poll_sec * 3)
                    continue

                busy, load5 = host_load_too_high(self.cfg.max_load_avg)
                if busy:
                    self.ping_presence(
                        "load_throttled",
                        detail=f"load {load5:.2f} > {self.cfg.max_load_avg:.2f}",
                        host_load=load5,
                    )
                    log.info(
                        "Host load %.2f > max %.2f; yielding for %ss",
                        load5,
                        self.cfg.max_load_avg,
                        self.cfg.poll_sec,
                    )
                    self.stop_event.wait(self.cfg.poll_sec)
                    continue

                try:
                    job = self.claim_job()
                except Exception as exc:
                    log.warning("Failed to poll worker claim endpoint: %s", exc)
                    self.stop_event.wait(self.cfg.poll_sec)
                    continue

                if job is None:
                    self.ping_presence("idle", host_load=load5)
                    if self.cfg.drain_only:
                        log.info("Queue is empty and DRAIN_ONLY=true; exiting cleanly")
                        break
                    self.stop_event.wait(self.cfg.poll_sec)
                    continue

                self.ping_presence(
                    "working",
                    detail="claimed",
                    current_chunk_id=job["chunk"]["id"],
                    host_load=load5,
                    force=True,
                )
                self.process_job(job)
        finally:
            self.ping_presence("stopped", force=True)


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
