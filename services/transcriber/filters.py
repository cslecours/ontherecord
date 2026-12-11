"""Whisper hallucination and non-speech segment filtering."""

from __future__ import annotations

import re
import unicodedata
import zlib
from dataclasses import dataclass
from typing import Iterable, List, Optional, Sequence


@dataclass(frozen=True)
class RawSegment:
    start: float
    end: float
    text: str
    avg_logprob: Optional[float] = None
    no_speech_prob: Optional[float] = None
    compression_ratio: Optional[float] = None


@dataclass(frozen=True)
class FilterConfig:
    no_speech_threshold: float = 0.60
    no_speech_hard_threshold: float = 0.82
    no_speech_logprob_ceiling: float = -0.50
    min_avg_logprob: float = -1.20
    max_compression_ratio: float = 2.40
    extra_boilerplate: Sequence[str] = ()


_NON_SPEECH_TAG_RE = re.compile(
    r"^(?:\s*(?:\[[^\]]{1,48}\]|\([^)]{1,48}\)|\*[^*]{1,48}\*|[♪♫]+))+\s*$"
)
_HAS_ALNUM_RE = re.compile(r"[^\W_]", re.UNICODE)
_WORD_RE = re.compile(r"[^\W_]+", re.UNICODE)

# Matched against full accent-folded, lowercased segments.
_BOILERPLATE_REGEXES: Sequence[re.Pattern[str]] = (
    re.compile(
        r"^sous[\s-]*titr(?:age|es?)\s+(?!est\b|sont\b|a\b|etait\b|sera\b|pour\b|qui\b|que\b).{1,55}$"
    ),
    re.compile(r"^st['\s]*\d{3}$"),
    re.compile(r"^(?:merci\s+d['\s]*avoir\s+regarde(?:\s+cette\s+video)?(?:\s+et\s+a\s+bientot)?)$"),
    re.compile(r"^(?:n['\s]*oubliez\s+pas\s+de\s+vous\s+abonner(?:\s+a\s+la\s+chaine)?)$"),
    re.compile(r"^(?:abonnez[\s-]*vous(?:\s+a\s+la\s+chaine)?)$"),
    re.compile(r"^(?:thank(?:s|\s+you)\s+for\s+watching(?:\s+this\s+video)?)$"),
    re.compile(r"^(?:please\s+subscribe|like\s+and\s+subscribe|don['\s]*t\s+forget\s+to\s+subscribe)$"),
    re.compile(r"^(?:subtitles?|captions?|closed\s+captions?|transcribed)\s+(?:by|provided\s+by)\b.{0,60}$"),
    re.compile(r"^(?:subtitulos?\s+(?:por|realizados?\s+por)|untertitel\s+(?:von|der))\b.{0,60}$"),
    re.compile(r"^gracias\s+por\s+ver(?:\s+este\s+video)?$"),
    re.compile(r"^(?:https?://|www\.)\S+$"),
)


def normalize_for_match(text: str) -> str:
    """Accent-fold, lowercase, normalize apostrophes/punctuation, and collapse spaces."""
    nfd = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    lowered = stripped.lower()
    # Normalize curly apostrophes/dashes and strip surrounding punctuation
    lowered = lowered.replace("\u2019", "'").replace("\u2018", "'").replace("\u2013", "-").replace("\u2014", "-")
    lowered = re.sub(r"[^\w\s'.:/-]", " ", lowered)
    lowered = re.sub(r"\s+", " ", lowered).strip(" .!?,;:-'")
    return lowered


def text_compression_ratio(text: str) -> float:
    encoded = text.encode("utf-8")
    if not encoded:
        return 1.0
    return len(encoded) / max(1, len(zlib.compress(encoded)))


def has_runaway_repetition(text: str) -> bool:
    """Detect Whisper looping on the same word or short phrase (language-agnostic)."""
    words = [w.lower() for w in _WORD_RE.findall(text)]
    if len(words) < 5:
        return False

    # 1. Single word repeated >= 5 times consecutively
    run = 1
    for i in range(1, len(words)):
        if words[i] == words[i - 1]:
            run += 1
            if run >= 5:
                return True
        else:
            run = 1

    # 2. Short n-gram (2..5 words) repeated >= 4 times consecutively
    for n in (2, 3, 4, 5):
        if len(words) < n * 4:
            continue
        i = 0
        while i <= len(words) - n * 4:
            gram = words[i : i + n]
            reps = 1
            j = i + n
            while j + n <= len(words) and words[j : j + n] == gram:
                reps += 1
                j += n
            if reps >= 4:
                return True
            i += 1

    return False


def is_boilerplate_hallucination(text: str, extra_normalized: Sequence[str] = ()) -> bool:
    norm = normalize_for_match(text)
    if not norm:
        return True
    if norm in extra_normalized:
        return True
    if len(norm) <= 100:
        for pat in _BOILERPLATE_REGEXES:
            if pat.match(norm):
                return True
    return False


def rejection_reason(
    seg: RawSegment,
    cfg: FilterConfig = FilterConfig(),
    extra_normalized: Sequence[str] = (),
) -> Optional[str]:
    """Return a short reason string if seg should be dropped, or None to keep it."""
    txt = (seg.text or "").strip()
    if not txt:
        return "empty"

    if not _HAS_ALNUM_RE.search(txt):
        return "punctuation_only"

    if _NON_SPEECH_TAG_RE.match(txt):
        return "non_speech_tag"

    # Acoustic / decoding confidence gates (language-agnostic)
    if seg.no_speech_prob is not None:
        if seg.no_speech_prob >= cfg.no_speech_hard_threshold:
            return f"no_speech_prob={seg.no_speech_prob:.2f}"
        if (
            seg.no_speech_prob >= cfg.no_speech_threshold
            and (seg.avg_logprob is None or seg.avg_logprob < cfg.no_speech_logprob_ceiling)
        ):
            return f"no_speech_prob={seg.no_speech_prob:.2f}"

    if seg.avg_logprob is not None and seg.avg_logprob < cfg.min_avg_logprob:
        return f"avg_logprob={seg.avg_logprob:.2f}"

    comp = seg.compression_ratio
    if comp is None and len(txt) >= 60:
        comp = text_compression_ratio(txt)
    if comp is not None and comp > cfg.max_compression_ratio:
        return f"compression_ratio={comp:.2f}"

    if has_runaway_repetition(txt):
        return "repetition_loop"

    if is_boilerplate_hallucination(txt, extra_normalized):
        return "boilerplate_hallucination"

    return None


def filter_segments(
    segments: Iterable[RawSegment],
    cfg: FilterConfig = FilterConfig(),
) -> tuple[List[RawSegment], int]:
    """
    Filter hallucinated/non-speech segments and collapse consecutive identical loops
    (3+ identical normalized segments in a row). Returns (kept_segments, dropped_count).
    """
    extra_norm = tuple(
        n for p in cfg.extra_boilerplate if (n := normalize_for_match(p))
    )
    kept: List[RawSegment] = []
    dropped = 0
    prev_norm = ""
    consecutive_same = 0

    for seg in segments:
        if rejection_reason(seg, cfg, extra_norm) is not None:
            dropped += 1
            continue

        norm = normalize_for_match(seg.text)
        if norm and norm == prev_norm:
            consecutive_same += 1
            # Keep at most 2 consecutive identical segments (e.g. a real "Oui. Oui."),
            # drop 3rd+ identical repeats typical of music/loop hallucinations.
            if consecutive_same >= 3:
                dropped += 1
                continue
        else:
            prev_norm = norm
            consecutive_same = 1

        kept.append(seg)

    return kept, dropped
