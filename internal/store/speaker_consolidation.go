package store

import (
	"container/heap"
	"math"
	"math/bits"
	"math/rand"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	defaultConsolidateMinSimilarity = 0.78
	minConsolidateSimilarity        = 0.55
	maxConsolidateSimilarity        = 0.98
	maxPruneSpeechSec               = 60.0
	anchorGuardMargin               = 0.04
	simHashMinDim                   = 16
	simHashPairwiseMinN             = 1500
	simHashClusterMinK              = 256
)

type consolidationNode struct {
	id               string
	seqNum           int64
	displayName      string
	notes            string
	linkedEntityNorm string
	verified         bool
	model            string
	dim              int
	sampleCount      int
	totalSpeechSec   float64
	firstSeenAtUTC   time.Time
	lastSeenAtUTC    time.Time
	centroid         []float32 // L2-normalized
}

func (n *consolidationNode) toSpeaker() Speaker {
	return Speaker{
		ID:               n.id,
		SeqNum:           n.seqNum,
		DisplayName:      n.displayName,
		Label:            FormatSpeakerLabel(n.displayName, n.seqNum),
		Notes:            n.notes,
		LinkedEntityNorm: n.linkedEntityNorm,
		Verified:         n.verified,
		EmbeddingModel:   n.model,
		EmbeddingDim:     n.dim,
		SampleCount:      n.sampleCount,
		TotalSpeechSec:   n.totalSpeechSec,
		FirstSeenAtUTC:   n.firstSeenAtUTC,
		LastSeenAtUTC:    n.lastSeenAtUTC,
	}
}

type consolidationMerge struct {
	sourceID    string
	targetID    string
	targetLabel string
}

type consolidationTargetUpdate struct {
	id               string
	firstSeenAtUTC   time.Time
	lastSeenAtUTC    time.Time
	notes            string
	linkedEntityNorm string
	centroid         []float32
	dim              int
}

type consolidationPlan struct {
	merges          []consolidationMerge
	targetUpdates   []consolidationTargetUpdate
	pruneIDs        []string
	clustersMerged  int
	previewClusters []ConsolidateClusterPreview
}

func normalizeConsolidateOptions(opts ConsolidateSpeakersOptions) (minSim float64, mergeDupes bool, pruneBelow float64, maxPreview int) {
	mergeDupes = true
	if opts.MergeDuplicates != nil {
		mergeDupes = *opts.MergeDuplicates
	}
	minSim = opts.MinSimilarity
	if minSim <= 0 {
		minSim = defaultConsolidateMinSimilarity
	}
	if minSim < minConsolidateSimilarity {
		minSim = minConsolidateSimilarity
	}
	if minSim > maxConsolidateSimilarity {
		minSim = maxConsolidateSimilarity
	}
	pruneBelow = opts.PruneBelowSpeechSec
	if pruneBelow < 0 {
		pruneBelow = 0
	}
	if pruneBelow > maxPruneSpeechSec {
		pruneBelow = maxPruneSpeechSec
	}
	maxPreview = opts.MaxPreviewClusters
	if maxPreview <= 0 {
		maxPreview = 20
	}
	if maxPreview > 50 {
		maxPreview = 50
	}
	return minSim, mergeDupes, pruneBelow, maxPreview
}

// dotUnit computes the dot product of two equal-length L2-normalized float32 vectors.
func dotUnit(a, b []float32) float64 {
	n := len(a)
	if n == 0 || n != len(b) {
		return 0
	}
	var s0, s1, s2, s3 float64
	i := 0
	for ; i+3 < n; i += 4 {
		s0 += float64(a[i]) * float64(b[i])
		s1 += float64(a[i+1]) * float64(b[i+1])
		s2 += float64(a[i+2]) * float64(b[i+2])
		s3 += float64(a[i+3]) * float64(b[i+3])
	}
	sum := (s0 + s1) + (s2 + s3)
	for ; i < n; i++ {
		sum += float64(a[i]) * float64(b[i])
	}
	return sum
}

// simHash128 holds a 128-bit random hyperplane signature of a unit vector.
type simHash128 struct {
	lo uint64
	hi uint64
}

func hamming128(a, b simHash128) int {
	return bits.OnesCount64(a.lo^b.lo) + bits.OnesCount64(a.hi^b.hi)
}

