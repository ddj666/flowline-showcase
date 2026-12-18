package preview

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/businessdate"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/snapshot"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	"github.com/ddj666/flowline-showcase/backend/internal/model"
	procstore "github.com/ddj666/flowline-showcase/backend/internal/procurement/store"

	"gorm.io/gorm"
)

var (
	ErrInvalidBasis       = errors.New("invalid approval basis")
	ErrBasisChanged       = errors.New("approval basis changed")
	ErrStorageUnavailable = errors.New("approval facts unavailable")
)

type Service struct {
	key []byte
}

func NewService(key []byte) *Service {
	return &Service{key: append([]byte(nil), key...)}
}

// verifyFacts verifies a signed preview token and compares every displayed and
// authorization fact with current transaction facts supplied by the caller.
func (s *Service) verifyFacts(basis, version string, current any) error {
	if s == nil || len(s.key) < 32 {
		return ErrStorageUnavailable
	}
	if len(basis) > 4096 {
		return ErrInvalidBasis
	}
	parts := splitToken(basis)
	if len(parts) != 3 || parts[0] != version {
		return ErrInvalidBasis
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ErrInvalidBasis
	}
	if len(payload) != sha256.Size {
		return ErrInvalidBasis
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return ErrInvalidBasis
	}
	want := mac(s.key, []byte(version+"."+parts[1]))
	if !hmac.Equal(sig, want) {
		return ErrInvalidBasis
	}
	currentHash, err := factsDigest(current)
	if err != nil || !hmac.Equal(payload, currentHash) {
		return ErrBasisChanged
	}
	return nil
}

