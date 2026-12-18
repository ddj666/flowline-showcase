package model

import (
	"database/sql"
	"time"
)

type ApplicationRecord struct {
	SelectedFlowID      *string
	ID                  string `gorm:"primaryKey;autoIncrement:false"`
	NumberSeq           uint64 `gorm:"->"`
	ApplicationNo       sql.NullString
	ApplicantID         string
	Status              string
	Revision            uint64
	Title               sql.NullString
	Purpose             sql.NullString
	NeedDate            sql.NullTime
	Remarks             sql.NullString
	AmountCents         sql.NullInt64
	SourceApplicationID sql.NullString
	CreatedAt           time.Time `gorm:"autoCreateTime:false"`
	UpdatedAt           time.Time `gorm:"autoUpdateTime:false;autoCreateTime:false"`
	SubmittedAt         sql.NullTime
	CompletedAt         sql.NullTime
}

func (ApplicationRecord) TableName() string { return "applications" }

type ApplicationLineRecord struct {
	ApplicationID  string `gorm:"primaryKey;autoIncrement:false"`
	LineID         string `gorm:"primaryKey;autoIncrement:false"`
	SortOrder      int
	Name           sql.NullString
	Spec           sql.NullString
	Unit           sql.NullString
	Quantity       sql.NullInt64
	UnitPriceCents sql.NullInt64
}

func (ApplicationLineRecord) TableName() string { return "application_lines" }

type ApplicationEventRecord struct {
	ID                  string `gorm:"primaryKey;autoIncrement:false"`
	ApplicationID       string
	Sequence            uint64
	Kind                string
	ActorID             string
	ActorNameSnapshot   string
	TaskID              *string
	SourceApplicationID *string
	OperationGeneration string
	OperationUserID     string
	OperationID         string
	Opinion             sql.NullString
	OccurredAt          time.Time
}

func (ApplicationEventRecord) TableName() string { return "application_events" }

type SubmissionSnapshotRecord struct {
	ApplicationID string `gorm:"primaryKey;autoIncrement:false"`
	SchemaVersion int
	SubmittedAt   time.Time
	FlowID        string
	VersionID     string
	ApproverID    *string
	AmountCents   int64
	Payload       []byte
}

func (SubmissionSnapshotRecord) TableName() string { return "submission_snapshots" }

type ApplicationStepRecord struct {
	ApplicationID              string `gorm:"primaryKey;autoIncrement:false"`
	StepID                     string `gorm:"primaryKey;autoIncrement:false"`
	StepOrder                  int
	StepNameSnapshot           *string
	StepDescriptionSnapshot    *string
	AssigneeRule               string
	ConfiguredUserID           *string
	ApproverID                 string
	ApproverNameSnapshot       string
	ApproverDepartmentSnapshot string
	Origin                     string
}

func (ApplicationStepRecord) TableName() string { return "application_step_snapshots" }

type ApprovalTaskRecord struct {
	ID                string `gorm:"primaryKey;autoIncrement:false"`
	ApplicationID     string
	NodeID            string
	ApproverID        string
	Status            string
	Result            *string
	Opinion           *string
	CreatedAt         time.Time `gorm:"autoCreateTime:false"`
	CompletedAt       *time.Time
	ActorNameSnapshot *string
}

func (ApprovalTaskRecord) TableName() string { return "approval_tasks" }
