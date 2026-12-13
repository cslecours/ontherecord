package embed

import (
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

// BuildWindows groups consecutive transcript segments from a single audio chunk
// into overlapping sliding passages suitable for dense semantic embeddings.
//
// Each window spans roughly windowSec seconds and advances by strideSec seconds,
// keeping exact segment boundaries and timestamps so search hits jump cleanly into /listen.
func BuildWindows(chunk store.AudioChunk, segments []store.TranscriptSegment, windowSec, strideSec int) []store.TranscriptWindow {
	if len(segments) == 0 {
		return nil
	}
	if windowSec <= 0 {
		windowSec = 60
	}
	if strideSec <= 0 || strideSec > windowSec {
		strideSec = max(windowSec*3/4, 1)
	}
	winDur := time.Duration(windowSec) * time.Second
	strideDur := time.Duration(strideSec) * time.Second

	// Filter out empty segments while preserving chronological order.
	clean := make([]store.TranscriptSegment, 0, len(segments))
	for _, s := range segments {
		if strings.TrimSpace(s.Text) != "" {
			clean = append(clean, s)
		}
	}
	if len(clean) == 0 {
		return nil
	}

	var out []store.TranscriptWindow
	startIdx := 0
	for startIdx < len(clean) {
		winStart := clean[startIdx].StartedAtUTC
		winTargetEnd := winStart.Add(winDur)

		endIdx := startIdx
		var parts []string
		for endIdx < len(clean) {
			seg := clean[endIdx]
			if endIdx > startIdx && !seg.StartedAtUTC.Before(winTargetEnd) {
				break
			}
			parts = append(parts, strings.TrimSpace(seg.Text))
			endIdx++
		}
		last := clean[endIdx-1]
		text := strings.Join(parts, " ")

		stationID := chunk.StationID
		if stationID == "" {
			stationID = clean[startIdx].StationID
		}
		showID := chunk.ShowID
		if showID == "" {
			showID = clean[startIdx].ShowID
		}
		showName := chunk.ShowName
		if showName == "" {
			showName = clean[startIdx].ShowName
		}

		out = append(out, store.TranscriptWindow{
			ChunkID:        chunk.ID,
			StationID:      stationID,
			ShowID:         showID,
			ShowName:       showName,
			StartedAtUTC:   winStart.UTC(),
			EndedAtUTC:     last.EndedAtUTC.UTC(),
			FirstSegmentID: clean[startIdx].ID,
			LastSegmentID:  last.ID,
			Text:           text,
		})

		// If this window already reached the final segment, we're done.
		if endIdx >= len(clean) {
			break
		}

		// Advance startIdx to the first segment at or after winStart + strideDur.
		nextStartTime := winStart.Add(strideDur)
		nextIdx := startIdx + 1
		for nextIdx < endIdx && clean[nextIdx].StartedAtUTC.Before(nextStartTime) {
			nextIdx++
		}
		if nextIdx <= startIdx {
			nextIdx = startIdx + 1
		}
		startIdx = nextIdx
	}

	return out
}
