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

    def test_sequence_smoothing_absorbs_noisy_mid_turn_segment(self) -> None:
        # Host speaks seg 1 & 3; seg 2 is a noisy 1.2s host utterance (cos=0.52 < 0.62).
        segments = [
            {"id": 1, "start_sec": 0.0, "end_sec": 5.0},
            {"id": 2, "start_sec": 5.2, "end_sec": 6.4},
            {"id": 3, "start_sec": 6.6, "end_sec": 11.6},
        ]
        seg_embs = {
            1: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            2: np.array([0.52, 0.854, 0.0], dtype=np.float32),
            3: np.array([0.99, 0.141, 0.0], dtype=np.float32),
        }

        # Pure AHC without sequence smoothing splits the noisy segment into SPK_1.
        raw_profiles, _ = cluster_segment_embeddings(
            segments, seg_embs, similarity_threshold=0.62, sequence_smoothing=False
        )
        self.assertEqual(len(raw_profiles), 2)

        # With HMM/Viterbi sequence smoothing, all 3 segments stay unified as SPK_0
        # and the final voiceprint remains clean (excludes the noisy <1.5s segment).
        profiles, assignments = cluster_segment_embeddings(
            segments, seg_embs, similarity_threshold=0.62, sequence_smoothing=True
        )
        self.assertEqual(len(profiles), 1)
        self.assertEqual(len(assignments), 3)
        self.assertTrue(all(a["local_speaker"] == "SPK_0" for a in assignments))
        vp = np.asarray(profiles[0].embedding, dtype=np.float32)
        self.assertGreater(float(np.dot(vp, np.array([1.0, 0.0, 0.0]))), 0.98)

    def test_sequence_smoothing_prevents_flicker_on_ambiguous_short_segment(self) -> None:
        # Seg 2 (1.5s) is slightly closer to B (0.58) than A (0.52), but tightly sandwiched by A.
        segments = [
            {"id": 1, "start_sec": 0.0, "end_sec": 5.0},
            {"id": 2, "start_sec": 5.2, "end_sec": 6.7},
            {"id": 3, "start_sec": 6.9, "end_sec": 11.9},
            {"id": 4, "start_sec": 15.0, "end_sec": 20.0},
            {"id": 5, "start_sec": 20.2, "end_sec": 25.2},
        ]
        seg_embs = {
            1: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            2: np.array([0.52, 0.58, 0.627], dtype=np.float32),
            3: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            4: np.array([0.0, 1.0, 0.0], dtype=np.float32),
            5: np.array([0.0, 1.0, 0.0], dtype=np.float32),
        }
        profiles, assignments = cluster_segment_embeddings(
            segments, seg_embs, similarity_threshold=0.62, sequence_smoothing=True
        )
        self.assertEqual(len(profiles), 2)
        by_id = {a["segment_id"]: a["local_speaker"] for a in assignments}
        self.assertEqual(by_id[1], by_id[2])
        self.assertEqual(by_id[2], by_id[3])
        self.assertEqual(by_id[4], by_id[5])
        self.assertNotEqual(by_id[1], by_id[4])

    def test_sequence_smoothing_preserves_genuine_short_interjection_and_guest_turn(self) -> None:
        # Distinct 1.5s interjection by known co-host B and 6s one-off guest C must remain distinct.
        segments = [
            {"id": 1, "start_sec": 0.0, "end_sec": 5.0},
            {"id": 2, "start_sec": 5.2, "end_sec": 6.7},
            {"id": 3, "start_sec": 6.9, "end_sec": 11.9},
            {"id": 4, "start_sec": 12.2, "end_sec": 18.2},
            {"id": 5, "start_sec": 18.5, "end_sec": 23.5},
            {"id": 6, "start_sec": 24.0, "end_sec": 29.0},
        ]
        seg_embs = {
            1: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            2: np.array([0.15, 0.988, 0.0], dtype=np.float32),
            3: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            4: np.array([0.10, 0.10, 0.99], dtype=np.float32),
            5: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            6: np.array([0.15, 0.988, 0.0], dtype=np.float32),
        }
        profiles, assignments = cluster_segment_embeddings(
            segments, seg_embs, similarity_threshold=0.62, sequence_smoothing=True
        )
        self.assertEqual(len(profiles), 3)
        by_id = {a["segment_id"]: a["local_speaker"] for a in assignments}
        self.assertEqual(by_id[1], by_id[3])
        self.assertEqual(by_id[3], by_id[5])
        self.assertEqual(by_id[2], by_id[6])
        self.assertEqual(len({by_id[1], by_id[2], by_id[4]}), 3)

    def test_sequence_smoothing_allows_switch_after_long_pause(self) -> None:
        # After 6s pauses, transition penalty decays so a distinct speaker (cos=0.50) stays separate.
        segments = [
            {"id": 1, "start_sec": 0.0, "end_sec": 5.0},
            {"id": 2, "start_sec": 11.0, "end_sec": 15.0},
            {"id": 3, "start_sec": 21.0, "end_sec": 26.0},
        ]
        seg_embs = {
            1: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            2: np.array([0.50, 0.866, 0.0], dtype=np.float32),
            3: np.array([1.0, 0.0, 0.0], dtype=np.float32),
        }
        profiles, assignments = cluster_segment_embeddings(
            segments, seg_embs, similarity_threshold=0.62, sequence_smoothing=True
        )
        self.assertEqual(len(profiles), 2)
        by_id = {a["segment_id"]: a["local_speaker"] for a in assignments}
        self.assertEqual(by_id[1], by_id[3])
        self.assertNotEqual(by_id[1], by_id[2])

    def test_short_unembedded_segment_sandwiched_by_same_speaker_inherits(self) -> None:
        segments = [
            {"id": 1, "start_sec": 0.0, "end_sec": 4.0},
            {"id": 2, "start_sec": 5.8, "end_sec": 6.2},  # gap 1.8s on both sides, sandwiched by SPK_0
            {"id": 3, "start_sec": 8.0, "end_sec": 12.0},
        ]
        seg_embs = {
            1: np.array([1.0, 0.0, 0.0], dtype=np.float32),
            3: np.array([0.99, 0.14, 0.0], dtype=np.float32),
        }
        profiles, assignments = cluster_segment_embeddings(
            segments, seg_embs, similarity_threshold=0.62, max_inherit_gap_sec=1.5
        )
        self.assertEqual(len(profiles), 1)
        by_id = {a["segment_id"]: a["local_speaker"] for a in assignments}
        self.assertEqual(by_id[2], "SPK_0")


if __name__ == "__main__":
    unittest.main()
