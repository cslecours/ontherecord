"""
Fast pure-ONNX speaker diarization & voiceprint extraction using sherpa-onnx (zero PyTorch).

Uses existing Whisper transcript segment boundaries directly — skipping Pyannote sliding
segmentation — and runs WeSpeaker ResNet34-LM once per spoken segment, followed by
duration-weighted cosine agglomerative clustering in NumPy.

Model (auto-downloaded once into MODELS_DIR/diarization/):
  - wespeaker_en_voxceleb_resnet34_LM.onnx (256-dim L2 embedding, ~26 MB)
"""

from __future__ import annotations

import logging
import os
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

log = logging.getLogger("diarizer.models")

SAMPLE_RATE = 16000
DEFAULT_EMB_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
    "speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx"
)
DEFAULT_EMB_MODEL_NAME = "wespeaker_en_voxceleb_resnet34_LM"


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
    speakers: List[LocalSpeakerProfile] = field(default_factory=list)
    assignments: List[Dict[str, object]] = field(default_factory=list)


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


def cluster_segment_embeddings(
    segments: Sequence[Dict[str, float]],
    seg_embeddings: Dict[int, np.ndarray],
    similarity_threshold: float = 0.62,
    max_inherit_gap_sec: float = 1.5,
) -> Tuple[List[LocalSpeakerProfile], List[Dict[str, object]]]:
    """
    Cluster segment embeddings via duration-weighted cosine agglomerative clustering,
    then assign short unembedded segments (<0.8s) to their nearest adjacent cluster.
    """
    if not segments or not seg_embeddings:
        return [], []

    # Build initial single-segment clusters for every embedded segment.
    clusters: List[Dict[str, object]] = []
    for idx, seg in enumerate(segments):
        seg_id = int(seg["id"])
        emb = seg_embeddings.get(seg_id)
        if emb is None:
            continue
        v = l2_normalize(emb)
        if v is None:
            continue
        dur = max(0.1, float(seg.get("end_sec", 0.0)) - float(seg.get("start_sec", 0.0)))
        clusters.append(
            {
                "seg_indices": [idx],
                "seg_ids": [seg_id],
                "vecs": [v],
                "weights": [dur],
                "centroid": v.copy(),
                "speech_sec": dur,
            }
        )

    if not clusters:
        return [], []

    # Agglomerative merge: always merge the highest-similarity pair >= threshold.
    while len(clusters) > 1:
        mat = np.stack([c["centroid"] for c in clusters], axis=0)  # type: ignore[arg-type]
        sim = mat @ mat.T
        np.fill_diagonal(sim, -2.0)
        flat_idx = int(np.argmax(sim))
        n = len(clusters)
        i, j = divmod(flat_idx, n)
        best_sim = float(sim[i, j])
        if best_sim < similarity_threshold:
            break
        if i > j:
            i, j = j, i
        ci = clusters[i]
        cj = clusters.pop(j)
        ci["seg_indices"].extend(cj["seg_indices"])  # type: ignore[attr-defined]
        ci["seg_ids"].extend(cj["seg_ids"])  # type: ignore[attr-defined]
        ci["vecs"].extend(cj["vecs"])  # type: ignore[attr-defined]
        ci["weights"].extend(cj["weights"])  # type: ignore[attr-defined]
        ci["speech_sec"] = float(ci["speech_sec"]) + float(cj["speech_sec"])  # type: ignore[arg-type]
        avg = weighted_average_embeddings(ci["vecs"], ci["weights"])  # type: ignore[arg-type]
        if avg is not None:
            ci["centroid"] = np.asarray(avg, dtype=np.float32)

    # Sort clusters by total speech duration descending for stable SPK_0, SPK_1... IDs.
    clusters.sort(key=lambda c: float(c["speech_sec"]), reverse=True)  # type: ignore[arg-type]

    assigned_by_idx: Dict[int, str] = {}
    profiles: List[LocalSpeakerProfile] = []
    for spk_num, c in enumerate(clusters):
        local_id = f"SPK_{spk_num}"
        vecs: List[np.ndarray] = c["vecs"]  # type: ignore[assignment]
        weights: List[float] = c["weights"]  # type: ignore[assignment]
        # Prefer cleaner segments (>= 1.5s) for the final voiceprint when available.
        clean_pairs = [(v, w) for v, w in zip(vecs, weights) if w >= 1.5]
        if clean_pairs:
            c_vecs, c_weights = zip(*clean_pairs)
            final_emb = weighted_average_embeddings(c_vecs, c_weights)
        else:
            final_emb = weighted_average_embeddings(vecs, weights)
        if final_emb is None:
            continue
        profiles.append(
            LocalSpeakerProfile(
                local_id=local_id,
                speech_sec=round(float(c["speech_sec"]), 2),  # type: ignore[arg-type]
                embedding=final_emb,
            )
        )
        for seg_idx in c["seg_indices"]:  # type: ignore[attr-defined]
            assigned_by_idx[int(seg_idx)] = local_id

    # Inherit speaker for short unembedded segments (<0.8s) from closest adjacent assigned segment.
    for idx, seg in enumerate(segments):
        if idx in assigned_by_idx:
            continue
        s0 = float(seg.get("start_sec", 0.0))
        s1 = float(seg.get("end_sec", s0))
        best_spk: Optional[str] = None
        best_gap = max_inherit_gap_sec + 1e-6

        if idx > 0 and (idx - 1) in assigned_by_idx:
            prev_end = float(segments[idx - 1].get("end_sec", 0.0))
            gap = max(0.0, s0 - prev_end)
            if gap < best_gap:
                best_gap = gap
                best_spk = assigned_by_idx[idx - 1]
        if idx + 1 < len(segments) and (idx + 1) in assigned_by_idx:
            next_start = float(segments[idx + 1].get("start_sec", 0.0))
            gap = max(0.0, next_start - s1)
            if gap < best_gap:
                best_gap = gap
                best_spk = assigned_by_idx[idx + 1]
        if best_spk is not None:
            assigned_by_idx[idx] = best_spk

    assignments: List[Dict[str, object]] = []
    for idx, seg in enumerate(segments):
        spk = assigned_by_idx.get(idx)
        if spk:
            assignments.append({"segment_id": int(seg["id"]), "local_speaker": spk})

    return profiles, assignments


