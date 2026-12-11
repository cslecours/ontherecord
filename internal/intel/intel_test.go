package intel

import (
	"slices"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func TestContainsTermBoundariesAndAcronyms(t *testing.T) {
	if !ContainsTerm("Entrevue sur l'Hydro-Québec ce matin.", "Hydro-Quebec") {
		t.Fatalf("expected French elision + accent-insensitive match for Hydro-Quebec")
	}
	if !ContainsTerm("Le PQ a réagi aujourd'hui.", "PQ") {
		t.Fatalf("expected uppercase acronym PQ to match")
	}
	if ContainsTerm("Un gros paquet de mesures.", "PQ") {
		t.Fatalf("expected PQ NOT to match inside 'paquet'")
	}
	if ContainsTerm("Le dossier pq est clos.", "PQ") {
		t.Fatalf("expected short uppercase acronym PQ to require uppercase match")
	}
}

func TestExpandQueryAliases(t *testing.T) {
	rules := []store.SearchAlias{
		{
			Canonical:  "Hydro-Québec",
			EntityType: "ORG",
			Aliases:    []string{"HQ", "Hydro"},
		},
		{
			Canonical:  "François Legault",
			EntityType: "PERSON",
			Aliases:    []string{"Legault", "Francois Legau"},
		},
	}

	all, added := ExpandQuery("HQ", rules)
	if !slices.Contains(all, "Hydro-Québec") || !slices.Contains(all, "Hydro") {
		t.Fatalf("expected HQ to expand to Hydro-Québec and Hydro, got all=%v added=%v", all, added)
	}

	all2, added2 := ExpandQuery("tarifs HQ", rules)
	if !slices.Contains(all2, "tarifs Hydro-Québec") {
		t.Fatalf("expected phrase substitution 'tarifs Hydro-Québec', got all=%v added=%v", all2, added2)
	}

	all3, added3 := ExpandQuery("météo", rules)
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
			ShowName:     "Matinale",
			StartedAtUTC: t0,
			EndedAtUTC:   t0.Add(10 * time.Second),
			Text:         "Bonjour à tous! Aujourd'hui, François Legault et Mark Carney discutent d'Hydro-Québec et de la CAQ.",
		},
		{
			ID:           2,
			ChunkID:      "c1",
			StationID:    "station-alpha",
			ShowName:     "Matinale",
			StartedAtUTC: t0.Add(12 * time.Second),
			EndedAtUTC:   t0.Add(20 * time.Second),
			Text:         "Mais M. Legault a aussi mentionné la Ville de Montréal et le CRTC.",
		},
	}

	aliases := []store.SearchAlias{
		{Canonical: "Hydro-Québec", EntityType: "ORG", Aliases: []string{"HQ", "Hydro"}},
	}
	glossary := []string{"François Legault"}

	entities := ExtractEntities(segments, glossary, aliases, nil)

	find := func(segID int64, normKey, wantType string) bool {
		for _, e := range entities {
			if e.SegmentID == segID && e.EntityNorm == normKey && e.EntityType == wantType {
				return true
			}
		}
		return false
	}

	if !find(1, "francois legault", "PERSON") {
		t.Errorf("missing François Legault (PERSON) in seg 1; got %+v", entities)
	}
	if !find(1, "mark carney", "PERSON") {
		t.Errorf("missing Mark Carney (PERSON) in seg 1; got %+v", entities)
	}
	if !find(1, "hydro-quebec", "ORG") {
		t.Errorf("missing Hydro-Québec (ORG) in seg 1; got %+v", entities)
	}
	if !find(1, "caq", "ORG") {
		t.Errorf("missing CAQ (ORG) in seg 1; got %+v", entities)
	}
	// Surname "M. Legault" in seg 2 should resolve unambiguously to "François Legault".
	if !find(2, "francois legault", "PERSON") {
		t.Errorf("expected 'M. Legault' in seg 2 to resolve to 'François Legault'; got %+v", entities)
	}
	if !find(2, "ville de montreal", "ORG") {
		t.Errorf("missing Ville de Montréal (ORG) in seg 2; got %+v", entities)
	}
	if !find(2, "crtc", "ORG") {
		t.Errorf("missing CRTC (ORG) in seg 2; got %+v", entities)
	}

	// Ensure stopwords like Bonjour / Aujourd'hui / Mais were NOT extracted.
	for _, e := range entities {
		if e.EntityNorm == "bonjour" || e.EntityNorm == "aujourd'hui" || e.EntityNorm == "mais" {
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
		ShowName:  "Matinale",
	}
	segments := []store.TranscriptSegment{
		{
			ID:           10,
			ChunkID:      "c1",
			StationID:    "station-alpha",
			StartedAtUTC: t0,
			EndedAtUTC:   t0.Add(5 * time.Second),
			Text:         "Les pannes chez HQ inquiètent les élus.",
		},
	}
	aliases := []store.SearchAlias{
		{Canonical: "Hydro-Québec", EntityType: "ORG", Aliases: []string{"HQ", "Hydro"}},
	}
	rules := []store.WatchlistRule{
		{
			ID:              "hydro",
			Name:            "Hydro-Québec",
			Terms:           []string{"Hydro-Québec"},
			Enabled:         true,
			EmailEnabled:    true,
			CooldownMinutes: 30,
		},
		{
			ID:         "other-station",
			Name:       "Other Station Only",
			Terms:      []string{"HQ"},
			StationIDs: []string{"station-beta"},
			Enabled:    true,
		},
		{
			ID:      "disabled-rule",
			Name:    "Disabled",
			Terms:   []string{"HQ"},
			Enabled: false,
		},
	}

	matches := EvaluateWatchlist(chunk, segments, rules, aliases)
	if len(matches) != 1 || matches[0].Rule.ID != "hydro" || len(matches[0].Hits) != 1 {
		t.Fatalf("expected 1 match for 'hydro' via alias HQ, got %+v", matches)
	}
	if matches[0].Hits[0].MatchedTerm != "HQ" {
		t.Fatalf("expected MatchedTerm='HQ', got %q", matches[0].Hits[0].MatchedTerm)
	}
}
