package web

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/cslecours/ontherecord/internal/storage"
)

const (
	maxClipDuration       = 60 * time.Minute
	maxConcurrentClipJobs = 2
)

type clipRenderFunc func(ctx context.Context, concatListPath string, offsetSec, durSec float64, format, outPath string) error

func (s *Server) defaultClipRender(ctx context.Context, concatListPath string, offsetSec, durSec float64, format, outPath string) error {
	args := []string{
		"-hide_banner",
		"-loglevel", "error",
		"-nostdin",
		"-y",
		"-f", "concat",
		"-safe", "0",
		"-i", concatListPath,
		"-ss", fmt.Sprintf("%.3f", offsetSec),
		"-t", fmt.Sprintf("%.3f", durSec),
		"-vn",
	}

	switch format {
	case "mp3":
		args = append(args, "-c:a", "libmp3lame", "-b:a", "64k", "-ac", "1", outPath)
	default:
		args = append(args, "-c:a", "copy", outPath)
	}

	cmd := exec.CommandContext(ctx, s.cfg.Encoding.FFmpegPath, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("ffmpeg clip export failed: %w: %s", err, msg)
		}
		return fmt.Errorf("ffmpeg clip export failed: %w", err)
	}
	return nil
}

func (s *Server) handleAPIClip(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stationID := strings.TrimSpace(q.Get("station"))
	if _, ok := s.findStation(r, stationID); !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}

	startTime, err := time.Parse(time.RFC3339, strings.TrimSpace(q.Get("start")))
	if err != nil {
		http.Error(w, "invalid start timestamp (expected RFC3339)", http.StatusBadRequest)
		return
	}
	endTime, err := time.Parse(time.RFC3339, strings.TrimSpace(q.Get("end")))
	if err != nil {
		http.Error(w, "invalid end timestamp (expected RFC3339)", http.StatusBadRequest)
		return
	}
	if !endTime.After(startTime) {
		http.Error(w, "end must be after start", http.StatusBadRequest)
		return
	}
	if endTime.Sub(startTime) > maxClipDuration {
		http.Error(w, fmt.Sprintf("clip exceeds maximum length of %s", maxClipDuration), http.StatusBadRequest)
		return
	}

	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	if format == "" {
		format = "ogg"
	}
	if format != "ogg" && format != "mp3" {
		http.Error(w, "unsupported format (expected ogg or mp3)", http.StatusBadRequest)
		return
	}

	s.serveRenderedClip(w, r, stationID, startTime, endTime, format, "", false)
}

func (s *Server) serveRenderedClip(
	w http.ResponseWriter,
	r *http.Request,
	stationID string,
	startTime, endTime time.Time,
	format string,
	customBaseName string,
	inline bool,
) {
	var contentType string
	switch format {
	case "ogg":
		contentType = "audio/ogg"
	case "mp3":
		contentType = "audio/mpeg"
	default:
		http.Error(w, "unsupported format (expected ogg or mp3)", http.StatusBadRequest)
		return
	}

	// Bound concurrent clip exports so exports never starve the recorder.
	select {
	case s.clipSem <- struct{}{}:
		defer func() { <-s.clipSem }()
	default:
		http.Error(w, "too many concurrent clip exports; please retry in a few seconds", http.StatusTooManyRequests)
		return
	}

	chunks, err := s.store.ListChunksOverlapping(r.Context(), stationID, startTime.UTC(), endTime.UTC())
	if err != nil {
		http.Error(w, "failed to lookup chunks: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if len(chunks) == 0 {
		http.Error(w, "no recorded audio found in the requested time range", http.StatusNotFound)
		return
	}

	tmpDir, err := os.MkdirTemp("", "ontherecord-clip-*")
	if err != nil {
		http.Error(w, "failed to create temp directory", http.StatusInternalServerError)
		return
	}
	defer os.RemoveAll(tmpDir)

	var concatBuf strings.Builder
	localProvider, isLocal := s.backend.(storage.LocalPathProvider)

	for i, c := range chunks {
		var filePath string
		if isLocal {
			if lp, ok := localProvider.LocalPath(c.ObjectKey); ok {
				filePath = lp
			}
		}
		if filePath == "" {
			// Fallback for remote backends (e.g. future S3/R2): stage chunk into tmpDir.
			rc, _, openErr := s.backend.Open(r.Context(), c.ObjectKey)
			if openErr != nil {
				http.Error(w, "failed to open audio chunk", http.StatusInternalServerError)
				return
			}
			staged := filepath.Join(tmpDir, fmt.Sprintf("in_%04d.ogg", i))
			out, createErr := os.Create(staged)
			if createErr != nil {
				_ = rc.Close()
				http.Error(w, "failed to stage audio chunk", http.StatusInternalServerError)
				return
			}
			_, copyErr := io.Copy(out, rc)
			_ = rc.Close()
			_ = out.Close()
			if copyErr != nil {
				http.Error(w, "failed to copy audio chunk", http.StatusInternalServerError)
				return
			}
			filePath = staged
		}
		escaped := strings.ReplaceAll(filePath, "'", "'\\''")
		concatBuf.WriteString(fmt.Sprintf("file '%s'\n", escaped))
	}

	concatListPath := filepath.Join(tmpDir, "list.txt")
	if err := os.WriteFile(concatListPath, []byte(concatBuf.String()), 0o600); err != nil {
		http.Error(w, "failed to write concat list", http.StatusInternalServerError)
		return
	}

	// Compute trim offset relative to the start of the first overlapping chunk.
	effectiveStart := startTime.UTC()
	if chunks[0].StartedAtUTC.After(effectiveStart) {
		effectiveStart = chunks[0].StartedAtUTC
	}
	effectiveEnd := endTime.UTC()
	lastEnd := chunks[len(chunks)-1].EndedAtUTC
	if lastEnd.Before(effectiveEnd) {
		effectiveEnd = lastEnd
	}

	offsetSec := effectiveStart.Sub(chunks[0].StartedAtUTC).Seconds()
	if offsetSec < 0 {
		offsetSec = 0
	}
	durSec := effectiveEnd.Sub(effectiveStart).Seconds()
	if durSec <= 0 {
		http.Error(w, "requested range has zero audio overlap", http.StatusNotFound)
		return
	}

	outPath := filepath.Join(tmpDir, "clip."+format)
	renderCtx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()

	if err := s.renderClip(renderCtx, concatListPath, offsetSec, durSec, format, outPath); err != nil {
		s.log.Error("clip export failed", "station", stationID, "format", format, "err", err)
		http.Error(w, "clip export failed: "+err.Error(), http.StatusInternalServerError)
		return
	}

	f, err := os.Open(outPath)
	if err != nil {
		http.Error(w, "failed to open exported clip", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	stLocal := effectiveStart.In(s.cfg.Location)
	enLocal := effectiveEnd.In(s.cfg.Location)
	var filename string
	if customBaseName != "" {
		filename = fmt.Sprintf("%s.%s", customBaseName, format)
	} else {
		filename = fmt.Sprintf("%s_%s_%s-%s.%s",
			stationID,
			stLocal.Format("20060102"),
			stLocal.Format("150405"),
			enLocal.Format("150405"),
			format,
		)
	}

	w.Header().Set("Content-Type", contentType)
	if !inline {
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	}
	http.ServeContent(w, r, filename, effectiveEnd, f)
}
