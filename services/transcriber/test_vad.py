import unittest

import numpy as np

from vad import SAMPLE_RATE, pack_speech_windows


class TestVADWindowPacking(unittest.TestCase):
    def test_packs_fragmented_spans_into_fewer_windows(self) -> None:
        # 10 short 4s utterances separated by 5s gaps (90s span, 40s speech)
        spans = [(i * 9.0, i * 9.0 + 4.0) for i in range(10)]
        packed = pack_speech_windows(spans, max_window_sec=29.0, separator_sec=0.25)

        # 6 spans fit in window 1: 6*4 + 5*0.25 = 25.25s <= 29s; 7th would be 29.5s > 29s.
        # Remaining 4 spans fit in window 2: 4*4 + 3*0.25 = 16.75s <= 29s.
        self.assertEqual(len(packed), 2)
        self.assertEqual(len(packed[0].slices), 6)
        self.assertEqual(len(packed[1].slices), 4)
        self.assertAlmostEqual(packed[0].duration, 25.25, places=3)
        self.assertAlmostEqual(packed[1].duration, 16.75, places=3)

    def test_build_audio_preserves_samples_and_zero_separators(self) -> None:
        # 12 seconds of identifiable audio: span 1 = 1.0..3.0 filled with 0.5, span 2 = 8.0..10.0 filled with -0.25
        samples = np.zeros(12 * SAMPLE_RATE, dtype=np.float32)
        samples[1 * SAMPLE_RATE : 3 * SAMPLE_RATE] = 0.5
        samples[8 * SAMPLE_RATE : 10 * SAMPLE_RATE] = -0.25

        packed = pack_speech_windows([(1.0, 3.0), (8.0, 10.0)], max_window_sec=29.0, separator_sec=0.25)
        self.assertEqual(len(packed), 1)
        buf = packed[0].build_audio(samples, SAMPLE_RATE)

        self.assertEqual(buf.dtype, np.float32)
        self.assertTrue(buf.flags["C_CONTIGUOUS"])
        self.assertEqual(len(buf), int(round(4.25 * SAMPLE_RATE)))
        self.assertTrue(np.allclose(buf[: 2 * SAMPLE_RATE], 0.5))
        self.assertTrue(np.allclose(buf[2 * SAMPLE_RATE : int(2.25 * SAMPLE_RATE)], 0.0))
        self.assertTrue(np.allclose(buf[int(2.25 * SAMPLE_RATE) :], -0.25))

    def test_map_segment_exact_within_slices(self) -> None:
        packed = pack_speech_windows([(10.0, 14.0), (60.0, 65.0)], max_window_sec=29.0, separator_sec=0.25)
        pwin = packed[0]

        # Segment inside first slice [1.0, 3.5] -> [11.0, 13.5]
        s, e = pwin.map_segment(1.0, 3.5)
        self.assertAlmostEqual(s, 11.0, places=3)
        self.assertAlmostEqual(e, 13.5, places=3)

        # Segment inside second slice [4.25 + 1.0, 4.25 + 4.0] -> [61.0, 64.0]
        s, e = pwin.map_segment(5.25, 8.25)
        self.assertAlmostEqual(s, 61.0, places=3)
        self.assertAlmostEqual(e, 64.0, places=3)

    def test_map_segment_straddling_large_stripped_gap_anchors_to_dominant_slice(self) -> None:
        # 46s of stripped music between slice 0 (10..14) and slice 1 (60..66)
        packed = pack_speech_windows([(10.0, 14.0), (60.0, 66.0)], max_window_sec=29.0, separator_sec=0.25)
        pwin = packed[0]

        # Whisper segment [3.9, 7.5] overlaps slice 0 by 0.1s and slice 1 by 3.25s -> anchor to slice 1 (60..63.25)
        s, e = pwin.map_segment(3.9, 7.5)
        self.assertAlmostEqual(s, 60.0, places=3)
        self.assertAlmostEqual(e, 63.25, places=3)

    def test_splits_span_longer_than_max_window(self) -> None:
        packed = pack_speech_windows([(0.0, 60.0)], max_window_sec=29.0, separator_sec=0.25)
        self.assertEqual(len(packed), 3)
        self.assertAlmostEqual(packed[0].duration, 29.0, places=3)
        self.assertAlmostEqual(packed[1].duration, 29.0, places=3)
        self.assertAlmostEqual(packed[2].duration, 2.0, places=3)


if __name__ == "__main__":
    unittest.main()
