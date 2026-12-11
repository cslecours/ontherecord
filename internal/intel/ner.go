package intel

import (
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cslecours/ontherecord/internal/store"
)

// WorkerEntity is an optional entity payload supplied by a transcription worker
// (e.g. a future ONNX NER pass) via POST /api/worker/chunks/{id}/transcript.
type WorkerEntity struct {
	StartSec   float64 `json:"start_sec"`
	EndSec     float64 `json:"end_sec"`
	Text       string  `json:"text"`
	Type       string  `json:"type"` // PERSON | ORG
	Confidence float64 `json:"confidence,omitempty"`
}

type aliasTarget struct {
	canonical  string
	entityType string
}

type spanMatch struct {
	start      int
	end        int
	entityText string
	entityNorm string
	entityType string
	source     string
	priority   int // higher wins on overlapping spans (worker=3, alias=3, glossary=2, heuristic=1)
}

// ExtractEntities runs pure-Go hybrid FR/EN entity extraction across a chunk's segments:
//   - Layer 3: optional worker-supplied NER entities (canonicalized via aliases)
//   - Layer 1: configured SearchAlias rules & Whisper glossary terms
//   - Layer 2: FR/EN capitalized multi-word names, acronyms, and honorific-prefixed surnames
func ExtractEntities(
	segments []store.TranscriptSegment,
	glossary []string,
	aliases []store.SearchAlias,
	workerEntities []WorkerEntity,
) []store.TranscriptEntity {
	if len(segments) == 0 {
		return nil
	}

	aliasMap := make(map[string]aliasTarget, len(aliases)*3)
	type patternEntry struct {
		term       string
		canonical  string
		entityType string
		source     string
		priority   int
	}
	var patterns []patternEntry

	for _, rule := range aliases {
		canon := strings.TrimSpace(rule.Canonical)
		if canon == "" {
			continue
		}
		et := normalizeEntityType(rule.EntityType, canon)
		tgt := aliasTarget{canonical: canon, entityType: et}
		for _, term := range aliasGroup(rule) {
			key := FoldLower(term)
			aliasMap[key] = tgt
			patterns = append(patterns, patternEntry{
				term:       term,
				canonical:  canon,
				entityType: et,
				source:     "alias",
				priority:   3,
			})
		}
	}

	for _, raw := range glossary {
		term := strings.TrimSpace(raw)
		if term == "" {
			continue
		}
		key := FoldLower(term)
		if _, covered := aliasMap[key]; covered {
			continue
		}
		et := ClassifyEntityType(term)
		patterns = append(patterns, patternEntry{
			term:       term,
			canonical:  term,
			entityType: et,
			source:     "glossary",
			priority:   2,
		})
	}

	// Longest terms first so "Parti Québécois" takes precedence over "Québécois" / "PQ".
	sort.Slice(patterns, func(i, j int) bool {
		if len(patterns[i].term) != len(patterns[j].term) {
			return len(patterns[i].term) > len(patterns[j].term)
		}
		return patterns[i].priority > patterns[j].priority
	})

	// First pass: extract per-segment candidates and collect full person names in this chunk
	// so unambiguous surname-only mentions (e.g. "M. Legault") can resolve to "François Legault".
	perSeg := make([][]spanMatch, len(segments))
	surnameToFull := make(map[string]string)
	surnameAmbiguous := make(map[string]bool)

	recordFullPerson := func(name string) {
		parts := strings.Fields(name)
		if len(parts) < 2 {
			return
		}
		last := FoldLower(strings.Trim(parts[len(parts)-1], ".,;:!?\"'()[]"))
		if len([]rune(last)) < 3 {
			return
		}
		if prev, ok := surnameToFull[last]; ok && FoldLower(prev) != FoldLower(name) {
			surnameAmbiguous[last] = true
			return
		}
		surnameToFull[last] = name
	}

	// Seed surname resolver with configured aliases & glossary PERSON entries too.
	for _, p := range patterns {
		if p.entityType == "PERSON" {
			recordFullPerson(p.canonical)
		}
	}

	for i, seg := range segments {
		var matches []spanMatch

		// Layer 3: worker-supplied entities matching this segment's text or timestamp.
		for _, we := range workerEntities {
			txt := strings.TrimSpace(we.Text)
			if txt == "" {
				continue
			}
			if start, end, ok := FindTermSpan(seg.Text, txt); ok {
				canon := txt
				et := normalizeEntityType(we.Type, txt)
				if tgt, found := aliasMap[FoldLower(txt)]; found {
					canon = tgt.canonical
					et = tgt.entityType
				}
				matches = append(matches, spanMatch{
					start:      start,
					end:        end,
					entityText: canon,
					entityNorm: FoldLower(canon),
					entityType: et,
					source:     "worker",
					priority:   4,
				})
				if et == "PERSON" {
					recordFullPerson(canon)
				}
			}
		}

		// Layer 1: configured aliases & glossary terms.
		for _, p := range patterns {
			if start, end, ok := FindTermSpan(seg.Text, p.term); ok {
				matches = append(matches, spanMatch{
					start:      start,
					end:        end,
					entityText: p.canonical,
					entityNorm: FoldLower(p.canonical),
					entityType: p.entityType,
					source:     p.source,
					priority:   p.priority,
				})
				if p.entityType == "PERSON" {
					recordFullPerson(p.canonical)
				}
			}
		}

		// Layer 2: FR/EN heuristic proper nouns & uppercase acronyms.
		for _, h := range extractHeuristicSpans(seg.Text) {
			if tgt, found := aliasMap[h.entityNorm]; found {
				h.entityText = tgt.canonical
				h.entityNorm = FoldLower(tgt.canonical)
				h.entityType = tgt.entityType
				h.source = "alias"
				h.priority = 3
			}
			if h.entityType == "PERSON" {
				recordFullPerson(h.entityText)
			}
			matches = append(matches, h)
		}

		perSeg[i] = matches
	}

	// Second pass: resolve unambiguous single-word PERSON surnames, drop overlapping lower-priority
	// spans, and deduplicate identical (entity_norm, entity_type) per segment.
	var out []store.TranscriptEntity
	for i, seg := range segments {
		matches := perSeg[i]
		if len(matches) == 0 {
			continue
		}
		sort.Slice(matches, func(a, b int) bool {
			if matches[a].priority != matches[b].priority {
				return matches[a].priority > matches[b].priority
			}
			lenA := matches[a].end - matches[a].start
			lenB := matches[b].end - matches[b].start
			if lenA != lenB {
				return lenA > lenB
			}
			return matches[a].start < matches[b].start
		})

		var accepted []spanMatch
		for _, m := range matches {
			overlaps := false
			for _, a := range accepted {
				if m.start < a.end && m.end > a.start {
					overlaps = true
					break
				}
			}
			if overlaps {
				continue
			}
			accepted = append(accepted, m)
		}

		seenInSeg := make(map[string]struct{}, len(accepted))
		for _, m := range accepted {
			text := m.entityText
			normKey := m.entityNorm
			if m.entityType == "PERSON" && !strings.Contains(text, " ") {
				if full, ok := surnameToFull[normKey]; ok && !surnameAmbiguous[normKey] {
					text = full
					normKey = FoldLower(full)
				}
			}
			dedupKey := normKey + "|" + m.entityType
			if _, dup := seenInSeg[dedupKey]; dup {
				continue
			}
			seenInSeg[dedupKey] = struct{}{}

			out = append(out, store.TranscriptEntity{
				ChunkID:      seg.ChunkID,
				SegmentID:    seg.ID,
				StationID:    seg.StationID,
				ShowID:       seg.ShowID,
				ShowName:     seg.ShowName,
				StartedAtUTC: seg.StartedAtUTC,
				EndedAtUTC:   seg.EndedAtUTC,
				EntityText:   text,
				EntityNorm:   normKey,
				EntityType:   m.entityType,
				Source:       m.source,
				Snippet:      seg.Text,
			})
		}
	}

	return out
}

