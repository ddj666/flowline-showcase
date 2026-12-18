package flow

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

// DirectManager 是按申请人直属主管解析审批人的规则名。
const DirectManager = "applicantDirectManager"

// Assignee 描述某步骤审批人的解析规则（直属主管或指定人员）。
type Assignee struct {
	Type   string  `json:"type"`
	UserID *string `json:"userId,omitempty"`
}

// Step 是流程中的一个审批步骤定义。
type Step struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Assignee    *Assignee `json:"assignee"`
}

// Definition 是持久化在发布快照中的步骤图。
type Definition struct {
	SchemaVersion int    `json:"schemaVersion"`
	Steps         []Step `json:"steps"`
}

// Content 是参与内容哈希计算的规范化流程内容。
type Content struct {
	Name        string     `json:"name"`
	Description string     `json:"description"`
	Definition  Definition `json:"definition"`
}

// Hash accepts normalized content; dynamic personnel facts are not part of it.
func (c Content) Hash() ([32]byte, error) {
	data, err := json.Marshal(c)
	if err != nil {
		return [32]byte{}, err
	}
	return sha256.Sum256(data), nil
}

func validDefinitionID(id string) bool {
	if len(id) == 0 || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		if id[i] < 0x21 || id[i] > 0x7e {
			return false
		}
	}
	return true
}

// SpecifiedUser 是指定具体账号作为审批人的规则名。
const SpecifiedUser = "specifiedUser"

// Values 是流程编辑器提交的可变字段集合（名称、描述与步骤）。
type Values struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Steps       []Step `json:"steps"`
}

// FieldError 是字段级校验错误；StepID 用于把错误定位到具体步骤。
type FieldError struct {
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
	StepID  string `json:"stepId,omitempty"`
}

// DecodeValuesJSON decodes the typed shape; HTTP checks duplicate keys before calling it.
func DecodeValuesJSON(raw []byte) (Values, error) {
	var values Values
	if len(raw) > 64*1024 || !utf8.Valid(raw) {
		return values, fmt.Errorf("invalid workflow values")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&values); err != nil {
		return values, err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return values, fmt.Errorf("unexpected workflow values suffix")
	}
	return values, nil
}

// Content 把可编辑值转换为发布内容（步骤图固定为 schemaVersion=2）。
func (v Values) Content() Content {
	return Content{Name: v.Name, Description: v.Description, Definition: Definition{SchemaVersion: 2, Steps: v.Steps}}
}

// NormalizeDraft validates filled values while allowing incomplete step configuration.
func NormalizeDraft(input Values) (Values, []FieldError) {
	values := Values{Name: strings.TrimSpace(input.Name), Description: normalizeDescription(input.Description), Steps: make([]Step, 0, len(input.Steps))}
	var fields []FieldError
	text := func(field, value string, limit int, required bool, stepID string) {
		if !utf8.ValidString(value) || strings.IndexByte(value, 0) >= 0 {
			fields = append(fields, FieldError{Field: field, Code: "invalidFormat", Message: "必须是有效文本", StepID: stepID})
		} else if required && value == "" {
			fields = append(fields, FieldError{Field: field, Code: "required", Message: "不能为空", StepID: stepID})
		} else if utf8.RuneCountInString(value) > limit {
			fields = append(fields, FieldError{Field: field, Code: "tooLong", Message: fmt.Sprintf("最多%d个字符", limit), StepID: stepID})
		}
	}
	text("values.name", values.Name, 100, true, "")
	text("values.description", values.Description, 1000, false, "")
	if len(input.Steps) < 1 || len(input.Steps) > 5 {
		fields = append(fields, FieldError{Field: "values.steps", Code: "outOfRange", Message: "审批步骤必须为1至5步"})
	}
	seen := map[string]bool{}
	for i, original := range input.Steps {
		step := Step{ID: original.ID, Name: strings.TrimSpace(original.Name), Description: normalizeDescription(original.Description)}
		prefix := fmt.Sprintf("values.steps[%d].", i)
		errorStepID := step.ID
		if !validDefinitionID(step.ID) {
			errorStepID = ""
			fields = append(fields, FieldError{Field: prefix + "id", Code: "invalidFormat", Message: "步骤编号不合法"})
		} else if seen[step.ID] {
			fields = append(fields, FieldError{Field: prefix + "id", Code: "duplicate", Message: "步骤编号不能重复", StepID: step.ID})
		}
		seen[step.ID] = true
		text(prefix+"name", step.Name, 100, false, errorStepID)
		text(prefix+"description", step.Description, 1000, false, errorStepID)
		if original.Assignee != nil {
			person := *original.Assignee
			if person.UserID != nil {
				id := *person.UserID
				person.UserID = &id
			}
			step.Assignee = &person
			switch person.Type {
			case DirectManager:
				if person.UserID != nil {
					fields = append(fields, FieldError{Field: prefix + "assignee.userId", Code: "invalidFormat", Message: "直属主管规则不能指定账号", StepID: errorStepID})
				}
			case SpecifiedUser:
				if person.UserID != nil && !validDefinitionID(*person.UserID) {
					fields = append(fields, FieldError{Field: prefix + "assignee.userId", Code: "invalidFormat", Message: "人员编号不合法", StepID: errorStepID})
				}
			default:
				fields = append(fields, FieldError{Field: prefix + "assignee.type", Code: "invalidFormat", Message: "请选择直属主管或指定人员", StepID: errorStepID})
			}
		}
		values.Steps = append(values.Steps, step)
	}
	return values, fields
}

