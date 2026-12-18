package notification

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
)

type Event struct {
	SchemaVersion            int    `json:"schemaVersion"`
	EventID                  string `json:"eventId"`
	Generation               string `json:"generation"`
	EventType                string `json:"eventType"`
	ApplicationID            string `json:"applicationId"`
	TaskID                   string `json:"taskId"`
	RecipientID              string `json:"recipientId"`
	OccurredAt               string `json:"occurredAt"`
	SourceApplicationEventID string `json:"sourceApplicationEventId"`
}

var (
	timePattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$`)
)

func ParseEvent(raw []byte) (Event, error) {
	var event Event
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&event); err != nil {
		return Event{}, errors.New("invalid notification event")
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return Event{}, errors.New("invalid notification event")
	}
	if err := event.Validate(); err != nil {
		return Event{}, err
	}
	return event, nil
}

func EncodeEvent(event Event) ([]byte, error) {
	if err := event.Validate(); err != nil {
		return nil, err
	}
	return json.Marshal(event)
}

// SameEvent compares immutable event data, accepting equivalent timestamp representations.
func SameEvent(a, b Event) bool {
	occurredA, errA := time.Parse(time.RFC3339Nano, a.OccurredAt)
	occurredB, errB := time.Parse(time.RFC3339Nano, b.OccurredAt)
	if errA != nil || errB != nil || !occurredA.Equal(occurredB) {
		return false
	}
	a.OccurredAt, b.OccurredAt = "", ""
	return a == b
}

func (event Event) Validate() error {
	if event.SchemaVersion != 2 || !identifier.ValidUUID(event.EventID) || !identifier.ValidUUID(event.Generation) || !identifier.ValidUUID(event.ApplicationID) || !identifier.ValidUUID(event.TaskID) || !identifier.ValidUUID(event.SourceApplicationEventID) {
		return errors.New("invalid notification event")
	}
	if event.EventType != "task.activated" && event.EventType != "application.approved" && event.EventType != "application.rejected" {
		return errors.New("invalid notification event")
	}
	if len(event.RecipientID) < 1 || len(event.RecipientID) > 64 {
		return errors.New("invalid notification event")
	}
	for i := 0; i < len(event.RecipientID); i++ {
		if event.RecipientID[i] > 0x7f {
			return errors.New("invalid notification event")
		}
	}
	if !timePattern.MatchString(event.OccurredAt) {
		return errors.New("invalid notification event")
	}
	if _, err := time.Parse(time.RFC3339Nano, event.OccurredAt); err != nil {
		return errors.New("invalid notification event")
	}
	return nil
}

type Filter struct {
	Page, PageSize int
	Unread         *bool
}

type Item struct {
	ID            string     `json:"id"`
	EventType     string     `json:"eventType"`
	ApplicationID string     `json:"applicationId"`
	TaskID        string     `json:"taskId"`
	OccurredAt    time.Time  `json:"occurredAt"`
	ReadAt        *time.Time `json:"readAt"`
}

type Page struct {
	Items       []Item `json:"items"`
	Page        int    `json:"page"`
	PageSize    int    `json:"pageSize"`
	Total       int64  `json:"total"`
	UnreadCount int64  `json:"unreadCount"`
}

type PublishError struct{ Code string }

func (e *PublishError) Error() string { return "notification publish failed (" + e.Code + ")" }

// Hint identifies a stored notification without carrying its contents.
type Hint struct {
	Generation     string `json:"generation"`
	RecipientID    string `json:"recipientId"`
	NotificationID string `json:"notificationId"`
}

// ErrStorageUnavailable 表示投递失败且没有可持久化的重试状态。
var ErrStorageUnavailable = errors.New("notification consumer storage unavailable")

// Action 是消费端处理一条投递后的动作：确认、延迟重试或隔离。
type Action string

// Retry 表示重试时间已持久化，RabbitMQ 投递可确认，由数据库重试程序处理。
const (
	Ack        Action = "ack"
	Retry      Action = "retry"
	Quarantine Action = "quarantine"
)

// Outcome 表达一次消费结果及可选的重试时间与错误码。
type Outcome struct {
	Action  Action
	RetryAt time.Time
	Code    string
}