func normalizeEntityType(raw, fallbackText string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "PERSON", "PER":
		return "PERSON"
	case "ORG", "ORGANIZATION":
		return "ORG"
	default:
		return ClassifyEntityType(fallbackText)
	}
}

// ClassifyEntityType heuristically classifies a proper noun phrase as ORG or PERSON.
func ClassifyEntityType(text string) string {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return "ORG"
	}
	if isUppercaseAcronymToken(trimmed) {
		return "ORG"
	}
	folded := FoldLower(trimmed)
	for _, kw := range orgIndicators {
		if ContainsTerm(folded, kw) {
			return "ORG"
		}
	}
	// Single-word capitalized names with hyphens like "Hydro-Québec", "Radio-Canada"
	// are checked above or fall through; multi-word phrases without ORG cues default to PERSON.
	if strings.Contains(trimmed, " ") {
		return "PERSON"
	}
	return "ORG"
}

type textToken struct {
	raw           string
	clean         string
	folded        string
	start         int
	end           int
	sentenceStart bool
	hasLeadPunct  bool
	hasTrailStop  bool
}

func tokenizeSegment(text string) []textToken {
	var tokens []textToken
	i := 0
	n := len(text)
	atSentenceStart := true

	for i < n {
		for i < n {
			r, sz := utf8.DecodeRuneInString(text[i:])
			if !unicode.IsSpace(r) {
				break
			}
			i += sz
		}
		if i >= n {
			break
		}
		tokStart := i
		for i < n {
			r, sz := utf8.DecodeRuneInString(text[i:])
			if unicode.IsSpace(r) {
				break
			}
			i += sz
		}
		tokEnd := i
		raw := text[tokStart:tokEnd]

		clean := strings.Trim(raw, `.,;:!?()[]{}"«»“”'’—–-`)
		// Strip French elision prefixes like l', d', qu', n', j', s', c'
		cleanStart := tokStart + strings.Index(raw, clean)
		if clean == "" {
			if endsSentence(raw) {
				atSentenceStart = true
			}
			continue
		}
		if elided, trimmedPrefix := stripFrenchElision(clean); trimmedPrefix > 0 {
			clean = elided
			cleanStart += trimmedPrefix
		}
		cleanEnd := cleanStart + len(clean)

		leadPunct := raw[0] != clean[0] && strings.ContainsRune(`([{«"“—–`, rune(raw[0]))
		trailStop := endsSentence(raw)

		tokens = append(tokens, textToken{
			raw:           raw,
			clean:         clean,
			folded:        FoldLower(clean),
			start:         cleanStart,
			end:           cleanEnd,
			sentenceStart: atSentenceStart,
			hasLeadPunct:  leadPunct,
			hasTrailStop:  trailStop,
		})

		atSentenceStart = trailStop
	}
	return tokens
}

