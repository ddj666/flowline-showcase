package operation

import (
	"bytes"
	"context"
	"encoding/json"
	"io"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"

	"github.com/gin-gonic/gin"
)

func OperationResult(operations OperationRecovery) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		if !identifier.ValidUUID(c.Param("operationId")) {
			return nil, auth.ErrInvalidInput
		}
		return operations.Get(ctx, t, g, c.Param("operationId"))
	})
}

const maxFinalizeBodyBytes = 256 * 1024

func FinalizeOperation(service OperationRecovery) gin.HandlerFunc {
	return controller.WriteCall(200, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil || !identifier.ValidUUID(c.Param("operationId")) {
			return nil, auth.ErrInvalidInput
		}
		request, err := decodeFinalizeRequest(c)
		if err != nil {
			return nil, err
		}

		return func(ctx context.Context) (any, error) {
			return service.Finalize(ctx, token, generation, c.Param("operationId"), request)
		}, nil
	})
}

func decodeFinalizeRequest(c *gin.Context) (domaincmd.FinalizeRequest, error) {
	var result domaincmd.FinalizeRequest
	body, err := controller.ReadJSONBody(c, maxFinalizeBodyBytes)
	if err != nil || len(body) == 0 || body[0] != '{' {
		return result, auth.ErrInvalidInput
	}
	outer, err := controller.DecodeCommandObject(body, "confirmed", "command", "contractVersion")
	if err != nil || outer["confirmed"] == nil || outer["command"] == nil {
		return result, auth.ErrInvalidInput
	}
	if err := json.Unmarshal(outer["confirmed"], &result.Confirmed); err != nil || !result.Confirmed {
		return result, auth.ErrInvalidInput
	}
	if json.Unmarshal(outer["contractVersion"], &result.ContractVersion) != nil ||
		result.ContractVersion != domaincmd.MultiFlowWriteContract {
		return result, auth.ErrInvalidInput
	}
	commandFields, err := controller.DecodeUniqueObject(outer["command"])
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	var action string
	if json.Unmarshal(commandFields["action"], &action) != nil {
		return result, auth.ErrInvalidInput
	}
	required, optional := finalizeCommandFields(action)
	if required == nil {
		return result, auth.ErrInvalidInput
	}
	allowed := controller.Fields(append(required, optional...)...)
	for key := range commandFields {
		if !allowed[key] {
			return result, auth.ErrInvalidInput
		}
	}
	for _, key := range required {
		if commandFields[key] == nil {
			return result, auth.ErrInvalidInput
		}
	}
	_, result.Command.SelectionProvided = commandFields["selectedFlowId"]
	if commandFields["writeContract"] != nil && (action == "createDraft" || action == "updateDraft") && !result.Command.SelectionProvided {
		return result, auth.ErrInvalidInput
	}
	decoder := json.NewDecoder(bytes.NewReader(outer["command"]))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&result.Command); err != nil || decoder.Decode(new(any)) != io.EOF {
		return domaincmd.FinalizeRequest{}, auth.ErrInvalidInput
	}
	return result, nil
}

// The HTTP boundary checks field presence and allowed names. The service validates values and command identity.
func finalizeCommandFields(action string) (required, optional []string) {
	base := []string{"action", "method", "path", "targetId"}
	switch action {
	case domaincmd.CreateFlowAction:
		return append(base, "writeContract", "values"), nil
	case domaincmd.SaveFlowDraftAction:
		return append(base, "expectedRevision", "values"), nil
	case domaincmd.PublishFlowAction:
		return append(base, "expectedDraftRevision"), nil
	case domaincmd.CreateDraftAction:
		return append(base, "values"), []string{"sourceApplicationId", "writeContract", "selectedFlowId"}
	case domaincmd.UpdateDraftAction:
		return append(base, "expectedRevision", "values"), []string{"writeContract", "selectedFlowId"}
	case domaincmd.SubmitAction:
		return append(base, "expectedRevision", "approvalBasis"), []string{"writeContract"}
	case domaincmd.DecisionAction:
		return append(base, "result"), []string{"opinion"}
	case domaincmd.FlowStatusAction:
		return append(base, "expectedRevision", "status"), nil
	default:
		return nil, nil
	}
}

type OperationRecovery interface {
	Get(context.Context, string, string, string) (domaincmd.OperationState, error)
	Finalize(context.Context, string, string, string, domaincmd.FinalizeRequest) (domaincmd.OperationState, error)
}
