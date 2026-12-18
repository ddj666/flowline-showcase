package model

import (
	"time"
)

type FlowRecord struct {
	ID              string `gorm:"primaryKey;autoIncrement:false"`
	BusinessType    string
	Name            string
	Enabled         bool
	DraftRevision   uint64
	ConfigRevision  uint64
	LatestVersionID *string
	UpdatedAt       time.Time `gorm:"autoUpdateTime:false;autoCreateTime:false"`
}

func (FlowRecord) TableName() string { return "flows" }

type FlowDraftRecord struct {
	FlowID      string
	Revision    uint64
	Name        string
	Description string
	Definition  []byte
	ContentHash []byte
	UpdatedBy   *string
	UpdatedAt   time.Time
}

func (FlowDraftRecord) TableName() string { return "flow_drafts" }

type FlowVersionRecord struct {
	ID                      string
	FlowID                  string
	VersionNo               uint32
	NameSnapshot            string
	DescriptionSnapshot     *string
	GraphSnapshot           []byte
	DefinitionSchemaVersion int
	ContentHash             []byte
	AssigneeRule            string
	PublishedBy             string
	PublishedAt             time.Time
}

func (FlowVersionRecord) TableName() string { return "flow_versions" }

type FlowPublishReceiptRecord struct {
	FlowID        string `gorm:"primaryKey;autoIncrement:false"`
	DraftRevision uint64 `gorm:"primaryKey;autoIncrement:false"`
	VersionID     string
	Outcome       string
	ConfirmedBy   string
	ConfirmedAt   time.Time
}

func (FlowPublishReceiptRecord) TableName() string { return "flow_publish_receipts" }