func stripFrenchElision(s string) (string, int) {
	norm := strings.NewReplacer("’", "'", "‘", "'").Replace(s)
	idx := strings.IndexByte(norm, '\'')
	if idx <= 0 || idx > 6 || idx >= len(norm)-1 {
		return s, 0
	}
	prefix := FoldLower(norm[:idx])
	switch prefix {
	case "l", "d", "j", "m", "n", "s", "t", "c", "qu", "jusqu", "lorsqu", "puisqu":
		// Find byte index right after the apostrophe in original s.
		origIdx := strings.IndexAny(s, "'’‘")
		if origIdx >= 0 {
			_, sz := utf8.DecodeRuneInString(s[origIdx:])
			return s[origIdx+sz:], origIdx + sz
		}
	}
	return s, 0
}

func endsSentence(raw string) bool {
	trimmed := strings.TrimRight(raw, `"”»')]`)
	if trimmed == "" {
		return false
	}
	// Honorific abbreviations like "M." or "Dr." do NOT end a sentence.
	if _, isHon := honorificTokens[FoldLower(strings.TrimSuffix(trimmed, "."))]; isHon {
		return false
	}
	last, _ := utf8.DecodeLastRuneInString(trimmed)
	return last == '.' || last == '!' || last == '?' || last == ':' || last == '…'
}

func isCapitalizedWord(clean string) bool {
	if clean == "" {
		return false
	}
	r, _ := utf8.DecodeRuneInString(clean)
	if !unicode.IsUpper(r) {
		return false
	}
	// Must contain at least 2 letters or be a valid initial like "St-Pierre".
	letters := 0
	for _, ch := range clean {
		if unicode.IsLetter(ch) {
			letters++
		}
	}
	return letters >= 2
}

func isUppercaseAcronymToken(clean string) bool {
	letters := 0
	for _, ch := range clean {
		if unicode.IsLetter(ch) {
			if !unicode.IsUpper(ch) {
				return false
			}
			letters++
		} else if !unicode.IsDigit(ch) {
			return false
		}
	}
	return letters >= 2 && letters <= 6
}

