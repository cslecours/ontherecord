package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"net/http"
	"strings"
)

//go:embed launcher.html
var launcherHTML []byte

//go:embed launcher.css
var launcherCSS []byte

// LauncherCallbacks wires UI actions back to the Wails window and OS helpers.
type LauncherCallbacks struct {
	OnNavigate    func(targetURL string)
	OnOpenDataDir func()
}

// NewLauncherHandler returns an http.Handler mounted on Wails v3 AssetOptions.Handler.
// It serves the built-in setup/status screen at `/` and local JSON endpoints at `/desktop-api/*`.
func NewLauncherHandler(sup *BackendSupervisor, cb LauncherCallbacks) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /desktop-api/status", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(sup.Status())
	})

	mux.HandleFunc("POST /desktop-api/connect", func(w http.ResponseWriter, r *http.Request) {
		var req DesktopSettings
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&req); err != nil {
			http.Error(w, "invalid JSON payload: "+err.Error(), http.StatusBadRequest)
			return
		}
		// Preserve existing worker token if caller omitted it.
		cur := sup.Status().Settings
		if strings.TrimSpace(req.WorkerToken) == "" {
			req.WorkerToken = cur.WorkerToken
		}
		if strings.TrimSpace(req.Timezone) == "" {
			req.Timezone = cur.Timezone
		}
		if req.StorageQuotaGB <= 0 {
			req.StorageQuotaGB = cur.StorageQuotaGB
		}
		if req.PostgresPort <= 0 {
			req.PostgresPort = cur.PostgresPort
		}

		targetURL, err := sup.Start(context.Background(), req)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":     false,
				"error":  err.Error(),
				"status": sup.Status(),
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":         true,
			"target_url": targetURL,
			"status":     sup.Status(),
		})
		if cb.OnNavigate != nil {
			go cb.OnNavigate(targetURL)
		}
	})

	mux.HandleFunc("POST /desktop-api/stop", func(w http.ResponseWriter, _ *http.Request) {
		sup.Stop()
		sup.setState("idle", "", "")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(sup.Status())
	})

	mux.HandleFunc("POST /desktop-api/open-data-dir", func(w http.ResponseWriter, _ *http.Request) {
		if cb.OnOpenDataDir != nil {
			cb.OnOpenDataDir()
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})

	mux.HandleFunc("GET /launcher.css", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(launcherCSS)
	})

	mux.HandleFunc("GET /", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(launcherHTML)
	})

	return mux
}
