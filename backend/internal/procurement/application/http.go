package application

import (
	"context"
	"encoding/json"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	draftvalues "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/readmodel"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"github.com/gin-gonic/gin"
)

func Applications(reads ApplicationReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		q, err := controller.Parameters(c, "scope", "keyword", "status", "fromDate", "toDate", "dateField", "department", "submittedFrom", "submittedTo", "completedFrom", "completedTo", "decision", "page", "pageSize", "includeDepartments")
		if err != nil {
			return nil, err
		}
		page, size, err := controller.Pagination(q)
		if err != nil {
			return nil, err
		}
		include := q.Get("includeDepartments")
		if include != "" && include != "true" && include != "false" {
			return nil, auth.ErrInvalidInput
		}
		return reads.Applications(ctx, t, g, readmodel.ApplicationFilter{OmitDepartments: include == "false", Scope: q.Get("scope"), Keyword: q.Get("keyword"), Status: q.Get("status"), FromDate: q.Get("fromDate"), ToDate: q.Get("toDate"), DateField: q.Get("dateField"), Department: q.Get("department"), SubmittedFrom: q.Get("submittedFrom"), SubmittedTo: q.Get("submittedTo"), CompletedFrom: q.Get("completedFrom"), CompletedTo: q.Get("completedTo"), Decision: q.Get("decision"), Page: page, PageSize: size})
	})
}

func OrganizationDepartments(service *ApplicationService) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, token, generation string) (any, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		departments, err := service.OrganizationDepartments(ctx, token, generation)
		if err != nil {
			return nil, err
		}
		return gin.H{"departments": departments}, nil
	})
}

func Application(reads ApplicationReader) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		if !identifier.ValidUUID(c.Param("applicationId")) {
			return nil, auth.ErrInvalidInput
		}
		return reads.Application(ctx, t, g, c.Param("applicationId"))
	})
}

type ApplicationReader interface {
	Applications(context.Context, string, string, readmodel.ApplicationFilter) (readmodel.ApplicationPage, error)
	Application(context.Context, string, string, string) (readmodel.ApplicationDetail, error)
}

type ApplicationDraftWriter interface {
	CreateDraft(context.Context, string, string, domaincmd.DraftRequest) (domaincmd.DraftResult, error)
	UpdateDraft(context.Context, string, string, string, domaincmd.DraftRequest) (domaincmd.DraftResult, error)
}

type ApplicationPreviewer interface {
	SequentialApprovalPreview(context.Context, string, string, string, bool) (readmodel.SequentialApprovalPreview, error)
}

// Draft commands share the same strict transport parsing before entering the
// operation transaction. The service owns authorization and value validation.
func Draft(service ApplicationDraftWriter, update bool) gin.HandlerFunc {
	status := 201
	if update {
		status = 200
	}
	return controller.WriteCall(status, func(c *gin.Context, token, generation string) (controller.WriteAction, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		if update && !identifier.ValidUUID(c.Param("applicationId")) {
			return nil, auth.ErrInvalidInput
		}
		input, err := decodeDraftRequest(c, update)
		if err != nil {
			return nil, err
		}

		return func(ctx context.Context) (any, error) {
			if update {
				return service.UpdateDraft(ctx, token, generation, c.Param("applicationId"), domaincmd.DraftRequest{OperationID: input.operationID, ExpectedRevision: input.revision, Values: input.values, WriteContract: input.contract, SelectionProvided: input.selectionProvided, SelectedFlowID: input.selectedFlowID})
			}
			return service.CreateDraft(ctx, token, generation, domaincmd.DraftRequest{OperationID: input.operationID, SourceApplicationID: input.source, Values: input.values, WriteContract: input.contract, SelectionProvided: input.selectionProvided, SelectedFlowID: input.selectedFlowID})
		}, nil
	})
}

type parsedDraft struct {
	contract          string
	selectionProvided bool
	selectedFlowID    *string
	operationID       string
	source            *string
	revision          uint64
	values            draftvalues.Input
}

