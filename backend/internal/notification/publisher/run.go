// 通知发布循环，维护调度、取消和完成回写的时间限制。
package publisher

import (
	"context"
	"log/slog"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
)

// Transport 是发布通道的最小接口，便于用假实现单测状态机。
type Transport interface {
	Publish(context.Context, notification.Event) error
}

// Run processes one claim at a time. It never starts unbounded per-message
// goroutines and returns promptly when the parent context is cancelled.
func Run(ctx context.Context, store *Store, transport Transport, pollInterval time.Duration) error {
	if store == nil || transport == nil || pollInterval <= 0 {
		return &notification.PublishError{Code: "INTERNAL_ERROR"}
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-timer.C:
		}
		claim, err := store.Claim(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			slog.Error("notification claim failed", "role", "publisher", "code", "STORAGE_UNAVAILABLE")
			timer.Reset(pollInterval)
			continue
		}
		if claim == nil {
			timer.Reset(pollInterval)
			continue
		}
		publishCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		pubErr := transport.Publish(publishCtx, claim.Event)
		cancel()
		// 无论投递成败，状态回写都要限时完成，避免 shutdown 时无限阻塞。
		completeCtx, completeCancel := publicationCompletionContext(ctx, pubErr)
		if err := store.Complete(completeCtx, claim, Outcome{Err: pubErr}); err != nil {
			slog.Error("notification completion failed", "role", "publisher", "eventId", claim.Event.EventID, "code", "STORAGE_UNAVAILABLE")
		}
		completeCancel()
		// Immediately drain available work; idle/error paths use bounded polling.
		timer.Reset(0)
	}
}

func publicationCompletionContext(ctx context.Context, publishErr error) (context.Context, context.CancelFunc) {
	// Broker-confirmed work can be recorded during shutdown without starting another publish.
	if publishErr == nil {
		ctx = context.WithoutCancel(ctx)
	}
	return context.WithTimeout(ctx, 5*time.Second)
}
