"""
Lightweight Silero VAD (ONNX Runtime, zero PyTorch) to strip silence, music beds,
and jingles into packed speech windows (<= 29s each) before Whisper inference.
"""

from __future__ import annotations

import logging
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import List, Sequence, Tuple

import numpy as np

log = logging.getLogger("transcriber.vad")

SILERO_ONNX_URL = (
    "https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx"
)
SAMPLE_RATE = 16000
WINDOW_SAMPLES = 512  # 32ms @ 16kHz (required by Silero VAD v5)
CONTEXT_SAMPLES = 64


@dataclass(frozen=True)
class PackedSlice:
    """Maps one original speech span into its position inside a PackedWindow buffer."""

    packed_start: float
    packed_end: float
    orig_start: float
    orig_end: float


@dataclass(frozen=True)
class PackedWindow:
    """
    One or more speech spans concatenated (with brief silence separators) into a
    single <= 29s audio buffer so Whisper's 30s-padded encoder runs far fewer times.
    """

    slices: Tuple[PackedSlice, ...]
    duration: float

    def build_audio(self, samples: np.ndarray, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
        """Extract and concatenate this window's audio spans into a contiguous float32 array."""
        if not self.slices:
            return np.empty(0, dtype=np.float32)

        total_samples = len(samples)
        if len(self.slices) == 1:
            sl = self.slices[0]
            s_idx = max(0, min(total_samples, int(round(sl.orig_start * sample_rate))))
            e_idx = max(s_idx, min(total_samples, int(round(sl.orig_end * sample_rate))))
            return np.ascontiguousarray(samples[s_idx:e_idx], dtype=np.float32)

        buf_len = max(1, int(round(self.duration * sample_rate)))
        buf = np.zeros(buf_len, dtype=np.float32)
        for sl in self.slices:
            src_s = max(0, min(total_samples, int(round(sl.orig_start * sample_rate))))
            src_e = max(src_s, min(total_samples, int(round(sl.orig_end * sample_rate))))
            dst_s = max(0, min(buf_len, int(round(sl.packed_start * sample_rate))))
            n = min(src_e - src_s, buf_len - dst_s)
            if n > 0:
                buf[dst_s : dst_s + n] = samples[src_s : src_s + n]
        return buf

    def _map_point(self, t: float, prefer_end: bool) -> float:
        if not self.slices:
            return 0.0
        clamped = max(0.0, min(self.duration, t))
        for i, sl in enumerate(self.slices):
            if clamped < sl.packed_start:
                # Inside silence separator between slices[i-1] and slices[i].
                if i == 0:
                    return sl.orig_start
                return self.slices[i - 1].orig_end if prefer_end else sl.orig_start
            if clamped <= sl.packed_end:
                return min(sl.orig_end, sl.orig_start + (clamped - sl.packed_start))
        return self.slices[-1].orig_end

    def map_segment(self, seg_start: float, seg_end: float) -> Tuple[float, float]:
        """Map a Whisper segment timestamp pair from packed buffer time to original audio time."""
        if not self.slices:
            return 0.0, 0.0

        s = max(0.0, min(self.duration, seg_start))
        e = max(s, min(self.duration, seg_end))

        if len(self.slices) == 1:
            sl = self.slices[0]
            orig_s = min(sl.orig_end, sl.orig_start + s)
            orig_e = min(sl.orig_end, sl.orig_start + e)
            return orig_s, max(orig_s, orig_e)

        orig_s = self._map_point(s, prefer_end=False)
        orig_e = self._map_point(e, prefer_end=True)

        # If Whisper merged speech across a large stripped non-speech gap (e.g. a music break),
        # anchor the segment to the slice that owns the majority of its packed duration so the
        # transcript doesn't falsely span across tens of seconds of music.
        packed_dur = e - s
        if orig_e < orig_s or (orig_e - orig_s) > packed_dur + 4.0:
            best = max(
                self.slices,
                key=lambda sl: max(0.0, min(e, sl.packed_end) - max(s, sl.packed_start)),
            )
            clamped_s = max(best.packed_start, min(best.packed_end, s))
            clamped_e = max(clamped_s, min(best.packed_end, e))
            orig_s = best.orig_start + (clamped_s - best.packed_start)
            orig_e = best.orig_start + (clamped_e - best.packed_start)

        return orig_s, max(orig_s, orig_e)


def pack_speech_windows(
    spans: Sequence[Tuple[float, float]],
    max_window_sec: float = 29.0,
    separator_sec: float = 0.25,
) -> List[PackedWindow]:
    """
    Bin-pack ordered (start_sec, end_sec) speech spans into PackedWindows <= max_window_sec.
    Preserves chronological order while eliminating wasted 30s-padded Whisper encoder calls
    on short fragmented utterances.
    """
    if not spans:
        return []

    packed: List[PackedWindow] = []
    cur_slices: List[PackedSlice] = []
    cur_pos = 0.0

    for raw_s, raw_e in spans:
        s = float(raw_s)
        e = float(raw_e)
        if e <= s:
            continue

        # Split any single span exceeding max_window_sec before packing.
        sub_s = s
        while sub_s < e:
            sub_e = min(e, sub_s + max_window_sec)
            dur = sub_e - sub_s
            if dur < 0.15 and cur_slices:
                break

            gap = separator_sec if cur_slices else 0.0
            if cur_slices and (cur_pos + gap + dur) > max_window_sec:
                packed.append(PackedWindow(slices=tuple(cur_slices), duration=cur_pos))
                cur_slices = []
                cur_pos = 0.0
                gap = 0.0

            p_start = cur_pos + gap
            p_end = p_start + dur
            cur_slices.append(
                PackedSlice(
                    packed_start=p_start,
                    packed_end=p_end,
                    orig_start=sub_s,
                    orig_end=sub_e,
                )
            )
            cur_pos = p_end
            sub_s = sub_e

    if cur_slices:
        packed.append(PackedWindow(slices=tuple(cur_slices), duration=cur_pos))

    return packed


class SileroVAD:
    def __init__(self, model_path: Path, num_threads: int = 2) -> None:
        import onnxruntime as ort

        model_path.parent.mkdir(parents=True, exist_ok=True)
        if not model_path.is_file():
            log.info("Downloading Silero VAD v5 ONNX model -> %s", model_path)
            tmp = model_path.with_suffix(".tmp")
            urllib.request.urlretrieve(SILERO_ONNX_URL, str(tmp))
            tmp.replace(model_path)

        threads = max(1, int(num_threads))
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        self.session = ort.InferenceSession(
            str(model_path), sess_options=opts, providers=["CPUExecutionProvider"]
        )

    def detect_speech_windows(
        self,
        samples: np.ndarray,
        threshold: float = 0.48,
        min_speech_sec: float = 0.45,
        min_silence_sec: float = 0.8,
        pad_sec: float = 0.3,
        max_window_sec: float = 28.0,
    ) -> List[Tuple[float, float]]:
        """
        Returns a list of (start_sec, end_sec) speech spans (each <= max_window_sec)
        ready for packing or direct Whisper transcription.
        """
        total_samples = len(samples)
        if total_samples < WINDOW_SAMPLES:
            return []

        pcm = np.ascontiguousarray(samples, dtype=np.float32)
        state = np.zeros((2, 1, 128), dtype=np.float32)
        sr = np.array(SAMPLE_RATE, dtype=np.int64)
        # Reusable (1, 64 + 512) input buffer avoids ~28,000 numpy allocations per 15m chunk.
        inp = np.zeros((1, CONTEXT_SAMPLES + WINDOW_SAMPLES), dtype=np.float32)

        num_frames = total_samples // WINDOW_SAMPLES
        probs = np.empty(num_frames, dtype=np.float32)
        run = self.session.run
        for i in range(num_frames):
            offset = i * WINDOW_SAMPLES
            inp[0, CONTEXT_SAMPLES:] = pcm[offset : offset + WINDOW_SAMPLES]
            out, state = run(None, {"input": inp, "state": state, "sr": sr})
            probs[i] = out[0, 0]
            # Carry over the last 64 samples of the current 512-sample frame as next context.
            inp[0, :CONTEXT_SAMPLES] = inp[0, WINDOW_SAMPLES:]

        frame_sec = WINDOW_SAMPLES / SAMPLE_RATE
        min_silence_frames = max(1, int(min_silence_sec / frame_sec))
        min_speech_frames = max(1, int(min_speech_sec / frame_sec))

        raw_spans: List[Tuple[float, float]] = []
        in_speech = False
        start_idx = 0
        silence_run = 0

        for i in range(num_frames):
            if probs[i] >= threshold:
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
            end_idx = num_frames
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
