package application_test

import (
	"slices"
	"testing"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/application"
)

func purchaseInput() application.Input {
	return application.Input{
		Title:    new("采购办公用品"),
		Purpose:  new("日常办公"),
		NeedDate: new("2026-11-25"),
		Lines: []application.LineInput{
			{
				LineID:    "00000000-0000-4000-8000-000000000001",
				Name:      new("打印纸"),
				Unit:      new("包"),
				Quantity:  new(int64(2)),
				UnitPrice: new("12.30"),
			},
			{
				LineID:    "00000000-0000-4000-8000-000000000002",
				Name:      new("标签"),
				Unit:      new("张"),
				Quantity:  new(int64(3)),
				UnitPrice: new("0.07"),
			},
		},
	}
}

func TestNormalizePurchaseAmounts(t *testing.T) {
	values, issues := application.Normalize(purchaseInput())
	if len(issues) != 0 {
		t.Fatalf("normalize complete draft: %+v", issues)
	}
	if len(values.Lines) != 2 {
		t.Fatalf("got %d normalized lines, want 2", len(values.Lines))
	}
	for i, want := range []int64{2460, 21} {
		if got := values.Lines[i].SubtotalCents; got == nil || *got != want {
			t.Errorf("line %d: want %d cents, got %+v", i+1, want, values.Lines[i])
		}
	}
	if values.AmountCents == nil || *values.AmountCents != 2481 {
		t.Fatal("want total of 2481 cents")
	}
	now := time.Date(2026, time.November, 25, 4, 0, 0, 0, time.UTC)
	if issues := application.ValidateSubmissionAt(values, now); len(issues) != 0 {
		t.Fatalf("submit complete draft: %+v", issues)
	}
}

func TestRejectInvalidPurchaseAmounts(t *testing.T) {
	for _, test := range []struct {
		name     string
		price    string
		quantity int64
		field    string
		code     string
	}{
		{"third decimal", "0.001", 2, "lines[0].unitPrice", "invalid_money"},
		{"unit price limit", "1000000", 2, "lines[0].unitPrice", "invalid_money"},
		{"total limit", "999999.99", 101, "lines", "total_out_of_range"},
	} {
		t.Run(test.name, func(t *testing.T) {
			input := purchaseInput()
			input.Lines = input.Lines[:1]
			input.Lines[0].UnitPrice = &test.price
			input.Lines[0].Quantity = &test.quantity
			values, issues := application.Normalize(input)
			if len(issues) != 1 || issues[0].Field != test.field || issues[0].Code != test.code {
				t.Fatalf("want %s on %s, got %+v", test.code, test.field, issues)
			}
			if values.AmountCents != nil {
				t.Errorf("invalid draft has a total: %d", *values.AmountCents)
			}
		})
	}
}

func TestDraftWithoutUnitPriceRequiresCompletionBeforeSubmit(t *testing.T) {
	input := purchaseInput()
	input.Lines[0].UnitPrice = nil
	values, issues := application.Normalize(input)
	if len(issues) != 0 || values.AmountCents != nil {
		t.Fatalf("want a valid draft without a total, got amount %v and issues %+v", values.AmountCents, issues)
	}
	now := time.Date(2026, time.November, 25, 4, 0, 0, 0, time.UTC)
	issues = application.ValidateSubmissionAt(values, now)
	if !slices.ContainsFunc(issues, func(issue application.FieldError) bool {
		return issue.Field == "lines[0].unitPrice" && issue.Code == "required"
	}) {
		t.Fatalf("want required unit price on submission, got %+v", issues)
	}
}
