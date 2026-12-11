package web

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

type timelineStation struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	RecordingMode string `json:"recording_mode"`
}

type timelineChunk struct {
	ID           string    `json:"id"`
	ShowID       string    `json:"show_id,omitempty"`
	ShowName     string    `json:"show_name,omitempty"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
	DurationSec  float64   `json:"duration_sec"`
	SizeBytes    int64     `json:"size_bytes"`
	IsPartial    bool      `json:"is_partial"`
	AudioURL     string    `json:"audio_url"`
}

type showBlock struct {
	ShowID       string    `json:"show_id,omitempty"`
	ShowName     string    `json:"show_name"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
}

type timelineResponse struct {
	Timezone       string          `json:"timezone"`
	Date           string          `json:"date"`
	DayStartUTC    time.Time       `json:"day_start_utc"`
	DayEndUTC      time.Time       `json:"day_end_utc"`
	Station        timelineStation `json:"station"`
	AvailableDates []string        `json:"available_dates"`
	Chunks         []timelineChunk `json:"chunks"`
	ShowBlocks     []showBlock     `json:"show_blocks"`
}

func (s *Server) findStation(r *http.Request, id string) (config.Station, bool) {
	for _, st := range s.currentStations(r) {
		if st.ID == id {
			return st, true
		}
	}
	return config.Station{}, false
}

func (s *Server) handleAPITimeline(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	stations := s.currentStations(r)
	if stationID == "" && len(stations) > 0 {
		stationID = stations[0].ID
	}
	st, ok := s.findStation(r, stationID)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}

	dateStr := strings.TrimSpace(q.Get("date"))
	var dayLocal time.Time
	if dateStr == "" {
		nowLocal := time.Now().In(s.cfg.Location)
		dayLocal = time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, s.cfg.Location)
		dateStr = dayLocal.Format("2006-01-02")
	} else {
		parsed, err := time.ParseInLocation("2006-01-02", dateStr, s.cfg.Location)
		if err != nil {
			http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
			return
		}
		dayLocal = parsed
	}

	dayStartUTC := dayLocal.UTC()
	dayEndUTC := dayLocal.AddDate(0, 0, 1).UTC()

	chunks, err := s.store.ListChunksOverlapping(r.Context(), st.ID, dayStartUTC, dayEndUTC)
	if err != nil {
		http.Error(w, "failed to load timeline chunks: "+err.Error(), http.StatusInternalServerError)
		return
	}

	availDates, err := s.store.ListAvailableDates(r.Context(), st.ID, s.cfg.Location)
	if err != nil {
		http.Error(w, "failed to load available dates: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if availDates == nil {
		availDates = []string{}
	}

	outChunks := make([]timelineChunk, 0, len(chunks))
	for _, c := range chunks {
		outChunks = append(outChunks, timelineChunk{
			ID:           c.ID,
			ShowID:       c.ShowID,
			ShowName:     c.ShowName,
			StartedAtUTC: c.StartedAtUTC,
			EndedAtUTC:   c.EndedAtUTC,
			DurationSec:  c.DurationSec,
			SizeBytes:    c.SizeBytes,
			IsPartial:    c.IsPartial,
			AudioURL:     "/audio/" + c.ID,
		})
	}

	blocks := buildShowBlocks(chunks)

	resp := timelineResponse{
		Timezone:    s.cfg.Timezone,
		Date:        dateStr,
		DayStartUTC: dayStartUTC,
		DayEndUTC:   dayEndUTC,
		Station: timelineStation{
			ID:            st.ID,
			Name:          st.Name,
			RecordingMode: st.RecordingMode,
		},
		AvailableDates: availDates,
		Chunks:         outChunks,
		ShowBlocks:     blocks,
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// buildShowBlocks groups contiguous chunks sharing the same show name into clean
// jump pills (splitting if there is a gap > 15 minutes between chunks).
func buildShowBlocks(chunks []store.AudioChunk) []showBlock {
	blocks := make([]showBlock, 0)
	for _, c := range chunks {
		name := strings.TrimSpace(c.ShowName)
		if name == "" {
			name = "Recorded Broadcast"
		}
		if len(blocks) > 0 {
			last := &blocks[len(blocks)-1]
			gap := c.StartedAtUTC.Sub(last.EndedAtUTC)
			if last.ShowID == c.ShowID && last.ShowName == name && gap <= 15*time.Minute {
				if c.EndedAtUTC.After(last.EndedAtUTC) {
					last.EndedAtUTC = c.EndedAtUTC
				}
				continue
			}
		}
		blocks = append(blocks, showBlock{
			ShowID:       c.ShowID,
			ShowName:     name,
			StartedAtUTC: c.StartedAtUTC,
			EndedAtUTC:   c.EndedAtUTC,
		})
	}
	return blocks
}
