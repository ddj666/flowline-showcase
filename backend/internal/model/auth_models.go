package model

import (
	"database/sql"
	"time"
)

type UserRecord struct {
	ID                      string `gorm:"primaryKey;autoIncrement:false"`
	Account                 string
	PasswordHash            string
	Name                    string
	Department              string
	Active                  bool
	IsApplicant             bool
	IsApprover              bool
	IsFlowAdmin             bool
	ManagerID               sql.NullString
	ManagerRelationRevision uint64
	ProfileRevision         uint64
	AuthRevision            uint64
}

func (UserRecord) TableName() string { return "users" }

type SessionRecord struct {
	Channel    string
	ID         string `gorm:"primaryKey;autoIncrement:false"`
	UserID     string
	Generation string
	CreatedAt  time.Time `gorm:"autoCreateTime:false"`
	ExpiresAt  time.Time
	RevokedAt  sql.NullTime
}

func (SessionRecord) TableName() string { return "sessions" }

type EnvironmentRecord struct {
	SingletonID   uint8 `gorm:"primaryKey;autoIncrement:false"`
	Generation    string
	SeedVersion   string
	InitializedAt time.Time
}

func (EnvironmentRecord) TableName() string { return "environment_meta" }
