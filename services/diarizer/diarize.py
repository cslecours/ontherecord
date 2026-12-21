"""
Fast pure-ONNX speaker diarization & voiceprint extraction using sherpa-onnx (zero PyTorch).

Uses existing Whisper transcript segment boundaries directly — skipping Pyannote sliding
segmentation — and runs WeSpeaker ResNet34-LM once per spoken segment, followed by
duration-weighted cosine agglomerative clustering and a pure-NumPy gap-aware HMM/Viterbi
temporal sequence refinement pass.

Model (auto-downloaded once into MODELS_DIR/diarization/):
  - wespeaker_en_voxceleb_resnet34_LM.onnx (256-dim L2 embedding, ~26 MB)
"""

from __future__ import annotations

import logging
import math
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


def _duration_reliability(dur_sec: float) -> float:
    """Scale emission confidence by segment length: short segments are noisier."""
    return float(np.clip(0.5 + 0.5 * min(max(0.0, dur_sec) / 3.0, 1.0), 0.5, 1.0))


def _stay_probability(
    gap_sec: float,
    stay_prob_max: float = 0.82,
    stay_prob_min: float = 0.50,
    stay_gap_tau_sec: float = 2.0,
) -> float:
    """Gap-aware speaker persistence probability between consecutive segments."""
    p_min = float(np.clip(stay_prob_min, 1e-4, 1.0 - 1e-4))
    p_max = float(np.clip(stay_prob_max, p_min, 1.0 - 1e-4))
    if p_max <= p_min or stay_gap_tau_sec <= 0.0:
        return p_min
    return p_min + (p_max - p_min) * math.exp(-max(0.0, gap_sec) / stay_gap_tau_sec)


def _merge_clusters(
    clusters: List[Dict[str, object]], similarity_threshold: float
) -> None:
    """Agglomeratively merge cluster pairs whose centroid cosine >= similarity_threshold."""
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


def _compute_loo_emission_matrix(
    vecs: np.ndarray,
    durs: np.ndarray,
    cur_labels: Sequence[int],
    centroids: np.ndarray,
    emission_scale: float = 10.0,
    singleton_self_sim: float = 0.78,
) -> np.ndarray:
    """
    Compute (T, K) log-emission scores with leave-one-out self-similarity.

    Using leave-one-out centroids for multi-segment clusters and a realistic baseline
    (singleton_self_sim) for singletons prevents noisy outlier segments from scoring
    an artificial 1.0 against their own singleton centroid.
    """
    t_len = int(vecs.shape[0])
    k_len = int(centroids.shape[0])
    dim = int(vecs.shape[1])

    sims = (vecs @ centroids.T).astype(np.float64, copy=True)

    counts = np.zeros(k_len, dtype=np.int32)
    weighted_sums = np.zeros((k_len, dim), dtype=np.float64)
    for t in range(t_len):
        k = cur_labels[t]
        counts[k] += 1
        weighted_sums[k] += vecs[t].astype(np.float64) * float(durs[t])

    for t in range(t_len):
        k = cur_labels[t]
        if counts[k] <= 1:
            sims[t, k] = singleton_self_sim
        else:
            rem = weighted_sums[k] - vecs[t].astype(np.float64) * float(durs[t])
            norm = float(np.linalg.norm(rem))
            if np.isfinite(norm) and norm > 1e-8:
                sims[t, k] = float(np.dot(vecs[t].astype(np.float64), rem / norm))
            else:
                sims[t, k] = singleton_self_sim

    rel = np.array([_duration_reliability(float(d)) for d in durs], dtype=np.float64)
    return sims * (emission_scale * rel[:, None])


def _viterbi_decode(
    emissions: np.ndarray,
    gaps: np.ndarray,
    stay_prob_max: float = 0.82,
    stay_prob_min: float = 0.50,
    stay_gap_tau_sec: float = 2.0,
) -> List[int]:
    """Decode the highest-scoring speaker state sequence using gap-aware HMM transitions."""
    t_len, k_len = emissions.shape
    if t_len == 0:
        return []
    if k_len == 1:
        return [0] * t_len

    dp = np.empty((t_len, k_len), dtype=np.float64)
    backptr = np.zeros((t_len, k_len), dtype=np.int32)
    dp[0] = emissions[0]
    arange_k = np.arange(k_len)

    for t in range(1, t_len):
        p_stay = _stay_probability(
            float(gaps[t - 1]),
            stay_prob_max=stay_prob_max,
            stay_prob_min=stay_prob_min,
            stay_gap_tau_sec=stay_gap_tau_sec,
        )
        log_stay = math.log(p_stay)
        log_switch = math.log(1.0 - p_stay)
        trans = np.full((k_len, k_len), log_switch, dtype=np.float64)
        np.fill_diagonal(trans, log_stay)
        scores = dp[t - 1][:, None] + trans
        best_prev = np.argmax(scores, axis=0)
        backptr[t] = best_prev
        dp[t] = scores[best_prev, arange_k] + emissions[t]

    path = [0] * t_len
    path[t_len - 1] = int(np.argmax(dp[t_len - 1]))
    for t in range(t_len - 1, 0, -1):
        path[t - 1] = int(backptr[t, path[t]])
    return path


