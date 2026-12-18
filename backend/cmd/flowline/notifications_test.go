package main

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestNotificationLoopsStopTogether(t *testing.T) {
	stopErr := errors.New("unexpected publisher failure")

	for _, tc := range []struct {
		name       string
		unexpected bool
		result     error
	}{
		{name: "normal shutdown"},
		{name: "unexpected error", unexpected: true, result: stopErr},
		{name: "unexpected return without error", unexpected: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			started := make(chan string, 3)
			finished := make(chan string, 3)
			leave := make(chan struct{})
			defer func() {
				select {
				case <-leave:
				default:
					close(leave)
				}
			}()
			var loops []notificationLoop
			for _, role := range []string{"publisher", "consumer", "retry"} {
				loops = append(loops, notificationLoop{role, func(ctx context.Context) error {
					started <- role
					defer func() { finished <- role }()
					if tc.unexpected && role == "publisher" {
						select {
						case <-ctx.Done():
						case <-leave:
							return tc.result
						}
					} else {
						<-ctx.Done()
					}
					return nil
				}})
			}
			done := make(chan error, 1)
			go func() { done <- runNotificationLoops(ctx, loops) }()
			for range loops {
				select {
				case <-started:
				case <-ctx.Done():
					t.Fatal("notification loops did not all start")
				}
			}
			if tc.unexpected {
				close(leave)
			} else {
				cancel()
			}
			select {
			case err := <-done:
				if tc.unexpected {
					if err == nil || !strings.Contains(err.Error(), "publisher notification loop") || (tc.result != nil && !errors.Is(err, tc.result)) {
						t.Fatalf("unexpected exit error = %v", err)
					}
				} else if err != nil {
					t.Fatalf("normal shutdown = %v", err)
				}
				if got := len(finished); got != len(loops) {
					t.Fatalf("waited for %d of %d loops", got, len(loops))
				}
			case <-time.After(3 * time.Second):
				t.Fatal("notification loops did not stop")
			}
		})
	}
}
