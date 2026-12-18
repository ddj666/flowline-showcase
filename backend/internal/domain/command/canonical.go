package command

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
)

const (
	CreateDraftAction = "createDraft"
	UpdateDraftAction = "updateDraft"
	CreateDraftPath   = "/api/applications/draft"
	UpdateDraftPath   = "/api/applications/{applicationId}/draft"
)

type DraftCommand struct {
	Action              string             `json:"action"`
	Method              string             `json:"method"`
	Path                string             `json:"path"`
	TargetID            string             `json:"targetId"`
	SourceApplicationID *string            `json:"sourceApplicationId"`
	ExpectedRevision    *uint64            `json:"expectedRevision"`
	Values              draftvalues.Values `json:"values"`
}

const (
	SubmitAction = "submitApplication"
	SubmitPath   = "/api/applications/{applicationId}/submit"
)

type SubmitCommand struct {
	WriteContract    string `json:"writeContract,omitempty"`
	Action           string `json:"action"`
	Method           string `json:"method"`
	Path             string `json:"path"`
	TargetID         string `json:"targetId"`
	ExpectedRevision uint64 `json:"expectedRevision"`
	ApprovalBasis    string `json:"approvalBasis"`
}

// NewSubmitCommand builds the original command for both submission and finalization.
func NewSubmitCommand(contract, applicationID string, revision uint64, basis string) SubmitCommand {
	return SubmitCommand{WriteContract: contract, Action: SubmitAction, Method: "POST", Path: SubmitPath, TargetID: applicationID, ExpectedRevision: revision, ApprovalBasis: basis}
}

const DecisionAction = "decideTask"

const DecisionPath = "/api/tasks/{taskId}/decision"

type DecisionCommand struct {
	Action   string  `json:"action"`
	Method   string  `json:"method"`
	Path     string  `json:"path"`
	TargetID string  `json:"targetId"`
	Result   string  `json:"result"`
	Opinion  *string `json:"opinion"`
}

// NewDecisionCommand builds the command shared by approval execution and recovery.
func NewDecisionCommand(taskID, result string, opinion *string) DecisionCommand {
	return DecisionCommand{Action: DecisionAction, Method: "POST", Path: DecisionPath, TargetID: taskID, Result: result, Opinion: opinion}
}

func NormalizeDecisionOpinion(input *string) (*string, error) {
	if input == nil {
		return nil, nil
	}
	opinion := strings.TrimSpace(*input)
	if !utf8.ValidString(opinion) || strings.ContainsRune(opinion, '\x00') || utf8.RuneCountInString(opinion) > 500 {
		return nil, errors.New("invalid decision opinion")
	}
	if opinion == "" {
		return nil, nil
	}
	return &opinion, nil
}

const MaxSafeInteger uint64 = 9007199254740991

// CanonicalHash hashes the JSON encoding of a command. Go's JSON encoder sorts
// object keys, while preserving array order, so equivalent maps produce the
// same SHA-256 and ordered values remain distinguishable.
func CanonicalHash(command any) ([32]byte, error) {
	encoded, err := json.Marshal(command)
	if err != nil {
		return [32]byte{}, err
	}
	decoder := json.NewDecoder(bytes.NewReader(encoded))
	decoder.UseNumber()
	var normalized any
	if err := decoder.Decode(&normalized); err != nil {
		return [32]byte{}, err
	}
	canonical, err := json.Marshal(normalized)
	if err != nil {
		return [32]byte{}, err
	}
	return sha256.Sum256(canonical), nil
}

type selectedDraftCommand struct {
	DraftCommand
	WriteContract  string  `json:"writeContract"`
	SelectedFlowID *string `json:"selectedFlowId"`
}

func DraftCommandWithSelection(c DraftCommand, contract string, selectedFlowID *string) any {
	return selectedDraftCommand{DraftCommand: c, WriteContract: contract, SelectedFlowID: selectedFlowID}
}

// EqualHash 以常量时间比较两个哈希，避免因提前返回泄露比较位置。
func EqualHash(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	var diff byte
	for i := range a {
		diff |= a[i] ^ b[i]
	}
	return diff == 0
}