func (s *Service) signFacts(version string, facts any) (string, error) {
	if s == nil || len(s.key) < 32 {
		return "", ErrStorageUnavailable
	}
	digest, err := factsDigest(facts)
	if err != nil {
		return "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(digest)
	unsigned := version + "." + encoded
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(mac(s.key, []byte(unsigned))), nil
}

func factsDigest(facts any) ([]byte, error) {
	payload, err := json.Marshal(facts)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(payload)
	return digest[:], nil
}

func mac(key, value []byte) []byte {
	h := hmac.New(sha256.New, key)
	_, _ = h.Write(value)
	return h.Sum(nil)
}

// ReadFacts is shared with submit. With locking=true callers must already hold
// the sorted user locks and application lock; configuration rows are locked here.
func ReadFacts(tx *gorm.DB, userID, generation string, locking bool, flowID *string) (Facts, error) {
	if tx == nil || !identifier.ValidUUID(generation) || userID == "" {
		return Facts{}, auth.ErrInvalidInput
	}
	var facts Facts
	facts.Generation = generation
	applicant, err := procstore.ReadApprovalPerson(tx, locking, userID)
	if err != nil {
		return Facts{}, ErrStorageUnavailable
	}
	facts.Applicant = userFact(applicant)
	if applicant.ManagerID.Valid {
		manager, err := ReadPersonFact(tx, locking, applicant.ManagerID.String)
		if err == nil {
			facts.Manager = &manager
		} else if !errors.Is(err, sql.ErrNoRows) {
			return Facts{}, ErrStorageUnavailable
		}
	}
	if flowID != nil {
		record, err := flowstore.ReadApprovalFlow(tx, locking, *flowID)
		if err == nil {
			flow := FlowSummary{ID: record.ID, Name: record.Name, Enabled: record.Enabled, ConfigRevision: record.ConfigRevision}
			if record.VersionID.Valid {
				if !record.VersionFlowID.Valid || !record.VersionNo.Valid || !record.VersionName.Valid || !record.PublishedAt.Valid || !record.AssigneeRule.Valid {
					return Facts{}, ErrStorageUnavailable
				}
				flow.LatestVersion = &FlowVersion{ID: record.VersionID.String, FlowID: record.VersionFlowID.String, VersionNo: uint32(record.VersionNo.Int64), Name: record.VersionName.String, PublishedAt: record.PublishedAt.Time.UTC(), AssigneeRule: record.AssigneeRule.String}
			}
			facts.Flow = &flow
		} else if !errors.Is(err, sql.ErrNoRows) {
			return Facts{}, ErrStorageUnavailable
		}
	}
	return facts, nil
}

// ReadPersonFact 为主管及指定审批人提供相同的事实映射，锁由调用方选择。
func ReadPersonFact(tx *gorm.DB, locking bool, userID string) (UserFact, error) {
	record, err := procstore.ReadApprovalPerson(tx, locking, userID)
	if err != nil {
		return UserFact{}, err
	}
	return userFact(record), nil
}

func userFact(record model.UserRecord) UserFact {
	return UserFact{
		ID: record.ID, Name: record.Name, Department: record.Department,
		Active: record.Active, IsApplicant: record.IsApplicant, IsApprover: record.IsApprover,
		ManagerID: record.ManagerID.String, ProfileRevision: record.ProfileRevision,
		AuthRevision: record.AuthRevision, ManagerRelationRevision: record.ManagerRelationRevision,
	}
}

func splitToken(token string) []string {
	var parts []string
	start := 0
	for i, c := range token {
		if c == '.' {
			parts = append(parts, token[start:i])
			start = i + 1
		}
	}
	return append(parts, token[start:])
}

func multiFlowFacts(facts workflow.SubmissionFacts) (map[string]any, error) {
	raw, err := json.Marshal(facts)
	if err != nil {
		return nil, err
	}
	var value map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err = decoder.Decode(&value); err != nil {
		return nil, err
	}
	delete(value, "bindingRevision")
	value["writeContract"] = domaincmd.MultiFlowWriteContract
	value["selectedFlowId"] = facts.SelectedFlowID
	return value, nil
}
func (s *Service) SignMultiFlow(facts workflow.SubmissionFacts) (string, error) {
	value, err := multiFlowFacts(facts)
	if err != nil {
		return "", err
	}
	return s.signFacts("v3", value)
}
func (s *Service) VerifyMultiFlow(basis string, facts workflow.SubmissionFacts) error {
	value, err := multiFlowFacts(facts)
	if err != nil {
		return err
	}
	return s.verifyFacts(basis, "v3", value)
}

type FlowVersion = workflow.FlowVersion
type FlowSummary = workflow.FlowSummary
type UserFact = workflow.UserFact
type Facts = workflow.Facts

// ExecutionPlan 保存一次提交计算的完整结果：流程事实、有序步骤与全部阻塞原因。
type ExecutionPlan struct {
	Facts        workflow.SubmissionFacts
	Flow         *FlowSummary
	Steps        []snapshot.ApprovalStepSnapshot
	Reasons      []workflow.SubmissionBlocker
	Participants []string
}

func executionPerson(p UserFact) workflow.ExecutionPerson {
	return workflow.ExecutionPerson{ID: p.ID, Name: p.Name, Department: p.Department, Active: p.Active, IsApprover: p.IsApprover, ProfileRevision: p.ProfileRevision, AuthRevision: p.AuthRevision}
}

// Locked callers acquire all participant locks before configuration locks.
func ReadExecutionPlan(tx *gorm.DB, applicantID, appID, generation string, revision uint64, now time.Time, locking bool, expected []string) (ExecutionPlan, error) {
	result := ExecutionPlan{Steps: make([]snapshot.ApprovalStepSnapshot, 0), Reasons: make([]workflow.SubmissionBlocker, 0)}
	// 先读申请选中的流程，再读审批人事实；locking 为真时审批人事实按固定顺序加锁。
	application, err := procstore.ReadProcurementSelection(tx, appID)
	if err != nil {
		return result, err
	}
	selected := application.SelectedFlowID
	facts, err := ReadFacts(tx, applicantID, generation, locking, selected)
	if err != nil {
		return result, err
	}
	result.Flow = facts.Flow
	result.Facts = workflow.SubmissionFacts{Generation: generation, ApplicationID: appID, Revision: revision, BusinessDate: businessdate.Date(now), Applicant: executionPerson(facts.Applicant), IsApplicant: facts.Applicant.IsApplicant, BindingRevision: facts.BindingRevision, Steps: make([]workflow.StepFacts, 0)}
	result.Facts.WriteContract = domaincmd.MultiFlowWriteContract
	result.Facts.SelectedFlowID = selected
	result.Facts.ApplicationNo = application.ApplicationNo.String
	// 参与者 = 申请人 + 直属主管 + 各步骤指定审批人；排序后的顺序即加锁顺序，用于避免死锁。
	ids := map[string]bool{applicantID: true}
	if facts.Applicant.ManagerID != "" {
		ids[facts.Applicant.ManagerID] = true
	}
	addReason := func(code, step, message string) {
		result.Reasons = append(result.Reasons, workflow.SubmissionBlocker{Code: code, StepID: step, Message: message})
	}
	var values workflow.Values
	if facts.Flow == nil {
		if selected == nil {
			addReason("flowNotSelected", "", "请选择采购流程")
		} else {
			addReason("flowNotFound", "", "所选流程不存在")
		}
	} else {
		f := facts.Flow
		result.Facts.FlowID, result.Facts.FlowEnabled, result.Facts.ConfigRevision = f.ID, f.Enabled, f.ConfigRevision
		if !f.Enabled {
			addReason("flowDisabled", "", "所选流程已停用")
		}
		if f.LatestVersion == nil {
			addReason("noPublishedVersion", "", "流程尚未发布")
		} else {
			row, e := flowstore.ReadDesignVersion(tx, f.ID, f.LatestVersion.ID)
			if e != nil {
				return result, e
			}
			values, e = flowrules.PublishedDesignValues(row)
			if e != nil {
				return result, e
			}
			result.Facts.VersionID, result.Facts.VersionNo, result.Facts.FlowName, result.Facts.FlowDescription = row.ID, row.VersionNo, values.Name, values.Description
			for _, step := range values.Steps {
				if step.Assignee.Type == workflow.DirectManager {
					id, relation := facts.Applicant.ManagerID, facts.Applicant.ManagerRelationRevision
					result.Facts.ManagerID, result.Facts.ManagerRelationRevision = &id, &relation
				} else if step.Assignee.UserID != nil {
					ids[*step.Assignee.UserID] = true
				}
			}
		}
	}
	for id := range ids {
		result.Participants = append(result.Participants, id)
	}
	sort.Strings(result.Participants)
	// 锁内重算的参与者必须与事务外预读的集合完全一致，否则说明审批链在预览后已被改动。
	if locking && !sameExecutionParticipants(result.Participants, expected) {
		return result, auth.ErrFactsChanged
	}
	for index, step := range values.Steps {
		id := ""
		if step.Assignee.Type == workflow.DirectManager {
			id = facts.Applicant.ManagerID
		} else if step.Assignee.UserID != nil {
			id = *step.Assignee.UserID
		}
		var person UserFact
		if id != "" {
			person, err = ReadPersonFact(tx, false, id)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return result, err
			}
		}
		switch {
		case person.ID == "":
			if step.Assignee.Type == workflow.DirectManager {
				addReason("noManager", step.ID, "未配置直属主管")
			} else {
				addReason("assigneeInactive", step.ID, "指定审批人已不可用")
			}
		case !person.Active:
			addReason("assigneeInactive", step.ID, "审批人已停用")
		case !person.IsApprover:
			addReason("assigneeNotApprover", step.ID, "审批人没有审批资格")
		case person.ID == applicantID:
			addReason("selfApproval", step.ID, "申请人不能审批自己的申请")
		}
		// order 沿用发布版本里的步骤顺序（从 1 开始），事实与快照都不再重排。
		result.Facts.Steps = append(result.Facts.Steps, workflow.StepFacts{StepID: step.ID, Order: index + 1, Name: step.Name, Description: step.Description, Assignee: *step.Assignee, Approver: executionPerson(person)})
		result.Steps = append(result.Steps, snapshot.ApprovalStepSnapshot{StepID: step.ID, Order: index + 1, Name: step.Name, Description: step.Description, AssigneeRule: step.Assignee.Type, ConfiguredUserID: step.Assignee.UserID, Approver: snapshot.PersonSnapshot{ID: person.ID, Name: person.Name, Department: person.Department}})
	}
	return result, nil
}

