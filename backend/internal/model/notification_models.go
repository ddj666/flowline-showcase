package model

import (
	"time"
)

type NotificationRecord struct {
	ID            string `gorm:"primaryKey;autoIncrement:false"`
	Generation    string
	EventID       string
	RecipientID   string
	EventType     string
	ApplicationID string
	TaskID        string
	OccurredAt    time.Time
	CreatedAt     time.Time `gorm:"autoCreateTime:false"`
	ReadAt        *time.Time
}

func (NotificationRecord) TableName() string { return "notifications" }

type NotificationConsumptionRecord struct {
	Generation    string `gorm:"primaryKey;autoIncrement:false"`
	EventID       string `gorm:"primaryKey;autoIncrement:false"`
	RecipientID   string `gorm:"primaryKey;autoIncrement:false"`
	Status        string
	AttemptCount  uint8
	AvailableAt   time.Time
	ConsumedAt    *time.Time
	LastErrorCode *string
	CreatedAt     time.Time `gorm:"autoCreateTime:false"`
	UpdatedAt     time.Time `gorm:"autoUpdateTime:false;autoCreateTime:false"`
}

func (NotificationConsumptionRecord) TableName() string { return "notification_consumptions" }

type OutboxEventRecord struct {
	EventID                  string `gorm:"primaryKey;autoIncrement:false"`
	Generation               string
	SchemaVersion            int
	EventType                string
	ApplicationID            string
	TaskID                   string
	RecipientID              string
	SourceApplicationEventID string
	OccurredAt               time.Time
	Payload                  []byte
	Status                   string
	AttemptCount             int
	AvailableAt              time.Time
	LeaseToken               *string
	LeaseUntil               *time.Time
	PublishedAt              *time.Time
	LastErrorCode            *string
	ReplayCount              int
	ReplayedAt               *time.Time
	CreatedAt                time.Time `gorm:"autoCreateTime:false"`
	UpdatedAt                time.Time `gorm:"autoUpdateTime:false;autoCreateTime:false"`
}

func (OutboxEventRecord) TableName() string { return "outbox_events" }