func isHyphenatedProperCompound(clean string) bool {
	if !strings.Contains(clean, "-") {
		return false
	}
	parts := strings.Split(clean, "-")
	if len(parts) < 2 {
		return false
	}
	capCount := 0
	for _, p := range parts {
		if isCapitalizedWord(p) {
			capCount++
		}
	}
	return capCount >= 2
}

func extractHeuristicSpans(text string) []spanMatch {
	tokens := tokenizeSegment(text)
	if len(tokens) == 0 {
		return nil
	}

	var spans []spanMatch
	n := len(tokens)
	i := 0

	for i < n {
		tok := tokens[i]

		// Case A: Honorific + single capitalized name (e.g. "M. Legault", "ministre Drainville")
		if _, isHon := honorificTokens[tok.folded]; isHon && i+1 < n {
			next := tokens[i+1]
			if isCapitalizedWord(next.clean) && !isStopword(next.folded) && !isUppercaseAcronymToken(next.clean) {
				// Let multi-word check grab full name if followed by another capitalized word.
				if i+2 >= n || !isCapitalizedWord(tokens[i+2].clean) {
					spans = append(spans, spanMatch{
						start:      next.start,
						end:        next.end,
						entityText: next.clean,
						entityNorm: next.folded,
						entityType: "PERSON",
						source:     "heuristic",
						priority:   1,
					})
					i += 2
					continue
				}
			}
		}

		// Case B: Standalone uppercase acronym (e.g. "CAQ", "CRTC", "SPVM", "OTAN")
		if isUppercaseAcronymToken(tok.clean) && !isStopAcronym(tok.clean) {
			// Avoid grabbing ALL-CAPS shouting segments if adjacent tokens are also all-caps words.
			prevAllCaps := i > 0 && isUppercaseAcronymToken(tokens[i-1].clean)
			nextAllCaps := i+1 < n && isUppercaseAcronymToken(tokens[i+1].clean)
			if !prevAllCaps && !nextAllCaps {
				spans = append(spans, spanMatch{
					start:      tok.start,
					end:        tok.end,
					entityText: tok.clean,
					entityNorm: tok.folded,
					entityType: "ORG",
					source:     "heuristic",
					priority:   1,
				})
				i++
				continue
			}
		}

		// Case C: Hyphenated proper compound (e.g. "Hydro-Québec", "Radio-Canada", "Saint-Laurent")
		if isHyphenatedProperCompound(tok.clean) && !isStopword(tok.folded) {
			// Still allow extending into a multi-word span if followed by another capitalized word.
			if i+1 >= n || tok.hasTrailStop || (!isCapitalizedWord(tokens[i+1].clean) && !isConnector(tokens[i+1].folded)) {
				et := ClassifyEntityType(tok.clean)
				spans = append(spans, spanMatch{
					start:      tok.start,
					end:        tok.end,
					entityText: tok.clean,
					entityNorm: tok.folded,
					entityType: et,
					source:     "heuristic",
					priority:   1,
				})
				i++
				continue
			}
		}

		// Case D: Multi-word capitalized sequence (e.g. "François Legault", "Ville de Montréal", "Parti libéral du Québec")
		if isCapitalizedWord(tok.clean) && !isStopword(tok.folded) && !isUppercaseAcronymToken(tok.clean) {
			// If at sentence start, skip leading function/greeting words.
			if tok.sentenceStart && isSentenceStartStopword(tok.folded) {
				i++
				continue
			}

			endIdx := i
			capWords := 1
			for j := i + 1; j < n && j-i < 6; j++ {
				if tokens[j-1].hasTrailStop {
					break
				}
				cur := tokens[j]
				if isCapitalizedWord(cur.clean) && !isStopword(cur.folded) && !isUppercaseAcronymToken(cur.clean) {
					endIdx = j
					capWords++
					continue
				}
				// Allow internal connectors like "de", "du", "des", "la", "le", "of", "&"
				// when followed by another title-case capitalized word (not a standalone acronym).
				if isConnector(cur.folded) && j+1 < n && !cur.hasTrailStop {
					if isCapitalizedWord(tokens[j+1].clean) && !isStopword(tokens[j+1].folded) && !isUppercaseAcronymToken(tokens[j+1].clean) {
						continue
					}
					// Allow two-word French connectors like "de la"
					if j+2 < n && isConnector(tokens[j+1].folded) && isCapitalizedWord(tokens[j+2].clean) && !isStopword(tokens[j+2].folded) && !isUppercaseAcronymToken(tokens[j+2].clean) {
						continue
					}
				}
				break
			}

			if capWords >= 2 {
				phrase := buildPhrase(tokens[i : endIdx+1])
				folded := FoldLower(phrase)
				if !isStopword(folded) {
					spans = append(spans, spanMatch{
						start:      tokens[i].start,
						end:        tokens[endIdx].end,
						entityText: phrase,
						entityNorm: folded,
						entityType: ClassifyEntityType(phrase),
						source:     "heuristic",
						priority:   1,
					})
					i = endIdx + 1
					continue
				}
			}
		}

		i++
	}

	return spans
}

