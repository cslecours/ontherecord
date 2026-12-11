#!/usr/bin/env python3
"""
Step 2.0 Benchmark: Measure OpenVINO GenAI WhisperPipeline speed, RAM usage,
and transcript quality on real recorded .ogg chunks (Intel iGPU /dev/dri vs CPU).

Example inside openvino/ubuntu24_runtime container:
  python3 bench.py --audio /audio/stations/<id>/.../chunk.ogg --model OpenVINO/whisper-large-v3-turbo-int8-ov --device GPU
"""

import argparse
import os
import resource
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import openvino as ov
import openvino_genai as ov_genai
from huggingface_hub import snapshot_download


def decode_ogg_to_f32_16k(path: Path) -> np.ndarray:
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(path),
        "-f",
        "f32le",
        "-acodec",
        "pcm_f32le",
        "-ac",
        "1",
        "-ar",
        "16000",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=True)
    return np.frombuffer(proc.stdout, dtype=np.float32)


def peak_rss_mb() -> float:
    # On Linux ru_maxrss is in kilobytes.
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark OpenVINO GenAI Whisper on an audio file")
    parser.add_argument("--audio", required=True, help="Path to recorded .ogg/.mp3/.wav audio file")
    parser.add_argument(
        "--model",
        default="OpenVINO/whisper-large-v3-turbo-int8-ov",
        help="Hugging Face OpenVINO model repo ID (e.g. int8-ov or int4-ov)",
    )
    parser.add_argument("--device", default="GPU", help="OpenVINO device: GPU, CPU, or AUTO")
    parser.add_argument("--language", default="<|fr|>", help="Whisper language token (e.g. <|fr|>, <|en|>)")
    parser.add_argument("--prompt", default="", help="Optional initial_prompt glossary string")
    parser.add_argument("--cache-dir", default="/models", help="Directory for model weights & OpenVINO GPU cache")
    parser.add_argument("--max-seconds", type=float, default=0, help="Optional cap on audio seconds to test quickly (0 = full file)")
    parser.add_argument("--print-lines", type=int, default=25, help="Number of transcript segments to preview")
    args = parser.parse_args()

    audio_path = Path(args.audio)
    if not audio_path.is_file():
        print(f"ERROR: audio file not found: {audio_path}", file=sys.stderr)
        return 2

    core = ov.Core()
    devices = core.available_devices
    print(f"OpenVINO version: {ov.__version__}")
    print(f"Available devices: {devices}")
    for dev in devices:
        try:
            name = core.get_property(dev, "FULL_DEVICE_NAME")
            print(f"  - {dev}: {name}")
        except Exception:
            pass

    if args.device.upper() == "GPU" and not any(d.startswith("GPU") for d in devices):
        print("WARNING: No OpenVINO GPU device visible! Check --device /dev/dri and render group permissions.", file=sys.stderr)

    cache_root = Path(args.cache_dir)
    model_slug = args.model.replace("/", "__")
    model_dir = cache_root / "hf" / model_slug
    ov_cache_dir = cache_root / "ov-cache"
    model_dir.mkdir(parents=True, exist_ok=True)
    ov_cache_dir.mkdir(parents=True, exist_ok=True)

    print(f"\n[1/4] Ensuring model is downloaded: {args.model} -> {model_dir}")
    t0 = time.monotonic()
    snapshot_download(repo_id=args.model, local_dir=str(model_dir))
    print(f"      Model ready in {time.monotonic() - t0:.1f}s")

    print(f"[2/4] Decoding audio with ffmpeg: {audio_path}")
    t0 = time.monotonic()
    samples = decode_ogg_to_f32_16k(audio_path)
    if args.max_seconds > 0:
        samples = samples[: int(args.max_seconds * 16000)]
    audio_sec = len(samples) / 16000.0
    print(f"      Decoded {audio_sec:.1f}s ({audio_sec/60:.2f} min) in {time.monotonic() - t0:.2f}s")

    print(f"[3/4] Loading WhisperPipeline on {args.device} (CACHE_DIR={ov_cache_dir})...")
    t0 = time.monotonic()
    pipe = ov_genai.WhisperPipeline(str(model_dir), args.device, CACHE_DIR=str(ov_cache_dir))
    load_sec = time.monotonic() - t0
    print(f"      Pipeline loaded/compiled in {load_sec:.1f}s (peak RSS: {peak_rss_mb():.0f} MiB)")

    cfg = pipe.get_generation_config()
    cfg.task = "transcribe"
    cfg.language = args.language
    cfg.return_timestamps = True
    if args.prompt.strip():
        try:
            cfg.initial_prompt = args.prompt.strip()
        except Exception as exc:
            print(f"      Note: initial_prompt skipped ({exc})")

    print(f"[4/4] Running transcription on {audio_sec:.1f}s of audio...")
    t0 = time.monotonic()
    try:
        result = pipe.generate(samples, cfg)
    except TypeError:
        result = pipe.generate(samples.tolist(), cfg)
    infer_sec = time.monotonic() - t0
    rtf_speed = audio_sec / max(infer_sec, 0.001)

    chunks = getattr(result, "chunks", None) or []
    print("\n================ BENCHMARK SUMMARY ================")
    print(f"Model:          {args.model}")
    print(f"Device:         {args.device}")
    print(f"Audio length:   {audio_sec:.1f}s ({audio_sec/60:.2f} min)")
    print(f"Load/compile:   {load_sec:.1f}s")
    print(f"Transcribe:     {infer_sec:.1f}s")
    print(f"Speed:          {rtf_speed:.2f}x real-time")
    print(f"Est. 45h/day:   {45.0 / max(rtf_speed, 0.01):.1f} hours wall-clock")
    print(f"Peak RSS:       {peak_rss_mb():.0f} MiB")
    print(f"Segments:       {len(chunks)}")
    print("===================================================\n")

    if chunks:
        print(f"--- Transcript preview (first {min(args.print_lines, len(chunks))} segments) ---")
        for seg in chunks[: args.print_lines]:
            print(f"[{seg.start_ts:6.1f}s - {seg.end_ts:6.1f}s] {seg.text.strip()}")
    else:
        print("--- Transcript text ---")
        print(str(result)[:2000])

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
