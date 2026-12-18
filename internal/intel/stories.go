package intel

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/cslecours/ontherecord/internal/store"
)

// StoryClusterOptions tunes the zero-LLM cross-station story clustering algorithm.
type StoryClusterOptions struct {
	ClusterThreshold float64 // Minimum cosine similarity to join a cluster (default 0.68)
	MergeThreshold   float64 // Minimum centroid cosine similarity to merge two clusters (default 0.74)
	MinStations      int     // Minimum distinct stations per story (default 2)
	Limit            int     // Maximum stories returned (default 20)
	SpanGap          time.Duration
}

// StorySpan collapses contiguous coverage of a story on one station/show.
type StorySpan struct {
	StationID    string    `json:"station_id"`
	ShowID       string    `json:"show_id,omitempty"`
	ShowName     string    `json:"show_name,omitempty"`
	StartedAtUTC time.Time `json:"started_at_utc"`
	EndedAtUTC   time.Time `json:"ended_at_utc"`
	WindowCount  int       `json:"window_count"`
	Similarity   float64   `json:"similarity"`
	Excerpt      string    `json:"excerpt"`
}

// StoryCluster represents one automatically clustered cross-station (or sustained) broadcast story.
type StoryCluster struct {
	ID             string      `json:"id"`
	Title          string      `json:"title"`
	Entities       []string    `json:"entities"`
	Keywords       []string    `json:"keywords"`
	SummaryExcerpt string      `json:"summary_excerpt"`
	Score          float64     `json:"score"`
	StationCount   int         `json:"station_count"`
	Stations       []string    `json:"stations"`
	SpanCount      int         `json:"span_count"`
	WindowCount    int         `json:"window_count"`
	FirstSeenUTC   time.Time   `json:"first_seen_utc"`
	LastSeenUTC    time.Time   `json:"last_seen_utc"`
	Spans          []StorySpan `json:"spans"`
}

type storyToken struct {
	norm        string
	display     string
	breakBefore bool
}

type normWindow struct {
	win  store.TranscriptWindow
	unit []float32
	toks []storyToken
}

type rawCluster struct {
	members  []int
	sum      []float64
	centroid []float32
}

