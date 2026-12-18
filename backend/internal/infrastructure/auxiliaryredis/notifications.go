package auxiliaryredis

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/redis/go-redis/v9"
)

func NotificationChannel(deployment string) string {
	return "flowline:" + deployment + ":notifications:v1"
}

func (s *Store) PublishNotification(ctx context.Context, channel string, hint notification.Hint) error {
	payload, err := json.Marshal(hint)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	return s.client.Publish(ctx, channel, payload).Err()
}

// ListenNotifications exposes the acknowledgement and disconnect to the hub.
// Idle reads check the Redis subscription with PING, independently of SSE heartbeats.
func (s *Store) ListenNotifications(ctx context.Context, channel string, ready func(), receive func([]byte)) error {
	sub := s.client.Subscribe(ctx)
	defer sub.Close()
	stop := context.AfterFunc(ctx, func() { _ = sub.Close() })
	defer stop()
	initCtx, cancel := context.WithTimeout(ctx, time.Second)
	err := sub.Subscribe(initCtx, channel)
	cancel()
	if err != nil {
		return err
	}
	connected, waiting := false, false
	for {
		timeout := 3 * time.Second
		if !connected || waiting {
			timeout = time.Second
		}
		message, err := sub.ReceiveTimeout(ctx, timeout)
		if err != nil {
			var netError net.Error
			if !connected || waiting || ctx.Err() != nil || !errors.As(err, &netError) || !netError.Timeout() {
				return err
			}
			pingCtx, cancel := context.WithTimeout(ctx, time.Second)
			err = sub.Ping(pingCtx)
			cancel()
			if err != nil {
				return err
			}
			waiting = true
			continue
		}
		switch event := message.(type) {
		case *redis.Subscription:
			if connected || event.Kind != "subscribe" || event.Channel != channel {
				return errors.New("notification subscription changed")
			}
			connected = true
			ready()
		case *redis.Message:
			if connected && event.Channel == channel {
				receive([]byte(event.Payload))
			}
		case *redis.Pong:
			waiting = false
		}
	}
}
