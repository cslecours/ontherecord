package intel

import (
	"strings"

	"github.com/cslecours/ontherecord/internal/store"
)

const maxExpandedQueryVariants = 12

// ExpandQuery expands rawQuery using configured SearchAlias rules.
// It returns:
//   - allVariants: the original query followed by any expanded alias variants (deduplicated)
//   - addedVariants: only the extra variants added by alias rules (for UI display)
func ExpandQuery(rawQuery string, rules []store.SearchAlias) ([]string, []string) {
	q := strings.TrimSpace(rawQuery)
	if q == "" {
		return nil, nil
	}
	qNorm := FoldLower(q)

	seen := map[string]struct{}{qNorm: {}}
	all := []string{q}
	var added []string

	addVariant := func(v string) {
		v = strings.TrimSpace(v)
		if v == "" || len(all) >= maxExpandedQueryVariants {
			return
		}
		key := FoldLower(v)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		all = append(all, v)
		added = append(added, v)
	}

	// Pass 1: exact whole-query match against any rule's canonical or alias.
	matchedWhole := false
	for _, rule := range rules {
		group := aliasGroup(rule)
		match := false
		for _, term := range group {
			if FoldLower(term) == qNorm {
				match = true
				break
			}
		}
		if match {
			matchedWhole = true
			for _, term := range group {
				addVariant(term)
			}
		}
	}
	if matchedWhole {
		return all, added
	}

	// Pass 2: phrase-in-query substitution (e.g. "budget EA" -> "budget Example Authority").
	for _, rule := range rules {
		group := aliasGroup(rule)
		for _, term := range group {
			start, end, ok := FindTermSpan(q, term)
			if !ok {
				continue
			}
			for _, alt := range group {
				if FoldLower(alt) == FoldLower(term) {
					continue
				}
				replaced := strings.TrimSpace(q[:start] + alt + q[end:])
				addVariant(replaced)
			}
			break
		}
		if len(all) >= maxExpandedQueryVariants {
			break
		}
	}

	return all, added
}

func aliasGroup(rule store.SearchAlias) []string {
	out := make([]string, 0, 1+len(rule.Aliases))
	if c := strings.TrimSpace(rule.Canonical); c != "" {
		out = append(out, c)
	}
	for _, a := range rule.Aliases {
		if t := strings.TrimSpace(a); t != "" {
			out = append(out, t)
		}
	}
	return out
}
