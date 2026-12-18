// 流程结构就绪检查和发布版本读取。
package rules

import (
	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	workflow "github.com/ddj666/flowline-showcase/backend/internal/domain/flow"
	flowstore "github.com/ddj666/flowline-showcase/backend/internal/flow/store"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"
	"gorm.io/gorm"
)

// FlowDesignSchema 读取流程设计表结构版本；结构与当前基线不符时返回 409，
// 调用方据此提示「顺序审批配置尚未就绪」。
func FlowDesignSchema(tx *gorm.DB) (int, error) {
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil {
		return 0, svcshared.ErrReadStorageUnavailable
	}
	if schema != migrations.CurrentSchema {
		return 0, svcshared.ServiceError("INVALID_STATE", "顺序审批配置结构尚未就绪", 409, false, "", "")
	}
	return schema, nil
}

// PublishedDesignValues maps a stored row and translates invalid data to a read error.
func PublishedDesignValues(row flowstore.DesignVersion) (workflow.Values, error) {
	values, err := workflow.DecodePublishedValues(workflow.PublishedDefinition{
		NameSnapshot: row.NameSnapshot, DescriptionSnapshot: row.DescriptionSnapshot,
		GraphSnapshot: row.GraphSnapshot, DefinitionSchemaVersion: row.DefinitionSchemaVersion,
		ContentHash: row.ContentHash, AssigneeRule: row.AssigneeRule,
	})
	if err != nil {
		return values, svcshared.ErrReadStorageUnavailable
	}
	return values, nil
}

func SaveFlowCommand(flowID string, request domaincmd.FlowDraftRequest) (domaincmd.FlowDesignCommand, error) {
	command, fields := domaincmd.NormalizeSaveFlowCommand(flowID, request)
	if len(fields) > 0 {
		return command, svcshared.DesignFieldError("INVALID_INPUT", "流程草稿字段不合法", 422, fields)
	}
	return command, nil
}

func CreateFlowCommand(input workflow.Values) (domaincmd.FlowDesignCommand, error) {
	command, fields := domaincmd.NormalizeCreateFlowCommand(input)
	if len(fields) > 0 {
		return command, svcshared.DesignFieldError("INVALID_INPUT", "流程草稿字段不合法", 422, fields)
	}
	return command, nil
}