func buildPhrase(toks []textToken) string {
	parts := make([]string, len(toks))
	for i, t := range toks {
		parts[i] = t.clean
	}
	return strings.Join(parts, " ")
}

func isConnector(folded string) bool {
	_, ok := internalConnectors[folded]
	return ok
}

func isStopword(folded string) bool {
	_, ok := commonStopwords[folded]
	return ok
}

func isSentenceStartStopword(folded string) bool {
	if _, ok := sentenceStartStopwords[folded]; ok {
		return true
	}
	return isStopword(folded)
}

func isStopAcronym(clean string) bool {
	_, ok := stopAcronyms[clean]
	return ok
}

var orgIndicators = []string{
	"parti", "ville de", "gouvernement", "ministere", "hydro", "radio",
	"tele", "tva", "cbc", "commission", "syndicat", "association",
	"federation", "universite", "banque", "caisse", "centre", "hopital",
	"chu", "chus", "chum", "institut", "conseil", "assembl", "senat",
	"cour supreme", "tribunal", "police", "service de police", "societe",
	"fondation", "agence", "office", "regie", "autorite", "ordre des",
	"chambre de", "union des", "alliance", "coalition", "bloc", "canadiens",
	"alouettes", "cf montreal", "remparts", "nordiques", "saints", "inc",
	"corp", "corporation", "group", "groupe", "media", "journal", "presse",
	"devoir", "gazette", "metropole", "aeroport", "port de", "metro",
	"department", "ministry", "party", "bank", "university", "hospital",
	"council", "committee", "agency", "authority", "board", "association",
	"federation", "foundation", "institute", "network", "news", "times",
}

var honorificTokens = map[string]struct{}{
	"m": {}, "mr": {}, "mme": {}, "ms": {}, "mrs": {}, "dr": {}, "dre": {}, "me": {},
	"monsieur": {}, "madame": {}, "docteur": {}, "docteure": {}, "maitre": {},
	"ministre": {}, "maire": {}, "mairesse": {}, "president": {}, "presidente": {},
	"chef": {}, "depute": {}, "deputee": {}, "juge": {}, "senateur": {}, "senatrice": {},
	"premier": {}, "premiere": {}, "gouverneur": {}, "directeur": {}, "directrice": {},
	"mayor": {}, "minister": {}, "judge": {}, "senator": {}, "governor": {}, "ceo": {},
}

var internalConnectors = map[string]struct{}{
	"de": {}, "du": {}, "des": {}, "la": {}, "le": {}, "les": {},
	"a": {}, "au": {}, "aux": {}, "en": {}, "sur": {}, "sous": {},
	"of": {}, "&": {}, "the": {}, "for": {},
}

