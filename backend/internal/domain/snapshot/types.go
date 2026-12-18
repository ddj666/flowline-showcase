package snapshot

import (
	"time"
)

type PersonSnapshot struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Department string `json:"department"`
}

type SnapshotFlow struct {
	ID           string `json:"id"`
	FlowID       string `json:"flowId"`
	VersionNo    int    `json:"versionNo"`
	Name         string `json:"name"`
	AssigneeRule string `json:"assigneeRule"`
}

type SubmittedLine struct {
	LineID    string  `json:"lineId"`
	Name      string  `json:"name"`
	Spec      *string `json:"spec"`
	Unit      string  `json:"unit"`
	Quantity  int     `json:"quantity"`
	UnitPrice string  `json:"unitPrice"`
	Subtotal  string  `json:"subtotal"`
}

type SubmittedValues struct {
	Title    string          `json:"title"`
	Purpose  string          `json:"purpose"`
	NeedDate string          `json:"needDate"`
	Remarks  *string         `json:"remarks"`
	Amount   string          `json:"amount"`
	Lines    []SubmittedLine `json:"lines"`
}

type ApprovalStepSnapshot struct {
	StepID           string         `json:"stepId"`
	Order            int            `json:"order"`
	Name             string         `json:"name"`
	Description      string         `json:"description"`
	AssigneeRule     string         `json:"assigneeRule"`
	ConfiguredUserID *string        `json:"configuredUserId"`
	Approver         PersonSnapshot `json:"approver"`
}

type SequentialSubmissionSnapshot struct {
	ApplicationNo string                 `json:"applicationNo,omitempty"`
	SchemaVersion int                    `json:"schemaVersion"`
	SubmittedAt   time.Time              `json:"submittedAt"`
	Applicant     PersonSnapshot         `json:"applicant"`
	Flow          SequentialFlow         `json:"flow"`
	Steps         []ApprovalStepSnapshot `json:"steps"`
	Values        SubmittedValues        `json:"values"`
}

type SequentialFlow struct {
	SnapshotFlow
	Description string `json:"description"`
}
