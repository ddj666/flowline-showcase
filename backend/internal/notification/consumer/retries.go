package consumer

import (
	"context"
	"log/slog"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	database "github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"
)

const retryBatchSize = 16

type retryScan struct {
	through time.Time
	after   *mysqlrepo.NotificationRetry
}

// RunRetries processes committed retries independently from broker deliveries.
// Process locks the consumption receipt and rechecks its schedule before writing.
func (s *Store) RunRetries(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	var scan retryScan
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			scan = s.retryDue(ctx, scan)
			timer.Reset(time.Second)
		}
	}
}

func (s *Store) readRetryBatch(ctx context.Context, scan retryScan) (retryScan, []mysqlrepo.NotificationRetry, error) {
	db := s.db.WithContext(ctx)
	if scan.through.IsZero() {
		// 固定本轮的到期上限，让过程中新增的重试进入下一轮。
		through, err := database.ReadDatabaseTime(db)
		if err != nil {
			return scan, nil, err
		}
		scan.through = through.UTC()
	}
	rows, err := mysqlrepo.ReadDueNotificationRetries(db, scan.through, scan.after, retryBatchSize)
	return scan, rows, err
}

func (s *Store) retryDue(ctx context.Context, scan retryScan) retryScan {
	readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	scan, rows, err := s.readRetryBatch(readCtx, scan)
	cancel()
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("notification retry schedule unavailable", "role", "retry")
		}
		return scan
	}
	for _, row := range rows {
		if ctx.Err() != nil {
			return scan
		}
		attemptCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := s.retryStored(attemptCtx, row)
		cancel()
		if err != nil && ctx.Err() == nil {
			slog.Warn("notification retry could not be settled", "role", "retry", "eventId", row.EventID)
		}
	}
	if len(rows) < retryBatchSize {
		return retryScan{}
	}
	// 无论本条结果如何，都继续处理这一轮的后续记录。
	last := rows[len(rows)-1]
	scan.after = &last
	return scan
}

func (s *Store) retryStored(ctx context.Context, row mysqlrepo.NotificationRetry) error {
	event, err := notification.ParseEvent(row.Payload)
	if err != nil || event.Generation != row.Generation || event.EventID != row.EventID || event.RecipientID != row.RecipientID {
		return mysqlrepo.DiscardNotificationRetry(s.db.WithContext(ctx), row, "INVALID_SCHEMA")
	}
	outcome, err := s.Process(ctx, row.Payload)
	if err != nil {
		return err
	}
	if outcome.Action == Quarantine {
		return mysqlrepo.DiscardNotificationRetry(s.db.WithContext(ctx), row, "UNSUPPORTED_EVENT")
	}
	return nil
}
