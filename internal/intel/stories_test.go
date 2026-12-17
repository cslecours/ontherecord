package intel

import (
	"strings"
	"testing"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func TestClusterStoriesCrossStationAndLabeling(t *testing.T) {
	base := time.Date(2026, 12, 16, 7, 0, 0, 0, time.UTC)

	windows := []store.TranscriptWindow{
		// Story 1: Hydro-Québec rates covered on 3 stations (vector near [1,0,0])
		{
			ID: 1, ChunkID: "c-a1", StationID: "station-a", ShowName: "Morning A",
			StartedAtUTC: base, EndedAtUTC: base.Add(time.Minute),
			FirstSegmentID: 1, LastSegmentID: 3,
			Text:      "Hydro-Québec annonce une hausse des tarifs résidentiels dès avril prochain.",
			Embedding: []float32{0.99, 0.05, 0},
		},
		{
			ID: 2, ChunkID: "c-a1", StationID: "station-a", ShowName: "Morning A",
			StartedAtUTC: base.Add(45 * time.Second), EndedAtUTC: base.Add(105 * time.Second),
			FirstSegmentID: 4, LastSegmentID: 6,
			Text:      "Les tarifs d'électricité et la facture Hydro-Québec inquiètent les familles.",
			Embedding: []float32{0.98, 0.08, 0},
		},
		{
			ID: 3, ChunkID: "c-b1", StationID: "station-b", ShowName: "Matin B",
			StartedAtUTC: base.Add(30 * time.Minute), EndedAtUTC: base.Add(31 * time.Minute),
			FirstSegmentID: 10, LastSegmentID: 12,
			Text:      "Réactions politiques après la hausse des tarifs annoncée par Hydro-Québec.",
			Embedding: []float32{0.97, 0.06, 0.04},
		},
		{
			ID: 4, ChunkID: "c-c1", StationID: "station-c", ShowName: "Midday C",
			StartedAtUTC: base.Add(2 * time.Hour), EndedAtUTC: base.Add(2*time.Hour + time.Minute),
			FirstSegmentID: 20, LastSegmentID: 22,
			Text:      "Débat sur la tarification et les tarifs résidentiels chez Hydro-Québec.",
			Embedding: []float32{0.96, 0.02, 0.05},
		},
		// Story 2: Transit metro extension covered on 2 stations (vector near [0,1,0])
		{
			ID: 5, ChunkID: "c-a2", StationID: "station-a", ShowName: "Morning A",
			StartedAtUTC: base.Add(1 * time.Hour), EndedAtUTC: base.Add(61 * time.Minute),
			FirstSegmentID: 30, LastSegmentID: 32,
			Text:      "Le prolongement du métro et le financement du transport collectif piétinent.",
			Embedding: []float32{0.02, 0.99, 0.04},
		},
		{
			ID: 6, ChunkID: "c-b2", StationID: "station-b", ShowName: "Matin B",
			StartedAtUTC: base.Add(90 * time.Minute), EndedAtUTC: base.Add(91 * time.Minute),
			FirstSegmentID: 40, LastSegmentID: 42,
			Text:      "Transport collectif: les retards du prolongement du métro critiqués par les maires.",
			Embedding: []float32{0.05, 0.98, 0.03},
		},
		// Isolated single-station window (should be filtered out when MinStations=2)
		{
			ID: 7, ChunkID: "c-c2", StationID: "station-c", ShowName: "Sports C",
			StartedAtUTC: base.Add(3 * time.Hour), EndedAtUTC: base.Add(3*time.Hour + time.Minute),
			FirstSegmentID: 50, LastSegmentID: 51,
			Text:      "Victoire en prolongation au hockey junior hier soir.",
			Embedding: []float32{0, 0.02, 0.99},
		},
	}

	entities := []store.TranscriptEntity{
		{ID: 1, ChunkID: "c-a1", SegmentID: 2, StationID: "station-a", StartedAtUTC: base, EndedAtUTC: base.Add(20 * time.Second), EntityText: "Hydro-Québec", EntityNorm: "hydro-quebec", EntityType: "ORG"},
		{ID: 2, ChunkID: "c-b1", SegmentID: 11, StationID: "station-b", StartedAtUTC: base.Add(30 * time.Minute), EndedAtUTC: base.Add(30*time.Minute + 20*time.Second), EntityText: "Hydro-Québec", EntityNorm: "hydro-quebec", EntityType: "ORG"},
		{ID: 3, ChunkID: "c-c1", SegmentID: 21, StationID: "station-c", StartedAtUTC: base.Add(2 * time.Hour), EndedAtUTC: base.Add(2*time.Hour + 20*time.Second), EntityText: "Hydro-Québec", EntityNorm: "hydro-quebec", EntityType: "ORG"},
	}

	stories := ClusterStories(windows, entities, StoryClusterOptions{
		MinStations: 2,
		Limit:       10,
	})
	if len(stories) != 2 {
		t.Fatalf("expected 2 cross-station stories, got %d: %+v", len(stories), stories)
	}

	// Top story must be Hydro-Québec (3 stations > 2 stations).
	top := stories[0]
	if top.StationCount != 3 || top.WindowCount != 4 {
		t.Fatalf("expected top story with 3 stations and 4 windows, got %+v", top)
	}
	// Adjacent windows on station-a should collapse into 1 span (so 3 spans total).
	if top.SpanCount != 3 || len(top.Spans) != 3 {
		t.Fatalf("expected 3 collapsed spans for top story, got %d: %+v", top.SpanCount, top.Spans)
	}
	if len(top.Entities) == 0 || top.Entities[0] != "Hydro-Québec" {
		t.Fatalf("expected Hydro-Québec as primary entity, got %+v", top.Entities)
	}
	if !strings.Contains(top.Title, "Hydro-Québec") {
		t.Fatalf("expected title to contain Hydro-Québec, got %q", top.Title)
	}

	// Second story has no NER entities, so it should auto-label cleanly from TF-IDF keywords.
	second := stories[1]
	if second.StationCount != 2 || len(second.Keywords) == 0 || second.Title == "" {
		t.Fatalf("expected second story auto-labeled from keywords, got %+v", second)
	}
}
