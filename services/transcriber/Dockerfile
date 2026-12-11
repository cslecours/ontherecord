# Hardened 24/7 idle-aware OpenVINO GenAI + Silero VAD transcription worker
# Runs on Intel iGPU (/dev/dri) using pre-quantized OpenVINO Whisper models (zero PyTorch).
FROM openvino/ubuntu24_runtime:latest

USER root

RUN apt-get update -qq \
    && apt-get upgrade -y -qq \
    && apt-get install -y --no-install-recommends -qq ffmpeg ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade -q \
        "pip>=25.3" \
        "setuptools>=78.1.1" \
        openvino-genai \
        onnxruntime \
        huggingface_hub \
        numpy \
        requests \
    && /opt/venv/bin/python3 -c 'import os; skip={"proc","sys","dev","run","tmp"}; roots=[os.path.join("/",e) for e in os.listdir("/") if e not in skip]; files=[p for p in roots if os.path.isfile(p) and not os.path.islink(p)]+[os.path.join(r,f) for d in roots if os.path.isdir(d) and not os.path.islink(d) for r,_,fs in os.walk(d) for f in fs]; [print("Removing stale base SBOM:",p) or os.remove(p) for p in files if p.endswith((".json",".spdx")) and not os.path.islink(p) and os.path.isfile(p) and os.path.getsize(p)<20_000_000 and any(k in open(p,"rb").read(4096) for k in (b"spdxVersion",b"bomFormat",b"SPDXVersion:"))]' \
    && mkdir -p /app /models \
    && chown -R 568:568 /app /models

WORKDIR /app
COPY vad.py filters.py worker.py bench.py ./

ENV PYTHONUNBUFFERED=1 \
    HF_HOME=/models/hf-cache \
    MODELS_DIR=/models \
    WHISPER_MODEL=OpenVINO/whisper-large-v3-turbo-int4-ov \
    WHISPER_DEVICE=GPU

USER 568:568

ENTRYPOINT ["/opt/venv/bin/python3", "/app/worker.py"]