// ClusterStories groups embedded transcript windows into ranked broadcast stories
// and auto-labels each cluster using co-occurring NER entities, FR/EN TF-IDF keyphrases,
// and the highest-centrality (medoid) excerpt—requiring zero external LLM calls.
func ClusterStories(
	windows []store.TranscriptWindow,
	entities []store.TranscriptEntity,
	opts StoryClusterOptions,
) []StoryCluster {
	if len(windows) == 0 {
		return []StoryCluster{}
	}
	if opts.ClusterThreshold <= 0 {
		opts.ClusterThreshold = 0.68
	}
	if opts.MergeThreshold <= 0 {
		opts.MergeThreshold = 0.74
	}
	if opts.MinStations <= 0 {
		opts.MinStations = 2
	}
	if opts.Limit <= 0 {
		opts.Limit = 20
	}
	if opts.SpanGap <= 0 {
		opts.SpanGap = 3 * time.Minute
	}

	// Determine dominant embedding dimension and pre-normalize all vectors.
	dimCounts := make(map[int]int)
	for _, w := range windows {
		if len(w.Embedding) > 0 {
			dimCounts[len(w.Embedding)]++
		}
	}
	bestDim, bestDimCnt := 0, 0
	for d, c := range dimCounts {
		if c > bestDimCnt || (c == bestDimCnt && d > bestDim) {
			bestDim, bestDimCnt = d, c
		}
	}
	if bestDim == 0 {
		return []StoryCluster{}
	}

	items := make([]normWindow, 0, len(windows))
	for _, w := range windows {
		if len(w.Embedding) != bestDim {
			continue
		}
		u := unitVector(w.Embedding)
		if u == nil {
			continue
		}
		items = append(items, normWindow{
			win:  w,
			unit: u,
			toks: extractStoryTokens(w.Text),
		})
	}
	if len(items) == 0 {
		return []StoryCluster{}
	}

	sort.Slice(items, func(i, j int) bool {
		if !items[i].win.StartedAtUTC.Equal(items[j].win.StartedAtUTC) {
			return items[i].win.StartedAtUTC.Before(items[j].win.StartedAtUTC)
		}
		return items[i].win.ID < items[j].win.ID
	})

	// 1. Incremental centroid clustering.
	clusters := make([]*rawCluster, 0, 64)
	for idx, it := range items {
		bestCluster := -1
		bestSim := opts.ClusterThreshold
		for ci, cl := range clusters {
			sim := dotUnit(it.unit, cl.centroid)
			if sim >= bestSim {
				bestSim = sim
				bestCluster = ci
			}
		}
		if bestCluster >= 0 {
			cl := clusters[bestCluster]
			cl.members = append(cl.members, idx)
			addToSum(cl.sum, it.unit)
			cl.centroid = normalizeSum(cl.sum)
		} else {
			sum := make([]float64, bestDim)
			addToSum(sum, it.unit)
			clusters = append(clusters, &rawCluster{
				members:  []int{idx},
				sum:      sum,
				centroid: append([]float32(nil), it.unit...),
			})
		}
	}

	// 2. Consolidation pass: merge clusters whose final centroids exceed MergeThreshold.
	merged := true
	for merged {
		merged = false
		for i := 0; i < len(clusters); i++ {
			if clusters[i] == nil {
				continue
			}
			bestJ := -1
			bestSim := opts.MergeThreshold
			for j := i + 1; j < len(clusters); j++ {
				if clusters[j] == nil {
					continue
				}
				sim := dotUnit(clusters[i].centroid, clusters[j].centroid)
				if sim >= bestSim {
					bestSim = sim
					bestJ = j
				}
			}
			if bestJ >= 0 {
				clusters[i].members = append(clusters[i].members, clusters[bestJ].members...)
				for d := 0; d < bestDim; d++ {
					clusters[i].sum[d] += clusters[bestJ].sum[d]
				}
				clusters[i].centroid = normalizeSum(clusters[i].sum)
				clusters[bestJ] = nil
				merged = true
			}
		}
	}

	// Pre-index document frequency across all windows for TF-IDF keyphrase scoring.
	docFreq := make(map[string]int, len(items)*4)
	for _, it := range items {
		seen := make(map[string]struct{}, len(it.toks)*2)
		for _, tok := range it.toks {
			seen[tok.norm] = struct{}{}
		}
		for i := 0; i+1 < len(it.toks); i++ {
			if it.toks[i+1].breakBefore || it.toks[i].norm == it.toks[i+1].norm {
				continue
			}
			bg := it.toks[i].norm + " " + it.toks[i+1].norm
			seen[bg] = struct{}{}
		}
		for k := range seen {
			docFreq[k]++
		}
	}
	totalDocs := float64(len(items))

	// Pre-index entities by chunk_id for fast overlap lookup.
	entByChunk := make(map[string][]store.TranscriptEntity, len(entities)/2+1)
	for _, e := range entities {
		if e.ChunkID != "" && e.EntityNorm != "" {
			entByChunk[e.ChunkID] = append(entByChunk[e.ChunkID], e)
		}
	}

	// 3. Build, filter, label, and rank final StoryCluster results.
	stories := make([]StoryCluster, 0)
	for _, cl := range clusters {
		if cl == nil || len(cl.members) == 0 {
			continue
		}
		stationSet := make(map[string]struct{})
		var firstSeen, lastSeen time.Time
		medoidIdx := cl.members[0]
		medoidSim := -1.0

		for _, mIdx := range cl.members {
			it := items[mIdx]
			stationSet[it.win.StationID] = struct{}{}
			if firstSeen.IsZero() || it.win.StartedAtUTC.Before(firstSeen) {
				firstSeen = it.win.StartedAtUTC
			}
			if lastSeen.IsZero() || it.win.EndedAtUTC.After(lastSeen) {
				lastSeen = it.win.EndedAtUTC
			}
			sim := dotUnit(it.unit, cl.centroid)
			if sim > medoidSim {
				medoidSim = sim
				medoidIdx = mIdx
			}
		}

		if len(stationSet) < opts.MinStations {
			continue
		}
		if opts.MinStations <= 1 && len(cl.members) < 2 {
			continue
		}

		spans := buildStorySpans(cl.members, items, cl.centroid, opts.SpanGap)
		stations := make([]string, 0, len(stationSet))
		for st := range stationSet {
			stations = append(stations, st)
		}
		sort.Strings(stations)

		topEntities := extractClusterEntities(cl.members, items, entByChunk, 3)
		topKeywords := extractClusterKeywords(cl.members, items, docFreq, totalDocs, topEntities, 4)
		title := synthesizeStoryTitle(topEntities, topKeywords, items[medoidIdx].win.Text)
		excerpt := trimExcerpt(items[medoidIdx].win.Text, 260)

		score := float64(len(stations))*2.0 + math.Log1p(float64(len(spans))) + 0.25*math.Log1p(float64(len(cl.members)))
		stories = append(stories, StoryCluster{
			ID:             fmt.Sprintf("story-%d-%d", firstSeen.Unix(), items[medoidIdx].win.ID),
			Title:          title,
			Entities:       topEntities,
			Keywords:       topKeywords,
			SummaryExcerpt: excerpt,
			Score:          math.Round(score*1000) / 1000,
			StationCount:   len(stations),
			Stations:       stations,
			SpanCount:      len(spans),
			WindowCount:    len(cl.members),
			FirstSeenUTC:   firstSeen.UTC(),
			LastSeenUTC:    lastSeen.UTC(),
			Spans:          spans,
		})
	}

	sort.Slice(stories, func(i, j int) bool {
		if stories[i].Score != stories[j].Score {
			return stories[i].Score > stories[j].Score
		}
		if stories[i].WindowCount != stories[j].WindowCount {
			return stories[i].WindowCount > stories[j].WindowCount
		}
		return stories[i].LastSeenUTC.After(stories[j].LastSeenUTC)
	})
	if len(stories) > opts.Limit {
		stories = stories[:opts.Limit]
	}
	return stories
}