// simHashProjector caches deterministic 128-hyperplane Gaussian projections per embedding dimension.
type simHashProjector struct {
	dim    int
	planes []float32 // 128 * dim flattened
}

var simHashCache sync.Map // map[int]*simHashProjector

func getSimHashProjector(dim int) *simHashProjector {
	if cached, ok := simHashCache.Load(dim); ok {
		return cached.(*simHashProjector)
	}
	rng := rand.New(rand.NewSource(0x51a7e0f1 ^ int64(dim)))
	planes := make([]float32, 128*dim)
	for i := range planes {
		planes[i] = float32(rng.NormFloat64())
	}
	proj := &simHashProjector{dim: dim, planes: planes}
	actual, _ := simHashCache.LoadOrStore(dim, proj)
	return actual.(*simHashProjector)
}

func (p *simHashProjector) hash(v []float32) simHash128 {
	var lo, hi uint64
	dim := p.dim
	planes := p.planes
	for b := 0; b < 64; b++ {
		off := b * dim
		if dotUnit(v, planes[off:off+dim]) >= 0 {
			lo |= 1 << uint(b)
		}
	}
	for b := 0; b < 64; b++ {
		off := (64 + b) * dim
		if dotUnit(v, planes[off:off+dim]) >= 0 {
			hi |= 1 << uint(b)
		}
	}
	return simHash128{lo: lo, hi: hi}
}

func (p *simHashProjector) hashAllParallel(vecs [][]float32) []simHash128 {
	out := make([]simHash128, len(vecs))
	if len(vecs) < 256 {
		for i, v := range vecs {
			out[i] = p.hash(v)
		}
		return out
	}
	workers := runtime.GOMAXPROCS(0)
	if workers < 1 {
		workers = 1
	}
	if workers > len(vecs)/64 {
		workers = len(vecs) / 64
	}
	if workers < 1 {
		workers = 1
	}
	var wg sync.WaitGroup
	chunk := (len(vecs) + workers - 1) / workers
	for w := 0; w < workers; w++ {
		start := w * chunk
		if start >= len(vecs) {
			break
		}
		end := start + chunk
		if end > len(vecs) {
			end = len(vecs)
		}
		wg.Add(1)
		go func(s, e int) {
			defer wg.Done()
			for i := s; i < e; i++ {
				out[i] = p.hash(vecs[i])
			}
		}(start, end)
	}
	wg.Wait()
	return out
}

// simHashMaxHamming returns a +3.5-sigma upper bound on the 128-bit Hamming distance
// for two unit vectors with cosine similarity >= minSim (>99.97% recall).
func simHashMaxHamming(minSim float64) int {
	if minSim <= -1 {
		return 128
	}
	if minSim >= 1 {
		return 0
	}
	q := math.Acos(minSim) / math.Pi
	mean := 128.0 * q
	sigma := math.Sqrt(128.0 * q * (1.0 - q))
	bound := int(math.Ceil(mean + 3.5*sigma))
	if bound > 128 {
		bound = 128
	}
	if bound < 1 {
		bound = 1
	}
	return bound
}

type rawDupPair struct {
	aID string
	bID string
	sim float64
}

type rawDupMinHeap []rawDupPair

func (h rawDupMinHeap) Len() int           { return len(h) }
func (h rawDupMinHeap) Less(i, j int) bool { return h[i].sim < h[j].sim }
func (h rawDupMinHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *rawDupMinHeap) Push(x any)        { *h = append(*h, x.(rawDupPair)) }
func (h *rawDupMinHeap) Pop() any {
	old := *h
	n := len(old)
	item := old[n-1]
	*h = old[:n-1]
	return item
}

type dupScanVec struct {
	id    string
	model string
	dim   int
	vec   []float32 // L2-normalized
}

