#!/usr/bin/env python3
"""
Production-pipeline transcription benchmark & regression harness.

Measures end-to-end speed (x RT), peak RSS, VAD speech ratio, packed window count,
hallucination filtering, and optional WER against a reference transcript across
OpenVINO, Apple MLX, and whisper-server backends.

Examples:
  # OpenVINO iGPU with production VAD packing + JSON report
  python3 bench.py --audio chunk.ogg --backend openvino --device GPU --json-out baseline.json

  # Compare a new run against baseline.json
  python3 bench.py --audio chunk.ogg --backend mlx --compare baseline.json --json-out mlx.json
"""

from __future__ import annotations

import argparse
import json
import re
import resource
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from filters import FilterConfig, RawSegment, filter_segments
from vad import SAMPLE_RATE, PackedWindow, SileroVAD, pack_speech_windows
from worker import (
    TranscriberWorker,
    WorkerConfig,
    decode_audio_to_f32,
    detect_backend,
    normalize_lang_code,
)

_WORD_RE = re.compile(r"[^\w\s']", re.UNICODE)


def peak_rss_mb() -> float:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports bytes; Linux reports kilobytes.
    if sys.platform == "darwin":
        return rss / (1024.0 * 1024.0)
    return rss / 1024.0


def normalize_for_wer(text: str) -> List[str]:
    decomposed = unicodedata.normalize("NFKD", text)
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    cleaned = _WORD_RE.sub(" ", stripped.lower())
    return [tok for tok in cleaned.split() if tok]


def compute_wer(reference_text: str, hypothesis_text: str) -> float:
    ref = normalize_for_wer(reference_text)
    hyp = normalize_for_wer(hypothesis_text)
    if not ref:
        return 0.0 if not hyp else 1.0

    # Standard Levenshtein distance on word sequences (O(min(N,M)) memory).
    prev = list(range(len(hyp) + 1))
    for i, r_tok in enumerate(ref, start=1):
        curr = [i] + [0] * len(hyp)
        for j, h_tok in enumerate(hyp, start=1):
            cost = 0 if r_tok == h_tok else 1
            curr[j] = min(
                prev[j] + 1,      # deletion
                curr[j - 1] + 1,  # insertion
                prev[j - 1] + cost,  # substitution
            )
        prev = curr
    return prev[-1] / float(len(ref))


def format_compare_summary(current: Dict[str, Any], baseline: Dict[str, Any]) -> str:
    def _delta(key: str, fmt: str = "+.2f", suffix: str = "") -> str:
        cur_v = current.get(key)
        base_v = baseline.get(key)
        if cur_v is None or base_v is None:
            return "n/a"
        diff = float(cur_v) - float(base_v)
        return f"{base_v} -> {cur_v} ({format(diff, fmt)}{suffix})"

    lines = [
        "================ REGRESSION COMPARISON ================",
        f"Baseline:        {baseline.get('backend')} / {baseline.get('model')} ({baseline.get('device')})",
        f"Current:         {current.get('backend')} / {current.get('model')} ({current.get('device')})",
        f"Speed (x RT):    {_delta('speed_rt', '+.2f', 'x')}",
        f"Wall sec:        {_delta('transcribe_sec', '+.2f', 's')}",
        f"Packed windows:  {_delta('packed_windows', '+.0f')}",
        f"Segments kept:   {_delta('segments_kept', '+.0f')}",
        f"Filtered out:    {_delta('segments_filtered', '+.0f')}",
        f"Peak RSS (MiB):  {_delta('peak_rss_mb', '+.1f', ' MiB')}",
    ]
    if current.get("wer") is not None and baseline.get("wer") is not None:
        lines.append(f"WER:             {_delta('wer', '+.4f')}")
    lines.append("=======================================================")
    return "\n".join(lines)