// PublicationFields 校验发布前置条件：每步必须有名称，且必须配置可解析的审批人。
func PublicationFields(values Values) []FieldError {
	var fields []FieldError
	for i, step := range values.Steps {
		prefix := fmt.Sprintf("values.steps[%d].", i)
		if step.Name == "" {
			fields = append(fields, FieldError{Field: prefix + "name", Code: "required", Message: "发布前请填写步骤名称", StepID: step.ID})
		}
		if step.Assignee == nil {
			fields = append(fields, FieldError{Field: prefix + "assignee", Code: "required", Message: "发布前请配置审批人", StepID: step.ID})
		} else if step.Assignee.Type == SpecifiedUser && step.Assignee.UserID == nil {
			fields = append(fields, FieldError{Field: prefix + "assignee.userId", Code: "required", Message: "请选择指定人员", StepID: step.ID})
		}
	}
	return fields
}

func normalizeDescription(value string) string {
	return strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n")
}

// PublishedDefinition is the stored snapshot needed to verify a published flow.
type PublishedDefinition struct {
	NameSnapshot            string
	DescriptionSnapshot     *string
	GraphSnapshot           []byte
	DefinitionSchemaVersion int
	ContentHash             []byte
	AssigneeRule            string
}

var errInvalidPublishedDefinition = errors.New("invalid published flow definition")

// DecodePublishedValues restores values and verifies the stored content hash.
func DecodePublishedValues(row PublishedDefinition) (Values, error) {
	var values Values
	if row.DefinitionSchemaVersion != 2 {
		return values, errInvalidPublishedDefinition
	}
	var definition Definition
	if row.DescriptionSnapshot == nil || row.AssigneeRule != "sequential" || json.Unmarshal(row.GraphSnapshot, &definition) != nil || definition.SchemaVersion != 2 {
		return values, errInvalidPublishedDefinition
	}
	values = Values{Name: row.NameSnapshot, Description: *row.DescriptionSnapshot, Steps: definition.Steps}
	values, fields := NormalizeDraft(values)
	if len(fields) != 0 || len(PublicationFields(values)) != 0 {
		return values, errInvalidPublishedDefinition
	}
	// 重算内容哈希并与存储值比对，确保快照未被篡改、且与元数据一致。
	hash, err := values.Content().Hash()
	if err != nil || !bytes.Equal(hash[:], row.ContentHash) {
		return values, errInvalidPublishedDefinition
	}
	return values, nil
}

// MissingSpecifiedPeople reports a selected rule that is missing its required account.
func MissingSpecifiedPeople(values Values) []FieldError {
	var fields []FieldError
	for i, step := range values.Steps {
		if step.Assignee != nil && step.Assignee.Type == SpecifiedUser && step.Assignee.UserID == nil {
			fields = append(fields, FieldError{Field: fmt.Sprintf("values.steps[%d].assignee.userId", i), Code: "required", Message: "请选择指定人员，或将规则设为尚未配置", StepID: step.ID})
		}
	}
	return fields
}
