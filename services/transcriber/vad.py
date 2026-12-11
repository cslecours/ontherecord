"""
Lightweight Silero VAD (ONNX Runtime, zero PyTorch) to strip silence, music beds,
and jingles into clean speech windows (<= 28s each) before OpenVINO Whisper.
"""

from __future__ import annotations

import logging
import urllib.request
from pathlib import Path
from typing import List, Tuple

import numpy as np

log = logging.getLogger("transcriber.vad")

SILERO_ONNX_URL = (
    "https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx"
)
SAMPLE_RATE = 16000
WINDOW_SAMPLES = 512  # 32ms @ 16kHz (required by Silero VAD v5)
CONTEXT_SAMPLES = 64


class SileroVAD:
    def __init__(self, model_path: Path) -> None:
        import onnxruntime as ort

        model_path.parent.mkdir(parents=True, exist_ok=True)
        if not model_path.is_file():
            log.info("Downloading Silero VAD v5 ONNX model -> %s", model_path)
            tmp = model_path.with_suffix(".tmp")
            urllib.request.urlretrieve(SILERO_ONNX_URL, str(tmp))
            tmp.replace(model_path)

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(
            str(model_path), sess_options=opts, providers=["CPUExecutionProvider"]
        )

    def detect_speech_windows(
        self,
        samples: np.ndarray,
        threshold: float = 0.42,
        min_speech_sec: float = 0.35,
        min_silence_sec: float = 0.8,
        pad_sec: float = 0.3,
        max_window_sec: float = 28.0,
    ) -> List[Tuple[float, float]]:
        """
        Returns a list of (start_sec, end_sec) speech windows ready for Whisper,
        each <= max_window_sec so Whisper's 30s context window stays accurate.
        """
        total_samples = len(samples)
        if total_samples < WINDOW_SAMPLES:
            return []

        state = np.zeros((2, 1, 128), dtype=np.float32)
        sr = np.array(SAMPLE_RATE, dtype=np.int64)
        context = np.zeros(CONTEXT_SAMPLES, dtype=np.float32)

        probs: List[float] = []
        num_frames = total_samples // WINDOW_SAMPLES
        for i in range(num_frames):
            frame = samples[i * WINDOW_SAMPLES : (i + 1) * WINDOW_SAMPLES]
            inp = np.concatenate([context, frame])[np.newaxis, :].astype(np.float32)
            out, state = self.session.run(
                None, {"input": inp, "state": state, "sr": sr}
            )
            probs.append(float(out[0][0]))
            context = frame[-CONTEXT_SAMPLES:]

        frame_sec = WINDOW_SAMPLES / SAMPLE_RATE
        min_silence_frames = max(1, int(min_silence_sec / frame_sec))
        min_speech_frames = max(1, int(min_speech_sec / frame_sec))

        raw_spans: List[Tuple[float, float]] = []
        in_speech = False
        start_idx = 0
        silence_run = 0

        for i, p in enumerate(probs):
            if p >= threshold:
                if not in_speech:
                    in_speech = True
                    start_idx = i
                silence_run = 0
            elif in_speech:
                silence_run += 1
                if silence_run >= min_silence_frames:
                    end_idx = i - silence_run + 1
                    if end_idx - start_idx >= min_speech_frames:
                        raw_spans.append((start_idx * frame_sec, end_idx * frame_sec))
                    in_speech = False
                    silence_run = 0

        if in_speech:
            end_idx = len(probs)
            if end_idx - start_idx >= min_speech_frames:
                raw_spans.append((start_idx * frame_sec, end_idx * frame_sec))

        if not raw_spans:
            return []

        total_sec = total_samples / SAMPLE_RATE
        padded: List[Tuple[float, float]] = []
        for s, e in raw_spans:
            ps = max(0.0, s - pad_sec)
            pe = min(total_sec, e + pad_sec)
            if padded and ps <= padded[-1][1] + 0.5 and (pe - padded[-1][0]) <= max_window_sec:
                padded[-1] = (padded[-1][0], max(padded[-1][1], pe))
            else:
                padded.append((ps, pe))

        # Split any continuous speech span longer than max_window_sec cleanly.
        windows: List[Tuple[float, float]] = []
        for s, e in padded:
            cur = s
            while e - cur > max_window_sec:
                windows.append((cur, cur + max_window_sec))
                cur += max_window_sec
            if e - cur >= 0.25:
                windows.append((cur, e))

        return windows
