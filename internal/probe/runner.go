package probe

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
	"sync"
	"text/tabwriter"
	"time"
)

// Run probes all targets concurrently for opts.Duration (or until ctx is cancelled)
// and returns one Report per target in the original input order.
func Run(ctx context.Context, targets []Target, opts Options, logOut io.Writer) []Report {
	if logOut == nil {
		logOut = os.Stdout
	}
	var logMu sync.Mutex
	logf := func(format string, args ...any) {
		logMu.Lock()
		defer logMu.Unlock()
		ts := time.Now().Format("15:04:05")
		fmt.Fprintf(logOut, "%s %s\n", ts, fmt.Sprintf(format, args...))
	}

	reports := make([]Report, len(targets))
	var wg sync.WaitGroup

	logf("Starting soak test on %d stream(s) for %s (stall-timeout=%s, min-uptime=%.1f%%)",
		len(targets), opts.Duration, opts.StallTimeout, opts.MinUptimePct)

	for i, target := range targets {
		wg.Add(1)
		go func(idx int, t Target) {
			defer wg.Done()
			state := &probeState{
				target:    t,
				opts:      opts,
				startedAt: time.Now(),
				client:    newHTTPClient(),
				sample:    newSampleRecorder(opts.SampleDir, t.ID, opts.SaveSample),
				logf:      logf,
			}
			reports[idx] = state.run(ctx)
		}(i, target)
	}

	wg.Wait()
	return reports
}

// PrintSummary renders a human-readable summary table to w.
func PrintSummary(w io.Writer, reports []Report) {
	fmt.Fprintln(w)
	fmt.Fprintln(w, "=== STREAM SOAK-TEST SUMMARY ===")
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "STATION\tPROTO\tDECLARED\tMEASURED\tUPTIME\tDROPS\tMAX STALL\tDATA\tVERDICT")
	for _, r := range reports {
		declared := "-"
		if r.DeclaredBitrateKbps > 0 {
			declared = fmt.Sprintf("%d kbps", r.DeclaredBitrateKbps)
		}
		measured := fmt.Sprintf("%.1f kbps", r.MeasuredBitrateKbps)
		dataMiB := fmt.Sprintf("%.2f MiB", float64(r.TotalBytes)/(1024*1024))
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%.1f%%\t%d\t%s\t%s\t%s\n",
			r.ID, r.Protocol, declared, measured, r.UptimePct, len(r.Drops), r.MaxStall, dataMiB, r.Verdict)
	}
	_ = tw.Flush()

	// Print extra diagnostics for any drops, codecs, or saved samples.
	for _, r := range reports {
		if r.ContentType != "" || r.Codecs != "" || r.StationHeader != "" || r.SamplePath != "" {
			fmt.Fprintf(w, "\n[%s] content-type=%q codecs=%q header=%q", r.ID, r.ContentType, r.Codecs, r.StationHeader)
			if r.SamplePath != "" {
				fmt.Fprintf(w, " sample=%q (%d bytes)", r.SamplePath, r.SampleBytes)
			}
			fmt.Fprintln(w)
		}
		if len(r.Drops) > 0 {
			fmt.Fprintf(w, "[%s] Drop timeline:\n", r.ID)
			for i, d := range r.Drops {
				rec := "unrecovered"
				if d.Recovered {
					rec = fmt.Sprintf("recovered in %s", d.RecoveredIn)
				}
				fmt.Fprintf(w, "  #%d at +%s (%s): %s [%s]\n",
					i+1, d.ElapsedStr, d.Timestamp.Format(time.RFC3339), d.Reason, rec)
			}
		}
	}
}

// WriteJSONReport writes the full machine-readable report slice to path.
func WriteJSONReport(path string, reports []Report) error {
	sorted := make([]Report, len(reports))
	copy(sorted, reports)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].ID < sorted[j].ID })

	data, err := json.MarshalIndent(sorted, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0o644)
}
