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
    && mkdir -p /app /models \
    && chown -R 568:568 /app /models

WORKDIR /app
COPY vad.py worker.py bench.py ./

ENV PYTHONUNBUFFERED=1 \
    HF_HOME=/models/hf-cache \
    MODELS_DIR=/models \
    WHISPER_MODEL=OpenVINO/whisper-large-v3-turbo-int4-ov \
    WHISPER_DEVICE=GPU

USER 568:568

ENTRYPOINT ["/opt/venv/bin/python3", "/app/worker.py"]
