import os
import unittest
from datetime import datetime
from unittest.mock import MagicMock, patch
from zoneinfo import ZoneInfo

from bench import compute_wer, format_compare_summary
from worker import (
    TranscriberWorker,
    WorkerConfig,
    build_glossary_prompt,
    build_presence_payload,
    detect_backend,
    host_load_too_high,
    in_blackout_window,
    normalize_lang_code,
    openvino_language_token,
)


class TestWorkerHelpers(unittest.TestCase):
    def test_detect_backend_env_override(self) -> None:
        with patch.dict(os.environ, {"WHISPER_BACKEND": "mlx", "WHISPER_SERVER_URL": ""}, clear=False):
            self.assertEqual(detect_backend(), "mlx")
        with patch.dict(os.environ, {"WHISPER_BACKEND": "openvino", "WHISPER_SERVER_URL": ""}, clear=False):
            self.assertEqual(detect_backend(), "openvino")
        with patch.dict(
            os.environ,
            {"WHISPER_BACKEND": "auto", "WHISPER_SERVER_URL": "http://127.0.0.1:8178/inference"},
            clear=False,
        ):
            self.assertEqual(detect_backend(), "whisper_server")

    def test_normalize_lang_code(self) -> None:
        self.assertEqual(normalize_lang_code("<|fr|>"), "fr")
        self.assertEqual(normalize_lang_code(" EN "), "en")
        self.assertIsNone(normalize_lang_code("auto"))
        self.assertIsNone(normalize_lang_code(""))

    def test_openvino_language_token(self) -> None:
        self.assertIsNone(openvino_language_token(""))
        self.assertEqual(openvino_language_token("<|en|>"), "<|en|>")
        self.assertEqual(openvino_language_token(" FR "), "<|fr|>")
        self.assertIsNone(openvino_language_token("auto"))
        self.assertIsNone(openvino_language_token("<|auto|>"))

    def test_in_blackout_window_same_day_daily_and_overnight(self) -> None:
        tz = ZoneInfo("America/Toronto")
        # Sunday 2026-06-14 01:30 EDT -> inside "sun 01:00-02:45"
        sun_inside = datetime(2026, 6, 14, 1, 30, tzinfo=tz)
        sun_outside = datetime(2026, 6, 14, 3, 0, tzinfo=tz)
        mon_same_hour = datetime(2026, 6, 15, 1, 30, tzinfo=tz)

        self.assertTrue(in_blackout_window("sun 01:00-02:45", "America/Toronto", sun_inside))
        self.assertFalse(in_blackout_window("sun 01:00-02:45", "America/Toronto", sun_outside))
        self.assertFalse(in_blackout_window("sun 01:00-02:45", "America/Toronto", mon_same_hour))
        self.assertTrue(in_blackout_window("daily 01:00-02:00", "America/Toronto", mon_same_hour))

        # Overnight span: daily 23:30-01:45
        late_night = datetime(2026, 6, 15, 23, 45, tzinfo=tz)
        self.assertTrue(in_blackout_window("daily 23:30-01:45", "America/Toronto", late_night))
        self.assertTrue(in_blackout_window("daily 23:30-01:45", "America/Toronto", mon_same_hour))
        self.assertFalse(in_blackout_window("daily 23:30-01:45", "America/Toronto", sun_outside))
        self.assertFalse(in_blackout_window("malformed, bad 99:aa-bb:cc", "America/Toronto", sun_inside))

    def test_host_load_too_high(self) -> None:
        with patch("worker.current_host_load", return_value=3.25):
            busy, load5 = host_load_too_high(2.5)
            self.assertTrue(busy)
            self.assertAlmostEqual(load5, 3.25)

            busy_off, _ = host_load_too_high(0.0)
            self.assertFalse(busy_off)

            busy_ok, _ = host_load_too_high(4.0)
            self.assertFalse(busy_ok)

    def test_build_glossary_prompt_respects_max_chars(self) -> None:
        terms = ["François Legault", "Hydro-Québec", " ", "Centre Bell", "Radio-Canada"]
        prompt = build_glossary_prompt(terms, max_chars=35)
        self.assertEqual(prompt, "François Legault, Hydro-Québec")

    def test_presence_payload_and_ping_throttling(self) -> None:
        with patch.dict(
            os.environ,
            {
                "WHISPER_BACKEND": "openvino",
                "WORKER_ID": "nas-igpu",
                "ONTHERECORD_API_URL": "http://web:8080",
                "PING_INTERVAL_SEC": "60",
            },
            clear=False,
        ):
            cfg = WorkerConfig()
            payload = build_presence_payload(
                cfg,
                state="load_throttled",
                detail="load 3.40 > 2.50",
                current_chunk_id="chunk-should-be-cleared",
                host_load=3.4,
            )
            self.assertEqual(payload["worker_id"], "nas-igpu")
            self.assertEqual(payload["backend"], "openvino")
            self.assertEqual(payload["state"], "load_throttled")
            self.assertEqual(payload["current_chunk_id"], "")
            self.assertAlmostEqual(payload["host_load"], 3.4)

            worker = TranscriberWorker(cfg)
            resp = MagicMock()
            resp.raise_for_status.return_value = None
            worker.session.post = MagicMock(return_value=resp)

            # First idle ping sends; immediate duplicate idle ping is throttled.
            self.assertTrue(worker.ping_presence("idle", host_load=0.5))
            self.assertFalse(worker.ping_presence("idle", host_load=0.5))
            self.assertEqual(worker.session.post.call_count, 1)

            # State change sends immediately even within ping interval.
            self.assertTrue(worker.ping_presence("working", detail="claimed", current_chunk_id="c1", host_load=0.8))
            self.assertEqual(worker.session.post.call_count, 2)
            sent_json = worker.session.post.call_args.kwargs["json"]
            self.assertEqual(sent_json["current_chunk_id"], "c1")


class TestBenchMetrics(unittest.TestCase):
    def test_compute_wer_accent_and_punctuation_insensitive(self) -> None:
        ref = "Bonjour à tous, entrevue avec François Legault!"
        hyp = "bonjour a tous entrevue avec francois legault"
        self.assertEqual(compute_wer(ref, hyp), 0.0)

        hyp_one_sub = "bonjour a tous entrevue avec francois legau"
        self.assertAlmostEqual(compute_wer(ref, hyp_one_sub), 1 / 7, places=4)

    def test_format_compare_summary(self) -> None:
        base = {
            "backend": "openvino",
            "model": "int8",
            "device": "GPU",
            "speed_rt": 2.5,
            "transcribe_sec": 360.0,
            "packed_windows": 24,
            "segments_kept": 120,
            "segments_filtered": 4,
            "peak_rss_mb": 950.0,
            "wer": 0.085,
        }
        cur = dict(base, speed_rt=3.75, transcribe_sec=240.0, packed_windows=18, wer=0.072)
        summary = format_compare_summary(cur, base)
        self.assertIn("2.5 -> 3.75 (+1.25x)", summary)
        self.assertIn("24 -> 18 (-6)", summary)
        self.assertIn("0.085 -> 0.072 (-0.0130)", summary)


if __name__ == "__main__":
    unittest.main()
