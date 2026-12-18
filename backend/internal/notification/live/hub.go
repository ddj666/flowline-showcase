package live

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
)

type Listener interface {
	ListenNotifications(context.Context, string, func(), func([]byte)) error
}

type scope struct{ generation, user string }

// Hub distributes a notification hint only to authenticated streams in the
// same user and generation. Replacing the Redis subscription ends all old streams.
type Hub struct {
	mu        sync.Mutex
	done      chan struct{}
	listeners map[scope]map[chan notification.Hint]struct{}
	closed    bool
}

func (h *Hub) Run(ctx context.Context, store Listener, channel string) {
	defer h.Close()
	for ctx.Err() == nil {
		_ = store.ListenNotifications(ctx, channel, h.connect, h.broadcast)
		h.disconnect()
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
		case <-timer.C:
		}
		timer.Stop()
	}
}

func (h *Hub) connect() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed || h.done != nil {
		return
	}
	h.done = make(chan struct{})
	h.listeners = make(map[scope]map[chan notification.Hint]struct{})
}

func (h *Hub) disconnect() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.clear()
}

func (h *Hub) clear() {
	if h.done != nil {
		close(h.done)
	}
	h.done = nil
	h.listeners = nil
}

func (h *Hub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closed = true
	h.clear()
}

func (h *Hub) Subscribe(generation, user string) (<-chan notification.Hint, <-chan struct{}, func(), bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.done == nil {
		return nil, nil, nil, false
	}
	key := scope{generation, user}
	if h.listeners[key] == nil {
		h.listeners[key] = make(map[chan notification.Hint]struct{})
	}
	events := make(chan notification.Hint, 1)
	h.listeners[key][events] = struct{}{}
	return events, h.done, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.listeners[key], events)
		if len(h.listeners[key]) == 0 {
			delete(h.listeners, key)
		}
	}, true
}

func (h *Hub) broadcast(payload []byte) {
	var hint notification.Hint
	if len(payload) > 512 || json.Unmarshal(payload, &hint) != nil || hint.Generation == "" || hint.RecipientID == "" || hint.NotificationID == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for events := range h.listeners[scope{hint.Generation, hint.RecipientID}] {
		select {
		case events <- hint:
		default:
		}
	}
}
