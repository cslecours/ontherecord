"""
Pure-ONNX speaker diarization and voiceprint extraction using sherpa-onnx (zero PyTorch).

Models (auto-downloaded once into MODELS_DIR/diarization/):
  - Segmentation: sherpa-onnx-pyannote-segmentation-3-0 (model.int8.onnx, ~1.5 MB)
  - Voiceprint:   wespeaker_en_voxceleb_resnet34_LM.onnx (256-dim L2 embedding, ~26 MB)
"""

from __future__ import annotations

import logging
import os
import tarfile
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

log = logging.getLogger("diarizer.models")

SAMPLE_RATE = 16000
DEFAULT_SEG_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
    "speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
)
DEFAULT_EMB_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
    "speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx"
)
DEFAULT_EMB_MODEL_NAME = "wespeaker_en_voxceleb_resnet34_LM"


@dataclass(frozen=True)
class SpeakerTurn:
    """One diarized speaker turn inside a chunk (seconds relative to chunk start)."""

    start: float
    end: float
    speaker: str

    @property
    def duration(self) -> float:
        return max(0.0, self.end - self.start)


@dataclass(frozen=True)
class LocalSpeakerProfile:
    """One local speaker cluster with its L2-normalized chunk voiceprint."""

    local_id: str
    speech_sec: float
    embedding: List[float]


@dataclass
class DiarizationResult:
    """Full per-chunk diarization output."""

    embedding_model: str
    turns: List[SpeakerTurn] = field(default_factory=list)
    speakers: List[LocalSpeakerProfile] = field(default_factory=list)


