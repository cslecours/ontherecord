# Stage 1: Install sherpa-onnx + numpy + requests into an isolated Debian 13 venv.
FROM debian:trixie-slim AS builder

RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends -qq \
        python3 python3-venv python3-pip ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade -q "pip>=25.3" \
    && /opt/venv/bin/pip install --no-cache-dir -q \
        sherpa-onnx \
        numpy \
        requests \
    && /opt/venv/bin/pip uninstall -y -q pip setuptools \
    && find /opt/venv -iname '*setuptools*' -exec rm -rf {} + \
    && mkdir -p /models/diarization

# Stage 2: Minimal Debian 13 runtime with ffmpeg + Python (no pip, no venv toolchain).
FROM debian:trixie-slim

RUN apt-get update -qq \
    && apt-get upgrade -y -qq \
    && apt-get install -y --no-install-recommends -qq \
        python3 ffmpeg ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /models/diarization \
    && chown -R 568:568 /app /models

COPY --from=builder /opt/venv /opt/venv

WORKDIR /app
COPY --chown=568:568 diarize.py worker.py ./

ENV PYTHONUNBUFFERED=1 \
    MODELS_DIR=/models \
    DIARIZE_THREADS=2 \
    DIARIZE_CLUSTER_THRESHOLD=0.62 \
    DIARIZE_SEQUENCE_SMOOTHING=true

USER 568:568

ENTRYPOINT ["/opt/venv/bin/python3", "/app/worker.py"]
