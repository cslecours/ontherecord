# Stage 1: Install fastembed (ONNX Runtime + tokenizers) into an isolated Debian 13 venv.
FROM debian:trixie-slim AS builder

RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends -qq python3 python3-venv python3-pip ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade -q "pip>=25.3" \
    && /opt/venv/bin/pip install --no-cache-dir -q fastembed \
    && /opt/venv/bin/pip uninstall -y -q pip setuptools \
    && find /opt/venv -iname '*setuptools*' -exec rm -rf {} + \
    && mkdir -p /models/fastembed

# Stage 2: Minimal distroless Python 3.13 runtime (no shell, no apt, no pip, no setuptools).
FROM gcr.io/distroless/python3-debian13

COPY --from=builder /opt/venv /opt/venv
COPY --from=builder --chown=568:568 /models /models

WORKDIR /app
COPY --chown=568:568 server.py ./

ENV PYTHONUNBUFFERED=1 \
    PYTHONPATH=/opt/venv/lib/python3.13/site-packages \
    PATH=/opt/venv/bin:/usr/bin:/bin \
    HOME=/models/fastembed \
    XDG_CACHE_HOME=/models/fastembed/.cache \
    HF_HOME=/models/fastembed/hf \
    HF_XET_CACHE=/models/fastembed/hf/xet \
    FASTEMBED_CACHE_PATH=/models/fastembed \
    EMBEDDING_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 \
    EMBEDDING_THREADS=2 \
    LISTEN_HOST=0.0.0.0 \
    LISTEN_PORT=8081

EXPOSE 8081

HEALTHCHECK --interval=15s --timeout=5s --start-period=120s --retries=3 \
    CMD ["/usr/bin/python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8081/healthz', timeout=3)"]

USER 568:568

ENTRYPOINT ["/usr/bin/python3", "/app/server.py"]
