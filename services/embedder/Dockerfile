# Lightweight self-hosted OpenAI-compatible /v1/embeddings sidecar (FastEmbed + ONNX Runtime).
# Zero PyTorch, non-root (UID/GID 568), caches quantized multilingual ONNX model in /models/fastembed.
FROM python:3.12-slim

RUN apt-get update -qq \
    && apt-get upgrade -y -qq \
    && apt-get install -y --no-install-recommends -qq ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir --upgrade -q "pip>=25.3" \
    && pip install --no-cache-dir -q fastembed \
    && pip uninstall -y -q setuptools pip \
    && rm -rf /usr/local/lib/python3.12/ensurepip \
    && find /usr -iname '*setuptools*' -exec rm -rf {} + \
    && mkdir -p /app /models/fastembed \
    && chown -R 568:568 /app /models

WORKDIR /app
COPY server.py ./

ENV PYTHONUNBUFFERED=1 \
    FASTEMBED_CACHE_PATH=/models/fastembed \
    EMBEDDING_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 \
    EMBEDDING_THREADS=2 \
    LISTEN_HOST=0.0.0.0 \
    LISTEN_PORT=8081

EXPOSE 8081

HEALTHCHECK --interval=15s --timeout=5s --start-period=120s --retries=3 \
    CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8081/healthz', timeout=3)"]

USER 568:568

ENTRYPOINT ["python3", "/app/server.py"]
