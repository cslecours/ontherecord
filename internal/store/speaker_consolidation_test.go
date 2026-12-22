package store

import (
	"math"
	"math/rand"
	"testing"
	"time"
)

func makeUnitVec(vals ...float32) []float32 {
	return normalizeEmbedding(vals)
}

func TestPlanSpeakerConsolidationProtectsNamedAndPreventsChaining(t *testing.T) {
	t0 := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)

	nodes := []consolidationNode{
		// Two distinct named speakers with very high cosine similarity (~0.98) — must NEVER auto-merge.
		{
			id: "named-a", seqNum: 1, displayName: "Alice Martin", verified: true,
			model: "wespeaker", dim: 4, sampleCount: 10, totalSpeechSec: 300,
			firstSeenAtUTC: t0, lastSeenAtUTC: t0.Add(time.Hour),
			centroid: makeUnitVec(1, 0, 0, 0),
		},
		{
			id: "named-b", seqNum: 2, displayName: "Alicia Martel", verified: true,
			model: "wespeaker", dim: 4, sampleCount: 8, totalSpeechSec: 200,
			firstSeenAtUTC: t0, lastSeenAtUTC: t0.Add(time.Hour),
			centroid: makeUnitVec(0.98, 0.199, 0, 0),
		},
		// Unnamed duplicate of Alice (cos=0.95 to Alice, closer to Alice than Alicia).
		{
			id: "dup-alice-1", seqNum: 3, displayName: "",
			model: "wespeaker", dim: 4, sampleCount: 2, totalSpeechSec: 25,
			firstSeenAtUTC: t0.Add(-time.Hour), lastSeenAtUTC: t0.Add(2 * time.Hour),
			notes: "Phone interview", centroid: makeUnitVec(0.95, -0.312, 0, 0),
		},
		// Tiny 3s unnamed clip of Alice — should be RESCUED into Alice rather than pruned!
		{
			id: "tiny-alice", seqNum: 4, displayName: "",
			model: "wespeaker", dim: 4, sampleCount: 1, totalSpeechSec: 3.0,
			firstSeenAtUTC: t0, lastSeenAtUTC: t0.Add(3 * time.Second),
			centroid: makeUnitVec(0.97, -0.243, 0, 0),
		},
		// Tiny 3s unnamed noise clip (orthogonal) — should be PRUNED when prune_below=8s.
		{
			id: "tiny-noise", seqNum: 5, displayName: "",
			model: "wespeaker", dim: 4, sampleCount: 1, totalSpeechSec: 3.0,
			firstSeenAtUTC: t0, lastSeenAtUTC: t0.Add(3 * time.Second),
			centroid: makeUnitVec(0, 0, 0, 1),
		},
		// Multi-sample 5s unnamed speaker (2 chunks) — must NOT be pruned (recurring voice).
		{
			id: "recurring-short", seqNum: 6, displayName: "",
			model: "wespeaker", dim: 4, sampleCount: 2, totalSpeechSec: 5.0,
			firstSeenAtUTC: t0, lastSeenAtUTC: t0.Add(time.Hour),
			centroid: makeUnitVec(0, 0, 1, 0),
		},
	}

	plan := planSpeakerConsolidation(nodes, ConsolidateSpeakersOptions{
		MinSimilarity:       0.80,
		PruneBelowSpeechSec: 8.0,
	})

	if plan.clustersMerged != 1 {
		t.Fatalf("expected 1 merged cluster (Alice), got %d", plan.clustersMerged)
	}
	if len(plan.merges) != 2 {
		t.Fatalf("expected 2 merged speakers (dup-alice-1 + tiny-alice), got %d: %+v", len(plan.merges), plan.merges)
	}
	for _, m := range plan.merges {
		if m.targetID != "named-a" {
			t.Fatalf("expected merge target named-a, got %+v", m)
		}
		if m.sourceID == "named-b" {
			t.Fatalf("named-b must never be auto-merged")
		}
	}
	if len(plan.pruneIDs) != 1 || plan.pruneIDs[0] != "tiny-noise" {
		t.Fatalf("expected only tiny-noise pruned, got %+v", plan.pruneIDs)
	}
	if len(plan.targetUpdates) != 1 || plan.targetUpdates[0].notes != "Phone interview" {
		t.Fatalf("expected merged notes preserved on target update, got %+v", plan.targetUpdates)
	}
}

