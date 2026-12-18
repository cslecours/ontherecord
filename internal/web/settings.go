package web

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/cslecours/ontherecord/internal/config"
	"github.com/cslecours/ontherecord/internal/store"
)

type settingsPayload struct {
	Stations          []config.Station      `json:"stations" yaml:"stations"`
	Glossary          []string              `json:"glossary" yaml:"glossary"`
	Aliases           []store.SearchAlias   `json:"aliases" yaml:"aliases,omitempty"`
	Watchlist         []store.WatchlistRule `json:"watchlist" yaml:"watchlist,omitempty"`
	SemanticAvailable bool                  `json:"semantic_available,omitempty" yaml:"-"`
	SpeakersEnabled   bool                  `json:"speakers_enabled,omitempty" yaml:"-"`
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
	aliases, err := s.store.ListSearchAliases(r.Context())
	if err != nil {
		http.Error(w, "failed to load search aliases: "+err.Error(), http.StatusInternalServerError)
		return
	}
	watchlist, err := s.store.ListWatchlistRules(r.Context())
	if err != nil {
		http.Error(w, "failed to load watchlist rules: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if stations == nil {
		stations = []config.Station{}
	}
	if glossary == nil {
		glossary = []string{}
	}
	if aliases == nil {
		aliases = []store.SearchAlias{}
	}
	if watchlist == nil {
		watchlist = []store.WatchlistRule{}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(settingsPayload{
		Stations:          stations,
		Glossary:          glossary,
		Aliases:           aliases,
		Watchlist:         watchlist,
		SemanticAvailable: s.semanticAvailable(r.Context()),
		SpeakersEnabled:   s.cfg.Speakers.IsEnabled(),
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

func (s *Server) handleAPIPutAliases(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Aliases []store.SearchAlias `json:"aliases"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512*1024)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.store.ReplaceSearchAliases(r.Context(), body.Aliases); err != nil {
		http.Error(w, "failed to save search aliases: "+err.Error(), http.StatusInternalServerError)
		return
	}
	saved, _ := s.store.ListSearchAliases(r.Context())
	if saved == nil {
		saved = []store.SearchAlias{}
	}
	s.log.Info("updated search aliases via settings API", "count", len(saved))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "saved", "count": len(saved), "aliases": saved})
}

func (s *Server) prepareWatchlistEmbeddings(r *http.Request, rules []store.WatchlistRule) []store.WatchlistRule {
	ctx := r.Context()
	clean := store.NormalizeWatchlistRules(rules)
	if len(clean) == 0 {
		return clean
	}
	existing, _ := s.store.ListWatchlistRules(ctx)
	prevByID := make(map[string]store.WatchlistRule, len(existing))
	for _, ex := range existing {
		prevByID[ex.ID] = ex
	}
	semAvail := s.semanticAvailable(ctx)
	activeModel := ""
	if s.embedder != nil {
		activeModel = strings.TrimSpace(s.embedder.Model())
	}

	for i := range clean {
		q := strings.TrimSpace(clean[i].SemanticQuery)
		if q == "" {
			clean[i].SemanticModel = ""
			clean[i].SemanticEmbedding = nil
			continue
		}
		if prev, ok := prevByID[clean[i].ID]; ok &&
			strings.TrimSpace(prev.SemanticQuery) == q &&
			len(prev.SemanticEmbedding) > 0 &&
			(activeModel == "" || prev.SemanticModel == activeModel) {
			clean[i].SemanticModel = prev.SemanticModel
			clean[i].SemanticEmbedding = prev.SemanticEmbedding
			continue
		}
		clean[i].SemanticModel = ""
		clean[i].SemanticEmbedding = nil
		if semAvail {
			vec, err := s.embedder.EmbedQuery(ctx, q)
			if err != nil {
				s.log.Warn("failed to embed semantic watchlist query on save; will retry lazily", "rule_id", clean[i].ID, "err", err)
			} else {
				clean[i].SemanticModel = activeModel
				clean[i].SemanticEmbedding = vec
			}
		}
	}
	return clean
}

func (s *Server) handleAPIPutWatchlist(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Watchlist []store.WatchlistRule `json:"watchlist"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512*1024)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
		return
	}
	prepared := s.prepareWatchlistEmbeddings(r, body.Watchlist)
	if err := s.store.ReplaceWatchlistRules(r.Context(), prepared); err != nil {
		http.Error(w, "failed to save watchlist rules: "+err.Error(), http.StatusInternalServerError)
		return
	}
	saved, _ := s.store.ListWatchlistRules(r.Context())
	if saved == nil {
		saved = []store.WatchlistRule{}
	}
	s.log.Info("updated watchlist rules via settings API", "count", len(saved))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"status": "saved", "count": len(saved), "watchlist": saved})
}

func (s *Server) handleAPIExportSettingsYAML(w http.ResponseWriter, r *http.Request) {
	stations := s.currentStations(r)
	glossary, _ := s.store.ListGlossary(r.Context())
	aliases, _ := s.store.ListSearchAliases(r.Context())
	watchlist, _ := s.store.ListWatchlistRules(r.Context())
	payload := settingsPayload{
		Stations:  stations,
		Glossary:  glossary,
		Aliases:   aliases,
		Watchlist: watchlist,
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
	if payload.Aliases != nil {
		if err := s.store.ReplaceSearchAliases(r.Context(), payload.Aliases); err != nil {
			http.Error(w, "save aliases failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}
	if payload.Watchlist != nil {
		prepared := s.prepareWatchlistEmbeddings(r, payload.Watchlist)
		if err := s.store.ReplaceWatchlistRules(r.Context(), prepared); err != nil {
			http.Error(w, "save watchlist failed: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}
	s.log.Info("imported settings YAML",
		"stations", len(payload.Stations),
		"glossary", len(payload.Glossary),
		"aliases", len(payload.Aliases),
		"watchlist", len(payload.Watchlist),
	)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"status":    "imported",
		"stations":  len(payload.Stations),
		"glossary":  len(payload.Glossary),
		"aliases":   len(payload.Aliases),
		"watchlist": len(payload.Watchlist),
	})
}
