package flow

import (
	"time"
)

// ExecutionPerson 是计算审批依据时使用的人员事实快照。
// ProfileRevision/AuthRevision 变化会导致审批依据失效。
type ExecutionPerson struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Department      string `json:"department"`
	Active          bool   `json:"active"`
	IsApprover      bool   `json:"isApprover"`
	ProfileRevision uint64 `json:"profileRevision"`
	AuthRevision    uint64 `json:"authRevision"`
}

// StepFacts 是提交时固化的单步审批事实，Order 从 1 开始且与步骤顺序一致。
type StepFacts struct {
	StepID      string          `json:"stepId"`
	Order       int             `json:"order"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Assignee    Assignee        `json:"assignee"`
	Approver    ExecutionPerson `json:"approver"`
}

// SubmissionFacts 是生成与校验审批依据摘要的完整输入，
// 包含流程版本、修订号与解析后的全部步骤审批人。
type SubmissionFacts struct {
	WriteContract           string          `json:"writeContract,omitempty"`
	SelectedFlowID          *string         `json:"selectedFlowId,omitempty"`
	ApplicationNo           string          `json:"applicationNo,omitempty"`
	Generation              string          `json:"generation"`
	ApplicationID           string          `json:"applicationId"`
	Revision                uint64          `json:"revision"`
	BusinessDate            string          `json:"businessDate"`
	Applicant               ExecutionPerson `json:"applicant"`
	IsApplicant             bool            `json:"isApplicant"`
	ManagerID               *string         `json:"managerId,omitempty"`
	ManagerRelationRevision *uint64         `json:"managerRelationRevision,omitempty"`
	BindingRevision         uint64          `json:"bindingRevision"`
	FlowID                  string          `json:"flowId"`
	FlowEnabled             bool            `json:"flowEnabled"`
	ConfigRevision          uint64          `json:"configRevision"`
	VersionID               string          `json:"versionId"`
	VersionNo               uint32          `json:"versionNo"`
	FlowName                string          `json:"flowName"`
	FlowDescription         string          `json:"flowDescription"`
	Steps                   []StepFacts     `json:"steps"`
}

// SubmissionBlocker 描述阻止提交的原因：错误码、可选步骤 ID 与提示文案。
type SubmissionBlocker struct {
	Code    string `json:"code"`
	StepID  string `json:"stepId,omitempty"`
	Message string `json:"message"`
}

// 审批依据使用的事实结构：流程版本、流程摘要、参与人事实。与流程执行事实同属 domain/flow。

type FlowVersion struct {
	ID           string    `json:"id"`
	FlowID       string    `json:"flowId"`
	VersionNo    uint32    `json:"versionNo"`
	Name         string    `json:"name"`
	PublishedAt  time.Time `json:"publishedAt"`
	AssigneeRule string    `json:"assigneeRule"`
}

type FlowSummary struct {
	ID             string       `json:"id"`
	Name           string       `json:"name"`
	Enabled        bool         `json:"enabled"`
	ConfigRevision uint64       `json:"configRevision"`
	LatestVersion  *FlowVersion `json:"latestVersion"`
}

type UserFact struct {
	ID                      string `json:"id"`
	Name                    string `json:"name"`
	Department              string `json:"department"`
	Active                  bool   `json:"active"`
	IsApplicant             bool   `json:"isApplicant"`
	IsApprover              bool   `json:"isApprover"`
	ProfileRevision         uint64 `json:"profileRevision"`
	AuthRevision            uint64 `json:"authRevision"`
	ManagerRelationRevision uint64 `json:"managerRelationRevision"`
	ManagerID               string `json:"managerId"`
}

type Facts struct {
	Generation      string       `json:"generation"`
	Applicant       UserFact     `json:"applicant"`
	Manager         *UserFact    `json:"manager"`
	BindingRevision uint64       `json:"bindingRevision"`
	Flow            *FlowSummary `json:"flow"`
}
