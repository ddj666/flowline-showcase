package live

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	account "github.com/ddj666/flowline-showcase/backend/internal/account"
	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	controller "github.com/ddj666/flowline-showcase/backend/internal/controller"

	"github.com/gin-gonic/gin"
)

func NotificationStream(sessions account.SessionService, tokens *auth.AccessTokens, hub *Hub) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if _, err := controller.Parameters(c); err != nil {
			_ = c.Error(err)
			return
		}
		token, generation, err := controller.SessionHeaders(c)
		if err != nil {
			controller.MarkAccessScope(c)
			_ = c.Error(err)
			return
		}
		expiresAt, err := tokens.ExpiresAt(token, generation)
		if err != nil {
			controller.MarkAccessScope(c)
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithDeadline(c.Request.Context(), expiresAt)
		defer cancel()
		checkSession := func() (auth.Session, error) {
			checkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			return sessions.Current(checkCtx, token, generation)
		}
		identity, err := checkSession()
		if err != nil {
			_ = c.Error(err)
			return
		}
		events, disconnected, unsubscribe, available := hub.Subscribe(identity.EnvironmentGeneration, identity.User.ID)
		if !available {
			streamUnavailable(c)
			return
		}
		defer unsubscribe()
		unwrap, ok := c.Writer.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			streamUnavailable(c)
			return
		}
		connection := http.NewResponseController(unwrap.Unwrap())
		if connection.SetWriteDeadline(time.Time{}) != nil {
			streamUnavailable(c)
			return
		}
		c.Header("Content-Type", "text/event-stream")
		c.Header("X-Accel-Buffering", "no")
		write := func(frame string) bool {
			// A connection can become invalid between selecting an event and writing it.
			select {
			case <-ctx.Done():
				return false
			case <-disconnected:
				return false
			default:
			}
			if connection.SetWriteDeadline(time.Now().Add(2*time.Second)) != nil {
				return false
			}
			if _, err := io.WriteString(c.Writer, frame); err != nil {
				return false
			}
			if connection.Flush() != nil {
				return false
			}
			return connection.SetWriteDeadline(time.Time{}) == nil
		}
		if !write("event: ready\ndata: {}\n\n") {
			return
		}
		heartbeat := time.NewTicker(10 * time.Second)
		defer heartbeat.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-disconnected:
				return
			case <-heartbeat.C:
				if _, err := checkSession(); err != nil || !write(": heartbeat\n\n") {
					return
				}
			case hint := <-events:
				if _, err := checkSession(); err != nil {
					return
				}
				payload, err := json.Marshal(struct {
					NotificationID string `json:"notificationId"`
				}{hint.NotificationID})
				if err != nil || !write("event: notification\ndata: "+string(payload)+"\n\n") {
					return
				}
			}
		}
	}
}

func streamUnavailable(c *gin.Context) {
	c.JSON(http.StatusServiceUnavailable, controller.ErrorBody(c, "NOTIFICATION_STREAM_UNAVAILABLE", "Notification stream is unavailable", true))
}