def _download_file(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log.info("Downloading %s -> %s", url, dest)
    urllib.request.urlretrieve(url, tmp)
    tmp.replace(dest)


def ensure_embedding_model(models_dir: Path) -> Path:
    """Ensure the WeSpeaker ONNX voiceprint model exists locally."""
    diar_dir = models_dir / "diarization"
    diar_dir.mkdir(parents=True, exist_ok=True)

    emb_override = os.getenv("DIARIZE_EMB_MODEL_PATH", "").strip()
    if emb_override:
        return Path(emb_override)

    emb_path = diar_dir / f"{DEFAULT_EMB_MODEL_NAME}.onnx"
    if not emb_path.exists():
        emb_url = os.getenv("DIARIZE_EMB_MODEL_URL", DEFAULT_EMB_URL).strip()
        _download_file(emb_url, emb_path)
    return emb_path


class SpeakerDiarizer:
    """Fast segment-direct speaker diarizer using sherpa-onnx SpeakerEmbeddingExtractor."""

    def __init__(
        self,
        models_dir: Path,
        num_threads: int = 2,
        cluster_threshold: float = 0.62,
    ) -> None:
        import sherpa_onnx  # type: ignore[import-not-found]

        self.emb_path = ensure_embedding_model(models_dir)
        self.embedding_model = self.emb_path.stem
        self.cluster_threshold = cluster_threshold

        emb_cfg = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(self.emb_path),
            num_threads=num_threads,
            provider="cpu",
        )
        if not emb_cfg.validate():
            raise RuntimeError("Invalid sherpa-onnx SpeakerEmbeddingExtractorConfig")
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(emb_cfg)

    def _extract_span_embedding(
        self,
        samples_f32: np.ndarray,
        start_sec: float,
        end_sec: float,
        sample_rate: int,
        max_span_sec: float = 10.0,
    ) -> Optional[np.ndarray]:
        dur = end_sec - start_sec
        if dur < 0.8:
            return None
        if dur > max_span_sec:
            # Take the center window of long segments to avoid edge speaker bleed & cap CPU cost.
            mid = (start_sec + end_sec) / 2.0
            start_sec = mid - max_span_sec / 2.0
            end_sec = mid + max_span_sec / 2.0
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

    def diarize_segments(
        self,
        samples_f32: np.ndarray,
        segments: Sequence[Dict[str, float]],
        sample_rate: int = SAMPLE_RATE,
    ) -> DiarizationResult:
        if len(samples_f32) < sample_rate // 2 or not segments:
            return DiarizationResult(embedding_model=self.embedding_model)

        audio = np.ascontiguousarray(samples_f32, dtype=np.float32)
        seg_embeddings: Dict[int, np.ndarray] = {}
        for seg in segments:
            seg_id = int(seg["id"])
            s0 = float(seg.get("start_sec", 0.0))
            s1 = float(seg.get("end_sec", s0))
            emb = self._extract_span_embedding(audio, s0, s1, sample_rate)
            if emb is not None:
                seg_embeddings[seg_id] = emb

        profiles, assignments = cluster_segment_embeddings(
            segments,
            seg_embeddings,
            similarity_threshold=self.cluster_threshold,
        )
        return DiarizationResult(
            embedding_model=self.embedding_model,
            speakers=profiles,
            assignments=assignments,
        )
