import unittest
import numpy as np

from diarize import (
    SpeakerTurn,
    assign_speakers_to_segments,
    l2_normalize,
    select_clean_spans,
    weighted_average_embeddings,
)


class DiarizeHelpersTest(unittest.TestCase):
    def test_l2_normalize(self) -> None:
        v = l2_normalize(np.array([3.0, 4.0], dtype=np.float32))
        self.assertIsNotNone(v)
        assert v is not None
        self.assertAlmostEqual(float(np.linalg.norm(v)), 1.0, places=5)
        self.assertAlmostEqual(float(v[0]), 0.6, places=5)
        self.assertAlmostEqual(float(v[1]), 0.8, places=5)
        self.assertIsNone(l2_normalize(np.zeros(4, dtype=np.float32)))

    def test_weighted_average_embeddings(self) -> None:
        v1 = np.array([1.0, 0.0, 0.0], dtype=np.float32)
        v2 = np.array([0.0, 1.0, 0.0], dtype=np.float32)
        avg = weighted_average_embeddings([v1, v2], [3.0, 1.0])
        self.assertIsNotNone(avg)
        assert avg is not None
        self.assertEqual(len(avg), 3)
        self.assertGreater(avg[0], avg[1])
        self.assertAlmostEqual(float(np.linalg.norm(avg)), 1.0, places=4)

    def test_assign_speakers_to_segments(self) -> None:
        turns = [
            SpeakerTurn(start=0.0, end=5.0, speaker="SPK_0"),
            SpeakerTurn(start=5.2, end=12.0, speaker="SPK_1"),
        ]
        segments = [
            {"id": 10, "start_sec": 0.2, "end_sec": 4.8},
            {"id": 11, "start_sec": 4.7, "end_sec": 9.0},
            {"id": 12, "start_sec": 15.0, "end_sec": 18.0},
        ]
        out = assign_speakers_to_segments(segments, turns)
        self.assertEqual(
            out,
            [
                {"segment_id": 10, "local_speaker": "SPK_0"},
                {"segment_id": 11, "local_speaker": "SPK_1"},
            ],
        )

    def test_select_clean_spans_strips_overlap(self) -> None:
        turns = [
            SpeakerTurn(start=0.0, end=6.0, speaker="SPK_0"),
            SpeakerTurn(start=2.0, end=4.0, speaker="SPK_1"),
        ]
        spans = select_clean_spans(turns, "SPK_0", min_span_sec=1.5)
        self.assertEqual(len(spans), 2)
        self.assertIn((0.0, 2.0), spans)
        self.assertIn((4.0, 6.0), spans)


if __name__ == "__main__":
    unittest.main()
