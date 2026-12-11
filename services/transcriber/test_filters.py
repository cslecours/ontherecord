import unittest

from filters import FilterConfig, RawSegment, filter_segments, rejection_reason


class TestHallucinationFilters(unittest.TestCase):
    def test_drops_classic_boilerplate_hallucinations(self) -> None:
        cases = [
            "Sous-titrage ST' 501",
            "Sous-titrage ST’ 501.",
            "Sous-titrage Exemple Média",
            "Sous-titres réalisés par la communauté",
            "Merci d'avoir regardé cette vidéo !",
            "N'oubliez pas de vous abonner à la chaîne.",
            "Thanks for watching!",
            "Thank you for watching this video.",
            "Please subscribe",
            "Subtitles by Example Captions",
            "Untertitel der Community",
            "www.example.com",
        ]
        for txt in cases:
            with self.subTest(text=txt):
                seg = RawSegment(start=0.0, end=2.0, text=txt)
                self.assertIsNotNone(rejection_reason(seg), f"Expected drop for {txt!r}")

    def test_preserves_real_radio_speech_with_similar_words(self) -> None:
        cases = [
            "On a parlé avec un journaliste ce matin.",
            "Merci d'avoir écouté l'émission aujourd'hui, on se retrouve demain.",
            "Le projet de sous-titrage en direct coûte deux millions de dollars.",
            "Sous-titrage est un outil très utile pour l'accessibilité.",
            "Si vous voulez vous abonner au journal papier, visitez le kiosque.",
            "Bonjour tout le monde, bienvenue à l'émission.",
            "Oui.",
        ]
        for txt in cases:
            with self.subTest(text=txt):
                seg = RawSegment(start=0.0, end=3.0, text=txt)
                self.assertIsNone(rejection_reason(seg), f"Unexpectedly dropped {txt!r}")

    def test_language_agnostic_confidence_thresholds(self) -> None:
        # High no_speech_prob + mediocre logprob -> drop
        self.assertIsNotNone(
            rejection_reason(RawSegment(0, 2, "Bonjour", avg_logprob=-0.75, no_speech_prob=0.68))
        )
        # Very high no_speech_prob -> drop unconditionally
        self.assertIsNotNone(
            rejection_reason(RawSegment(0, 2, "Bonjour", avg_logprob=-0.2, no_speech_prob=0.85))
        )
        # Moderate no_speech_prob over music bed, but high-confidence logprob -> keep
        self.assertIsNone(
            rejection_reason(RawSegment(0, 2, "Bienvenue au micro.", avg_logprob=-0.22, no_speech_prob=0.65))
        )
        # Very low avg_logprob -> drop
        self.assertIsNotNone(
            rejection_reason(RawSegment(0, 2, "Mumble garbled", avg_logprob=-1.35, no_speech_prob=0.1))
        )
        # High compression ratio -> drop
        self.assertIsNotNone(
            rejection_reason(RawSegment(0, 5, "Normal text", compression_ratio=2.8))
        )

    def test_non_speech_tags_and_punctuation(self) -> None:
        for txt in ("...", "♪", "[Music]", "(musique)", "[BLANK_AUDIO]", "♪ ♪", "(applaudissements) [rires]"):
            with self.subTest(text=txt):
                self.assertIsNotNone(rejection_reason(RawSegment(0, 1, txt)))

        # Real speech with an inline parenthetical should be kept
        self.assertIsNone(rejection_reason(RawSegment(0, 3, "C'est drôle (rires) mais vrai.")))

    def test_runaway_repetition_and_zlib_fallback(self) -> None:
        self.assertIsNotNone(
            rejection_reason(RawSegment(0, 5, "merci merci merci merci merci"))
        )
        self.assertIsNotNone(
            rejection_reason(
                RawSegment(0, 8, "c'est bon c'est bon c'est bon c'est bon c'est bon")
            )
        )
        # Works even without backend-provided compression_ratio (OpenVINO path)
        long_loop = "les nouvelles de la journée " * 8
        self.assertIsNotNone(rejection_reason(RawSegment(0, 12, long_loop)))

    def test_filter_segments_collapses_consecutive_identical_loops(self) -> None:
        segs = [
            RawSegment(0, 1, "Oui."),
            RawSegment(1, 2, "Oui."),  # 2nd kept
            RawSegment(2, 3, "Oui."),  # 3rd dropped
            RawSegment(3, 4, "Oui."),  # 4th dropped
            RawSegment(4, 6, "Sous-titrage ST' 501"),  # dropped
            RawSegment(6, 9, "On continue la discussion."),  # kept
        ]
        kept, dropped = filter_segments(segs)
        self.assertEqual(dropped, 3)
        self.assertEqual([s.text for s in kept], ["Oui.", "Oui.", "On continue la discussion."])

    def test_custom_extra_boilerplate(self) -> None:
        cfg = FilterConfig(extra_boilerplate=("Station Alpha Jingle",))
        kept, dropped = filter_segments(
            [RawSegment(0, 2, "Station Alpha Jingle."), RawSegment(2, 5, "Bonjour à tous.")],
            cfg,
        )
        self.assertEqual(dropped, 1)
        self.assertEqual([s.text for s in kept], ["Bonjour à tous."])


if __name__ == "__main__":
    unittest.main()
