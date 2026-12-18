// snapshot.go 是顺序审批提交快照的只读一致性校验：逐条比对快照 JSON、执行步骤行、
// 任务推进与申请终态，并校验流程草稿/发布版本的内容哈希与 outbox 来源。
// 关键不变量：只比较提交时固化的事实（金额、步骤、审批人），不比较会变化的姓名/部门。
package consistency

import (
	"encoding/json"
	"math/big"
	"reflect"
	"strings"
	"time"

	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/notification"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	notificationconsumer "github.com/ddj666/flowline-showcase/backend/internal/notification/consumer"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"
	mysqlrepo "github.com/ddj666/flowline-showcase/backend/internal/repository/mysql"

	"gorm.io/gorm"
)

// snapshotPayload 是校验所需的最小快照字段子集。
type snapshotPayload struct {
	SubmittedAt string `json:"submittedAt"`
	Applicant   struct {
		ID string `json:"id"`
	} `json:"applicant"`
	Flow struct {
		ID     string `json:"id"`
		FlowID string `json:"flowId"`
	} `json:"flow"`
	Approver struct {
		ID string `json:"id"`
	} `json:"approver"`
	Values struct {
		Amount string `json:"amount"`
		Lines  []struct {
			Quantity  int64  `json:"quantity"`
			UnitPrice string `json:"unitPrice"`
			Subtotal  string `json:"subtotal"`
		} `json:"lines"`
	} `json:"values"`
}

// validateSnapshot checks only stable submitted facts. Historical person names,
// departments, manager relations, and current user state are deliberately not
// compared with the snapshot.
func validateSnapshot(payload []byte, flowID, versionID, applicantID string, submittedAt time.Time, amountCents, applicationAmountCents int64) (fixedMismatch, amountMismatch bool) {
	var p snapshotPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return true, true
	}
	payloadTime, timeErr := time.Parse(time.RFC3339Nano, p.SubmittedAt)
	amount, amountOK := moneyCents(p.Values.Amount)
	fixedMismatch = p.Applicant.ID != applicantID || applicantID == "" || p.Flow.FlowID != flowID || p.Flow.ID != versionID || p.Approver.ID != "" || timeErr != nil || submittedAt.IsZero() || !payloadTime.Equal(submittedAt.UTC()) || !amountOK || amount.String() != big.NewInt(amountCents).String() || applicationAmountCents != amountCents
	// 金额与行数上限保持与提交校验一致；用 big.Int 做精确分比较，避免浮点误差。
	if amountCents < 0 || amountCents > 9999999999 || len(p.Values.Lines) < 1 || len(p.Values.Lines) > 50 {
		return fixedMismatch, true
	}
	total := new(big.Int)
	for _, line := range p.Values.Lines {
		price, ok := unitPriceCents(line.UnitPrice)
		if !ok || price.Cmp(big.NewInt(99999999)) > 0 || line.Quantity < 1 || line.Quantity > 9999 {
			return fixedMismatch, true
		}
		lineTotal := new(big.Int).Mul(price, big.NewInt(line.Quantity))
		subtotal, subtotalOK := moneyCents(line.Subtotal)
		if !subtotalOK || subtotal.Cmp(lineTotal) != 0 {
			amountMismatch = true
		}
		total.Add(total, lineTotal)
	}
	if total.Cmp(big.NewInt(amountCents)) != 0 {
		amountMismatch = true
	}
	return fixedMismatch, amountMismatch
}

// unitPriceCents accepts the SubmittedLine unitPrice forms from OpenAPI and
// normalizes them to the exact two-decimal representation used by moneyCents.
func unitPriceCents(value string) (*big.Int, bool) {
	whole, fraction, hasFraction := strings.Cut(value, ".")
	if whole == "" || len(whole) > 6 || (len(whole) > 1 && whole[0] == '0') {
		return nil, false
	}
	for _, r := range whole {
		if r < '0' || r > '9' {
			return nil, false
		}
	}
	if hasFraction {
		if len(fraction) < 1 || len(fraction) > 2 {
			return nil, false
		}
		for _, r := range fraction {
			if r < '0' || r > '9' {
				return nil, false
			}
		}
		if len(fraction) == 1 {
			fraction += "0"
		}
	} else {
		fraction = "00"
	}
	return moneyCents(whole + "." + fraction)
}

