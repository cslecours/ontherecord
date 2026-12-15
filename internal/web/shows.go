package web

import (
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

const unscheduledShowKey = "_unscheduled"

type showSummary struct {
	StationID                string     `json:"station_id"`
	StationName              string     `json:"station_name"`
	ShowKey                  string     `json:"show_key"`
	ShowID                   string     `json:"show_id,omitempty"`
	ShowName                 string     `json:"show_name"`
	ScheduleDays             []string   `json:"schedule_days,omitempty"`
	ScheduleStart            string     `json:"schedule_start,omitempty"`
	ScheduleEnd              string     `json:"schedule_end,omitempty"`
	IsLive                   bool       `json:"is_live"`
	EpisodeCount             int        `json:"episode_count"`
	TotalDurationSec         float64    `json:"total_duration_sec"`
	TotalChunks              int        `json:"total_chunks"`
	TranscribedChunks        int        `json:"transcribed_chunks"`
	LatestEpisodeDate        string     `json:"latest_episode_date,omitempty"`
	LatestEpisodeAtUTC       *time.Time `json:"latest_episode_at_utc,omitempty"`
	LatestEpisodeEndUTC      *time.Time `json:"latest_episode_end_utc,omitempty"`
	LatestEpisodeDurationSec float64    `json:"latest_episode_duration_sec,omitempty"`
}

type showStationRow struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	RecordingMode   string        `json:"recording_mode"`
	Status          string        `json:"status"`
	CurrentShowName string        `json:"current_show_name,omitempty"`
	Shows           []showSummary `json:"shows"`
}

type episodeView struct {
	EpisodeNumber     int       `json:"episode_number"`
	StationID         string    `json:"station_id"`
	StationName       string    `json:"station_name"`
	ShowKey           string    `json:"show_key"`
	ShowID            string    `json:"show_id,omitempty"`
	ShowName          string    `json:"show_name"`
	Date              string    `json:"date"`
	StartedAtUTC      time.Time `json:"started_at_utc"`
	EndedAtUTC        time.Time `json:"ended_at_utc"`
	DurationSec       float64   `json:"duration_sec"`
	SizeBytes         int64     `json:"size_bytes"`
	ChunkCount        int       `json:"chunk_count"`
	TranscribedChunks int       `json:"transcribed_chunks"`
	TranscriptStatus  string    `json:"transcript_status"` // "done" | "partial" | "pending"
	PreviewText       string    `json:"preview_text,omitempty"`
}

type showsCatalogResponse struct {
	Timezone       string           `json:"timezone"`
	NowUTC         time.Time        `json:"now_utc"`
	Stations       []showStationRow `json:"stations"`
	RecentEpisodes []episodeView    `json:"recent_episodes"`
}

type showDetailResponse struct {
	Timezone      string        `json:"timezone"`
	Show          showSummary   `json:"show"`
	TotalEpisodes int           `json:"total_episodes"`
	Episodes      []episodeView `json:"episodes"`
}

func makeShowKey(showID, showName string) string {
	if id := strings.TrimSpace(showID); id != "" {
		return id
	}
	if name := strings.TrimSpace(showName); name != "" {
		return "name:" + name
	}
	return unscheduledShowKey
}

func parseShowKey(key string) (showID, showName string) {
	if key == unscheduledShowKey {
		return "", ""
	}
	if strings.HasPrefix(key, "name:") {
		return "", strings.TrimPrefix(key, "name:")
	}
	return key, ""
}

func displayShowName(showName, showID string) string {
	if s := strings.TrimSpace(showName); s != "" {
		return s
	}
	if s := strings.TrimSpace(showID); s != "" {
		return s
	}
	return "Recorded Broadcast"
}

func episodeTranscriptStatus(transcribed, total int) string {
	if total <= 0 || transcribed <= 0 {
		return "pending"
	}
	if transcribed >= total {
		return "done"
	}
	return "partial"
}

