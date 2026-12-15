package web

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/store"
)

func (s *Server) handleAPITranscriptExport(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	if stationID == "" {
		http.Error(w, "station is required", http.StatusBadRequest)
		return
	}
	st, ok := s.findStation(r, stationID)
	stationName := stationID
	if ok {
		stationName = st.Name
	}

	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	if format == "" {
		format = "txt"
	}
	var contentType string
	switch format {
	case "txt":
		contentType = "text/plain; charset=utf-8"
	case "md":
		contentType = "text/markdown; charset=utf-8"
	case "srt":
		contentType = "application/x-subrip; charset=utf-8"
	case "vtt":
		contentType = "text/vtt; charset=utf-8"
	default:
		http.Error(w, "unsupported format (expected txt, md, srt, or vtt)", http.StatusBadRequest)
		return
	}

	showFilter := strings.TrimSpace(q.Get("show"))
	startRaw := strings.TrimSpace(q.Get("start"))
	endRaw := strings.TrimSpace(q.Get("end"))

	var (
		startUTC   time.Time
		endUTC     time.Time
		scopeLabel string
		fileScope  string
		relativeTo *time.Time
	)

	if startRaw != "" || endRaw != "" {
		stTime, err := time.Parse(time.RFC3339, startRaw)
		if err != nil {
			http.Error(w, "invalid start timestamp (expected RFC3339)", http.StatusBadRequest)
			return
		}
		enTime, err := time.Parse(time.RFC3339, endRaw)
		if err != nil {
			http.Error(w, "invalid end timestamp (expected RFC3339)", http.StatusBadRequest)
			return
		}
		if !enTime.After(stTime) {
			http.Error(w, "end must be after start", http.StatusBadRequest)
			return
		}
		startUTC = stTime.UTC()
		endUTC = enTime.UTC()
		relativeTo = &startUTC
		stLocal := startUTC.In(s.cfg.Location)
		enLocal := endUTC.In(s.cfg.Location)
		scopeLabel = fmt.Sprintf("%s %s–%s (%s)", stLocal.Format("2006-01-02"), stLocal.Format("15:04:05"), enLocal.Format("15:04:05"), s.cfg.Timezone)
		fileScope = fmt.Sprintf("%s_%s-%s", stLocal.Format("20060102"), stLocal.Format("150405"), enLocal.Format("150405"))
	} else {
		dateStr := strings.TrimSpace(q.Get("date"))
		var dayLocal time.Time
		if dateStr == "" {
			now := time.Now().In(s.cfg.Location)
			dayLocal = time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, s.cfg.Location)
			dateStr = dayLocal.Format("2006-01-02")
		} else {
			parsed, err := time.ParseInLocation("2006-01-02", dateStr, s.cfg.Location)
			if err != nil {
				http.Error(w, "invalid date (expected YYYY-MM-DD)", http.StatusBadRequest)
				return
			}
			dayLocal = parsed
		}
		startUTC = dayLocal.UTC()
		endUTC = dayLocal.AddDate(0, 0, 1).UTC()
		scopeLabel = fmt.Sprintf("%s (%s)", dateStr, s.cfg.Timezone)
		fileScope = dateStr
	}

	segs, err := s.store.ListTranscriptSegments(r.Context(), stationID, startUTC, endUTC)
	if err != nil {
		http.Error(w, "failed to load transcript: "+err.Error(), http.StatusInternalServerError)
		return
	}

	if showFilter != "" {
		filtered := make([]store.TranscriptSegment, 0, len(segs))
		for _, seg := range segs {
			if seg.ShowID == showFilter || strings.EqualFold(seg.ShowName, showFilter) {
				filtered = append(filtered, seg)
			}
		}
		segs = filtered
		if slug := slugifyFilenamePart(showFilter); slug != "" {
			fileScope = fileScope + "_" + slug
		}
		scopeLabel = scopeLabel + " · " + showFilter
	}

	var body string
	switch format {
	case "txt":
		body = formatTranscriptTXT(stationName, scopeLabel, segs, s.cfg.Location)
	case "md":
		body = formatTranscriptMD(stationName, scopeLabel, segs, s.cfg.Location)
	case "srt":
		body = formatTranscriptSubtitles(segs, relativeTo, false)
	case "vtt":
		body = formatTranscriptSubtitles(segs, relativeTo, true)
	}

	filename := fmt.Sprintf("%s_%s.%s", stationID, fileScope, format)
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	_, _ = w.Write([]byte(body))
}

