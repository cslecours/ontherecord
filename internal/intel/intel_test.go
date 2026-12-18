package intel

import (
	"slices"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func TestContainsTermBoundariesAndAcronyms(t *testing.T) {
	if !ContainsTerm("Interview on l'Apex-Énergie this morning.", "Apex-Energie") {
		t.Fatalf("expected elision + accent-insensitive match for Apex-Energie")
	}
	if !ContainsTerm("The PN issued a statement today.", "PN") {
		t.Fatalf("expected uppercase acronym PN to match")
	}
	if ContainsTerm("A large pine tree fell.", "PN") {
		t.Fatalf("expected PN NOT to match inside another word")
	}
	if ContainsTerm("The pn file is closed.", "PN") {
		t.Fatalf("expected short uppercase acronym PN to require uppercase match")
	}
}

func TestExpandQueryAliases(t *testing.T) {
	rules := []store.SearchAlias{
		{
			Canonical:  "Acme-Grid",
			EntityType: "ORG",
			Aliases:    []string{"AG", "Acme"},
		},
		{
			Canonical:  "Zoë Patel",
			EntityType: "PERSON",
			Aliases:    []string{"Patel", "Zoe Pate"},
		},
	}

	all, added := ExpandQuery("AG", rules)
	if !slices.Contains(all, "Acme-Grid") || !slices.Contains(all, "Acme") {
		t.Fatalf("expected AG to expand to Acme-Grid and Acme, got all=%v added=%v", all, added)
	}

	all2, added2 := ExpandQuery("rates AG", rules)
	if !slices.Contains(all2, "rates Acme-Grid") {
		t.Fatalf("expected phrase substitution 'rates Acme-Grid', got all=%v added=%v", all2, added2)
	}

	all3, added3 := ExpandQuery("weather", rules)
	if len(all3) != 1 || len(added3) != 0 {
		t.Fatalf("expected no expansion for unrelated query, got all=%v added=%v", all3, added3)
	}
}

func TestExtractEntitiesHybridFREN(t *testing.T) {
	t0 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	segments := []store.TranscriptSegment{
		{
			ID:           1,
			ChunkID:      "c1",
			StationID:    "station-alpha",
			ShowName:     "Morning Show",
			StartedAtUTC: t0,
			EndedAtUTC:   t0.Add(10 * time.Second),
			Text:         "Good morning everyone! Today, Zoë Patel and Alex Rivera discuss Acme-Grid and the ANC.",
		},
		{
			ID:           2,
			ChunkID:      "c1",
			StationID:    "station-alpha",
			ShowName:     "Morning Show",
			StartedAtUTC: t0.Add(12 * time.Second),
			EndedAtUTC:   t0.Add(20 * time.Second),
			Text:         "But Ms. Patel also mentioned the Riverdale Council and ONR.",
		},
	}

	aliases := []store.SearchAlias{
		{Canonical: "Acme-Grid", EntityType: "ORG", Aliases: []string{"AG", "Acme"}},
	}
	glossary := []string{"Zoë Patel"}

	entities := ExtractEntities(segments, glossary, aliases, nil)

	find := func(segID int64, normKey, wantType string) bool {
		for _, e := range entities {
			if e.SegmentID == segID && e.EntityNorm == normKey && e.EntityType == wantType {
				return true
			}
		}
		return false
	}

	if !find(1, "zoe patel", "PERSON") {
		t.Errorf("missing Zoë Patel (PERSON) in seg 1; got %+v", entities)
	}
	if !find(1, "alex rivera", "PERSON") {
		t.Errorf("missing Alex Rivera (PERSON) in seg 1; got %+v", entities)
	}
	if !find(1, "acme-grid", "ORG") {
		t.Errorf("missing Acme-Grid (ORG) in seg 1; got %+v", entities)
	}
	if !find(1, "anc", "ORG") {
		t.Errorf("missing ANC (ORG) in seg 1; got %+v", entities)
	}
	// Surname "Ms. Patel" in seg 2 should resolve unambiguously to "Zoë Patel".
	if !find(2, "zoe patel", "PERSON") {
		t.Errorf("expected 'Ms. Patel' in seg 2 to resolve to 'Zoë Patel'; got %+v", entities)
	}
	if !find(2, "riverdale council", "ORG") {
		t.Errorf("missing Riverdale Council (ORG) in seg 2; got %+v", entities)
	}
	if !find(2, "onr", "ORG") {
		t.Errorf("missing ONR (ORG) in seg 2; got %+v", entities)
	}

	// Ensure stopwords like Good / Today / But were NOT extracted.
	for _, e := range entities {
		if e.EntityNorm == "good" || e.EntityNorm == "today" || e.EntityNorm == "but" {
			t.Errorf("unexpected stopword extracted as entity: %+v", e)
		}
	}
}

func TestEvaluateWatchlistWithAliasesAndStationFilter(t *testing.T) {
	t0 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID:        "c1",
		StationID: "station-alpha",
		ShowID:    "morning",
		ShowName:  "Morning Show",
	}
	segments := []store.TranscriptSegment{
		{
			ID:           10,
			ChunkID:      "c1",
			StationID:    "station-alpha",
			StartedAtUTC: t0,
			EndedAtUTC:   t0.Add(5 * time.Second),
			Text:         "Outages at AG concern local officials.",
		},
	}
	aliases := []store.SearchAlias{
		{Canonical: "Acme-Grid", EntityType: "ORG", Aliases: []string{"AG", "Acme"}},
	}
	rules := []store.WatchlistRule{
		{
			ID:              "acme-grid",
			Name:            "Acme-Grid",
			Terms:           []string{"Acme-Grid"},
			Enabled:         true,
			EmailEnabled:    true,
			CooldownMinutes: 30,
		},
		{
			ID:         "other-station",
			Name:       "Other Station Only",
			Terms:      []string{"AG"},
			StationIDs: []string{"station-beta"},
			Enabled:    true,
		},
		{
			ID:      "disabled-rule",
			Name:    "Disabled",
			Terms:   []string{"AG"},
			Enabled: false,
		},
	}

	matches := EvaluateWatchlist(chunk, segments, rules, aliases)
	if len(matches) != 1 || matches[0].Rule.ID != "acme-grid" || len(matches[0].Hits) != 1 {
		t.Fatalf("expected 1 match for 'acme-grid' via alias AG, got %+v", matches)
	}
	if matches[0].Hits[0].MatchedTerm != "AG" {
		t.Fatalf("expected MatchedTerm='AG', got %q", matches[0].Hits[0].MatchedTerm)
	}
}