func (s *Server) handleAPIShows(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stationFilter := strings.TrimSpace(q.Get("station"))
	searchQuery := strings.ToLower(strings.TrimSpace(q.Get("q")))

	stations := s.currentStations(r)
	stationMap := make(map[string]config.Station, len(stations))
	for _, st := range stations {
		stationMap[st.ID] = st
	}

	statesList, err := s.store.ListStationStates(r.Context())
	if err != nil {
		http.Error(w, "failed to load station states: "+err.Error(), http.StatusInternalServerError)
		return
	}
	stateMap := make(map[string]store.StationState, len(statesList))
	for _, st := range statesList {
		stateMap[st.StationID] = st
	}

	episodes, err := s.store.ListShowEpisodes(r.Context(), store.EpisodeFilter{
		StationID: stationFilter,
	}, s.cfg.Location)
	if err != nil {
		http.Error(w, "failed to load show episodes: "+err.Error(), http.StatusInternalServerError)
		return
	}

	type showBucketKey struct {
		stationID string
		showKey   string
	}
	summaries := make(map[showBucketKey]*showSummary)
	showOrderByStation := make(map[string][]string)
	addedKey := make(map[showBucketKey]bool)

	addOrder := func(stationID, showKey string) {
		bk := showBucketKey{stationID: stationID, showKey: showKey}
		if !addedKey[bk] {
			addedKey[bk] = true
			showOrderByStation[stationID] = append(showOrderByStation[stationID], showKey)
		}
	}

	// Seed configured shows first so their schedule metadata and order are preserved.
	for _, st := range stations {
		if stationFilter != "" && st.ID != stationFilter {
			continue
		}
		stState := stateMap[st.ID]
		for _, sh := range st.Shows {
			key := makeShowKey(sh.ID, sh.Name)
			bk := showBucketKey{stationID: st.ID, showKey: key}
			isLive := stState.Status == "recording" &&
				stState.CurrentShowName != "" &&
				strings.EqualFold(strings.TrimSpace(stState.CurrentShowName), strings.TrimSpace(sh.Name))
			summaries[bk] = &showSummary{
				StationID:     st.ID,
				StationName:   st.Name,
				ShowKey:       key,
				ShowID:        sh.ID,
				ShowName:      displayShowName(sh.Name, sh.ID),
				ScheduleDays:  sh.Days,
				ScheduleStart: sh.Start,
				ScheduleEnd:   sh.End,
				IsLive:        isLive,
			}
			addOrder(st.ID, key)
		}
	}

	// Aggregate recorded episodes into their show summaries.
	for _, ep := range episodes {
		stName := ep.StationID
		if st, ok := stationMap[ep.StationID]; ok {
			stName = st.Name
		}
		key := makeShowKey(ep.ShowID, ep.ShowName)
		bk := showBucketKey{stationID: ep.StationID, showKey: key}
		sum, ok := summaries[bk]
		if !ok {
			stState := stateMap[ep.StationID]
			name := displayShowName(ep.ShowName, ep.ShowID)
			isLive := stState.Status == "recording" &&
				stState.CurrentShowName != "" &&
				strings.EqualFold(strings.TrimSpace(stState.CurrentShowName), strings.TrimSpace(name))
			sum = &showSummary{
				StationID:   ep.StationID,
				StationName: stName,
				ShowKey:     key,
				ShowID:      ep.ShowID,
				ShowName:    name,
				IsLive:      isLive,
			}
			summaries[bk] = sum
			addOrder(ep.StationID, key)
		}
		sum.EpisodeCount++
		sum.TotalDurationSec += ep.DurationSec
		sum.TotalChunks += ep.ChunkCount
		sum.TranscribedChunks += ep.TranscribedChunks
		if sum.LatestEpisodeAtUTC == nil || ep.StartedAtUTC.After(*sum.LatestEpisodeAtUTC) {
			start := ep.StartedAtUTC
			end := ep.EndedAtUTC
			sum.LatestEpisodeAtUTC = &start
			sum.LatestEpisodeEndUTC = &end
			sum.LatestEpisodeDate = ep.StartedAtUTC.In(s.cfg.Location).Format("2006-01-02")
			sum.LatestEpisodeDurationSec = ep.DurationSec
		}
	}

	// Build station rows in configured station order (plus any historical stations).
	stationIDs := make([]string, 0, len(stations))
	seenStation := make(map[string]bool, len(stations))
	for _, st := range stations {
		if stationFilter != "" && st.ID != stationFilter {
			continue
		}
		stationIDs = append(stationIDs, st.ID)
		seenStation[st.ID] = true
	}
	for stID := range showOrderByStation {
		if !seenStation[stID] {
			stationIDs = append(stationIDs, stID)
			seenStation[stID] = true
		}
	}

	rows := make([]showStationRow, 0, len(stationIDs))
	for _, stID := range stationIDs {
		st, hasCfg := stationMap[stID]
		stName := stID
		recMode := ""
		if hasCfg {
			stName = st.Name
			recMode = st.RecordingMode
		}
		stState := stateMap[stID]

		keys := showOrderByStation[stID]
		stationShows := make([]showSummary, 0, len(keys))
		for _, key := range keys {
			sum := summaries[showBucketKey{stationID: stID, showKey: key}]
			if sum == nil {
				continue
			}
			if searchQuery != "" {
				hay := strings.ToLower(sum.ShowName + " " + sum.StationName + " " + sum.ShowID)
				if !strings.Contains(hay, searchQuery) {
					continue
				}
			}
			stationShows = append(stationShows, *sum)
		}

		// Sort shows within a station: live first, then most recently aired, then unscheduled last.
		sort.SliceStable(stationShows, func(i, j int) bool {
			a, b := stationShows[i], stationShows[j]
			if a.IsLive != b.IsLive {
				return a.IsLive
			}
			aUnsched := a.ShowKey == unscheduledShowKey
			bUnsched := b.ShowKey == unscheduledShowKey
			if aUnsched != bUnsched {
				return !aUnsched
			}
			if a.LatestEpisodeAtUTC != nil && b.LatestEpisodeAtUTC != nil {
				if !a.LatestEpisodeAtUTC.Equal(*b.LatestEpisodeAtUTC) {
					return a.LatestEpisodeAtUTC.After(*b.LatestEpisodeAtUTC)
				}
			} else if a.LatestEpisodeAtUTC != nil {
				return true
			} else if b.LatestEpisodeAtUTC != nil {
				return false
			}
			return strings.ToLower(a.ShowName) < strings.ToLower(b.ShowName)
		})

		if len(stationShows) == 0 && searchQuery != "" {
			continue
		}

		rows = append(rows, showStationRow{
			ID:              stID,
			Name:            stName,
			RecordingMode:   recMode,
			Status:          stState.Status,
			CurrentShowName: stState.CurrentShowName,
			Shows:           stationShows,
		})
	}

	// Build "Recently Aired" shelf (up to 16 newest episodes matching filters).
	recentRaw := make([]store.ShowEpisode, 0, 16)
	previewChunkIDs := make([]string, 0, 16)
	for _, ep := range episodes {
		if len(recentRaw) >= 16 {
			break
		}
		stName := ep.StationID
		if st, ok := stationMap[ep.StationID]; ok {
			stName = st.Name
		}
		showName := displayShowName(ep.ShowName, ep.ShowID)
		if searchQuery != "" {
			hay := strings.ToLower(showName + " " + stName + " " + ep.ShowID)
			if !strings.Contains(hay, searchQuery) {
				continue
			}
		}
		recentRaw = append(recentRaw, ep)
		if ep.FirstChunkID != "" && ep.TranscribedChunks > 0 {
			previewChunkIDs = append(previewChunkIDs, ep.FirstChunkID)
		}
	}

	previews, _ := s.store.ListChunkPreviewTexts(r.Context(), previewChunkIDs, 160)
	recent := make([]episodeView, 0, len(recentRaw))
	for _, ep := range recentRaw {
		stName := ep.StationID
		if st, ok := stationMap[ep.StationID]; ok {
			stName = st.Name
		}
		recent = append(recent, episodeView{
			StationID:         ep.StationID,
			StationName:       stName,
			ShowKey:           makeShowKey(ep.ShowID, ep.ShowName),
			ShowID:            ep.ShowID,
			ShowName:          displayShowName(ep.ShowName, ep.ShowID),
			Date:              ep.StartedAtUTC.In(s.cfg.Location).Format("2006-01-02"),
			StartedAtUTC:      ep.StartedAtUTC,
			EndedAtUTC:        ep.EndedAtUTC,
			DurationSec:       ep.DurationSec,
			SizeBytes:         ep.SizeBytes,
			ChunkCount:        ep.ChunkCount,
			TranscribedChunks: ep.TranscribedChunks,
			TranscriptStatus:  episodeTranscriptStatus(ep.TranscribedChunks, ep.ChunkCount),
			PreviewText:       previews[ep.FirstChunkID],
		})
	}

	resp := showsCatalogResponse{
		Timezone:       s.cfg.Timezone,
		NowUTC:         time.Now().UTC(),
		Stations:       rows,
		RecentEpisodes: recent,
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) handleAPIShowDetail(w http.ResponseWriter, r *http.Request) {
	stationID := strings.TrimSpace(r.PathValue("station"))
	showKey := strings.TrimSpace(r.PathValue("show"))
	if stationID == "" || showKey == "" {
		http.Error(w, "station and show are required", http.StatusBadRequest)
		return
	}

	q := r.URL.Query()
	limit := 200
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			limit = v
		}
	}
	if limit > 500 {
		limit = 500
	}
	offset := 0
	if raw := strings.TrimSpace(q.Get("offset")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v >= 0 {
			offset = v
		}
	}

	showID, showName := parseShowKey(showKey)
	st, hasStation := s.findStation(r, stationID)
	stationName := stationID
	if hasStation {
		stationName = st.Name
	}

	var cfgShow *config.Show
	if hasStation && showID != "" {
		for i := range st.Shows {
			if st.Shows[i].ID == showID {
				cfgShow = &st.Shows[i]
				break
			}
		}
	}

	episodes, err := s.store.ListShowEpisodes(r.Context(), store.EpisodeFilter{
		StationID:    stationID,
		FilterByShow: true,
		ShowID:       showID,
		ShowName:     showName,
	}, s.cfg.Location)
	if err != nil {
		http.Error(w, "failed to load episodes: "+err.Error(), http.StatusInternalServerError)
		return
	}

	if len(episodes) == 0 && cfgShow == nil {
		http.Error(w, "show not found", http.StatusNotFound)
		return
	}

	statesList, _ := s.store.ListStationStates(r.Context())
	var stState store.StationState
	for _, item := range statesList {
		if item.StationID == stationID {
			stState = item
			break
		}
	}

	resolvedName := displayShowName(showName, showID)
	if cfgShow != nil {
		resolvedName = displayShowName(cfgShow.Name, cfgShow.ID)
	} else if len(episodes) > 0 {
		resolvedName = displayShowName(episodes[0].ShowName, episodes[0].ShowID)
	}

	summary := showSummary{
		StationID:    stationID,
		StationName:  stationName,
		ShowKey:      showKey,
		ShowID:       showID,
		ShowName:     resolvedName,
		EpisodeCount: len(episodes),
		IsLive: stState.Status == "recording" &&
			stState.CurrentShowName != "" &&
			strings.EqualFold(strings.TrimSpace(stState.CurrentShowName), strings.TrimSpace(resolvedName)),
	}
	if cfgShow != nil {
		summary.ScheduleDays = cfgShow.Days
		summary.ScheduleStart = cfgShow.Start
		summary.ScheduleEnd = cfgShow.End
	}
	for _, ep := range episodes {
		summary.TotalDurationSec += ep.DurationSec
		summary.TotalChunks += ep.ChunkCount
		summary.TranscribedChunks += ep.TranscribedChunks
	}
	if len(episodes) > 0 {
		latest := episodes[0]
		start := latest.StartedAtUTC
		end := latest.EndedAtUTC
		summary.LatestEpisodeAtUTC = &start
		summary.LatestEpisodeEndUTC = &end
		summary.LatestEpisodeDate = latest.StartedAtUTC.In(s.cfg.Location).Format("2006-01-02")
		summary.LatestEpisodeDurationSec = latest.DurationSec
	}

	total := len(episodes)
	startIdx := offset
	if startIdx > total {
		startIdx = total
	}
	endIdx := startIdx + limit
	if endIdx > total {
		endIdx = total
	}
	page := episodes[startIdx:endIdx]

	previewIDs := make([]string, 0, len(page))
	for _, ep := range page {
		if ep.FirstChunkID != "" && ep.TranscribedChunks > 0 {
			previewIDs = append(previewIDs, ep.FirstChunkID)
		}
	}
	previews, _ := s.store.ListChunkPreviewTexts(r.Context(), previewIDs, 220)

	outEpisodes := make([]episodeView, 0, len(page))
	for i, ep := range page {
		epNum := total - (startIdx + i)
		outEpisodes = append(outEpisodes, episodeView{
			EpisodeNumber:     epNum,
			StationID:         ep.StationID,
			StationName:       stationName,
			ShowKey:           showKey,
			ShowID:            ep.ShowID,
			ShowName:          resolvedName,
			Date:              ep.StartedAtUTC.In(s.cfg.Location).Format("2006-01-02"),
			StartedAtUTC:      ep.StartedAtUTC,
			EndedAtUTC:        ep.EndedAtUTC,
			DurationSec:       ep.DurationSec,
			SizeBytes:         ep.SizeBytes,
			ChunkCount:        ep.ChunkCount,
			TranscribedChunks: ep.TranscribedChunks,
			TranscriptStatus:  episodeTranscriptStatus(ep.TranscribedChunks, ep.ChunkCount),
			PreviewText:       previews[ep.FirstChunkID],
		})
	}

	resp := showDetailResponse{
		Timezone:      s.cfg.Timezone,
		Show:          summary,
		TotalEpisodes: total,
		Episodes:      outEpisodes,
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}