func formatTranscriptTXT(stationName, scopeLabel string, segs []store.TranscriptSegment, loc *time.Location) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("%s — %s\n", stationName, scopeLabel))
	b.WriteString(strings.Repeat("=", 60) + "\n")

	if len(segs) == 0 {
		b.WriteString("\n(No transcript segments found for this selection.)\n")
		return b.String()
	}

	prevShow := ""
	for _, seg := range segs {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		show := strings.TrimSpace(seg.ShowName)
		if show != "" && show != prevShow {
			b.WriteString(fmt.Sprintf("\n--- %s (%s) ---\n\n", show, seg.StartedAtUTC.In(loc).Format("15:04")))
			prevShow = show
		}
		if sp := strings.TrimSpace(seg.SpeakerName); sp != "" {
			b.WriteString(fmt.Sprintf("[%s] %s: %s\n", seg.StartedAtUTC.In(loc).Format("15:04:05"), sp, txt))
		} else {
			b.WriteString(fmt.Sprintf("[%s] %s\n", seg.StartedAtUTC.In(loc).Format("15:04:05"), txt))
		}
	}
	return b.String()
}

func formatTranscriptMD(stationName, scopeLabel string, segs []store.TranscriptSegment, loc *time.Location) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("# %s — %s\n", stationName, scopeLabel))

	if len(segs) == 0 {
		b.WriteString("\n_No transcript segments found for this selection._\n")
		return b.String()
	}

	prevShow := ""
	prevSpeaker := ""
	var prevEnd time.Time
	paraStart := true
	paraChars := 0

	for _, seg := range segs {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		show := strings.TrimSpace(seg.ShowName)
		if show != "" && show != prevShow {
			if !paraStart {
				b.WriteString("\n")
			}
			b.WriteString(fmt.Sprintf("\n## %s (%s)\n\n", show, seg.StartedAtUTC.In(loc).Format("15:04")))
			prevShow = show
			prevSpeaker = ""
			paraStart = true
			paraChars = 0
		}

		gap := time.Duration(0)
		if !prevEnd.IsZero() && seg.StartedAtUTC.After(prevEnd) {
			gap = seg.StartedAtUTC.Sub(prevEnd)
		}
		speakerChanged := seg.SpeakerID != "" && seg.SpeakerID != prevSpeaker

		if !paraStart && (speakerChanged || gap >= 2*time.Second || paraChars >= 420) {
			b.WriteString("\n\n")
			paraStart = true
			paraChars = 0
		}

		if paraStart {
			if sp := strings.TrimSpace(seg.SpeakerName); sp != "" {
				b.WriteString(fmt.Sprintf("**[%s] %s:** %s", seg.StartedAtUTC.In(loc).Format("15:04:05"), sp, txt))
			} else {
				b.WriteString(fmt.Sprintf("**[%s]** %s", seg.StartedAtUTC.In(loc).Format("15:04:05"), txt))
			}
			paraStart = false
			paraChars = len(txt)
		} else {
			b.WriteString(" " + txt)
			paraChars += len(txt) + 1
		}
		if seg.SpeakerID != "" {
			prevSpeaker = seg.SpeakerID
		}
		prevEnd = seg.EndedAtUTC
	}
	if !paraStart {
		b.WriteString("\n")
	}
	return b.String()
}

func formatTranscriptSubtitles(segs []store.TranscriptSegment, anchor *time.Time, vtt bool) string {
	var b strings.Builder
	if vtt {
		b.WriteString("WEBVTT\n\n")
	}
	if len(segs) == 0 {
		return b.String()
	}

	var origin time.Time
	if anchor != nil {
		origin = anchor.UTC()
	} else {
		origin = segs[0].StartedAtUTC.UTC()
	}

	cueIdx := 0
	for _, seg := range segs {
		txt := strings.TrimSpace(seg.Text)
		if txt == "" {
			continue
		}
		startOff := seg.StartedAtUTC.UTC().Sub(origin)
		if startOff < 0 {
			startOff = 0
		}
		endOff := seg.EndedAtUTC.UTC().Sub(origin)
		if endOff <= startOff {
			endOff = startOff + time.Second
		}
		cueIdx++
		if !vtt {
			b.WriteString(fmt.Sprintf("%d\n", cueIdx))
		}
		cueText := txt
		if sp := strings.TrimSpace(seg.SpeakerName); sp != "" {
			if vtt {
				cueText = fmt.Sprintf("<v %s>%s", sp, txt)
			} else {
				cueText = fmt.Sprintf("%s: %s", sp, txt)
			}
		}
		b.WriteString(fmt.Sprintf("%s --> %s\n%s\n\n",
			formatCueTime(startOff, vtt),
			formatCueTime(endOff, vtt),
			cueText,
		))
	}
	return b.String()
}

func formatCueTime(d time.Duration, vtt bool) string {
	if d < 0 {
		d = 0
	}
	totalMS := d.Milliseconds()
	hrs := totalMS / 3_600_000
	mins := (totalMS % 3_600_000) / 60_000
	secs := (totalMS % 60_000) / 1000
	ms := totalMS % 1000
	sep := ","
	if vtt {
		sep = "."
	}
	return fmt.Sprintf("%02d:%02d:%02d%s%03d", hrs, mins, secs, sep, ms)
}