def build_fixed_windows(audio_sec: float, window_sec: float = 29.0) -> List[Tuple[float, float]]:
    spans: List[Tuple[float, float]] = []
    pos = 0.0
    while pos < audio_sec:
        end = min(audio_sec, pos + window_sec)
        if end > pos:
            spans.append((pos, end))
        pos = end
    return spans


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Benchmark ontherecord transcription pipeline (VAD + packing + Whisper + filters)"
    )
    parser.add_argument("--audio", required=True, help="Path to recorded .ogg/.mp3/.wav audio file")
    parser.add_argument(
        "--backend",
        default="auto",
        choices=["auto", "openvino", "mlx", "whisper_server"],
        help="Inference backend (default: auto)",
    )
    parser.add_argument("--model", default="", help="Whisper model ID override")
    parser.add_argument("--device", default="", help="Device override (e.g. GPU, CPU, METAL)")
    parser.add_argument("--whisper-server-url", default="", help="whisper-server /inference URL")
    parser.add_argument("--language", default="<|fr|>", help="Whisper language token (e.g. <|fr|>, <|en|>)")
    parser.add_argument("--prompt", default="", help="Optional initial_prompt glossary string")
    parser.add_argument("--cache-dir", default="", help="Directory for model weights & VAD/OV cache")
    parser.add_argument("--max-seconds", type=float, default=0, help="Cap audio duration in seconds (0 = full file)")
    parser.add_argument("--vad", action=argparse.BooleanOptionalAction, default=True, help="Enable Silero VAD")
    parser.add_argument("--pack-vad", action=argparse.BooleanOptionalAction, default=True, help="Pack short VAD spans into 29s windows")
    parser.add_argument("--vad-threshold", type=float, default=0.48, help="Silero VAD speech threshold")
    parser.add_argument("--vad-min-speech-sec", type=float, default=0.45, help="Minimum VAD speech span in seconds")
    parser.add_argument("--vad-threads", type=int, default=2, help="ONNX Runtime threads for Silero VAD")
    parser.add_argument("--reference", default="", help="Optional reference transcript .txt file to compute WER")
    parser.add_argument("--json-out", default="", help="Write structured JSON benchmark report to this path")
    parser.add_argument("--compare", default="", help="Compare against a baseline JSON report from --json-out")
    parser.add_argument("--print-lines", type=int, default=25, help="Number of transcript segments to preview")
    args = parser.parse_args()

    audio_path = Path(args.audio)
    if not audio_path.is_file():
        print(f"ERROR: audio file not found: {audio_path}", file=sys.stderr)
        return 2

    cfg = WorkerConfig()
    if args.backend != "auto":
        cfg.backend = args.backend
    else:
        cfg.backend = detect_backend()
    if args.model:
        cfg.model_id = args.model
    elif cfg.backend == "mlx":
        cfg.model_id = "mlx-community/whisper-large-v3-turbo"
    elif cfg.backend == "openvino":
        cfg.model_id = "OpenVINO/whisper-large-v3-turbo-int8-ov"

    if args.device:
        cfg.device = args.device
    elif cfg.backend == "mlx":
        cfg.device = "METAL"
    elif cfg.backend == "whisper_server":
        cfg.device = "SERVER"
    else:
        cfg.device = "GPU"

    if args.whisper_server_url:
        cfg.whisper_server_url = args.whisper_server_url
    if args.cache_dir:
        cfg.models_dir = Path(args.cache_dir)

    cfg.enable_vad = args.vad
    cfg.pack_vad_windows = args.pack_vad
    cfg.vad_threshold = args.vad_threshold
    cfg.vad_min_speech_sec = args.vad_min_speech_sec
    cfg.vad_threads = max(1, args.vad_threads)

    print(f"[1/4] Decoding audio with ffmpeg: {audio_path}")
    t_dec = time.monotonic()
    samples = decode_audio_to_f32(audio_path)
    if args.max_seconds > 0:
        samples = samples[: int(args.max_seconds * SAMPLE_RATE)]
    audio_sec = len(samples) / float(SAMPLE_RATE)
    decode_sec = time.monotonic() - t_dec
    print(f"      Decoded {audio_sec:.1f}s ({audio_sec/60:.2f} min) in {decode_sec:.2f}s")

    print(f"[2/4] Initializing backend={cfg.backend} model={cfg.model_id} device={cfg.device} vad={cfg.enable_vad}")
    t_load = time.monotonic()
    worker = TranscriberWorker(cfg)
    worker.init_models()
    load_sec = time.monotonic() - t_load
    print(f"      Ready in {load_sec:.1f}s (peak RSS: {peak_rss_mb():.0f} MiB)")

    print("[3/4] Running VAD & window packing...")
    t_vad = time.monotonic()
    if worker.vad is not None:
        raw_spans = worker.vad.speech_windows(
            samples,
            threshold=cfg.vad_threshold,
            min_speech_sec=cfg.vad_min_speech_sec,
        )
    else:
        raw_spans = build_fixed_windows(audio_sec, window_sec=29.0)

    speech_sec = sum(max(0.0, e - s) for s, e in raw_spans)
    if cfg.pack_vad_windows:
        packed_windows: List[PackedWindow] = pack_speech_windows(
            raw_spans, max_window_sec=29.0, separator_sec=0.25
        )
    else:
        packed_windows = [
            pack_speech_windows([(s, e)], max_window_sec=29.0)[0]
            for s, e in raw_spans
            if e > s
        ]
    vad_sec = time.monotonic() - t_vad
    print(
        f"      VAD in {vad_sec:.2f}s: speech={speech_sec:.1f}s ({(speech_sec/max(audio_sec,0.01))*100:.1f}%) "
        f"raw_spans={len(raw_spans)} packed_windows={len(packed_windows)}"
    )

    print(f"[4/4] Running inference across {len(packed_windows)} window(s)...")
    t_inf = time.monotonic()
    raw_segments: List[RawSegment] = []
    lang = args.language if cfg.backend == "openvino" else (normalize_lang_code(args.language) or "fr")
    prompt = args.prompt.strip()
    for pwin in packed_windows:
        slice_f32 = pwin.build_audio(samples, SAMPLE_RATE)
        if len(slice_f32) < SAMPLE_RATE // 4:
            continue
        for seg in worker.transcribe_window(slice_f32, lang, prompt):
            orig_s, orig_e = pwin.map_segment(seg.start, seg.end)
            raw_segments.append(
                RawSegment(
                    start=round(max(0.0, orig_s), 2),
                    end=round(min(audio_sec, max(orig_s, orig_e)), 2),
                    text=seg.text,
                    avg_logprob=seg.avg_logprob,
                    no_speech_prob=seg.no_speech_prob,
                    compression_ratio=seg.compression_ratio,
                )
            )
    transcribe_sec = time.monotonic() - t_inf
    kept_segments, dropped_count = filter_segments(raw_segments, FilterConfig())
    speed_rt = audio_sec / max(transcribe_sec + vad_sec, 0.001)
    rss_mb = peak_rss_mb()

    wer: Optional[float] = None
    if args.reference:
        ref_path = Path(args.reference)
        if not ref_path.is_file():
            print(f"ERROR: reference file not found: {ref_path}", file=sys.stderr)
            return 2
        hyp_text = " ".join(s.text for s in kept_segments)
        wer = round(compute_wer(ref_path.read_text(encoding="utf-8"), hyp_text), 4)

    report: Dict[str, Any] = {
        "audio": str(audio_path),
        "backend": cfg.backend,
        "model": cfg.model_id,
        "device": cfg.device,
        "language": args.language,
        "vad_enabled": cfg.enable_vad,
        "pack_vad_windows": cfg.pack_vad_windows,
        "audio_sec": round(audio_sec, 2),
        "speech_sec": round(speech_sec, 2),
        "speech_ratio": round(speech_sec / max(audio_sec, 0.01), 4),
        "raw_spans": len(raw_spans),
        "packed_windows": len(packed_windows),
        "decode_sec": round(decode_sec, 3),
        "load_sec": round(load_sec, 3),
        "vad_sec": round(vad_sec, 3),
        "transcribe_sec": round(transcribe_sec, 3),
        "speed_rt": round(speed_rt, 2),
        "peak_rss_mb": round(rss_mb, 1),
        "segments_kept": len(kept_segments),
        "segments_filtered": dropped_count,
        "wer": wer,
    }

    print("\n================ BENCHMARK SUMMARY ================")
    print(f"Backend:          {report['backend']} ({report['device']})")
    print(f"Model:            {report['model']}")
    print(f"Audio length:     {audio_sec:.1f}s ({audio_sec/60:.2f} min)")
    print(f"VAD speech:       {speech_sec:.1f}s ({report['speech_ratio']*100:.1f}%) | spans={len(raw_spans)} -> packed={len(packed_windows)}")
    print(f"Load/compile:     {load_sec:.1f}s")
    print(f"VAD + Transcribe: {vad_sec:.2f}s + {transcribe_sec:.2f}s")
    print(f"Speed:            {speed_rt:.2f}x real-time")
    print(f"Est. 45h/day:     {45.0 / max(speed_rt, 0.01):.1f} hours wall-clock")
    print(f"Peak RSS:         {rss_mb:.1f} MiB")
    print(f"Segments:         {len(kept_segments)} kept ({dropped_count} filtered)")
    if wer is not None:
        print(f"WER:              {wer:.4f} ({wer*100:.2f}%)")
    print("===================================================\n")

    if args.compare:
        base_path = Path(args.compare)
        if not base_path.is_file():
            print(f"ERROR: baseline report not found: {base_path}", file=sys.stderr)
            return 2
        baseline = json.loads(base_path.read_text(encoding="utf-8"))
        print(format_compare_summary(report, baseline))
        print()

    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote JSON benchmark report to {out_path}\n")

    if kept_segments and args.print_lines > 0:
        print(f"--- Transcript preview (first {min(args.print_lines, len(kept_segments))} segments) ---")
        for seg in kept_segments[: args.print_lines]:
            print(f"[{seg.start:6.1f}s - {seg.end:6.1f}s] {seg.text}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
