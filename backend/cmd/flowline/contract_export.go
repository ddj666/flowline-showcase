package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"

	"github.com/ddj666/flowline-showcase/backend/internal/contract"
	"github.com/ddj666/flowline-showcase/backend/internal/controller"
	purchase "github.com/ddj666/flowline-showcase/backend/internal/domain/application"
	"github.com/ddj666/flowline-showcase/backend/internal/domain/command"
)

func runContractExport(args []string) int {
	flags := flag.NewFlagSet("contract-export", flag.ContinueOnError)
	dir := flags.String("out", "", "directory to write contract.json and contract.generated.ts")
	if code, ok := parseFlags(flags, args); !ok {
		return code
	}
	if *dir == "" || flags.NArg() != 0 {
		flags.Usage()
		return 2
	}
	if err := export(*dir); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func export(dir string) error {
	errorCodes := contract.PublicErrorCodes()
	slices.Sort(errorCodes)
	values := struct {
		PurchaseLimits     map[string]int64 `json:"purchaseLimits"`
		ReadRevision       string           `json:"readRevision"`
		WriteContract      string           `json:"writeContract"`
		Actions            []string         `json:"operationActions"`
		ErrorCodes         []string         `json:"publicErrorCodes"`
		QueryStatuses      []string         `json:"operationQueryStatuses"`
		WriteErrorStatuses []string         `json:"writeErrorStatuses"`
		ConflictStatuses   []string         `json:"operationConflictStatuses"`
		SuccessStatuses    []string         `json:"writeSuccessStatuses"`
	}{
		PurchaseLimits: map[string]int64{
			"lines": purchase.MaxPurchaseLines, "lineQuantity": purchase.MaxLineQuantity,
			"unitPriceCents": purchase.MaxUnitPriceCents, "amountCents": purchase.MaxPurchaseAmountCents,
		},
		ReadRevision: controller.ReadRevision, WriteContract: command.MultiFlowWriteContract,
		Actions: []string{
			command.CreateDraftAction, command.UpdateDraftAction, command.SubmitAction, command.DecisionAction,
			command.CreateFlowAction, command.SaveFlowDraftAction, command.PublishFlowAction, command.FlowStatusAction,
		},
		ErrorCodes:    errorCodes,
		QueryStatuses: contract.QueryStatuses(), WriteErrorStatuses: contract.WriteErrorStatuses(),
		ConflictStatuses: contract.ConflictStatuses(), SuccessStatuses: contract.SuccessStatuses(),
	}
	data, err := json.MarshalIndent(values, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "contract.json"), append(data, '\n'), 0o644); err != nil {
		return err
	}

	var ts bytes.Buffer
	ts.WriteString("// Generated from the Flowline backend contract.\n")
	for _, item := range []struct {
		name  string
		value any
	}{
		{"READ_REVISION", values.ReadRevision}, {"WRITE_CONTRACT", values.WriteContract},
		{"OPERATION_ACTIONS", values.Actions}, {"PURCHASE_LIMITS", values.PurchaseLimits}, {"PUBLIC_ERROR_CODES", values.ErrorCodes}, {"OPERATION_QUERY_STATUSES", values.QueryStatuses},
		{"WRITE_ERROR_STATUSES", values.WriteErrorStatuses}, {"OPERATION_CONFLICT_STATUSES", values.ConflictStatuses},
		{"WRITE_SUCCESS_STATUSES", values.SuccessStatuses},
	} {
		value, err := json.Marshal(item.value)
		if err != nil {
			return err
		}
		suffix := ""
		switch item.value.(type) {
		case []string, map[string]int64:
			suffix = " as const"
		}
		fmt.Fprintf(&ts, "export const %s = %s%s\n", item.name, value, suffix)
	}
	ts.WriteString("export type OperationAction = (typeof OPERATION_ACTIONS)[number]\n")
	ts.WriteString("export type PublicErrorCode = (typeof PUBLIC_ERROR_CODES)[number]\n")
	ts.WriteString("export type OperationQueryStatus = (typeof OPERATION_QUERY_STATUSES)[number]\n")
	ts.WriteString("export type WriteErrorStatus = (typeof WRITE_ERROR_STATUSES)[number] | (typeof OPERATION_CONFLICT_STATUSES)[number]\n")
	ts.WriteString("export type WriteSuccessStatus = (typeof WRITE_SUCCESS_STATUSES)[number]\n")
	return os.WriteFile(filepath.Join(dir, "contract.generated.ts"), ts.Bytes(), 0o644)
}
