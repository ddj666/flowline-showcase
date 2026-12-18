package procurement

import (
	"errors"
	"time"

	"github.com/ddj666/flowline-showcase/backend/db/migrations"
	domaincmd "github.com/ddj666/flowline-showcase/backend/internal/domain/command"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/infrastructure/database"
	operationrecord "github.com/ddj666/flowline-showcase/backend/internal/operation/record"
	svcshared "github.com/ddj666/flowline-showcase/backend/internal/service/shared"

	"gorm.io/gorm"
)

func MultiFlowUnavailable() *svcshared.Error {
	return svcshared.ServiceError("FLOW_EXECUTION_UNAVAILABLE", "多流程能力尚未就绪", 409, false, "", "")
}

func NormalizedDraftCommand(c domaincmd.DraftCommand, r domaincmd.DraftRequest) (any, error) {
	if r.WriteContract == "" {
		if r.SelectionProvided || r.SelectedFlowID != nil {
			return nil, svcshared.ServiceError("CONTRACT_VERSION_UNSUPPORTED", "请使用当前写入契约", 409, false, r.OperationID, "")
		}
		return c, nil
	}
	if r.WriteContract != domaincmd.MultiFlowWriteContract {
		return nil, ContractUnsupported()
	}
	if !r.SelectionProvided || (r.SelectedFlowID != nil && !identifier.ValidFlowID(*r.SelectedFlowID)) {
		return nil, svcshared.ErrReadInvalidInput
	}
	return domaincmd.DraftCommandWithSelection(c, r.WriteContract, r.SelectedFlowID), nil
}

func ContractUnsupported() *svcshared.Error {
	return svcshared.ServiceError("CONTRACT_VERSION_UNSUPPORTED", "请刷新后使用当前写入契约", 409, false, "", "")
}

func CheckProcurementContract(tx *gorm.DB, contract string) error {
	if contract != domaincmd.MultiFlowWriteContract {
		return ContractUnsupported()
	}
	schema, err := database.ReadMigrationHeadVersion(tx)
	if err != nil {
		return err
	}
	if schema != migrations.CurrentSchema {
		return MultiFlowUnavailable()
	}
	return nil
}

func RejectProcurementError(now func() time.Time, tx *gorm.DB, generation, userID, operationID string, err error) error {
	var rejection *svcshared.Error
	if errors.As(err, &rejection) && rejection.HTTPStatus < 500 {
		return operationrecord.RejectOperationInTx(now, tx, generation, userID, operationID, rejection)
	}
	return err
}
