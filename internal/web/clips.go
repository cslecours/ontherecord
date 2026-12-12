package web

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/cslecours/ontherecord/internal/store"
)

type clipsListResponse struct {
	Timezone string            `json:"timezone"`
	Count    int               `json:"count"`
	Clips    []store.SavedClip `json:"clips"`
	Tags     []string          `json:"tags"`
}

type clipDetailResponse struct {
	Timezone       string          `json:"timezone"`
	Clip           store.SavedClip `json:"clip"`
	AudioAvailable bool            `json:"audio_available"`
}

func generateClipID() string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("c%x", time.Now().UTC().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

func slugifyFilenamePart(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(raw) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			lastDash = false
		} else if unicode.IsLetter(r) || unicode.IsDigit(r) {
			// Skip accented/non-ASCII safely by turning separators into dashes.
			if !lastDash && b.Len() > 0 {
				b.WriteByte('-')
				lastDash = true
			}
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
		if b.Len() >= 48 {
			break
		}
	}
	return strings.Trim(b.String(), "-")
}

func (s *Server) handleAPIListClips(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := store.ClipFilter{
		Query:     strings.TrimSpace(q.Get("q")),
		StationID: strings.TrimSpace(q.Get("station")),
		Tag:       strings.TrimSpace(q.Get("tag")),
		Limit:     100,
	}
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 200 {
			filter.Limit = n
		}
	}
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			filter.Offset = n
		}
	}

	clips, err := s.store.ListSavedClips(r.Context(), filter)
	if err != nil {
		http.Error(w, "failed to list saved clips: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if clips == nil {
		clips = []store.SavedClip{}
	}

	// Collect all distinct tags across saved clips (unfiltered when filtering by tag so tag chips stay visible).
	tagSource := clips
	if filter.Tag != "" || filter.Query != "" || filter.StationID != "" {
		if allClips, aErr := s.store.ListSavedClips(r.Context(), store.ClipFilter{Limit: 200}); aErr == nil {
			tagSource = allClips
		}
	}
	tagSet := make(map[string]string)
	for _, c := range tagSource {
		for _, t := range c.Tags {
			k := strings.ToLower(strings.TrimSpace(t))
			if k != "" {
				if _, ok := tagSet[k]; !ok {
					tagSet[k] = t
				}
			}
		}
	}
	tags := make([]string, 0, len(tagSet))
	for _, v := range tagSet {
		tags = append(tags, v)
	}
	sort.Slice(tags, func(i, j int) bool {
		return strings.ToLower(tags[i]) < strings.ToLower(tags[j])
	})

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(clipsListResponse{
		Timezone: s.cfg.Timezone,
		Count:    len(clips),
		Clips:    clips,
		Tags:     tags,
	})
}

