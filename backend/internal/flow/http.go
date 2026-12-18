package flow

import (
	"bytes"
	"context"
	"encoding/json"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"

	"github.com/gin-gonic/gin"
)

func Flows(reads FlowReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		q, err := controller.Parameters(c, "q", "status", "page", "pageSize")
		if err != nil {
			return nil, err
		}
		page, size, err := controller.WorkflowPagination(q)
		if err != nil {
			return nil, err
		}
		return reads.ManagedFlows(ctx, t, g, q.Get("q"), q.Get("status"), page, size)
	})
}

func FlowVersions(reads FlowReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		q, err := controller.Parameters(c, "page", "pageSize")
		if err != nil {
			return nil, err
		}
		page, size, err := controller.WorkflowPagination(q)
		if err != nil {
			return nil, err
		}
		return reads.ManagedFlowVersions(ctx, t, g, c.Param("flowId"), page, size)
	})
}

func SetFlowStatus(operations FlowWriter) gin.HandlerFunc {
	return controller.WriteCall(200, func(c *gin.Context, t, g string) (controller.WriteAction, error) {
		body, err := controller.ReadJSONBody(c, 16*1024)
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		object, err := controller.DecodeRequestObject(body, "operationId", "expectedRevision", "status")
		if err != nil {
			return nil, err
		}
		operationID, err := controller.ParseOperationID(object["operationId"])
		var status string
		if err != nil ||
			json.Unmarshal(object["status"], &status) != nil || (status != "enabled" && status != "disabled") {
			return nil, auth.ErrInvalidInput
		}
		revision, err := controller.ParseRevision(object["expectedRevision"])
		if err != nil {
			return nil, err
		}
		return func(ctx context.Context) (any, error) {
			return operations.SetFlowStatus(ctx, t, g, c.Param("flowId"), domaincmd.FlowStatusRequest{OperationID: operationID, ExpectedRevision: revision, Status: status})
		}, nil
	})
}

func FlowDraft(reads FlowReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, token, generation string) (any, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		return reads.FlowDraft(ctx, token, generation, c.Param("flowId"))
	})
}

func SaveFlowDraft(operations FlowWriter) gin.HandlerFunc {
	return controller.WriteCall(200, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		object, err := controller.ReadCommandObject(c, 64*1024, "operationId", "expectedRevision", "values")
		if err != nil || len(object) != 3 || len(bytes.TrimSpace(object["values"])) == 0 || bytes.TrimSpace(object["values"])[0] != '{' {
			return nil, auth.ErrInvalidInput
		}
		operationID, err := controller.ParseOperationID(object["operationId"])
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		revision, err := controller.ParseRevision(object["expectedRevision"])
		if err != nil {
			return nil, err
		}
		values, err := decodeFlowRequestValues(object["values"])
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		return func(ctx context.Context) (any, error) {
			return operations.SaveFlowDraft(ctx, token, generation, c.Param("flowId"), domaincmd.FlowDraftRequest{OperationID: operationID, ExpectedRevision: revision, Values: values})
		}, nil
	})
}

func PublishFlow(operations FlowWriter) gin.HandlerFunc {
	return controller.WriteCall(200, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		object, err := controller.ReadCommandObject(c, 16*1024, "operationId", "expectedDraftRevision")
		if err != nil || len(object) != 2 {
			return nil, auth.ErrInvalidInput
		}
		operationID, err := controller.ParseOperationID(object["operationId"])
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		revision, err := controller.ParseRevision(object["expectedDraftRevision"])
		if err != nil {
			return nil, err
		}
		return func(ctx context.Context) (any, error) {
			return operations.PublishFlow(ctx, token, generation, c.Param("flowId"), domaincmd.FlowPublishRequest{OperationID: operationID, ExpectedDraftRevision: revision})
		}, nil
	})
}

func ApproverCandidates(reads FlowReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, token, generation string) (any, error) {
		keyword, page, size, err := controller.WorkflowSearchPage(c)
		if err != nil {
			return nil, err
		}
		return reads.ApproverCandidates(ctx, token, generation, c.Param("flowId"), keyword, page, size)
	})
}

func ManagedFlowVersion(reads FlowReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, token, generation string) (any, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		return reads.ManagedFlowVersion(ctx, token, generation, c.Param("flowId"), c.Param("versionId"))
	})
}

// FlowReader is the workflow read surface consumed by HTTP handlers.
type FlowReader interface {
	ManagedFlows(context.Context, string, string, string, string, int, int) (ManagedFlowPage, error)
	ManagedFlowVersions(context.Context, string, string, string, int, int) (readmodel.ManagedFlowVersionPage, error)
	FlowDraft(context.Context, string, string, string) (readmodel.ManagedFlowDraft, error)
	ApproverCandidates(context.Context, string, string, string, string, int, int) (readmodel.ApproverCandidatePage, error)
	ManagedFlowVersion(context.Context, string, string, string, string) (readmodel.ManagedFlowVersion, error)
}

// FlowWriter keeps workflow writes separate from purchase and approval commands.
type FlowWriter interface {
	SaveFlowDraft(context.Context, string, string, string, domaincmd.FlowDraftRequest) (readmodel.SaveFlowDraftResult, error)
	PublishFlow(context.Context, string, string, string, domaincmd.FlowPublishRequest) (readmodel.PublishFlowResult, error)
	SetFlowStatus(context.Context, string, string, string, domaincmd.FlowStatusRequest) (workflow.FlowSummary, error)
}

type flowCreator interface {
	CreateFlow(context.Context, string, string, string, string, workflow.Values) (CreateFlowResult, error)
}

func CreateFlow(service flowCreator) gin.HandlerFunc {
	return controller.WriteCall(201, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		fields, err := controller.ReadCommandObject(c, 64*1024, "operationId", "values")
		if err != nil || len(fields) != 2 {
			return nil, auth.ErrInvalidInput
		}
		operationID, err := controller.ParseOperationID(fields["operationId"])
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		values, err := decodeFlowRequestValues(fields["values"])
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		contracts := c.Request.Header.Values("X-Flowline-Write-Contract")
		contract := ""
		if len(contracts) == 1 {
			contract = contracts[0]
		}

		return func(ctx context.Context) (any, error) {
			return service.CreateFlow(ctx, token, generation, operationID, contract, values)
		}, nil
	})
}

func decodeFlowRequestValues(raw json.RawMessage) (workflow.Values, error) {
	var result workflow.Values
	values, err := controller.DecodeRequestObject(raw, "name", "description", "steps")
	if err != nil {
		return result, err
	}
	var steps []json.RawMessage
	if json.Unmarshal(values["steps"], &steps) != nil || steps == nil {
		return result, auth.ErrInvalidInput
	}
	for _, item := range steps {
		step, err := controller.DecodeRequestObject(item, "id", "name", "description", "assignee")
		if err != nil {
			return result, err
		}
		if assignee := bytes.TrimSpace(step["assignee"]); len(assignee) != 0 && !bytes.Equal(assignee, []byte("null")) {
			if _, err := controller.DecodeRequestObject(assignee, "type", "userId"); err != nil {
				return result, err
			}
		}
	}
	return workflow.DecodeValuesJSON(raw)
}
