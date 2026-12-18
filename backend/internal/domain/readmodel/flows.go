package readmodel

import (
	"time"

	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
)

type ReadFlowVersion struct {
	ID           string    `json:"id"`
	FlowID       string    `json:"flowId"`
	VersionNo    int       `json:"versionNo"`
	Name         string    `json:"name"`
	PublishedAt  time.Time `json:"publishedAt"`
	AssigneeRule string    `json:"assigneeRule"`
}

type ReadFlowSummary struct {
	ID             string           `json:"id"`
	Name           string           `json:"name"`
	Enabled        bool             `json:"enabled"`
	ConfigRevision uint64           `json:"configRevision"`
	LatestVersion  *ReadFlowVersion `json:"latestVersion"`
}

type SelectedFlowVersion struct {
	ID          string    `json:"id"`
	VersionNo   uint32    `json:"versionNo"`
	PublishedAt time.Time `json:"publishedAt"`
}

type SelectedFlow struct {
	ID           string               `json:"id"`
	Name         string               `json:"name"`
	Description  string               `json:"description"`
	Version      *SelectedFlowVersion `json:"version"`
	Availability string               `json:"availability"`
}

type FlowSelection struct {
	SelectedFlowID *string       `json:"selectedFlowId"`
	SelectedFlow   *SelectedFlow `json:"selectedFlow"`
}

type AssigneeAvailability struct {
	StepID     string `json:"stepId"`
	UserID     string `json:"userId"`
	Name       string `json:"name"`
	Department string `json:"department"`
	Available  bool   `json:"available"`
	Reason     string `json:"reason,omitempty"`
}

type ManagedFlowDraft struct {
	FlowID               string                 `json:"flowId"`
	DraftRevision        uint64                 `json:"draftRevision"`
	Values               workflow.Values        `json:"values"`
	UpdatedAt            time.Time              `json:"updatedAt"`
	UpdatedBy            *string                `json:"updatedBy"`
	AssigneeAvailability []AssigneeAvailability `json:"assigneeAvailability"`
}

type SaveFlowDraftResult struct {
	FlowID          string                 `json:"flowId"`
	DraftRevision   uint64                 `json:"draftRevision"`
	Changed         bool                   `json:"changed"`
	Warnings        []AssigneeAvailability `json:"warnings"`
	OperationStatus string                 `json:"operationStatus"`
}

type PublishFlowResult struct {
	FlowID              string    `json:"flowId"`
	VersionID           string    `json:"versionId"`
	VersionNo           uint32    `json:"versionNo"`
	SourceDraftRevision uint64    `json:"sourceDraftRevision"`
	Outcome             string    `json:"outcome"`
	Enabled             bool      `json:"enabled"`
	ConfigRevision      uint64    `json:"configRevision"`
	PublishedAt         time.Time `json:"publishedAt"`
	OperationStatus     string    `json:"operationStatus"`
}

type ManagedFlowVersion struct {
	ID            string          `json:"id"`
	FlowID        string          `json:"flowId"`
	VersionNo     uint32          `json:"versionNo"`
	Name          string          `json:"name"`
	Description   string          `json:"description"`
	AssigneeRule  string          `json:"assigneeRule"`
	SchemaVersion int             `json:"schemaVersion"`
	PublishedBy   string          `json:"publishedBy"`
	PublishedAt   time.Time       `json:"publishedAt"`
	Steps         []workflow.Step `json:"steps,omitempty"`
}

type ManagedFlowVersionPage struct {
	Items []ManagedFlowVersion `json:"items"`
	PageMeta
}

type ApproverCandidate struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Department string `json:"department"`
	Available  bool   `json:"available"`
}

type ApproverCandidatePage struct {
	Items []ApproverCandidate `json:"items"`
	PageMeta
}
