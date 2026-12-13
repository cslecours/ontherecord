#!/usr/bin/env python3
"""Lightweight OpenAI-compatible /v1/embeddings HTTP server using FastEmbed (ONNX Runtime).

Designed for low-power homelab/NAS CPUs (e.g. Intel N150) with zero PyTorch
and zero web-framework dependencies beyond Python's stdlib ThreadingHTTPServer.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Sequence

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("embedder")

DEFAULT_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
MAX_BODY_BYTES = 8 * 1024 * 1024


class FastEmbedBackend:
    """Lazy-or-eager wrapper around fastembed.TextEmbedding with serialized CPU inference."""

    def __init__(self, model_name: str, cache_dir: str, threads: int) -> None:
        self.model_name = model_name
        self.cache_dir = cache_dir
        self.threads = threads
        self._lock = threading.Lock()
        self._model: Any = None
        self._ready = False
        self._error: str = ""

    @property
    def ready(self) -> bool:
        return self._ready

    @property
    def error(self) -> str:
        return self._error

    def load(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            os.makedirs(self.cache_dir, exist_ok=True)
            log.info(
                "loading ONNX embedding model %s (cache=%s, threads=%d)",
                self.model_name,
                self.cache_dir,
                self.threads,
            )
            try:
                from fastembed import TextEmbedding

                self._model = TextEmbedding(
                    model_name=self.model_name,
                    cache_dir=self.cache_dir,
                    threads=self.threads,
                )
                self._ready = True
                self._error = ""
                log.info("embedding model %s ready", self.model_name)
            except Exception as exc:
                self._error = str(exc)
                log.exception("failed to load embedding model %s", self.model_name)
                raise

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        if not self._ready:
            self.load()
        with self._lock:
            vecs = list(self._model.embed(list(texts)))
        return [[float(x) for x in v.tolist()] for v in vecs]


def make_handler(
    model_name: str,
    embed_fn: Callable[[Sequence[str]], list[list[float]]],
    is_ready_fn: Callable[[], bool],
    get_error_fn: Callable[[], str],
) -> type[BaseHTTPRequestHandler]:
    class EmbedHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            log.debug("%s - %s", self.address_string(), fmt % args)

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            if self.path in ("/healthz", "/"):
                ready = is_ready_fn()
                err = get_error_fn()
                status = HTTPStatus.OK if ready else HTTPStatus.SERVICE_UNAVAILABLE
                payload: dict[str, Any] = {
                    "status": "ok" if ready else "loading",
                    "model": model_name,
                    "ready": ready,
                }
                if err:
                    payload["error"] = err
                self._send_json(status, payload)
                return

            if self.path == "/v1/models":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "object": "list",
                        "data": [{"id": model_name, "object": "model"}],
                    },
                )
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": {"message": "not found"}})

        def do_POST(self) -> None:
            if self.path != "/v1/embeddings":
                self._send_json(HTTPStatus.NOT_FOUND, {"error": {"message": "not found"}})
                return

            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": {"message": "invalid Content-Length"}})
                return
            if length <= 0 or length > MAX_BODY_BYTES:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": {"message": "invalid request body size"}})
                return

            raw = self.rfile.read(length)
            try:
                req = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": {"message": f"invalid JSON: {exc}"}})
                return

            inp = req.get("input")
            if isinstance(inp, str):
                texts = [inp]
            elif isinstance(inp, list) and all(isinstance(x, str) for x in inp):
                texts = inp
            else:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": {"message": "input must be a string or list of strings"}},
                )
                return

            if len(texts) == 0:
                self._send_json(
                    HTTPStatus.OK,
                    {"object": "list", "model": model_name, "data": []},
                )
                return

            try:
                vectors = embed_fn(texts)
            except Exception as exc:
                log.exception("embedding inference failed")
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": {"message": f"embedding failed: {exc}"}},
                )
                return

            req_dims = req.get("dimensions")
            if isinstance(req_dims, int) and req_dims > 0:
                vectors = [v[:req_dims] for v in vectors]

            data = [
                {"object": "embedding", "index": idx, "embedding": vec}
                for idx, vec in enumerate(vectors)
            ]
            self._send_json(
                HTTPStatus.OK,
                {
                    "object": "list",
                    "model": req.get("model") or model_name,
                    "data": data,
                },
            )

    return EmbedHandler


def main() -> int:
    host = os.environ.get("LISTEN_HOST", "0.0.0.0")
    port = int(os.environ.get("LISTEN_PORT", "8081"))
    model_name = os.environ.get("EMBEDDING_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
    cache_dir = os.environ.get("FASTEMBED_CACHE_PATH", "/models/fastembed").strip() or "/models/fastembed"
    threads = max(1, int(os.environ.get("EMBEDDING_THREADS", "2")))

    backend = FastEmbedBackend(model_name=model_name, cache_dir=cache_dir, threads=threads)

    # Preload model in background so /healthz reports loading->ok cleanly while downloading on first boot.
    loader = threading.Thread(target=backend.load, name="model-loader", daemon=True)
    loader.start()

    handler_cls = make_handler(
        model_name=model_name,
        embed_fn=backend.embed,
        is_ready_fn=lambda: backend.ready,
        get_error_fn=lambda: backend.error,
    )
    server = ThreadingHTTPServer((host, port), handler_cls)

    def _shutdown(signum: int, _frame: Any) -> None:
        log.info("received signal %s, shutting down embedder", signum)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)

    log.info("ontherecord embedder listening on %s:%d (model=%s)", host, port, model_name)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