def l2_normalize(vec: np.ndarray) -> Optional[np.ndarray]:
    arr = np.asarray(vec, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return None
    norm = float(np.linalg.norm(arr))
    if not np.isfinite(norm) or norm <= 0.0:
        return None
    return arr / norm


def weighted_average_embeddings(
    embeddings: Sequence[np.ndarray], weights: Sequence[float]
) -> Optional[List[float]]:
    if not embeddings:
        return None
    dim = int(embeddings[0].size)
    if dim == 0:
        return None
    acc = np.zeros(dim, dtype=np.float64)
    total_w = 0.0
    for idx, vec in enumerate(embeddings):
        v = l2_normalize(vec)
        if v is None or v.size != dim:
            continue
        w = float(weights[idx]) if idx < len(weights) and weights[idx] > 0 else 1.0
        acc += v.astype(np.float64) * w
        total_w += w
    if total_w <= 0.0:
        return None
    mean = l2_normalize((acc / total_w).astype(np.float32))
    if mean is None:
        return None
    return [round(float(x), 6) for x in mean.tolist()]


def assign_speakers_to_segments(
    segments: Sequence[Dict[str, float]],
    turns: Sequence[SpeakerTurn],
    min_overlap_sec: float = 0.25,
    min_overlap_ratio: float = 0.25,
) -> List[Dict[str, object]]:
    """Map each transcript segment {id, start_sec, end_sec} to the best overlapping local speaker."""
    assignments: List[Dict[str, object]] = []
    if not segments or not turns:
        return assignments

    for seg in segments:
        seg_id = int(seg["id"])
        s0 = float(seg.get("start_sec", 0.0))
        s1 = float(seg.get("end_sec", s0))
        seg_dur = max(0.0, s1 - s0)

        overlap_by_spk: Dict[str, float] = {}
        for turn in turns:
            if turn.end <= s0 or turn.start >= s1:
                continue
            ov = min(s1, turn.end) - max(s0, turn.start)
            if ov > 0.0:
                overlap_by_spk[turn.speaker] = overlap_by_spk.get(turn.speaker, 0.0) + ov

        if not overlap_by_spk:
            continue

        best_spk, best_ov = max(overlap_by_spk.items(), key=lambda kv: kv[1])
        ratio = (best_ov / seg_dur) if seg_dur > 0 else 1.0
        if best_ov >= min_overlap_sec or ratio >= min_overlap_ratio:
            assignments.append({"segment_id": seg_id, "local_speaker": best_spk})

    return assignments


def select_clean_spans(
    turns: Sequence[SpeakerTurn],
    target_speaker: str,
    min_span_sec: float = 1.5,
    max_total_sec: float = 25.0,
) -> List[Tuple[float, float]]:
    """Select clean, non-overlapping spans for a single local speaker to build a stable voiceprint."""
    own_turns = sorted(
        (t for t in turns if t.speaker == target_speaker and t.duration > 0.0),
        key=lambda t: t.start,
    )
    other_turns = [t for t in turns if t.speaker != target_speaker and t.duration > 0.0]

    clean: List[Tuple[float, float]] = []
    for t in own_turns:
        pieces: List[Tuple[float, float]] = [(t.start, t.end)]
        for ot in other_turns:
            if ot.end <= t.start or ot.start >= t.end:
                continue
            next_pieces: List[Tuple[float, float]] = []
            for p0, p1 in pieces:
                if ot.end <= p0 or ot.start >= p1:
                    next_pieces.append((p0, p1))
                else:
                    if ot.start > p0:
                        next_pieces.append((p0, ot.start))
                    if ot.end < p1:
                        next_pieces.append((ot.end, p1))
            pieces = next_pieces
        for p0, p1 in pieces:
            if (p1 - p0) >= min_span_sec:
                clean.append((p0, p1))

    # Fallback: if speaker was mostly overlapping or short, use their longest raw turns >= 0.8s.
    if not clean:
        clean = [(t.start, t.end) for t in own_turns if t.duration >= 0.8]

    # Prefer longest clean spans first up to max_total_sec.
    clean.sort(key=lambda sp: sp[1] - sp[0], reverse=True)
    selected: List[Tuple[float, float]] = []
    acc = 0.0
    for s0, s1 in clean:
        if acc >= max_total_sec:
            break
        take = min(s1 - s0, max_total_sec - acc)
        if take >= 0.8:
            selected.append((s0, s0 + take))
            acc += take
    return selected


def _download_file(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log.info("Downloading %s -> %s", url, dest)
    urllib.request.urlretrieve(url, tmp)
    tmp.replace(dest)


def ensure_diarization_models(models_dir: Path) -> Tuple[Path, Path]:
    """Ensure Pyannote segmentation and WeSpeaker ONNX models exist locally."""
    diar_dir = models_dir / "diarization"
    diar_dir.mkdir(parents=True, exist_ok=True)

    seg_override = os.getenv("DIARIZE_SEG_MODEL_PATH", "").strip()
    if seg_override:
        seg_path = Path(seg_override)
    else:
        seg_dir = diar_dir / "sherpa-onnx-pyannote-segmentation-3-0"
        seg_int8 = seg_dir / "model.int8.onnx"
        seg_fp32 = seg_dir / "model.onnx"
        if seg_int8.exists():
            seg_path = seg_int8
        elif seg_fp32.exists():
            seg_path = seg_fp32
        else:
            tar_path = diar_dir / "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
            seg_url = os.getenv("DIARIZE_SEG_MODEL_URL", DEFAULT_SEG_URL).strip()
            _download_file(seg_url, tar_path)
            with tarfile.open(tar_path, "r:bz2") as tf:
                tf.extractall(diar_dir)
            tar_path.unlink(missing_ok=True)
            seg_path = seg_int8 if seg_int8.exists() else seg_fp32

    emb_override = os.getenv("DIARIZE_EMB_MODEL_PATH", "").strip()
    if emb_override:
        emb_path = Path(emb_override)
    else:
        emb_path = diar_dir / f"{DEFAULT_EMB_MODEL_NAME}.onnx"
        if not emb_path.exists():
            emb_url = os.getenv("DIARIZE_EMB_MODEL_URL", DEFAULT_EMB_URL).strip()
            _download_file(emb_url, emb_path)

    return seg_path, emb_path


class SpeakerDiarizer:
    """Wrapper around sherpa-onnx OfflineSpeakerDiarization + SpeakerEmbeddingExtractor."""

    def __init__(
        self,
        models_dir: Path,
        num_threads: int = 2,
        cluster_threshold: float = 0.50,
    ) -> None:
        import sherpa_onnx  # type: ignore[import-not-found]

        self.seg_path, self.emb_path = ensure_diarization_models(models_dir)
        self.embedding_model = self.emb_path.stem

        diar_cfg = sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=str(self.seg_path),
                ),
                num_threads=num_threads,
                provider="cpu",
            ),
            embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(self.emb_path),
                num_threads=num_threads,
                provider="cpu",
            ),
            clustering=sherpa_onnx.FastClusteringConfig(
                num_clusters=-1,
                threshold=cluster_threshold,
            ),
            min_duration_on=0.3,
            min_duration_off=0.4,
        )
        if not diar_cfg.validate():
            raise RuntimeError("Invalid sherpa-onnx OfflineSpeakerDiarizationConfig")
        self.diarizer = sherpa_onnx.OfflineSpeakerDiarization(diar_cfg)

        emb_cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(self.emb_path),
            num_threads=num_threads,
            provider="cpu",
        )
        if not emb_cfg.validate():
            raise RuntimeError("Invalid sherpa-onnx SpeakerEmbeddingExtractorConfig")
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(emb_cfg)

    def _extract_span_embedding(
        self, samples_f32: np.ndarray, start_sec: float, end_sec: float, sample_rate: int
    ) -> Optional[np.ndarray]:
        i0 = max(0, int(round(start_sec * sample_rate)))
        i1 = min(len(samples_f32), int(round(end_sec * sample_rate)))
        if i1 - i0 < int(0.6 * sample_rate):
            return None
        stream = self.extractor.create_stream()
        stream.accept_waveform(sample_rate, samples_f32[i0:i1].tolist())
        stream.input_finished()
        if not self.extractor.is_ready(stream):
            return None
        return np.asarray(self.extractor.compute(stream), dtype=np.float32)

    def diarize(
        self, samples_f32: np.ndarray, sample_rate: int = SAMPLE_RATE
    ) -> DiarizationResult:
        if len(samples_f32) < sample_rate:
            return DiarizationResult(embedding_model=self.embedding_model)

        audio = np.ascontiguousarray(samples_f32, dtype=np.float32)
        raw_result = self.diarizer.process(audio).sort_by_start_time()

        turns: List[SpeakerTurn] = []
        speech_by_spk: Dict[str, float] = {}
        for seg in raw_result:
            spk_id = f"SPK_{seg.speaker}"
            turn = SpeakerTurn(
                start=round(float(seg.start), 2),
                end=round(float(seg.end), 2),
                speaker=spk_id,
            )
            turns.append(turn)
            speech_by_spk[spk_id] = speech_by_spk.get(spk_id, 0.0) + turn.duration

        profiles: List[LocalSpeakerProfile] = []
        for spk_id, total_sec in sorted(speech_by_spk.items()):
            spans = select_clean_spans(turns, spk_id)
            embs: List[np.ndarray] = []
            weights: List[float] = []
            for s0, s1 in spans:
                emb = self._extract_span_embedding(audio, s0, s1, sample_rate)
                if emb is not None:
                    embs.append(emb)
                    weights.append(s1 - s0)
            avg_emb = weighted_average_embeddings(embs, weights)
            if avg_emb is not None:
                profiles.append(
                    LocalSpeakerProfile(
                        local_id=spk_id,
                        speech_sec=round(total_sec, 2),
                        embedding=avg_emb,
                    )
                )

        return DiarizationResult(
            embedding_model=self.embedding_model,
            turns=turns,
            speakers=profiles,
        )