// moneyCents accepts the canonical nonnegative decimal currency form with
// exactly two fractional digits and performs conversion without float math.
func moneyCents(value string) (*big.Int, bool) {
	if len(value) < 4 || value[len(value)-3] != '.' {
		return nil, false
	}
	for i, r := range value {
		if i == len(value)-3 {
			continue
		}
		if r < '0' || r > '9' {
			return nil, false
		}
	}
	whole := value[:len(value)-3]
	if whole == "" {
		return nil, false
	}
	wholeInt, ok := new(big.Int).SetString(whole, 10)
	if !ok {
		return nil, false
	}
	fraction := new(big.Int)
	if _, ok := fraction.SetString(value[len(value)-2:], 10); !ok {
		return nil, false
	}
	return new(big.Int).Add(new(big.Int).Mul(wholeInt, big.NewInt(100)), fraction), true
}

// sequentialFinding 追加一条 error 级发现并递增错误计数（与 SQL 审计共用 Report）。
func sequentialFinding(report *Report, id, code, reason string) {
	report.Findings = append(report.Findings, Finding{CheckID: "sequential-facts", ResourceID: id, Code: code, Reason: reason, Count: 1})
	report.ErrorCount++
}

// collectSequentialSnapshots 遍历所有 schemaVersion=2 的提交快照，
// 校验快照与执行步骤、任务推进、申请终态之间的一致性。
func collectSequentialSnapshots(tx *gorm.DB, report *Report) error {
	type record struct {
		ID, FlowID, VersionID, ApplicantID, Status string
		ApplicationNo                              string
		ApproverID                                 *string
		Amount, ApplicationAmount                  int64
		SubmittedAt                                time.Time
		CompletedAt                                *time.Time
		Payload                                    []byte
	}
	const batchSize = 200
	for lastID := ""; ; {
		var records []record
		in := tx.Model(&model.SubmissionSnapshotRecord{}).Table("submission_snapshots AS s").Select("s.application_id AS id,s.flow_id,s.version_id,a.applicant_id,a.status,a.application_no,s.approver_id,s.amount_cents AS amount,a.amount_cents AS application_amount,s.submitted_at,a.completed_at,s.payload").Joins("JOIN applications a ON a.id=s.application_id").Where("s.schema_version=?", 2)
		if lastID != "" {
			in = in.Where("s.application_id > ?", lastID)
		}
		if err := in.Order("s.application_id").Limit(batchSize).Find(&records).Error; err != nil {
			return err
		}
		if len(records) == 0 {
			return nil
		}
		ids := make([]string, 0, len(records))
		for _, row := range records {
			ids = append(ids, row.ID)
		}
		stepsByApplication, err := procstore.ReadExecutionStepsByApplication(tx, ids)
		if err != nil {
			return err
		}
		for _, r := range records {
			var snap snapshot.SequentialSubmissionSnapshot
			valid := json.Unmarshal(r.Payload, &snap) == nil && snap.SchemaVersion == 2 && r.ApproverID == nil && len(snap.Steps) >= 1 && len(snap.Steps) <= 5
			fixed, amount := validateSnapshot(r.Payload, r.FlowID, r.VersionID, r.ApplicantID, r.SubmittedAt, r.Amount, r.ApplicationAmount)
			if fixed || amount || (snap.ApplicationNo != "" && snap.ApplicationNo != r.ApplicationNo) {
				valid = false
			}
			steps := stepsByApplication[r.ID]
			if len(steps) != len(snap.Steps) {
				valid = false
			}
			stopped := false
			// 由步骤结果推导申请应有终态（approved/pending/rejected），最后与 applications.status 比对。
			expectedStatus := "approved"
			var previousCompletion *time.Time
			for i, step := range steps {
				if i >= len(snap.Steps) {
					valid = false
					break
				}
				s := snap.Steps[i]
				if step.StepID != s.StepID || step.Order != i+1 || s.Order != i+1 || step.Name == nil || *step.Name != s.Name || step.Description == nil || *step.Description != s.Description || step.AssigneeRule != s.AssigneeRule || !reflect.DeepEqual(step.ConfiguredUserID, s.ConfiguredUserID) || step.ApproverID != s.Approver.ID || step.ApproverName != s.Approver.Name || step.ApproverDepartment != s.Approver.Department {
					valid = false
				}
				if step.TaskID == nil {
					if !stopped {
						valid = false
					}
					continue
				}
				if stopped {
					valid = false
				}
				if step.CreatedAt == nil {
					valid = false
				} else if i == 0 {
					if !step.CreatedAt.Equal(r.SubmittedAt) {
						valid = false
					}
				} else if previousCompletion == nil || !step.CreatedAt.Equal(*previousCompletion) {
					valid = false
				}
				if step.TaskStatus != nil && *step.TaskStatus == "todo" {
					stopped = true
					expectedStatus = "pending"
					if step.CompletedAt != nil || step.Result != nil {
						valid = false
					}
					continue
				}
				if step.TaskStatus == nil || *step.TaskStatus != "done" || step.Result == nil || step.CompletedAt == nil {
					valid = false
					continue
				}
				if step.CreatedAt != nil && step.CompletedAt.Before(*step.CreatedAt) {
					valid = false
				}
				previousCompletion = step.CompletedAt
				if *step.Result == "rejected" {
					stopped = true
					expectedStatus = "rejected"
				} else if *step.Result != "approved" {
					valid = false
				}
			}
			if expectedStatus != r.Status {
				valid = false
			}
			if expectedStatus == "pending" {
				if r.CompletedAt != nil {
					valid = false
				}
			} else if r.CompletedAt == nil || previousCompletion == nil || !r.CompletedAt.Equal(*previousCompletion) {
				valid = false
			}
			if !valid {
				sequentialFinding(report, r.ID, "SEQUENTIAL_SNAPSHOT_MISMATCH", "Immutable steps, task progression, snapshot values or terminal timestamps disagree.")
			}
		}
		lastID = records[len(records)-1].ID
	}
}

