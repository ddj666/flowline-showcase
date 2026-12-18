package approval

import (
	"context"
	"encoding/json"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	domainread "github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	"github.com/gin-gonic/gin"
)

func DecideTask(service TaskDecisionService) gin.HandlerFunc {
	return controller.WriteCall(200, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil || !identifier.ValidUUID(c.Param("taskId")) {
			return nil, auth.ErrInvalidInput
		}
		input, err := decodeDecisionRequest(c)
		if err != nil {
			return nil, err
		}

		return func(ctx context.Context) (any, error) {
			return service.DecideTask(ctx, token, generation, c.Param("taskId"), input)
		}, nil
	})
}

func decodeDecisionRequest(c *gin.Context) (domaincmd.DecisionRequest, error) {
	var result domaincmd.DecisionRequest
	body, err := controller.ReadJSONBody(c, 16*1024)
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	fields, err := controller.DecodeRequestObject(body, "operationId", "result", "opinion")
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	result.OperationID, err = controller.ParseOperationID(fields["operationId"])
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	if json.Unmarshal(fields["result"], &result.Result) != nil || (result.Result != "approved" && result.Result != "rejected") {
		return result, auth.ErrInvalidInput
	}
	if raw, exists := fields["opinion"]; exists {
		if json.Unmarshal(raw, &result.Opinion) != nil {
			return result, auth.ErrInvalidInput
		}
	}
	return result, nil
}

// TaskDecisionService is the approval write surface used by the task handler.
type TaskDecisionService interface {
	DecideTask(context.Context, string, string, string, domaincmd.DecisionRequest) (domaincmd.DecisionResult, error)
}

func Tasks(reads TaskReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		q, err := controller.Parameters(c, "tab", "result", "keyword", "fromDate", "toDate", "page", "pageSize")
		if err != nil {
			return nil, err
		}
		page, size, err := controller.Pagination(q)
		if err != nil {
			return nil, err
		}
		return reads.Tasks(ctx, t, g, domainread.TaskFilter{Tab: q.Get("tab"), Result: q.Get("result"), Keyword: q.Get("keyword"), FromDate: q.Get("fromDate"), ToDate: q.Get("toDate"), Page: page, PageSize: size})
	})
}

type TaskReader interface {
	Tasks(context.Context, string, string, domainread.TaskFilter) (domainread.TaskPage, error)
}