func buildStorySpans(memberIdxs []int, items []normWindow, centroid []float32, maxGap time.Duration) []StorySpan {
	sorted := append([]int(nil), memberIdxs...)
	sort.Slice(sorted, func(i, j int) bool {
		wi, wj := items[sorted[i]].win, items[sorted[j]].win
		if wi.StationID != wj.StationID {
			return wi.StationID < wj.StationID
		}
		if !wi.StartedAtUTC.Equal(wj.StartedAtUTC) {
			return wi.StartedAtUTC.Before(wj.StartedAtUTC)
		}
		return wi.ID < wj.ID
	})

	var spans []StorySpan
	for _, idx := range sorted {
		it := items[idx]
		w := it.win
		sim := math.Round(dotUnit(it.unit, centroid)*1000) / 1000
		if len(spans) > 0 {
			last := &spans[len(spans)-1]
			if last.StationID == w.StationID &&
				last.ShowName == w.ShowName &&
				!w.StartedAtUTC.After(last.EndedAtUTC.Add(maxGap)) {
				if w.EndedAtUTC.After(last.EndedAtUTC) {
					last.EndedAtUTC = w.EndedAtUTC.UTC()
				}
				last.WindowCount++
				if sim > last.Similarity {
					last.Similarity = sim
					last.Excerpt = trimExcerpt(w.Text, 220)
				}
				continue
			}
		}
		spans = append(spans, StorySpan{
			StationID:    w.StationID,
			ShowID:       w.ShowID,
			ShowName:     w.ShowName,
			StartedAtUTC: w.StartedAtUTC.UTC(),
			EndedAtUTC:   w.EndedAtUTC.UTC(),
			WindowCount:  1,
			Similarity:   sim,
			Excerpt:      trimExcerpt(w.Text, 220),
		})
	}

	sort.Slice(spans, func(i, j int) bool {
		if !spans[i].StartedAtUTC.Equal(spans[j].StartedAtUTC) {
			return spans[i].StartedAtUTC.Before(spans[j].StartedAtUTC)
		}
		return spans[i].StationID < spans[j].StationID
	})
	return spans
}