// findDuplicateSpeakerPairs finds the top-limit highest-similarity pairs across all speakers
// (scaling past 30,000+ speakers via parallel 128-bit SimHash pre-filtering + bounded min-heaps).
func findDuplicateSpeakerPairs(items []dupScanVec, minSimilarity float64, limit int) []rawDupPair {
	if len(items) < 2 || limit <= 0 {
		return nil
	}
	type modelKey struct {
		model string
		dim   int
	}
	groups := make(map[modelKey][]dupScanVec)
	for _, it := range items {
		if len(it.vec) == 0 || it.dim <= 0 {
			continue
		}
		k := modelKey{model: it.model, dim: it.dim}
		groups[k] = append(groups[k], it)
	}

	globalHeap := &rawDupMinHeap{}
	heap.Init(globalHeap)
	pushBounded := func(h *rawDupMinHeap, p rawDupPair) {
		if h.Len() < limit {
			heap.Push(h, p)
		} else if p.sim > (*h)[0].sim {
			(*h)[0] = p
			heap.Fix(h, 0)
		}
	}

	for key, grp := range groups {
		n := len(grp)
		if n < 2 {
			continue
		}
		useSimHash := n >= simHashPairwiseMinN && key.dim >= simHashMinDim
		var sigs []simHash128
		maxHam := 128
		if useSimHash {
			vecs := make([][]float32, n)
			for i := range grp {
				vecs[i] = grp[i].vec
			}
			proj := getSimHashProjector(key.dim)
			sigs = proj.hashAllParallel(vecs)
			maxHam = simHashMaxHamming(minSimilarity)
		}

		workers := runtime.GOMAXPROCS(0)
		if workers < 1 {
			workers = 1
		}
		if n < 512 {
			workers = 1
		}
		if workers > n {
			workers = n
		}

		localHeaps := make([]rawDupMinHeap, workers)
		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func(workerIdx int) {
				defer wg.Done()
				lh := &localHeaps[workerIdx]
				heap.Init(lh)
				for i := workerIdx; i < n; i += workers {
					a := grp[i]
					var aSig simHash128
					if useSimHash {
						aSig = sigs[i]
					}
					for j := i + 1; j < n; j++ {
						if useSimHash && hamming128(aSig, sigs[j]) > maxHam {
							continue
						}
						sim := dotUnit(a.vec, grp[j].vec)
						if sim < minSimilarity {
							continue
						}
						rounded := math.Round(sim*1000) / 1000
						if lh.Len() == limit && rounded <= (*lh)[0].sim {
							continue
						}
						aID, bID := a.id, grp[j].id
						if aID > bID {
							aID, bID = bID, aID
						}
						pushBounded(lh, rawDupPair{aID: aID, bID: bID, sim: rounded})
					}
				}
			}(w)
		}
		wg.Wait()

		for w := range localHeaps {
			for _, p := range localHeaps[w] {
				pushBounded(globalHeap, p)
			}
		}
	}

	if globalHeap.Len() == 0 {
		return nil
	}
	out := make([]rawDupPair, globalHeap.Len())
	copy(out, *globalHeap)
	sort.Slice(out, func(i, j int) bool {
		if out[i].sim != out[j].sim {
			return out[i].sim > out[j].sim
		}
		if out[i].aID != out[j].aID {
			return out[i].aID < out[j].aID
		}
		return out[i].bID < out[j].bID
	})
	return out
}

type consCluster struct {
	target    *consolidationNode
	anchorVec []float32
	centroid  []float32
	sumVec    []float64
	weightSum float64
	sig       simHash128
	members   []*consolidationNode
	minSim    float64
	maxSim    float64
}

func (c *consCluster) absorb(u *consolidationNode, sim float64, proj *simHashProjector) {
	if len(c.members) == 0 {
		c.minSim = sim
		c.maxSim = sim
	} else {
		if sim < c.minSim {
			c.minSim = sim
		}
		if sim > c.maxSim {
			c.maxSim = sim
		}
	}
	c.members = append(c.members, u)
	w := u.totalSpeechSec
	if w <= 0 {
		w = 1.0
	}
	c.weightSum += w
	for i, x := range u.centroid {
		c.sumVec[i] += float64(x) * w
	}
	tmp := make([]float32, len(c.sumVec))
	for i, x := range c.sumVec {
		tmp[i] = float32(x / c.weightSum)
	}
	if norm := normalizeEmbedding(tmp); len(norm) == len(c.centroid) {
		c.centroid = norm
		if proj != nil {
			c.sig = proj.hash(norm)
		}
	}
}

