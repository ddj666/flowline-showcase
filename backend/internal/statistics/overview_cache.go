package statistics

import (
	"context"
	"encoding/json"
	"strconv"
	"time"

	identity "github.com/ddj666/flowline-showcase/backend/internal/domain/account"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/businessdate"
	readmodel "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
)

const overviewMaxAge = 30 * time.Second
const overviewRedisBudget = 50 * time.Millisecond

type OverviewStore interface {
	Lookup(context.Context, string) ([]byte, error)
	SaveNewer(context.Context, string, []byte, time.Time, time.Time) error
}

type OverviewCache struct {
	store      OverviewStore
	deployment string
}

func NewOverviewCache(store OverviewStore, deployment string) *OverviewCache {
	return &OverviewCache{store: store, deployment: deployment}
}

type overviewSnapshot struct {
	CurrentCounts    *readmodel.Counts `json:"currentCounts"`
	RangeCounts      *readmodel.Counts `json:"rangeCounts"`
	SubmittedTotal   int64             `json:"submittedTotal"`
	DailyTrend       []readmodel.Daily `json:"dailyTrend"`
	ComputedAtMicros int64             `json:"computedAtMicros"`
}

func (s *StatisticsService) StatisticsOverview(ctx context.Context, token, generation string, days int, refresh bool) (readmodel.Statistics, error) {
	if days != 7 && days != 30 {
		return readmodel.Statistics{}, svcshared.ErrReadInvalidInput
	}
	if s == nil || s.overview == nil {
		return s.readOverviewFromDB(ctx, token, generation, days)
	}
	remaining := overviewRedisBudget
	if !refresh {
		// Release the authorization transaction before waiting for Redis. On a
		// miss the normal query rechecks authorization in its own transaction.
		tx, session, err := s.begin(ctx, token, generation)
		if err != nil {
			return readmodel.Statistics{}, err
		}
		principal := svcshared.Principal(session)
		if !identity.CanReadStatistics(principal) {
			_ = tx.Rollback().Error
			return readmodel.Statistics{}, identity.ErrForbidden
		}
		if err := tx.Commit().Error; err != nil {
			return readmodel.Statistics{}, svcshared.ErrReadStorageUnavailable
		}
		before := s.now()
		key := s.overview.key(session.EnvironmentGeneration, before, days)
		started := time.Now()
		lookupCtx, cancel := context.WithTimeout(ctx, remaining)
		payload, err := s.overview.store.Lookup(lookupCtx, key)
		cancel()
		remaining -= time.Since(started)
		now := s.now()
		if err == nil && key == s.overview.key(session.EnvironmentGeneration, now, days) {
			if result, ok := decodeOverview(payload, now, days); ok {
				result.CanViewApplications = identity.CanReadOrganizationDetails(principal)
				return result, nil
			}
		}
	}
	result, err := s.readOverviewFromDB(ctx, token, generation, days)
	if err != nil || remaining <= 0 || !s.now().Before(result.DataUpdatedAt.Add(overviewMaxAge)) {
		return result, err
	}
	snapshot := overviewSnapshot{CurrentCounts: &result.CurrentCounts, RangeCounts: &result.RangeCounts,
		SubmittedTotal: result.SubmittedTotal, DailyTrend: result.DailyTrend, ComputedAtMicros: result.DataUpdatedAt.UnixMicro()}
	if payload, encodeErr := json.Marshal(snapshot); encodeErr == nil {
		writeCtx, cancel := context.WithTimeout(ctx, remaining)
		defer cancel()
		key := s.overview.key(generation, result.DataUpdatedAt, days)
		_ = s.overview.store.SaveNewer(writeCtx, key, payload, result.DataUpdatedAt, result.DataUpdatedAt.Add(overviewMaxAge))
	}
	return result, nil
}

func (c *OverviewCache) key(generation string, at time.Time, days int) string {
	today, _ := businessdate.Bounds(at, 1)
	return "flowline:" + c.deployment + ":cache:v1:statistics:overview:" + generation + ":" + today.Format("2006-01-02") + ":" + strconv.Itoa(days)
}

func decodeOverview(payload []byte, now time.Time, days int) (readmodel.Statistics, bool) {
	var value overviewSnapshot
	if json.Unmarshal(payload, &value) != nil || value.CurrentCounts == nil || value.RangeCounts == nil || len(value.DailyTrend) != days {
		return readmodel.Statistics{}, false
	}
	computedAt := time.UnixMicro(value.ComputedAtMicros).UTC()
	if age := now.Sub(computedAt); age < 0 || age >= overviewMaxAge {
		return readmodel.Statistics{}, false
	}
	start, _ := businessdate.Bounds(now, days)
	for index, daily := range value.DailyTrend {
		if daily.Date != start.AddDate(0, 0, index).Format("2006-01-02") || daily.ApprovedCount < 0 || daily.RejectedCount < 0 {
			return readmodel.Statistics{}, false
		}
	}
	for _, counts := range []*readmodel.Counts{value.CurrentCounts, value.RangeCounts} {
		if counts.Pending < 0 || counts.Approved < 0 || counts.Rejected < 0 {
			return readmodel.Statistics{}, false
		}
	}
	if value.SubmittedTotal != value.CurrentCounts.Pending+value.CurrentCounts.Approved+value.CurrentCounts.Rejected {
		return readmodel.Statistics{}, false
	}
	return readmodel.Statistics{Days: days, CurrentCounts: *value.CurrentCounts, RangeCounts: *value.RangeCounts,
		SubmittedTotal: value.SubmittedTotal, DailyTrend: value.DailyTrend, DataUpdatedAt: computedAt}, true
}
