package readmodel

import (
	"time"
)

type Dashboard struct {
	MyApplicationCount int64                `json:"myApplicationCount"`
	MyDoneCount        int64                `json:"myDoneCount"`
	RecentApplications []ApplicationSummary `json:"recentApplications"`
	TodoTasks          []Task               `json:"todoTasks"`

	MyDraftCount   int64 `json:"myDraftCount"`
	MyPendingCount int64 `json:"myPendingCount"`
	MyTodoCount    int64 `json:"myTodoCount"`
}

type Counts struct {
	Pending  int64 `json:"pending"`
	Approved int64 `json:"approved"`
	Rejected int64 `json:"rejected"`
}

type Daily struct {
	Date          string `json:"date"`
	ApprovedCount int64  `json:"approvedCount"`
	RejectedCount int64  `json:"rejectedCount"`
}

type Group struct {
	FlowID                 string   `json:"flowId"`
	FlowName               string   `json:"flowName"`
	FlowVersionID          string   `json:"flowVersionId"`
	VersionNo              int      `json:"versionNo"`
	SampleCount            int64    `json:"sampleCount"`
	AverageDurationSeconds *float64 `json:"averageDurationSeconds"`
}

type Statistics struct {
	CanViewApplications bool      `json:"canViewApplications"`
	RangeCounts         Counts    `json:"rangeCounts"`
	Days                int       `json:"days"`
	SubmittedTotal      int64     `json:"submittedTotal"`
	CurrentCounts       Counts    `json:"currentCounts"`
	DailyTrend          []Daily   `json:"dailyTrend"`
	DataUpdatedAt       time.Time `json:"dataUpdatedAt"`
}

// ApprovalDurationPage只包含当前页耗时分组，不重复计算其他图表。
type ApprovalDurationPage struct {
	PageMeta
	Days   int     `json:"days"`
	Groups []Group `json:"groups"`
}