func TestEvaluateSpeakerWatchlistDurationAndSampleChoice(t *testing.T) {
	t0 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID:        "c-spk",
		StationID: "station-alpha",
		ShowName:  "Morning Show",
	}
	segments := []store.TranscriptSegment{
		// Below minSpeechSec (only 1.5s total)
		{
			ID:                1,
			ChunkID:           "c-spk",
			StationID:         "station-alpha",
			StartedAtUTC:      t0,
			EndedAtUTC:        t0.Add(1500 * time.Millisecond),
			Text:              "Quick blip",
			SpeakerID:         "spk-short",
			SpeakerName:       "Short Voice",
			SpeakerConfidence: 0.95,
		},
		// Above minSpeechSec: two segments, second is clearer (>=2.5s and higher confidence)
		{
			ID:                2,
			ChunkID:           "c-spk",
			StationID:         "station-alpha",
			StartedAtUTC:      t0.Add(10 * time.Second),
			EndedAtUTC:        t0.Add(12 * time.Second),
			Text:              "Oui bonjour",
			SpeakerID:         "spk-main",
			SpeakerName:       "Marc Tremblay",
			SpeakerConfidence: 0.72,
		},
		{
			ID:                3,
			ChunkID:           "c-spk",
			StationID:         "station-alpha",
			StartedAtUTC:      t0.Add(20 * time.Second),
			EndedAtUTC:        t0.Add(26 * time.Second),
			Text:              "Nous devons investir massivement dans le transport collectif.",
			SpeakerID:         "spk-main",
			SpeakerName:       "Marc Tremblay",
			SpeakerConfidence: 0.89,
		},
	}
	rules := []store.WatchlistRule{
		{
			ID:         "rule-spk",
			Name:       "Tracked Voices",
			SpeakerIDs: []string{"spk-short", "spk-main"},
			Enabled:    true,
		},
	}

	matches := EvaluateSpeakerWatchlist(chunk, segments, rules, 2.0)
	if len(matches) != 1 || len(matches[0].Hits) != 1 {
		t.Fatalf("expected 1 hit (only spk-main >= 2s), got %+v", matches)
	}
	hit := matches[0].Hits[0]
	if hit.MatchKind != "speaker" || hit.SpeakerID != "spk-main" || hit.MatchedTerm != "Marc Tremblay" {
		t.Fatalf("unexpected hit metadata: %+v", hit)
	}
	if hit.SegmentID != 3 {
		t.Fatalf("expected clearest representative segment ID 3, got %d", hit.SegmentID)
	}
}

