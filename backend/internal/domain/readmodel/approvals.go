package readmodel

import (
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
)

type TaskFilter struct {
	Tab, Keyword, FromDate, ToDate, Result string
	Page, PageSize                         int
}

type Task struct {
	Application *ApplicationSummary `json:"application,omitempty"`

	StepID        string     `json:"stepId,omitempty"`
	StepOrder     int        `json:"stepOrder,omitempty"`
	StepName      *string    `json:"stepName"`
	ID            string     `json:"id"`
	ApplicationID string     `json:"applicationId"`
	ApproverID    string     `json:"approverId"`
	Status        string     `json:"status"`
	Result        *string    `json:"result"`
	Opinion       *string    `json:"opinion"`
	CreatedAt     time.Time  `json:"createdAt"`
	CompletedAt   *time.Time `json:"completedAt"`
}

type TaskPage struct {
	TodoTotal int64 `json:"todoTotal"`

	PageMeta
	Items []Task `json:"items"`
}

type ApprovalStepProgress struct {
	snapshot.ApprovalStepSnapshot
	TaskID          *string    `json:"taskId"`
	State           string     `json:"state"`
	Opinion         *string    `json:"opinion"`
	ActivatedAt     *time.Time `json:"activatedAt"`
	CompletedAt     *time.Time `json:"completedAt"`
	DurationSeconds *float64   `json:"durationSeconds"`
	Unavailable     string     `json:"unavailable,omitempty"`
}