func extractClusterEntities(memberIdxs []int, items []normWindow, entByChunk map[string][]store.TranscriptEntity, limit int) []string {
	type entAgg struct {
		text     string
		stations map[string]struct{}
		count    int
	}
	agg := make(map[string]*entAgg)
	seenEntID := make(map[int64]struct{})

	for _, mIdx := range memberIdxs {
		w := items[mIdx].win
		for _, e := range entByChunk[w.ChunkID] {
			if e.ID > 0 {
				if _, dup := seenEntID[e.ID]; dup {
					continue
				}
			}
			inRange := false
			if w.FirstSegmentID > 0 && w.LastSegmentID >= w.FirstSegmentID && e.SegmentID > 0 {
				inRange = e.SegmentID >= w.FirstSegmentID && e.SegmentID <= w.LastSegmentID
			} else {
				inRange = !e.StartedAtUTC.After(w.EndedAtUTC) && !e.EndedAtUTC.Before(w.StartedAtUTC)
			}
			if !inRange {
				continue
			}
			if e.ID > 0 {
				seenEntID[e.ID] = struct{}{}
			}
			a, ok := agg[e.EntityNorm]
			if !ok {
				a = &entAgg{text: e.EntityText, stations: make(map[string]struct{})}
				agg[e.EntityNorm] = a
			}
			a.count++
			a.stations[e.StationID] = struct{}{}
			if len(e.EntityText) > len(a.text) {
				a.text = e.EntityText
			}
		}
	}

	type ranked struct {
		norm     string
		text     string
		stations int
		count    int
	}
	list := make([]ranked, 0, len(agg))
	for norm, a := range agg {
		list = append(list, ranked{norm: norm, text: a.text, stations: len(a.stations), count: a.count})
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].stations != list[j].stations {
			return list[i].stations > list[j].stations
		}
		if list[i].count != list[j].count {
			return list[i].count > list[j].count
		}
		return list[i].norm < list[j].norm
	})

	out := make([]string, 0, min(limit, len(list)))
	for i := 0; i < len(list) && i < limit; i++ {
		out = append(out, list[i].text)
	}
	return out
}