func TestEvaluateSemanticWatchlistModelGuardAndNonOverlapCap(t *testing.T) {
	t0 := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	chunk := store.AudioChunk{
		ID:        "c-sem",
		StationID: "station-alpha",
		ShowName:  "Morning Show",
	}
	windows := []store.TranscriptWindow{
		{
			ID:             1,
			ChunkID:        "c-sem",
			StationID:      "station-alpha",
			StartedAtUTC:   t0,
			EndedAtUTC:     t0.Add(30 * time.Second),
			Text:           "First non-overlapping transit window.",
			EmbeddingModel: "model-v2",
			Embedding:      []float32{1, 0},
		},
		{
			ID:             2,
			ChunkID:        "c-sem",
			StationID:      "station-alpha",
			StartedAtUTC:   t0.Add(15 * time.Second),
			EndedAtUTC:     t0.Add(45 * time.Second),
			Text:           "Overlapping slightly weaker transit window.",
			EmbeddingModel: "model-v2",
			Embedding:      []float32{0.95, 0.31},
		},
		{
			ID:             3,
			ChunkID:        "c-sem",
			StationID:      "station-alpha",
			StartedAtUTC:   t0.Add(60 * time.Second),
			EndedAtUTC:     t0.Add(90 * time.Second),
			Text:           "Second separate transit window.",
			EmbeddingModel: "model-v2",
			Embedding:      []float32{0.99, 0.14},
		},
		{
			ID:             4,
			ChunkID:        "c-sem",
			StationID:      "station-alpha",
			StartedAtUTC:   t0.Add(120 * time.Second),
			EndedAtUTC:     t0.Add(150 * time.Second),
			Text:           "Third separate transit window.",
			EmbeddingModel: "model-v2",
			Embedding:      []float32{0.98, 0.19},
		},
		{
			ID:             5,
			ChunkID:        "c-sem",
			StationID:      "station-alpha",
			StartedAtUTC:   t0.Add(180 * time.Second),
			EndedAtUTC:     t0.Add(210 * time.Second),
			Text:           "Fourth separate transit window (should be capped at 3).",
			EmbeddingModel: "model-v2",
			Embedding:      []float32{0.90, 0.43},
		},
	}

	rules := []store.WatchlistRule{
		{
			ID:                "rule-match",
			Name:              "Public Transit",
			SemanticQuery:     "public transit funding",
			SemanticThreshold: 0.70,
			SemanticModel:     "model-v2",
			SemanticEmbedding: []float32{1, 0},
			Enabled:           true,
		},
		{
			ID:                "rule-stale-model",
			Name:              "Stale Model Rule",
			SemanticQuery:     "public transit funding",
			SemanticThreshold: 0.70,
			SemanticModel:     "model-v1",
			SemanticEmbedding: []float32{1, 0},
			Enabled:           true,
		},
	}

	matches := EvaluateSemanticWatchlist(chunk, windows, rules)
	if len(matches) != 1 || matches[0].Rule.ID != "rule-match" {
		t.Fatalf("expected only rule-match (stale model must be skipped), got %+v", matches)
	}
	if len(matches[0].Hits) != 3 {
		t.Fatalf("expected 3 non-overlapping hits (capped from 5 windows), got %d", len(matches[0].Hits))
	}
	if matches[0].Hits[0].StartedAtUTC != t0 || matches[0].Hits[1].StartedAtUTC != t0.Add(60*time.Second) || matches[0].Hits[2].StartedAtUTC != t0.Add(120*time.Second) {
		t.Fatalf("expected non-overlapping chronological hits (skipping overlapping win 2 and 4th win 5), got %+v", matches[0].Hits)
	}
}
