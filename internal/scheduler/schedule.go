package scheduler

import (
	"time"

	"github.com/cslecours/ontherecord/internal/config"
)

// Decision reports whether a station should currently be recording and which show applies.
type Decision struct {
	ShouldRecord bool
	ShowID       string
	ShowName     string
}

// Evaluate determines whether station st should be recording at instant now,
// taking into account timezone, recording_mode, and pad_before / pad_after.
func Evaluate(st config.Station, loc *time.Location, padBefore, padAfter time.Duration, now time.Time) Decision {
	if !st.IsEnabled() {
		return Decision{ShouldRecord: false}
	}

	localNow := now.In(loc)

	// First check exact (unpadded) show match so show attribution prefers the active show
	// over an adjacent show's padding tail.
	if sh, ok := matchShow(st.Shows, loc, localNow, 0, 0, false); ok {
		shouldRec := st.RecordingMode == config.RecordingModeAll || sh.ShouldRecord()
		return Decision{
			ShouldRecord: shouldRec,
			ShowID:       sh.ID,
			ShowName:     sh.Name,
		}
	}

	// Next check padded windows for recording activation.
	if sh, ok := matchShow(st.Shows, loc, localNow, padBefore, padAfter, true); ok {
		return Decision{
			ShouldRecord: true,
			ShowID:       sh.ID,
			ShowName:     sh.Name,
		}
	}

	if st.RecordingMode == config.RecordingModeAll {
		return Decision{ShouldRecord: true}
	}
	return Decision{ShouldRecord: false}
}

// ShowAt returns the unpadded show ID and name scheduled at instant at (e.g. chunk midpoint),
// falling back to a padded match if the chunk falls purely inside pre/post padding.
func ShowAt(st config.Station, loc *time.Location, padBefore, padAfter time.Duration, at time.Time) (string, string) {
	localAt := at.In(loc)
	if sh, ok := matchShow(st.Shows, loc, localAt, 0, 0, false); ok {
		return sh.ID, sh.Name
	}
	if sh, ok := matchShow(st.Shows, loc, localAt, padBefore, padAfter, false); ok {
		return sh.ID, sh.Name
	}
	return "", ""
}

// matchShow inspects yesterday, today, and tomorrow in loc so overnight shows and
// padding across midnight or DST transitions are evaluated accurately.
func matchShow(shows []config.Show, loc *time.Location, localNow time.Time, padBefore, padAfter time.Duration, recordOnly bool) (config.Show, bool) {
	baseYear, baseMonth, baseDay := localNow.Date()

	for _, sh := range shows {
		if recordOnly && !sh.ShouldRecord() {
			continue
		}
		for dayOffset := -1; dayOffset <= 1; dayOffset++ {
			dayDate := time.Date(baseYear, baseMonth, baseDay+dayOffset, 0, 0, 0, 0, loc)
			if !sh.Weekdays[dayDate.Weekday()] {
				continue
			}

			y, m, d := dayDate.Date()
			start := time.Date(y, m, d, sh.StartHour, sh.StartMinute, 0, 0, loc)
			end := time.Date(y, m, d, sh.EndHour, sh.EndMinute, 0, 0, loc)

			// Overnight show (e.g. 23:00 -> 01:00) ends on the following local calendar day.
			if !end.After(start) {
				end = time.Date(y, m, d+1, sh.EndHour, sh.EndMinute, 0, 0, loc)
			}

			winStart := start.Add(-padBefore)
			winEnd := end.Add(padAfter)

			if !localNow.Before(winStart) && localNow.Before(winEnd) {
				return sh, true
			}
		}
	}

	return config.Show{}, false
}