func compareConsolidationPriority(a, b *consolidationNode) bool {
	aNamed := strings.TrimSpace(a.displayName) != ""
	bNamed := strings.TrimSpace(b.displayName) != ""
	if aNamed != bNamed {
		return aNamed
	}
	if a.verified != b.verified {
		return a.verified
	}
	if a.totalSpeechSec != b.totalSpeechSec {
		return a.totalSpeechSec > b.totalSpeechSec
	}
	if a.sampleCount != b.sampleCount {
		return a.sampleCount > b.sampleCount
	}
	if a.seqNum != b.seqNum {
		return a.seqNum < b.seqNum
	}
	return a.id < b.id
}

func isPrunableNode(n *consolidationNode, pruneBelow float64) bool {
	if pruneBelow <= 0 {
		return false
	}
	if strings.TrimSpace(n.displayName) != "" || n.verified {
		return false
	}
	if n.sampleCount > 1 {
		return false
	}
	return n.totalSpeechSec < pruneBelow
}

// planSpeakerConsolidation runs anchor-guarded representative clustering across all speaker centroids,
// preserving named/verified profiles and preventing A->B->C chaining drift, followed by optional
// pruning of leftover unmatched tiny single-sample unnamed speakers.
func planSpeakerConsolidation(nodes []consolidationNode, opts ConsolidateSpeakersOptions) consolidationPlan {
	minSim, mergeDupes, pruneBelow, maxPreview := normalizeConsolidateOptions(opts)
	anchorMinSim := minSim - anchorGuardMargin
	if anchorMinSim < 0.45 {
		anchorMinSim = 0.45
	}

	type modelKey struct {
		model string
		dim   int
	}
	grouped := make(map[modelKey][]*consolidationNode)
	var unvectorized []*consolidationNode

	for i := range nodes {
		n := &nodes[i]
		if len(n.centroid) > 0 && n.dim > 0 {
			if norm := normalizeEmbedding(n.centroid); len(norm) > 0 {
				n.centroid = norm
				n.dim = len(norm)
				k := modelKey{model: n.model, dim: n.dim}
				grouped[k] = append(grouped[k], n)
				continue
			}
		}
		unvectorized = append(unvectorized, n)
	}

	var allClusters []*consCluster

	for key, grp := range grouped {
		sort.Slice(grp, func(i, j int) bool {
			return compareConsolidationPriority(grp[i], grp[j])
		})

		if !mergeDupes {
			for _, u := range grp {
				allClusters = append(allClusters, &consCluster{target: u, centroid: u.centroid, anchorVec: u.centroid})
			}
			continue
		}

		var proj *simHashProjector
		var nodeSigs []simHash128
		maxHam := 128
		if key.dim >= simHashMinDim && len(grp) > simHashClusterMinK {
			proj = getSimHashProjector(key.dim)
			vecs := make([][]float32, len(grp))
			for i, u := range grp {
				vecs[i] = u.centroid
			}
			nodeSigs = proj.hashAllParallel(vecs)
			maxHam = simHashMaxHamming(minSim)
		}

		clusters := make([]*consCluster, 0, len(grp)/2+1)

		newCluster := func(u *consolidationNode, sig simHash128) *consCluster {
			w := u.totalSpeechSec
			if w <= 0 {
				w = 1.0
			}
			sumVec := make([]float64, key.dim)
			for i, x := range u.centroid {
				sumVec[i] = float64(x) * w
			}
			centCopy := append([]float32(nil), u.centroid...)
			return &consCluster{
				target:    u,
				anchorVec: u.centroid,
				centroid:  centCopy,
				sumVec:    sumVec,
				weightSum: w,
				sig:       sig,
			}
		}

		for idx, u := range grp {
			var uSig simHash128
			if nodeSigs != nil {
				uSig = nodeSigs[idx]
			}
			// Never auto-merge a named speaker into another cluster; every named speaker
			// anchors its own cluster so distinct named people are never collapsed together.
			if strings.TrimSpace(u.displayName) != "" {
				clusters = append(clusters, newCluster(u, uSig))
				continue
			}

			useFilter := proj != nil && len(clusters) > simHashClusterMinK
			bestIdx := -1
			bestSim := 0.0
			for ci, c := range clusters {
				if useFilter && hamming128(uSig, c.sig) > maxHam {
					continue
				}
				sim := dotUnit(u.centroid, c.centroid)
				if sim < minSim || sim <= bestSim {
					continue
				}
				// Anti-chaining guard: member must remain close to the original cluster anchor.
				if dotUnit(u.centroid, c.anchorVec) < anchorMinSim {
					continue
				}
				bestSim = sim
				bestIdx = ci
			}

			if bestIdx >= 0 {
				clusters[bestIdx].absorb(u, bestSim, proj)
			} else {
				clusters = append(clusters, newCluster(u, uSig))
			}
		}

		allClusters = append(allClusters, clusters...)
	}

	var plan consolidationPlan
	type previewEntry struct {
		cluster         *consCluster
		mergedSpeechSec float64
	}
	var previews []previewEntry

	for _, c := range allClusters {
		if len(c.members) == 0 {
			if isPrunableNode(c.target, pruneBelow) {
				plan.pruneIDs = append(plan.pruneIDs, c.target.id)
			}
			continue
		}

		plan.clustersMerged++
		target := c.target
		targetLabel := FormatSpeakerLabel(target.displayName, target.seqNum)
		minFirst := target.firstSeenAtUTC
		maxLast := target.lastSeenAtUTC
		mergedNotes := target.notes
		mergedLinked := strings.TrimSpace(target.linkedEntityNorm)
		var mergedSpeech float64

		for _, m := range c.members {
			plan.merges = append(plan.merges, consolidationMerge{
				sourceID:    m.id,
				targetID:    target.id,
				targetLabel: targetLabel,
			})
			if m.firstSeenAtUTC.Before(minFirst) {
				minFirst = m.firstSeenAtUTC
			}
			if m.lastSeenAtUTC.After(maxLast) {
				maxLast = m.lastSeenAtUTC
			}
			mergedNotes = mergeSpeakerNotes(mergedNotes, m.notes)
			if mergedLinked == "" && strings.TrimSpace(m.linkedEntityNorm) != "" {
				mergedLinked = strings.TrimSpace(m.linkedEntityNorm)
			}
			mergedSpeech += m.totalSpeechSec
		}

		plan.targetUpdates = append(plan.targetUpdates, consolidationTargetUpdate{
			id:               target.id,
			firstSeenAtUTC:   minFirst,
			lastSeenAtUTC:    maxLast,
			notes:            mergedNotes,
			linkedEntityNorm: mergedLinked,
			centroid:         c.centroid,
			dim:              len(c.centroid),
		})
		previews = append(previews, previewEntry{cluster: c, mergedSpeechSec: mergedSpeech})
	}

	for _, u := range unvectorized {
		if isPrunableNode(u, pruneBelow) {
			plan.pruneIDs = append(plan.pruneIDs, u.id)
		}
	}

	sort.Slice(previews, func(i, j int) bool {
		li, lj := len(previews[i].cluster.members), len(previews[j].cluster.members)
		if li != lj {
			return li > lj
		}
		if previews[i].mergedSpeechSec != previews[j].mergedSpeechSec {
			return previews[i].mergedSpeechSec > previews[j].mergedSpeechSec
		}
		return previews[i].cluster.target.totalSpeechSec > previews[j].cluster.target.totalSpeechSec
	})

	if len(previews) > maxPreview {
		previews = previews[:maxPreview]
	}
	plan.previewClusters = make([]ConsolidateClusterPreview, 0, len(previews))
	for _, pe := range previews {
		c := pe.cluster
		sampleLabels := make([]string, 0, 5)
		for i := 0; i < len(c.members) && i < 5; i++ {
			sampleLabels = append(sampleLabels, FormatSpeakerLabel(c.members[i].displayName, c.members[i].seqNum))
		}
		plan.previewClusters = append(plan.previewClusters, ConsolidateClusterPreview{
			Target:             c.target.toSpeaker(),
			MergedCount:        len(c.members),
			MergedSpeechSec:    math.Round(pe.mergedSpeechSec*10) / 10,
			MinSimilarity:      math.Round(c.minSim*1000) / 1000,
			MaxSimilarity:      math.Round(c.maxSim*1000) / 1000,
			SampleMergedLabels: sampleLabels,
		})
	}

	return plan
}
