import os
import unittest
from unittest.mock import MagicMock, patch

import requests

from worker import DiarizerConfig, DiarizerWorker


class DiarizerWorkerSubmitTest(unittest.TestCase):
    def _make_worker(self, **env: str) -> DiarizerWorker:
        with patch.dict(os.environ, env, clear=False):
            cfg = DiarizerConfig()
        worker = DiarizerWorker(cfg)
        worker.stop_event.wait = MagicMock(return_value=False)  # type: ignore[method-assign]
        return worker

    def test_config_defaults_and_overrides(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            cfg = DiarizerConfig()
            self.assertEqual(cfg.submit_timeout_sec, 120.0)
            self.assertEqual(cfg.submit_retries, 3)

        with patch.dict(
            os.environ,
            {"SUBMIT_TIMEOUT_SEC": "180", "SUBMIT_RETRIES": "5"},
            clear=True,
        ):
            cfg = DiarizerConfig()
            self.assertEqual(cfg.submit_timeout_sec, 180.0)
            self.assertEqual(cfg.submit_retries, 5)

    def test_submit_speakers_retries_on_read_timeout_then_succeeds(self) -> None:
        worker = self._make_worker(
            ONTHERECORD_API_URL="https://example.invalid",
            SUBMIT_TIMEOUT_SEC="120",
            SUBMIT_RETRIES="3",
        )
        ok_resp = MagicMock()
        ok_resp.status_code = 200
        ok_resp.raise_for_status.return_value = None

        worker.session.post = MagicMock(  # type: ignore[method-assign]
            side_effect=[requests.ReadTimeout("read timed out"), ok_resp]
        )

        worker.submit_speakers("chunk-1", {"worker_id": "diar-3"})
        self.assertEqual(worker.session.post.call_count, 2)
        _, kwargs = worker.session.post.call_args
        self.assertEqual(kwargs["timeout"], 120.0)

    def test_submit_speakers_retries_on_504_then_succeeds(self) -> None:
        worker = self._make_worker(
            ONTHERECORD_API_URL="https://example.invalid",
            SUBMIT_RETRIES="3",
        )
        gw_timeout = MagicMock()
        gw_timeout.status_code = 504
        gw_timeout.raise_for_status.side_effect = requests.HTTPError("504 Gateway Timeout")

        ok_resp = MagicMock()
        ok_resp.status_code = 200
        ok_resp.raise_for_status.return_value = None

        worker.session.post = MagicMock(side_effect=[gw_timeout, ok_resp])  # type: ignore[method-assign]

        worker.submit_speakers("chunk-2", {"worker_id": "diar-3"})
        self.assertEqual(worker.session.post.call_count, 2)

    def test_submit_speakers_does_not_retry_on_400(self) -> None:
        worker = self._make_worker(
            ONTHERECORD_API_URL="https://example.invalid",
            SUBMIT_RETRIES="3",
        )
        bad_req = MagicMock()
        bad_req.status_code = 400
        bad_req.raise_for_status.side_effect = requests.HTTPError("400 Bad Request")

        worker.session.post = MagicMock(return_value=bad_req)  # type: ignore[method-assign]

        with self.assertRaises(requests.HTTPError):
            worker.submit_speakers("chunk-3", {"worker_id": "diar-3"})
        self.assertEqual(worker.session.post.call_count, 1)

    def test_submit_speakers_raises_after_exhausting_retries(self) -> None:
        worker = self._make_worker(
            ONTHERECORD_API_URL="https://example.invalid",
            SUBMIT_RETRIES="2",
        )
        worker.session.post = MagicMock(  # type: ignore[method-assign]
            side_effect=requests.ReadTimeout("read timed out")
        )

        with self.assertRaises(requests.ReadTimeout):
            worker.submit_speakers("chunk-4", {"worker_id": "diar-3"})
        self.assertEqual(worker.session.post.call_count, 2)


if __name__ == "__main__":
    unittest.main()
