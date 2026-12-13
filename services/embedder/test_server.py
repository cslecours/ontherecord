from __future__ import annotations

import io
import json
import unittest
from email.message import Message

import server


class _FakeWFile(io.BytesIO):
    pass


class TestEmbedderHandler(unittest.TestCase):
    def _invoke(self, handler_cls, method: str, path: str, body: dict | None = None):
        raw_body = json.dumps(body).encode("utf-8") if body is not None else b""

        class _Harness(handler_cls):
            def __init__(self):
                self.path = path
                self.command = method
                self.request_version = "HTTP/1.1"
                self.headers = Message()
                if raw_body:
                    self.headers["Content-Length"] = str(len(raw_body))
                self.rfile = io.BytesIO(raw_body)
                self.wfile = _FakeWFile()
                self.status_code = None
                self.resp_headers = {}

            def send_response(self, code, message=None):
                self.status_code = int(code)

            def send_header(self, keyword, value):
                self.resp_headers[keyword.lower()] = value

            def end_headers(self):
                pass

            def address_string(self):
                return "127.0.0.1"

        h = _Harness()
        if method == "GET":
            h.do_GET()
        else:
            h.do_POST()
        return h.status_code, json.loads(h.wfile.getvalue().decode("utf-8"))

    def test_healthz_loading_and_ready(self):
        ready = False
        cls = server.make_handler("test-model", lambda xs: [[1.0, 2.0] for _ in xs], lambda: ready, lambda: "")
        code, data = self._invoke(cls, "GET", "/healthz")
        self.assertEqual(code, 503)
        self.assertFalse(data["ready"])

        ready = True
        code, data = self._invoke(cls, "GET", "/healthz")
        self.assertEqual(code, 200)
        self.assertTrue(data["ready"])
        self.assertEqual(data["model"], "test-model")

    def test_embeddings_batch_and_string(self):
        cls = server.make_handler(
            "paraphrase-multilingual-MiniLM-L12-v2",
            lambda xs: [[float(i), 0.5, 0.25] for i, _ in enumerate(xs)],
            lambda: True,
            lambda: "",
        )
        code, data = self._invoke(
            cls,
            "POST",
            "/v1/embeddings",
            {"model": "paraphrase-multilingual-MiniLM-L12-v2", "input": ["bonjour", "hello"]},
        )
        self.assertEqual(code, 200)
        self.assertEqual(len(data["data"]), 2)
        self.assertEqual(data["data"][0]["index"], 0)
        self.assertEqual(data["data"][1]["embedding"], [1.0, 0.5, 0.25])

        code, data = self._invoke(
            cls,
            "POST",
            "/v1/embeddings",
            {"input": "single query", "dimensions": 2},
        )
        self.assertEqual(code, 200)
        self.assertEqual(data["data"][0]["embedding"], [0.0, 0.5])

    def test_invalid_input(self):
        cls = server.make_handler("m", lambda xs: [], lambda: True, lambda: "")
        code, _ = self._invoke(cls, "POST", "/v1/embeddings", {"input": 123})
        self.assertEqual(code, 400)


if __name__ == "__main__":
    unittest.main()
