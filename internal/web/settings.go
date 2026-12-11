package web

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/cslecours/ontherecord/internal/config"
)

type settingsPayload struct {
	Stations []config.Station `json:"stations" yaml:"stations"`
	Glossary []string         `json:"glossary" yaml:"glossary"`
}

func (s *Server) currentStations(r *http.Request) []config.Station {
	stations, err := s.store.ListStations(r.Context())
	if err == nil && len(stations) > 0 {
		return stations
	}
	return s.cfg.Stations
}

func (s *Server) handleAPIGetSettings(w http.ResponseWriter, r *http.Request) {
	stations := s.currentStations(r)
	glossary, err := s.store.ListGlossary(r.Context())
	if err != nil {
		http.Error(w, "failed to load glossary: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if stations == nil {
		stations = []config.Station{}
	}
	if glossary == nil {
		glossary = []string{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(settingsPayload{
		Stations: stations,
		Glossary: glossary,
	})
}

func (s *Server) handleAPIPutStations(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stations []config.Station `json:"stations"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := config.ValidateStations(body.Stations); err != nil {
		http.Error(w, "validation error: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.store.ReplaceStations(r.Context(), body.Stations); err != nil {
		http.Error(w, "failed to save stations: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if s.onStationsReload != nil {
		s.onStationsReload(body.Stations)
	}
	s.log.Info("updated stations via settings API", "count", len(body.Stations))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "saved", "count": len(body.Stations)})
}

func (s *Server) handleAPIPutGlossary(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Glossary []string `json:"glossary"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512*1024)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.store.ReplaceGlossary(r.Context(), body.Glossary); err != nil {
		http.Error(w, "failed to save glossary: "+err.Error(), http.StatusInternalServerError)
		return
	}
	saved, _ := s.store.ListGlossary(r.Context())
	s.log.Info("updated whisper glossary via settings API", "terms", len(saved))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "saved", "count": len(saved), "glossary": saved})
}

func (s *Server) handleAPIExportSettingsYAML(w http.ResponseWriter, r *http.Request) {
	stations := s.currentStations(r)
	glossary, _ := s.store.ListGlossary(r.Context())
	payload := settingsPayload{
		Stations: stations,
		Glossary: glossary,
	}
	out, err := yaml.Marshal(payload)
	if err != nil {
		http.Error(w, "marshal YAML failed: "+err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/yaml; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="ontherecord-settings.yaml"`)
	_, _ = w.Write(out)
}

func (s *Server) handleAPIImportSettingsYAML(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 2*1024*1024))
	if err != nil {
		http.Error(w, "read body failed: "+err.Error(), http.StatusBadRequest)
		return
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		http.Error(w, "empty YAML body", http.StatusBadRequest)
		return
	}
	var payload settingsPayload
	if err := yaml.Unmarshal(raw, &payload); err != nil {
		http.Error(w, "invalid YAML: "+err.Error(), http.StatusBadRequest)
		return
	}
	if len(payload.Stations) > 0 {
		if err := config.ValidateStations(payload.Stations); err != nil {
			http.Error(w, "station validation error: "+err.Error(), http.StatusBadRequest)
			return
		}
		if err := s.store.ReplaceStations(r.Context(), payload.Stations); err != nil {
			http.Error(w, "save stations failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
		if s.onStationsReload != nil {
			s.onStationsReload(payload.Stations)
		}
	}
	if payload.Glossary != nil {
		if err := s.store.ReplaceGlossary(r.Context(), payload.Glossary); err != nil {
			http.Error(w, "save glossary failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}
	s.log.Info("imported settings YAML", "stations", len(payload.Stations), "glossary", len(payload.Glossary))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"status":   "imported",
		"stations": len(payload.Stations),
		"glossary": len(payload.Glossary),
	})
}