func TestPlanSpeakerConsolidationAntiChainingGuard(t *testing.T) {
	t0 := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	// Chain of vectors stepping 35° apart in 2D:
	//   A = 0°, B = 35° (cos(A,B)=0.819 >= 0.80), C = 70° (cos(B,C)=0.819, but cos(A,C)=0.342 << 0.76).
	// B should merge into A, while C MUST NOT chain into A.
	vecAtDeg := func(deg float64) []float32 {
		rad := deg * math.Pi / 180.0
		return makeUnitVec(float32(math.Cos(rad)), float32(math.Sin(rad)), 0, 0)
	}
	nodes := []consolidationNode{
		{id: "a", seqNum: 1, model: "m", dim: 4, sampleCount: 1, totalSpeechSec: 100, firstSeenAtUTC: t0, lastSeenAtUTC: t0, centroid: vecAtDeg(0)},
		{id: "b", seqNum: 2, model: "m", dim: 4, sampleCount: 1, totalSpeechSec: 90, firstSeenAtUTC: t0, lastSeenAtUTC: t0, centroid: vecAtDeg(35)},
		{id: "c", seqNum: 3, model: "m", dim: 4, sampleCount: 1, totalSpeechSec: 80, firstSeenAtUTC: t0, lastSeenAtUTC: t0, centroid: vecAtDeg(70)},
	}

	plan := planSpeakerConsolidation(nodes, ConsolidateSpeakersOptions{
		MinSimilarity: 0.80,
	})
	if len(plan.merges) != 1 || plan.merges[0].sourceID != "b" || plan.merges[0].targetID != "a" {
		t.Fatalf("expected only b->a merge (no chaining of c), got %+v", plan.merges)
	}
}

func TestSimHashConsolidationAndDuplicatesAtScale(t *testing.T) {
	rng := rand.New(rand.NewSource(1337))
	const (
		dim        = 256
		trueVoices = 40
		dupsPerV   = 50 // 2,000 total speakers (> simHashPairwiseMinN so SimHash path is exercised!)
	)

	// Generate 40 well-separated random base voices in 256-D.
	bases := make([][]float32, trueVoices)
	for v := 0; v < trueVoices; v++ {
		raw := make([]float32, dim)
		for d := 0; d < dim; d++ {
			raw[d] = float32(rng.NormFloat64())
		}
		bases[v] = normalizeEmbedding(raw)
	}

	t0 := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	nodes := make([]consolidationNode, 0, trueVoices*dupsPerV)
	scanVecs := make([]dupScanVec, 0, trueVoices*dupsPerV)
	seq := int64(1)
	for v := 0; v < trueVoices; v++ {
		for k := 0; k < dupsPerV; k++ {
			// Add modest Gaussian perturbation (~0.88-0.93 cosine to base voice).
			perturbed := make([]float32, dim)
			for d := 0; d < dim; d++ {
				perturbed[d] = bases[v][d] + 0.025*float32(rng.NormFloat64())
			}
			unit := normalizeEmbedding(perturbed)
			id := "spk_" + itoaSimple(int(seq))
			name := ""
			speech := 12.0
			if k == 0 {
				name = "Host " + itoaSimple(v+1)
				speech = 600.0
			}
			nodes = append(nodes, consolidationNode{
				id:             id,
				seqNum:         seq,
				displayName:    name,
				model:          "wespeaker_256",
				dim:            dim,
				sampleCount:    1,
				totalSpeechSec: speech,
				firstSeenAtUTC: t0,
				lastSeenAtUTC:  t0,
				centroid:       unit,
			})
			scanVecs = append(scanVecs, dupScanVec{
				id:    id,
				model: "wespeaker_256",
				dim:   dim,
				vec:   unit,
			})
			seq++
		}
	}

	// 1. Consolidate 2,000 speakers -> should collapse back cleanly to 40 true voices.
	plan := planSpeakerConsolidation(nodes, ConsolidateSpeakersOptions{
		MinSimilarity: 0.78,
	})
	wantMerged := trueVoices * (dupsPerV - 1)
	if len(plan.merges) != wantMerged {
		t.Fatalf("expected %d merges across %d synthetic voices, got %d (clusters=%d)", wantMerged, trueVoices, len(plan.merges), plan.clustersMerged)
	}
	if plan.clustersMerged != trueVoices {
		t.Fatalf("expected %d merged clusters, got %d", trueVoices, plan.clustersMerged)
	}

	// 2. Duplicate pair scan with SimHash pre-filter returns top 25 high-similarity pairs.
	pairs := findDuplicateSpeakerPairs(scanVecs, 0.75, 25)
	if len(pairs) != 25 {
		t.Fatalf("expected 25 duplicate pairs, got %d", len(pairs))
	}
	for i := 1; i < len(pairs); i++ {
		if pairs[i].sim > pairs[i-1].sim {
			t.Fatalf("expected descending similarity order at %d: %v > %v", i, pairs[i].sim, pairs[i-1].sim)
		}
		if pairs[i].sim < 0.75 {
			t.Fatalf("expected similarity >= 0.75, got %v", pairs[i].sim)
		}
	}
}
