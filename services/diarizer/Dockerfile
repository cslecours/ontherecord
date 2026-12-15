# Hardened standalone speaker diarization & voiceprint worker (zero PyTorch, pure ONNX).
# Mounts /audio:ro (or falls back to GET /audio/{id}) and /models for ONNX cache.
FROM debian:trixie-slim

RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends -qq \
        python3 python3-venv python3-pip ffmpeg ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade -q "pip>=25.3" \
    && /opt/venv/bin/pip install --no-cache-dir -q \
        sherpa-onnx \
        numpy \
        requests \
    && /opt/venv/bin/pip uninstall -y -q pip setuptools \
    && find /opt/venv -iname '*setuptools*' -exec rm -rf {} + \
    && mkdir -p /app /models/diarization \
    && chown -R 568:568 /app /models

WORKDIR /app
COPY --chown=568:568 diarize.py worker.py ./

ENV PYTHONUNBUFFERED=1 \
    MODELS_DIR=/models \
    DIARIZE_THREADS=2 \
    DIARIZE_CLUSTER_THRESHOLD=0.50

USER 568:568

ENTRYPOINT ["/opt/venv/bin/python3", "/app/worker.py"]
