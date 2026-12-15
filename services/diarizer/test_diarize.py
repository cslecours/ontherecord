import unittest
import numpy as np

from diarize import (
    cluster_segment_embeddings,
    l2_normalize,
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

    def test_cluster_segment_embeddings_groups_voices_and_inherits_short_segs(self) -> None:
        segments = [
            {"id": 1, "start_sec": 0.0, "end_sec": 5.0},
            {"id": 2, "start_sec": 5.2, "end_sec": 5.7},  # short <0.8s, should inherit from seg 1
            {"id": 3, "start_sec": 6.0, "end_sec": 10.0},
            {"id": 4, "start_sec": 10.5, "end_sec": 15.0},
            {"id": 5, "start_sec": 30.0, "end_sec": 30.4},  # isolated short seg, stays unassigned
        ]
        seg_embs = {
            1: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            3: np.array([0.0, 1.0, 0.0], dtype=np.float32),
            4: np.array([0.96, 0.28, 0.0], dtype=np.float32),  # same speaker as seg 1
        }
        profiles, assignments = cluster_segment_embeddings(segments, seg_embs, similarity_threshold=0.62)
        self.assertEqual(len(profiles), 2)
        # Largest speaker (seg 1 + seg 4 = 9.5s) is SPK_0
        self.assertEqual(profiles[0].local_id, "SPK_0")
        self.assertAlmostEqual(profiles[0].speech_sec, 9.5, places=1)
        by_id = {a["segment_id"]: a["local_speaker"] for a in assignments}
        self.assertEqual(by_id[1], "SPK_0")
        self.assertEqual(by_id[2], "SPK_0")
        self.assertEqual(by_id[4], "SPK_0")
        self.assertEqual(by_id[3], "SPK_1")
        self.assertNotIn(5, by_id)


if __name__ == "__main__":
    unittest.main()