def cluster_segment_embeddings(
    segments: Sequence[Dict[str, float]],
    seg_embeddings: Dict[int, np.ndarray],
    similarity_threshold: float = 0.62,
    max_inherit_gap_sec: float = 1.5,
    sequence_smoothing: bool = True,
    stay_prob_max: float = 0.82,
    stay_prob_min: float = 0.50,
    stay_gap_tau_sec: float = 2.0,
    emission_scale: float = 10.0,
    singleton_self_sim: float = 0.78,
    max_em_iters: int = 3,
) -> Tuple[List[LocalSpeakerProfile], List[Dict[str, object]]]:
    """
    Cluster segment embeddings via duration-weighted cosine agglomerative clustering,
    refine speaker assignments with a gap-aware HMM/Viterbi temporal sequence model,
    and assign short unembedded segments (<0.8s) from adjacent turns.
    """
    if not segments or not seg_embeddings:
        return [], []

    # Collect embedded segments in chronological order while preserving original indices.
    embedded_items: List[Tuple[float, float, int, int, np.ndarray, float]] = []
    for idx, seg in enumerate(segments):
        seg_id = int(seg["id"])
        emb = seg_embeddings.get(seg_id)
        if emb is None:
            continue
        v = l2_normalize(emb)
        if v is None:
            continue
        s0 = float(seg.get("start_sec", 0.0))
        s1 = float(seg.get("end_sec", s0))
        dur = max(0.1, s1 - s0)
        embedded_items.append((s0, s1, idx, seg_id, v, dur))

    if not embedded_items:
        return [], []

    embedded_items.sort(key=lambda item: (item[0], item[1], item[2]))

    # Stage 1: Seed clustering via duration-weighted cosine AHC.
    clusters: List[Dict[str, object]] = []
    for _s0, _s1, idx, seg_id, v, dur in embedded_items:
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

    _merge_clusters(clusters, similarity_threshold)

    # Stage 2: Iterative gap-aware HMM/Viterbi temporal sequence refinement (EM-style).
    if (
        sequence_smoothing
        and len(clusters) > 1
        and len(embedded_items) > 1
        and stay_prob_max > stay_prob_min
        and max_em_iters > 0
    ):
        vecs_mat = np.stack([item[4] for item in embedded_items], axis=0)
        durs_arr = np.array([item[5] for item in embedded_items], dtype=np.float64)
        gaps_arr = np.array(
            [
                max(0.0, embedded_items[t][0] - embedded_items[t - 1][1])
                for t in range(1, len(embedded_items))
            ],
            dtype=np.float64,
        )
        idx_to_pos = {item[2]: pos for pos, item in enumerate(embedded_items)}

        for _ in range(max_em_iters):
            if len(clusters) <= 1:
                break
            cur_labels = [0] * len(embedded_items)
            for k, c in enumerate(clusters):
                for seg_idx in c["seg_indices"]:  # type: ignore[attr-defined]
                    cur_labels[idx_to_pos[int(seg_idx)]] = k

            centroids_mat = np.stack([c["centroid"] for c in clusters], axis=0)  # type: ignore[arg-type]
            emissions = _compute_loo_emission_matrix(
                vecs=vecs_mat,
                durs=durs_arr,
                cur_labels=cur_labels,
                centroids=centroids_mat,
                emission_scale=emission_scale,
                singleton_self_sim=singleton_self_sim,
            )
            new_labels = _viterbi_decode(
                emissions=emissions,
                gaps=gaps_arr,
                stay_prob_max=stay_prob_max,
                stay_prob_min=stay_prob_min,
                stay_gap_tau_sec=stay_gap_tau_sec,
            )

            # Rebuild clusters from decoded sequence, dropping emptied clusters.
            grouped: Dict[int, List[int]] = {}
            for pos, k in enumerate(new_labels):
                grouped.setdefault(k, []).append(pos)

            rebuilt: List[Dict[str, object]] = []
            for k in sorted(grouped.keys()):
                positions = grouped[k]
                c_vecs = [embedded_items[p][4] for p in positions]
                c_weights = [embedded_items[p][5] for p in positions]
                avg = weighted_average_embeddings(c_vecs, c_weights)
                if avg is None:
                    continue
                rebuilt.append(
                    {
                        "seg_indices": [embedded_items[p][2] for p in positions],
                        "seg_ids": [embedded_items[p][3] for p in positions],
                        "vecs": c_vecs,
                        "weights": c_weights,
                        "centroid": np.asarray(avg, dtype=np.float32),
                        "speech_sec": float(sum(c_weights)),
                    }
                )

            if not rebuilt:
                break

            _merge_clusters(rebuilt, similarity_threshold)
            clusters = rebuilt

            if new_labels == cur_labels:
                break

    # Sort clusters by total speech duration descending for stable SPK_0, SPK_1... IDs.
    clusters.sort(key=lambda c: float(c["speech_sec"]), reverse=True)  # type: ignore[arg-type]

    assigned_by_idx: Dict[int, str] = {}
    profiles: List[LocalSpeakerProfile] = []
    for spk_num, c in enumerate(clusters):
        local_id = f"SPK_{spk_num}"
        vecs: List[np.ndarray] = c["vecs"]  # type: ignore[assignment]
        weights: List[float] = c["weights"]  # type: ignore[assignment]
        centroid: np.ndarray = c["centroid"]  # type: ignore[assignment]
        # Prefer cleaner, centroid-consistent segments (>= 1.5s, cos >= 0.55) for final voiceprint
        # so absorbed noisy segments do not dilute the stored speaker exemplar.
        clean_consistent = [
            (v, w) for v, w in zip(vecs, weights) if w >= 1.5 and float(np.dot(v, centroid)) >= 0.55
        ]
        if clean_consistent:
            c_vecs, c_weights = zip(*clean_consistent)
            final_emb = weighted_average_embeddings(c_vecs, c_weights)
        else:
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

    # Inherit speaker for short unembedded segments (<0.8s) from surrounding assigned segments.
    seed_assigned = dict(assigned_by_idx)
    for idx, seg in enumerate(segments):
        if idx in seed_assigned:
            continue
        s0 = float(seg.get("start_sec", 0.0))
        s1 = float(seg.get("end_sec", s0))

        prev_spk: Optional[str] = None
        prev_gap = float("inf")
        for j in range(idx - 1, -1, -1):
            if j in seed_assigned:
                prev_end = float(segments[j].get("end_sec", 0.0))
                prev_gap = max(0.0, s0 - prev_end)
                prev_spk = seed_assigned[j]
                break

        next_spk: Optional[str] = None
        next_gap = float("inf")
        for j in range(idx + 1, len(segments)):
            if j in seed_assigned:
                next_start = float(segments[j].get("start_sec", 0.0))
                next_gap = max(0.0, next_start - s1)
                next_spk = seed_assigned[j]
                break

        best_spk: Optional[str] = None
        if (
            prev_spk is not None
            and prev_spk == next_spk
            and prev_gap <= 2.0 * max_inherit_gap_sec
            and next_gap <= 2.0 * max_inherit_gap_sec
        ):
            best_spk = prev_spk
        else:
            best_gap = max_inherit_gap_sec + 1e-6
            if prev_spk is not None and prev_gap < best_gap:
                best_gap = prev_gap
                best_spk = prev_spk
            if next_spk is not None and next_gap < best_gap:
                best_spk = next_spk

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
        sequence_smoothing: bool = True,
        stay_prob_max: float = 0.82,
        stay_gap_tau_sec: float = 2.0,
        emission_scale: float = 10.0,
    ) -> None:
        import sherpa_onnx  # type: ignore[import-not-found]

        self.emb_path = ensure_embedding_model(models_dir)
        self.embedding_model = self.emb_path.stem
        self.cluster_threshold = cluster_threshold
        self.sequence_smoothing = sequence_smoothing
        self.stay_prob_max = stay_prob_max
        self.stay_gap_tau_sec = stay_gap_tau_sec
        self.emission_scale = emission_scale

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
            sequence_smoothing=self.sequence_smoothing,
            stay_prob_max=self.stay_prob_max,
            stay_gap_tau_sec=self.stay_gap_tau_sec,
            emission_scale=self.emission_scale,
        )
        return DiarizationResult(
            embedding_model=self.embedding_model,
            speakers=profiles,
            assignments=assignments,
        )