func sameExecutionParticipants(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// 存储辅助函数使用调用方的事务，不自行提交或改变锁顺序。
func LoadSavedSubmissionValues(tx *gorm.DB, id string) (draftvalues.Values, error) {
	var in draftvalues.Input
	saved, err := procstore.ReadDraftValues(tx, id)
	if err != nil {
		return draftvalues.Values{}, err
	}
	in.Title, in.Purpose = database.NullableString(saved.Title), database.NullableString(saved.Purpose)
	in.NeedDate, in.Remarks = database.NullableString(saved.NeedDate), database.NullableString(saved.Remarks)
	lines, err := procstore.ReadDraftLines(tx, id)
	if err != nil {
		return draftvalues.Values{}, err
	}
	in.Lines = make([]draftvalues.LineInput, 0, len(lines))
	for _, record := range lines {
		line := draftvalues.LineInput{LineID: record.LineID, Name: database.NullableString(record.Name), Spec: database.NullableString(record.Spec), Unit: database.NullableString(record.Unit)}
		if record.Quantity.Valid {
			v := record.Quantity.Int64
			line.Quantity = &v
		}
		if record.UnitPriceCents.Valid {
			v := draftvalues.FormatCents(record.UnitPriceCents.Int64)
			line.UnitPrice = &v
		}
		in.Lines = append(in.Lines, line)
	}
	values, fields := draftvalues.Normalize(in)
	if len(fields) > 0 {
		return values, errors.New("saved application values are malformed")
	}
	return values, nil
}