func (s *Server) handleAPICreateClip(w http.ResponseWriter, r *http.Request) {
	var body struct {
		StationID         string   `json:"station_id"`
		ShowID            string   `json:"show_id"`
		ShowName          string   `json:"show_name"`
		StartedAtUTC      string   `json:"started_at_utc"`
		EndedAtUTC        string   `json:"ended_at_utc"`
		Title             string   `json:"title"`
		Notes             string   `json:"notes"`
		Tags              []string `json:"tags"`
		TranscriptExcerpt string   `json:"transcript_excerpt"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512*1024)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
		return
	}

	stationID := strings.TrimSpace(body.StationID)
	st, ok := s.findStation(r, stationID)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}

	startTime, err := time.Parse(time.RFC3339, strings.TrimSpace(body.StartedAtUTC))
	if err != nil {
		http.Error(w, "invalid started_at_utc (expected RFC3339)", http.StatusBadRequest)
		return
	}
	endTime, err := time.Parse(time.RFC3339, strings.TrimSpace(body.EndedAtUTC))
	if err != nil {
		http.Error(w, "invalid ended_at_utc (expected RFC3339)", http.StatusBadRequest)
		return
	}
	if !endTime.After(startTime) {
		http.Error(w, "ended_at_utc must be after started_at_utc", http.StatusBadRequest)
		return
	}
	if endTime.Sub(startTime) > maxClipDuration {
		http.Error(w, fmt.Sprintf("clip exceeds maximum length of %s", maxClipDuration), http.StatusBadRequest)
		return
	}

	showID := strings.TrimSpace(body.ShowID)
	showName := strings.TrimSpace(body.ShowName)
	if showName == "" || showID == "" {
		if chunks, cErr := s.store.ListChunksOverlapping(r.Context(), stationID, startTime.UTC(), endTime.UTC()); cErr == nil && len(chunks) > 0 {
			for _, c := range chunks {
				if showID == "" && c.ShowID != "" {
					showID = c.ShowID
				}
				if showName == "" && c.ShowName != "" {
					showName = c.ShowName
				}
				if showID != "" && showName != "" {
					break
				}
			}
		}
	}

	excerpt := strings.TrimSpace(body.TranscriptExcerpt)
	if excerpt == "" {
		if segs, sErr := s.store.ListTranscriptSegments(r.Context(), stationID, startTime.UTC(), endTime.UTC()); sErr == nil && len(segs) > 0 {
			parts := make([]string, 0, len(segs))
			for _, seg := range segs {
				if txt := strings.TrimSpace(seg.Text); txt != "" {
					parts = append(parts, txt)
				}
			}
			excerpt = strings.Join(parts, " ")
		}
	}

	title := strings.TrimSpace(body.Title)
	if title == "" {
		stLocal := startTime.In(s.cfg.Location).Format("15:04")
		if showName != "" {
			title = fmt.Sprintf("%s — %s", showName, stLocal)
		} else {
			title = fmt.Sprintf("%s — %s", st.Name, stLocal)
		}
	}

	clip := store.SavedClip{
		ID:                generateClipID(),
		StationID:         st.ID,
		StationName:       st.Name,
		ShowID:            showID,
		ShowName:          showName,
		StartedAtUTC:      startTime.UTC(),
		EndedAtUTC:        endTime.UTC(),
		DurationSec:       endTime.Sub(startTime).Seconds(),
		Title:             title,
		Notes:             strings.TrimSpace(body.Notes),
		Tags:              store.NormalizeTags(body.Tags),
		TranscriptExcerpt: excerpt,
	}

	saved, err := s.store.CreateSavedClip(r.Context(), clip)
	if err != nil {
		http.Error(w, "failed to save clip: "+err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(clipDetailResponse{
		Timezone:       s.cfg.Timezone,
		Clip:           saved,
		AudioAvailable: true,
	})
}

func (s *Server) handleAPIGetClip(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.NotFound(w, r)
		return
	}
	clip, err := s.store.GetSavedClip(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to load clip: "+err.Error(), http.StatusInternalServerError)
		return
	}

	audioAvail := false
	if chunks, cErr := s.store.ListChunksOverlapping(r.Context(), clip.StationID, clip.StartedAtUTC, clip.EndedAtUTC); cErr == nil && len(chunks) > 0 {
		audioAvail = true
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(clipDetailResponse{
		Timezone:       s.cfg.Timezone,
		Clip:           clip,
		AudioAvailable: audioAvail,
	})
}

func (s *Server) handleAPIUpdateClip(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.NotFound(w, r)
		return
	}
	var body struct {
		Title             string   `json:"title"`
		Notes             string   `json:"notes"`
		Tags              []string `json:"tags"`
		TranscriptExcerpt *string  `json:"transcript_excerpt"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512*1024)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
		return
	}
	title := strings.TrimSpace(body.Title)
	if title == "" {
		http.Error(w, "title is required", http.StatusBadRequest)
		return
	}
	var excerptPtr *string
	if body.TranscriptExcerpt != nil {
		trimmed := strings.TrimSpace(*body.TranscriptExcerpt)
		excerptPtr = &trimmed
	}

	updated, err := s.store.UpdateSavedClip(r.Context(), id, title, strings.TrimSpace(body.Notes), body.Tags, excerptPtr)
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to update clip: "+err.Error(), http.StatusInternalServerError)
		return
	}

	audioAvail := false
	if chunks, cErr := s.store.ListChunksOverlapping(r.Context(), updated.StationID, updated.StartedAtUTC, updated.EndedAtUTC); cErr == nil && len(chunks) > 0 {
		audioAvail = true
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(clipDetailResponse{
		Timezone:       s.cfg.Timezone,
		Clip:           updated,
		AudioAvailable: audioAvail,
	})
}

func (s *Server) handleAPIDeleteClip(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.NotFound(w, r)
		return
	}
	err := s.store.DeleteSavedClip(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to delete clip: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleAPISavedClipAudio(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		http.NotFound(w, r)
		return
	}
	clip, err := s.store.GetSavedClip(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "failed to load clip: "+err.Error(), http.StatusInternalServerError)
		return
	}

	q := r.URL.Query()
	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	if format == "" {
		format = "ogg"
	}
	if format != "ogg" && format != "mp3" {
		http.Error(w, "unsupported format (expected ogg or mp3)", http.StatusBadRequest)
		return
	}
	download := q.Get("download") == "1" || strings.EqualFold(q.Get("download"), "true")

	stLocal := clip.StartedAtUTC.In(s.cfg.Location)
	slug := slugifyFilenamePart(clip.Title)
	var baseName string
	if slug != "" {
		baseName = fmt.Sprintf("%s_%s_%s", slug, stLocal.Format("20060102"), stLocal.Format("150405"))
	} else {
		baseName = fmt.Sprintf("%s_%s_%s", clip.StationID, stLocal.Format("20060102"), stLocal.Format("150405"))
	}

	s.serveRenderedClip(w, r, clip.StationID, clip.StartedAtUTC, clip.EndedAtUTC, format, baseName, !download)
}
