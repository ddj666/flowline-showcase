package submission

import (
	"context"
	"encoding/json"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/gin-gonic/gin"
)

type ApplicationSubmitter interface {
	SubmitApplication(context.Context, string, string, string, domaincmd.SubmitRequest) (domaincmd.SubmitResult, error)
}

func SubmitApplication(submissions ApplicationSubmitter) gin.HandlerFunc {
	return controller.WriteCall(200, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil || !identifier.ValidUUID(c.Param("applicationId")) {
			return nil, auth.ErrInvalidInput
		}
		input, err := decodeSubmitRequest(c)
		if err != nil {
			return nil, err
		}

		return func(ctx context.Context) (any, error) {
			return submissions.SubmitApplication(ctx, token, generation, c.Param("applicationId"), input)
		}, nil
	})
}

func decodeSubmitRequest(c *gin.Context) (domaincmd.SubmitRequest, error) {
	var result domaincmd.SubmitRequest
	contract, err := controller.WriteContract(c)
	if err != nil {
		return result, err
	}
	result.WriteContract = contract
	fields, err := controller.ReadCommandObject(c, 16*1024, "operationId", "expectedRevision", "approvalBasis")
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	result.OperationID, err = controller.ParseOperationID(fields["operationId"])
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	if json.Unmarshal(fields["approvalBasis"], &result.ApprovalBasis) != nil || result.ApprovalBasis == "" || len(result.ApprovalBasis) > 4096 {
		return result, auth.ErrInvalidInput
	}
	result.ExpectedRevision, err = controller.ParseRevision(fields["expectedRevision"])
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	return result, nil
}