func extractClusterKeywords(
	memberIdxs []int,
	items []normWindow,
	docFreq map[string]int,
	totalDocs float64,
	existingEntities []string,
	limit int,
) []string {
	entNorms := make([]string, 0, len(existingEntities))
	for _, e := range existingEntities {
		entNorms = append(entNorms, FoldLower(e))
	}

	tf := make(map[string]int)
	surfaceFreq := make(map[string]map[string]int)
	addSurface := func(normKey, disp string) {
		m := surfaceFreq[normKey]
		if m == nil {
			m = make(map[string]int, 2)
			surfaceFreq[normKey] = m
		}
		m[disp]++
	}
	for _, mIdx := range memberIdxs {
		toks := items[mIdx].toks
		for _, tok := range toks {
			tf[tok.norm]++
			addSurface(tok.norm, tok.display)
		}
		for i := 0; i+1 < len(toks); i++ {
			if toks[i+1].breakBefore || toks[i].norm == toks[i+1].norm {
				continue
			}
			bgNorm := toks[i].norm + " " + toks[i+1].norm
			bgDisp := toks[i].display + " " + toks[i+1].display
			tf[bgNorm]++
			addSurface(bgNorm, bgDisp)
		}
	}

	bestDisplay := func(normKey string) string {
		best := normKey
		bestCnt := -1
		for disp, cnt := range surfaceFreq[normKey] {
			if cnt > bestCnt || (cnt == bestCnt && disp < best) {
				best = disp
				bestCnt = cnt
			}
		}
		return best
	}

	type cand struct {
		term  string
		score float64
	}
	cands := make([]cand, 0, len(tf))
	for term, count := range tf {
		isBigram := strings.Contains(term, " ")
		if isBigram && count < 2 && len(memberIdxs) > 1 {
			continue
		}
		df := float64(docFreq[term])
		if df <= 0 {
			df = 1
		}
		idf := math.Log((totalDocs+1.0)/(df+0.5)) + 1.0
		boost := 1.0
		if isBigram {
			boost = 1.35
		}
		score := float64(count) * idf * boost
		cands = append(cands, cand{term: term, score: score})
	}
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].score != cands[j].score {
			return cands[i].score > cands[j].score
		}
		return cands[i].term < cands[j].term
	})

	out := make([]string, 0, limit)
	chosen := make([]string, 0, limit)
	for _, c := range cands {
		skip := false
		for _, en := range entNorms {
			if en != "" && (strings.Contains(en, c.term) || strings.Contains(c.term, en)) {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		for _, ch := range chosen {
			if strings.Contains(ch, c.term) || strings.Contains(c.term, ch) {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		chosen = append(chosen, c.term)
		out = append(out, bestDisplay(c.term))
		if len(out) >= limit {
			break
		}
	}
	return out
}

func synthesizeStoryTitle(entities, keywords []string, fallbackText string) string {
	var parts []string
	for i := 0; i < len(entities) && i < 2; i++ {
		parts = append(parts, entities[i])
	}
	for _, kw := range keywords {
		if len(parts) >= 3 {
			break
		}
		parts = append(parts, titleCasePhrase(kw))
	}
	if len(parts) > 0 {
		return strings.Join(parts, " · ")
	}
	return trimExcerpt(fallbackText, 72)
}

func titleCasePhrase(s string) string {
	words := strings.Fields(s)
	for i, w := range words {
		rs := []rune(w)
		if len(rs) > 0 {
			rs[0] = unicode.ToUpper(rs[0])
			words[i] = string(rs)
		}
	}
	return strings.Join(words, " ")
}

func trimExcerpt(text string, maxChars int) string {
	clean := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	rs := []rune(clean)
	if len(rs) <= maxChars {
		return clean
	}
	cut := rs[:maxChars]
	for i := len(cut) - 1; i > maxChars/2; i-- {
		if unicode.IsSpace(cut[i]) {
			cut = cut[:i]
			break
		}
	}
	return strings.TrimRight(string(cut), " ,;:-") + "…"
}

func unitVector(v []float32) []float32 {
	var normSq float64
	for _, x := range v {
		f := float64(x)
		normSq += f * f
	}
	if normSq <= 0 {
		return nil
	}
	inv := float32(1.0 / math.Sqrt(normSq))
	out := make([]float32, len(v))
	for i, x := range v {
		out[i] = x * inv
	}
	return out
}

func dotUnit(a, b []float32) float64 {
	var dot float64
	for i := range a {
		dot += float64(a[i]) * float64(b[i])
	}
	if dot < 0 {
		return 0
	}
	if dot > 1 {
		return 1
	}
	return dot
}

func addToSum(sum []float64, unit []float32) {
	for i, x := range unit {
		sum[i] += float64(x)
	}
}

func normalizeSum(sum []float64) []float32 {
	var normSq float64
	for _, x := range sum {
		normSq += x * x
	}
	out := make([]float32, len(sum))
	if normSq <= 0 {
		return out
	}
	inv := 1.0 / math.Sqrt(normSq)
	for i, x := range sum {
		out[i] = float32(x * inv)
	}
	return out
}

func isSentenceBreakRune(r rune) bool {
	switch r {
	case '.', '!', '?', ';', ':', '\n', '\r', '—', '…':
		return true
	default:
		return false
	}
}

func isAllUpperLetters(s string) bool {
	hasLetter := false
	for _, r := range s {
		if unicode.IsLetter(r) {
			hasLetter = true
			if !unicode.IsUpper(r) {
				return false
			}
		} else {
			return false
		}
	}
	return hasLetter
}

func extractStoryTokens(text string) []storyToken {
	var out []storyToken
	var cur strings.Builder
	sawBreak := false
	flush := func() {
		if cur.Len() == 0 {
			return
		}
		raw := cur.String()
		cur.Reset()
		// Normalize typographic apostrophes so elision stripping and stopword matching are consistent.
		raw = strings.NewReplacer("’", "'", "‘", "'").Replace(raw)
		// Strip common French leading elisions (l', d', qu', n', s', c', j', m', t') on the surface form.
		if idx := strings.IndexByte(raw, '\''); idx > 0 && idx <= 2 && idx+1 < len(raw) {
			prefix := strings.ToLower(raw[:idx])
			switch prefix {
			case "l", "d", "qu", "n", "s", "c", "j", "m", "t":
				raw = raw[idx+1:]
			}
		}
		raw = strings.Trim(raw, "'-")
		if raw == "" {
			return
		}
		norm := FoldLower(raw)
		runeLen := len([]rune(norm))
		allUpper := isAllUpperLetters(raw)
		if runeLen < 4 {
			// Permit short 3-letter all-caps acronyms (e.g. STM, REM, CAQ, GDP) while dropping short noise words.
			if !(allUpper && runeLen == 3) {
				return
			}
		}
		if _, stop := storyStopwords[norm]; stop {
			return
		}
		disp := strings.ToLower(raw)
		if allUpper && runeLen <= 6 {
			disp = raw
		}
		out = append(out, storyToken{
			norm:        norm,
			display:     disp,
			breakBefore: sawBreak,
		})
		sawBreak = false
	}

	for _, r := range text {
		if unicode.IsLetter(r) || r == '\'' || r == '’' || r == '‘' || r == '-' {
			cur.WriteRune(r)
		} else {
			flush()
			if isSentenceBreakRune(r) {
				sawBreak = true
			}
		}
	}
	flush()
	return out
}

var storyStopwords = map[string]struct{}{
	// French common & broadcast filler words
	"alors": {}, "apres": {}, "assez": {}, "aussi": {}, "autre": {}, "autres": {}, "avait": {},
	"avant": {}, "avec": {}, "avoir": {}, "beaucoup": {}, "bien": {}, "bonjour": {}, "bonsoir": {},
	"ca": {}, "ceci": {}, "cela": {}, "celle": {}, "celles": {}, "celui": {}, "certain": {},
	"certaine": {}, "certaines": {}, "certains": {}, "cette": {}, "ceux": {}, "chaque": {},
	"chose": {}, "choses": {}, "comme": {}, "comment": {}, "contre": {}, "dans": {}, "depuis": {},
	"deux": {}, "dire": {}, "donc": {}, "dont": {}, "effectivement": {}, "elle": {}, "elles": {},
	"encore": {}, "entre": {}, "etait": {}, "etaient": {}, "etant": {}, "etre": {}, "faire": {},
	"fait": {}, "faite": {}, "faites": {}, "faits": {}, "faut": {}, "fois": {}, "gens": {},
	"grand": {}, "grande": {}, "ici": {}, "jamais": {}, "jour": {}, "jours": {}, "juste": {},
	"leur": {}, "leurs": {}, "lors": {}, "maintenant": {}, "mais": {}, "meme": {}, "memes": {},
	"merci": {}, "mettre": {}, "mieux": {}, "moins": {}, "moment": {}, "monde": {}, "notre": {},
	"nous": {}, "nouveau": {}, "nouvelle": {}, "parce": {}, "parle": {}, "parler": {}, "part": {},
	"passe": {}, "pendant": {}, "pense": {}, "petit": {}, "petite": {}, "peut": {}, "peuvent": {},
	"plus": {}, "plusieurs": {}, "point": {}, "pour": {}, "pourquoi": {}, "pourrait": {}, "pouvoir": {},
	"premier": {}, "premiere": {}, "prendre": {}, "pres": {}, "quand": {}, "quatre": {}, "quel": {},
	"quelle": {}, "quelles": {}, "quelque": {}, "quelques": {}, "quels": {}, "question": {},
	"quoi": {}, "rien": {}, "sans": {}, "sauf": {}, "savoir": {}, "selon": {}, "sera": {},
	"serait": {}, "seront": {}, "seul": {}, "seule": {}, "seulement": {}, "soit": {}, "sont": {},
	"sous": {}, "souvent": {}, "suis": {}, "suite": {}, "sujet": {}, "surtout": {}, "tandis": {},
	"tant": {}, "temps": {}, "toujours": {}, "tous": {}, "tout": {}, "toute": {}, "toutes": {},
	"tres": {}, "trois": {}, "trop": {}, "trouve": {}, "vais": {}, "vers": {}, "veut": {},
	"voici": {}, "voila": {}, "voir": {}, "vont": {}, "votre": {}, "vous": {}, "vrai": {},
	"vraiment": {}, "aujourd'hui": {}, "emission": {}, "radio": {}, "matin": {}, "soir": {},
	"semaine": {}, "annee": {}, "annees": {}, "heure": {}, "heures": {}, "minute": {}, "minutes": {},
	// English common & broadcast filler words
	"about": {}, "above": {}, "after": {}, "again": {}, "against": {}, "almost": {}, "also": {},
	"always": {}, "among": {}, "another": {}, "around": {}, "back": {}, "because": {}, "been": {},
	"before": {}, "being": {}, "below": {}, "between": {}, "both": {}, "call": {}, "came": {},
	"cannot": {}, "come": {}, "could": {}, "does": {}, "doing": {}, "done": {}, "down": {},
	"during": {}, "each": {}, "even": {}, "ever": {}, "every": {}, "first": {}, "from": {},
	"further": {}, "getting": {}, "give": {}, "going": {}, "good": {}, "great": {}, "have": {},
	"having": {}, "here": {}, "high": {}, "hour": {}, "hours": {}, "into": {}, "just": {},
	"keep": {}, "kind": {}, "know": {}, "last": {}, "less": {}, "like": {}, "little": {},
	"long": {}, "look": {}, "made": {}, "make": {}, "many": {}, "mean": {}, "might": {},
	"more": {}, "morning": {}, "most": {}, "much": {}, "must": {}, "need": {}, "never": {},
	"next": {}, "nothing": {}, "only": {}, "other": {}, "others": {}, "over": {},
	"people": {}, "place": {}, "quite": {}, "really": {}, "right": {},
	"said": {}, "same": {}, "saying": {}, "says": {}, "show": {}, "since": {}, "some": {},
	"something": {}, "still": {}, "such": {}, "sure": {}, "take": {}, "talk": {}, "talking": {},
	"tell": {}, "than": {}, "thank": {}, "thanks": {}, "that": {}, "their": {}, "them": {},
	"then": {}, "there": {}, "these": {}, "they": {}, "thing": {}, "things": {}, "think": {},
	"this": {}, "those": {}, "though": {}, "three": {}, "through": {}, "time": {}, "today": {},
	"told": {}, "tonight": {}, "under": {}, "until": {}, "very": {}, "want": {}, "week": {},
	"welcome": {}, "well": {}, "were": {}, "what": {}, "when": {}, "where": {}, "which": {},
	"while": {}, "will": {}, "with": {}, "within": {}, "without": {}, "work": {}, "world": {},
	"would": {}, "year": {}, "years": {}, "your": {},
	// English contractions & common 3-letter words (for all-caps acronym safety)
	"don't": {}, "didn't": {}, "doesn't": {}, "can't": {}, "won't": {}, "wouldn't": {},
	"couldn't": {}, "shouldn't": {}, "isn't": {}, "aren't": {}, "wasn't": {}, "weren't": {},
	"haven't": {}, "hasn't": {}, "hadn't": {}, "that's": {}, "there's": {}, "here's": {},
	"what's": {}, "who's": {}, "where's": {}, "when's": {}, "why's": {}, "how's": {},
	"it's": {}, "we're": {}, "they're": {}, "you're": {}, "i've": {}, "we've": {},
	"they've": {}, "you've": {}, "we'll": {}, "they'll": {}, "you'll": {}, "we'd": {},
	"they'd": {}, "you'd": {}, "let's": {}, "ain't": {},
	"the": {}, "and": {}, "for": {}, "are": {}, "but": {}, "not": {}, "you": {}, "all": {},
	"can": {}, "had": {}, "her": {}, "was": {}, "one": {}, "our": {}, "out": {}, "day": {},
	"get": {}, "has": {}, "him": {}, "his": {}, "how": {}, "its": {}, "may": {}, "new": {},
	"now": {}, "old": {}, "see": {}, "two": {}, "way": {}, "who": {}, "did": {},
	"les": {}, "des": {}, "une": {}, "que": {}, "qui": {}, "est": {}, "par": {}, "sur": {},
	"pas": {}, "aux": {}, "ces": {}, "cet": {}, "nos": {}, "vos": {}, "ses": {}, "mes": {},
	"tes": {}, "ont": {}, "ete": {}, "eux": {}, "oui": {}, "non": {}, "peu": {}, "car": {},
	"bon": {}, "ans": {},
}