// collectFlowDefinitions 校验每个流程草稿与发布版本的内容哈希。
func collectFlowDefinitions(tx *gorm.DB, report *Report) error {
	drafts := make([]flowstore.DesignDraft, 0)
	if err := tx.Model(&model.FlowDraftRecord{}).Find(&drafts).Error; err != nil {
		return err
	}
	for _, d := range drafts {
		var def workflow.Definition
		valid := json.Unmarshal(d.Definition, &def) == nil && def.SchemaVersion == 2
		values, fields := workflow.NormalizeDraft(workflow.Values{Name: d.Name, Description: d.Description, Steps: def.Steps})
		// 草稿内容哈希必须等于规范化后的 Content().Hash()，否则草稿已被篡改或未规范化。
		hash, err := values.Content().Hash()
		if !valid || len(fields) > 0 || err != nil || !reflect.DeepEqual(hash[:], d.ContentHash) {
			sequentialFinding(report, d.FlowID, "FLOW_DRAFT_MISMATCH", "Shared draft definition or content digest is invalid.")
		}
	}
	versions := make([]flowstore.DesignVersion, 0)
	if err := tx.Model(&model.FlowVersionRecord{}).Find(&versions).Error; err != nil {
		return err
	}
	for _, v := range versions {
		_, err := workflow.DecodePublishedValues(workflow.PublishedDefinition{
			NameSnapshot: v.NameSnapshot, DescriptionSnapshot: v.DescriptionSnapshot,
			GraphSnapshot: v.GraphSnapshot, DefinitionSchemaVersion: v.DefinitionSchemaVersion,
			ContentHash: v.ContentHash, AssigneeRule: v.AssigneeRule,
		})
		if err != nil {
			sequentialFinding(report, v.ID, "FLOW_VERSION_MISMATCH", "Published definition or content digest is invalid.")
		}
	}
	return nil
}

// collectSequentialOutbox 校验通知 payload 的 schema 版本，并能回溯到同名源事件。
func collectSequentialOutbox(tx *gorm.DB, report *Report) error {
	type row struct {
		EventID string
		Payload []byte
	}
	const batchSize = 200
	reportMismatch := func(id string) {
		sequentialFinding(report, id, "OUTBOX_SOURCE_MISMATCH", "Sequential notification payload or durable source does not match.")
	}
	for lastID := ""; ; {
		var rows []row
		query := tx.Model(&model.OutboxEventRecord{}).Select("event_id,payload").Where("schema_version=?", 2)
		if lastID != "" {
			query = query.Where("event_id > ?", lastID)
		}
		if err := query.Order("event_id").Limit(batchSize).Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		events := make(map[string]notification.Event, len(rows))
		idsByGeneration := make(map[string][]string)
		for _, row := range rows {
			event, err := notification.ParseEvent(row.Payload)
			if err == nil && event.SchemaVersion == 2 {
				events[row.EventID] = event
				idsByGeneration[event.Generation] = append(idsByGeneration[event.Generation], event.SourceApplicationEventID)
			}
		}
		sources := make(map[string]map[string]mysqlrepo.SequentialNotificationSource, len(idsByGeneration))
		for generation, ids := range idsByGeneration {
			group, err := mysqlrepo.ReadSequentialNotificationSources(tx, generation, ids)
			if err != nil {
				return err
			}
			sources[generation] = group
		}
		for _, row := range rows {
			event, valid := events[row.EventID]
			source, found := sources[event.Generation][event.SourceApplicationEventID]
			if !valid || !found || !notificationconsumer.SequentialSourceMatches(event, source) {
				reportMismatch(row.EventID)
			}
		}
		lastID = rows[len(rows)-1].EventID
	}
}
