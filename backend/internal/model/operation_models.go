package model

import (
	"time"
)

type OperationRecord struct {
	WriteContract *string `gorm:"column:write_contract"`
	Generation    string  `gorm:"primaryKey;autoIncrement:false"`
	UserID        string  `gorm:"primaryKey;autoIncrement:false"`
	OperationID   string  `gorm:"primaryKey;autoIncrement:false"`
	Action        string
	TargetID      *string
	InputHash     []byte
	Status        string
	HTTPStatus    *int `gorm:"column:http_status"`
	Result        []byte
	Error         []byte
	CreatedAt     time.Time `gorm:"autoCreateTime:false"`
	UpdatedAt     time.Time `gorm:"autoUpdateTime:false;autoCreateTime:false"`
}

func (OperationRecord) TableName() string { return "operations" }
