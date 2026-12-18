package operation

import (
	"errors"
	"strings"

	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	flowrules "github.com/ddj666/flowline-showcase/backend/internal/flow/rules"
	"github.com/ddj666/flowline-showcase/backend/internal/procurement"
)

// normalizeOriginalCommand 按动作校验客户端回传的原始命令，并用与在线服务相同的
// canonical 形式重算哈希；任何字段越界或动作/路径不匹配都会拒绝。
func normalizeOriginalCommand(c domaincmd.OriginalCommand) (domaincmd.OriginalCommand, [32]byte, string, error) {
	var zero [32]byte
	if c.ExpectedDraftRevision != nil && (c.Action != domaincmd.PublishFlowAction || *c.ExpectedDraftRevision > domaincmd.MaxSafeInteger) {
		return c, zero, "", errors.New("invalid draft revision for original command")
	}
	if len(c.Values) > 128*1024 || (c.SourceApplicationID != nil && !identifier.ValidUUID(*c.SourceApplicationID)) || (c.ExpectedRevision != nil && *c.ExpectedRevision > domaincmd.MaxSafeInteger) {
		return c, zero, "", errors.New("invalid command")
	}
	if c.WriteContract != "" && c.WriteContract != domaincmd.MultiFlowWriteContract {
		return c, zero, "", errors.New("unsupported write contract")
	}
	if c.Action != domaincmd.CreateDraftAction && c.Action != domaincmd.UpdateDraftAction && (c.SelectionProvided || c.SelectedFlowID != nil) {
		return c, zero, "", errors.New("unexpected selected flow")
	}
	if c.Action != domaincmd.CreateFlowAction && c.Action != domaincmd.CreateDraftAction && c.Action != domaincmd.UpdateDraftAction && c.Action != domaincmd.SubmitAction && c.WriteContract != "" {
		return c, zero, "", errors.New("unexpected write contract")
	}
	target := ""
	if c.TargetID != nil {
		target = *c.TargetID
	}
	switch c.Action {
	case domaincmd.CreateFlowAction:
		if c.TargetID != nil || c.WriteContract != domaincmd.MultiFlowWriteContract || c.Method != "POST" || c.Path != "/api/flows" || c.ExpectedRevision != nil || c.ExpectedDraftRevision != nil || c.SourceApplicationID != nil || c.ApprovalBasis != "" || c.Result != "" || c.Opinion != nil || c.Status != "" {
			return c, zero, "", errors.New("invalid create flow command")
		}
		values, err := workflow.DecodeValuesJSON(c.Values)
		if err != nil {
			return c, zero, "", err
		}
		command, err := flowrules.CreateFlowCommand(values)
		if err != nil {
			return c, zero, "", err
		}
		hash, err := domaincmd.CanonicalHash(command)
		return c, hash, "", err
	case domaincmd.SaveFlowDraftAction:
		if c.TargetID == nil || !identifier.ValidFlowID(target) || c.Method != "PUT" || c.Path != domaincmd.SaveFlowDraftPath || c.ExpectedRevision == nil || len(c.Values) == 0 || c.ExpectedDraftRevision != nil || c.SourceApplicationID != nil || c.ApprovalBasis != "" || c.Result != "" || c.Opinion != nil || c.Status != "" {
			return c, zero, "", errors.New("invalid flow draft command")
		}
		values, err := workflow.DecodeValuesJSON(c.Values)
		if err != nil {
			return c, zero, "", err
		}
		command, err := flowrules.SaveFlowCommand(target, domaincmd.FlowDraftRequest{ExpectedRevision: *c.ExpectedRevision, Values: values})
		if err != nil {
			return c, zero, "", err
		}
		hash, err := domaincmd.CanonicalHash(command)
		return c, hash, target, err
	case domaincmd.PublishFlowAction:
		if c.TargetID == nil || !identifier.ValidFlowID(target) || c.Method != "POST" || c.Path != domaincmd.PublishFlowPath || c.ExpectedDraftRevision == nil || c.ExpectedRevision != nil || len(c.Values) != 0 || c.SourceApplicationID != nil || c.ApprovalBasis != "" || c.Result != "" || c.Opinion != nil || c.Status != "" {
			return c, zero, "", errors.New("invalid flow publication command")
		}
		hash, err := domaincmd.CanonicalHash(domaincmd.PublishFlowCommand(target, *c.ExpectedDraftRevision))
		return c, hash, target, err
	case domaincmd.CreateDraftAction:
		if c.TargetID != nil || c.Method != "POST" || c.Path != domaincmd.CreateDraftPath || c.ExpectedRevision != nil || len(c.Values) == 0 || c.ApprovalBasis != "" || c.Result != "" || c.Opinion != nil || c.Status != "" {
			return c, zero, "", errors.New("invalid create command")
		}
		hash, target, err := originalDraftHash(c, target)
		return c, hash, target, err
	case domaincmd.UpdateDraftAction:
		if c.TargetID == nil || !identifier.ValidUUID(target) || c.Method != "PUT" || c.Path != domaincmd.UpdateDraftPath || c.ExpectedRevision == nil || len(c.Values) == 0 || c.SourceApplicationID != nil || c.ApprovalBasis != "" || c.Result != "" || c.Opinion != nil || c.Status != "" {
			return c, zero, "", errors.New("invalid update command")
		}
		hash, target, err := originalDraftHash(c, target)
		return c, hash, target, err
	case domaincmd.SubmitAction:
		if c.TargetID == nil || !identifier.ValidUUID(target) || c.Method != "POST" || c.Path != domaincmd.SubmitPath || c.ExpectedRevision == nil || strings.TrimSpace(c.ApprovalBasis) == "" || len(c.ApprovalBasis) > 4096 || len(c.Values) != 0 || c.SourceApplicationID != nil || c.Result != "" || c.Opinion != nil || c.Status != "" {
			return c, zero, "", errors.New("invalid submit command")
		}
		hash, err := domaincmd.CanonicalHash(domaincmd.NewSubmitCommand(c.WriteContract, target, *c.ExpectedRevision, c.ApprovalBasis))
		return c, hash, target, err
	case domaincmd.DecisionAction:
		if c.TargetID == nil || !identifier.ValidUUID(target) || c.Method != "POST" || c.Path != domaincmd.DecisionPath || (c.Result != "approved" && c.Result != "rejected") || c.ExpectedRevision != nil || len(c.Values) != 0 || c.SourceApplicationID != nil || c.ApprovalBasis != "" || c.Status != "" {
			return c, zero, "", errors.New("invalid decision command")
		}
		opinion, err := domaincmd.NormalizeDecisionOpinion(c.Opinion)
		if err != nil {
			return c, zero, "", err
		}
		c.Opinion = opinion
		hash, err := domaincmd.CanonicalHash(domaincmd.NewDecisionCommand(target, c.Result, opinion))
		return c, hash, target, err
	case domaincmd.FlowStatusAction:
		if c.TargetID == nil || !identifier.ValidFlowID(target) || c.Method != "PUT" || c.Path != domaincmd.FlowStatusPath || c.ExpectedRevision == nil || (c.Status != "enabled" && c.Status != "disabled") || len(c.Values) != 0 || c.SourceApplicationID != nil || c.ApprovalBasis != "" || c.Result != "" || c.Opinion != nil {
			return c, zero, "", errors.New("invalid flow command")
		}
		hash, err := domaincmd.CanonicalHash(domaincmd.NewFlowStatusCommand(target, *c.ExpectedRevision, c.Status))
		return c, hash, target, err
	default:
		return c, zero, "", errors.New("unsupported action")
	}
}

func originalDraftHash(c domaincmd.OriginalCommand, target string) ([32]byte, string, error) {
	input, err := draftvalues.DecodeJSON(c.Values)
	if err != nil {
		return [32]byte{}, "", err
	}
	values, fields := draftvalues.Normalize(input)
	if len(fields) != 0 {
		return [32]byte{}, target, errInvalidDraftValues
	}
	canonical, err := procurement.NormalizedDraftCommand(domaincmd.DraftCommand{
		Action: c.Action, Method: c.Method, Path: c.Path, TargetID: target,
		SourceApplicationID: c.SourceApplicationID, ExpectedRevision: c.ExpectedRevision, Values: values,
	}, domaincmd.DraftRequest{WriteContract: c.WriteContract, SelectionProvided: c.SelectionProvided, SelectedFlowID: c.SelectedFlowID})
	if err != nil {
		return [32]byte{}, "", err
	}
	hash, err := domaincmd.CanonicalHash(canonical)
	return hash, target, err
}