var commonStopwords = map[string]struct{}{
	// Days & months (FR + EN)
	"lundi": {}, "mardi": {}, "mercredi": {}, "jeudi": {}, "vendredi": {}, "samedi": {}, "dimanche": {},
	"monday": {}, "tuesday": {}, "wednesday": {}, "thursday": {}, "friday": {}, "saturday": {}, "sunday": {},
	"janvier": {}, "fevrier": {}, "mars": {}, "avril": {}, "mai": {}, "juin": {},
	"juillet": {}, "aout": {}, "septembre": {}, "octobre": {}, "novembre": {}, "decembre": {},
	"january": {}, "february": {}, "march": {}, "april": {}, "may": {}, "june": {},
	"july": {}, "august": {}, "september": {}, "october": {}, "november": {}, "december": {},
	// Greetings & broadcast filler
	"bonjour": {}, "bonsoir": {}, "salut": {}, "allô": {}, "allo": {}, "merci": {},
	"bienvenue": {}, "hello": {}, "welcome": {}, "good": {}, "morning": {}, "evening": {},
	"oui": {}, "non": {}, "ouais": {}, "ben": {}, "hein": {}, "voila": {}, "voici": {},
	"aujourd'hui": {}, "demain": {}, "hier": {}, "maintenant": {}, "today": {}, "tomorrow": {}, "yesterday": {},
	// Pronouns / determiners / common conjunctions
	"je": {}, "tu": {}, "il": {}, "elle": {}, "on": {}, "nous": {}, "vous": {}, "ils": {}, "elles": {},
	"le": {}, "la": {}, "les": {}, "un": {}, "une": {}, "des": {}, "du": {}, "de": {},
	"ce": {}, "cet": {}, "cette": {}, "ces": {}, "mon": {}, "ton": {}, "son": {}, "notre": {}, "votre": {}, "leur": {},
	"et": {}, "ou": {}, "mais": {}, "donc": {}, "or": {}, "ni": {}, "car": {},
	"que": {}, "qui": {}, "quoi": {}, "dont": {}, "quand": {}, "comme": {}, "si": {},
	"dans": {}, "pour": {}, "avec": {}, "sans": {}, "chez": {}, "sous": {}, "vers": {}, "entre": {},
	"the": {}, "this": {}, "that": {}, "these": {}, "those": {}, "and": {}, "but": {}, "for": {}, "with": {},
}

var sentenceStartStopwords = map[string]struct{}{
	"alors": {}, "puis": {}, "ensuite": {}, "enfin": {}, "bref": {}, "effectivement": {},
	"absolument": {}, "exactement": {}, "evidemment": {}, "finalement": {}, "justement": {},
	"franchement": {}, "honnetement": {}, "parce": {}, "puisque": {}, "lorsque": {},
	"pendant": {}, "depuis": {}, "apres": {}, "avant": {}, "malgre": {}, "selon": {},
	"est-ce": {}, "c'est": {}, "il y": {}, "tout": {}, "tous": {}, "toute": {}, "toutes": {},
	"autre": {}, "autres": {}, "meme": {}, "plus": {}, "moins": {}, "tres": {}, "bien": {},
	"aussi": {}, "encore": {}, "toujours": {}, "jamais": {}, "deja": {}, "peut-etre": {},
	"ecoutez": {}, "ecoute": {}, "regardez": {}, "attendez": {}, "savez": {},
	"well": {}, "actually": {}, "basically": {}, "however": {}, "meanwhile": {}, "because": {},
	"there": {}, "here": {}, "what": {}, "when": {}, "where": {}, "which": {}, "while": {},
}

var stopAcronyms = map[string]struct{}{
	"OK": {}, "AM": {}, "PM": {}, "FM": {}, "TV": {}, "ID": {}, "VS": {},
	"NO": {}, "OR": {}, "IN": {}, "ON": {}, "AT": {}, "BY": {}, "TO": {}, "OF": {},
	"IT": {}, "IS": {}, "AS": {}, "AN": {}, "BE": {}, "DO": {}, "GO": {}, "IF": {},
	"ME": {}, "MY": {}, "SO": {}, "UP": {}, "WE": {}, "HE": {}, "HI": {},
	"LE": {}, "LA": {}, "UN": {}, "EN": {}, "DE": {}, "DU": {}, "AU": {}, "OU": {},
	"ET": {}, "SI": {}, "CE": {}, "NE": {}, "SE": {}, "TE": {}, "TU": {}, "IL": {},
	"EST": {}, "EDT": {}, "UTC": {}, "GMT": {}, "PST": {}, "PDT": {}, "CST": {}, "CDT": {},
	"MB": {}, "GB": {}, "TB": {}, "KB": {}, "KM": {}, "CM": {}, "MM": {}, "KG": {},
	"HR": {}, "MIN": {}, "SEC": {}, "GPS": {}, "URL": {}, "PDF": {}, "SMS": {}, "VIP": {},
	"FAQ": {}, "DIY": {}, "LOL": {}, "PS": {}, "CD": {}, "LP": {}, "DJ": {}, "MC": {},
	"DR": {}, "MR": {}, "MS": {}, "JR": {}, "SR": {}, "ST": {},
	"II": {}, "III": {}, "IV": {}, "VI": {}, "VII": {}, "VIII": {}, "IX": {}, "XI": {}, "XII": {},
}