func decodeDraftRequest(c *gin.Context, update bool) (parsedDraft, error) {
	var result parsedDraft
	contract, err := controller.WriteContract(c)
	if err != nil {
		return result, err
	}
	result.contract = contract
	limit := int64(128 * 1024)
	if contract != "" {
		limit = 64 * 1024
	}
	allowed := []string{"operationId", "values", "selectedFlowId"}
	if update {
		allowed = append(allowed, "expectedRevision")
	} else {
		allowed = append(allowed, "sourceApplicationId")
	}
	fields, err := controller.ReadCommandObject(c, limit, allowed...)
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	raw, provided := fields["selectedFlowId"]
	result.selectionProvided = provided
	if provided {
		if json.Unmarshal(raw, &result.selectedFlowID) != nil {
			return result, auth.ErrInvalidInput
		}
	}
	if contract == domaincmd.MultiFlowWriteContract && !provided {
		return result, auth.ErrInvalidInput
	}
	result.operationID, err = controller.ParseOperationID(fields["operationId"])
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	if raw, exists := fields["sourceApplicationId"]; exists {
		if json.Unmarshal(raw, &result.source) != nil || (result.source != nil && !identifier.ValidUUID(*result.source)) {
			return result, auth.ErrInvalidInput
		}
	}
	if update {
		result.revision, err = controller.ParseRevision(fields["expectedRevision"])
		if err != nil {
			return result, auth.ErrInvalidInput
		}
	}
	result.values, err = decodeDraftMoneyValues(fields["values"])
	if err != nil {
		return result, auth.ErrInvalidInput
	}
	return result, nil
}

func SequentialApprovalPreview(operations ApplicationPreviewer) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, token, generation string) (any, error) {
		q, err := controller.Parameters(c, "context")
		if err != nil {
			return nil, err
		}
		if q.Has("context") && q.Get("context") != "false" {
			return nil, svcshared.ErrReadInvalidInput
		}
		return operations.SequentialApprovalPreview(ctx, token, generation, c.Param("applicationId"), !q.Has("context"))
	})
}

func RestoreApprovalPreview(service *ApplicationService) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, token, generation string) (any, error) {
		if _, err := controller.Parameters(c); err != nil {
			return nil, err
		}
		return service.RestoreApprovalPreview(ctx, token, generation, c.Param("applicationId"), c.Param("previewContextId"))
	})
}

func ProcurementFlowOptions(s *ApplicationService) gin.HandlerFunc {
	return controller.BusinessCall(func(ctx context.Context, c *gin.Context, t, g string) (any, error) {
		keyword, page, size, err := controller.WorkflowSearchPage(c)
		if err != nil {
			return nil, err
		}
		return s.ProcurementFlowOptions(ctx, t, g, keyword, page, size)
	})
}

// 新草稿输入只接受整数分；转换后沿用既有规范化和操作哈希。
func decodeDraftMoneyValues(raw json.RawMessage) (draftvalues.Input, error) {
	values, err := controller.DecodeRequestObject(raw, "title", "purpose", "needDate", "remarks", "lines")
	if err != nil {
		return draftvalues.Input{}, err
	}
	var input draftvalues.Input
	if err := decodeDraftFields(values, map[string]any{
		"title": &input.Title, "purpose": &input.Purpose, "needDate": &input.NeedDate, "remarks": &input.Remarks,
	}); err != nil {
		return draftvalues.Input{}, err
	}
	var lines []json.RawMessage
	if json.Unmarshal(values["lines"], &lines) != nil || lines == nil {
		return draftvalues.Input{}, auth.ErrInvalidInput
	}
	input.Lines = make([]draftvalues.LineInput, len(lines))
	for i, rawLine := range lines {
		line, err := controller.DecodeRequestObject(rawLine, "lineId", "name", "spec", "unit", "quantity", "unitPriceCents")
		if err != nil {
			return draftvalues.Input{}, err
		}
		item := &input.Lines[i]
		var cents *int64
		if err := decodeDraftFields(line, map[string]any{
			"lineId": &item.LineID, "name": &item.Name, "spec": &item.Spec,
			"unit": &item.Unit, "quantity": &item.Quantity, "unitPriceCents": &cents,
		}); err != nil {
			return draftvalues.Input{}, err
		}
		if cents != nil {
			if *cents < 0 || *cents > draftvalues.MaxUnitPriceCents {
				return draftvalues.Input{}, auth.ErrInvalidInput
			}
			price := draftvalues.FormatCents(*cents)
			item.UnitPrice = &price
		}
	}
	return input, nil
}

// decodeDraftFields fills the typed fields already checked against an exact allowlist.
func decodeDraftFields(raw map[string]json.RawMessage, fields map[string]any) error {
	for name, target := range fields {
		if value, ok := raw[name]; ok && json.Unmarshal(value, target) != nil {
			return auth.ErrInvalidInput
		}
	}
	return nil
}
