// submission.go 定义采购申请草稿值的解码、规范化与提交前校验。
// 关键不变量：金额统一以「分」的 int64 表示（最多两位小数，总价上限
// 99999999.99）；行项目不超过 50 条且 lineId 唯一；NeedDate 不得早于上海时区的今天。
package application

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/businessdate"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
	"github.com/ddj666/flowline-showcase/backend/internal/jsoncheck"
)

const (
	MaxPurchaseLines       = 50
	MaxLineQuantity        = 9_999
	MaxUnitPriceCents      = 99_999_999
	MaxPurchaseAmountCents = 9_999_999_999
)

func ApplicationNumber(createdAt time.Time, sequence uint64) string {
	return fmt.Sprintf("CG-%s-%06d", createdAt.In(businessdate.Location()).Format("20060102"), sequence)
}

// ValidateSubmissionAt 校验提交所需字段是否完整有效；now 用于判定
// 申报日期不得早于上海时区的当天。
func ValidateSubmissionAt(v Values, now time.Time) []FieldError {
	var out []FieldError
	for _, f := range []struct {
		name  string
		value *string
	}{{"title", v.Title}, {"purpose", v.Purpose}, {"needDate", v.NeedDate}} {
		if f.value == nil || strings.TrimSpace(*f.value) == "" {
			out = append(out, FieldError{Field: f.name, Code: "required", Message: "is required"})
		}
	}
	if v.NeedDate != nil {
		today := businessdate.Date(now)
		if *v.NeedDate < today {
			out = append(out, FieldError{Field: "needDate", Code: "past_date", Message: "must not be earlier than today in Asia/Shanghai"})
		}
	}
	if len(v.Lines) < 1 {
		out = append(out, FieldError{Field: "lines", Code: "required", Message: "must contain at least one line"})
	}
	for i, l := range v.Lines {
		p := fmt.Sprintf("lines[%d].", i)
		if l.Name == nil {
			out = append(out, FieldError{Field: p + "name", Code: "required", Message: "is required"})
		}
		if l.Unit == nil {
			out = append(out, FieldError{Field: p + "unit", Code: "required", Message: "is required"})
		}
		if l.Quantity == nil {
			out = append(out, FieldError{Field: p + "quantity", Code: "required", Message: "is required"})
		}
		if l.UnitPrice == nil {
			out = append(out, FieldError{Field: p + "unitPrice", Code: "required", Message: "is required"})
		}

	}
	// 总额只能由服务端根据完整行项目计算，客户端传入的金额不参与判定。
	if v.AmountCents == nil {
		out = append(out, FieldError{Field: "lines", Code: "incomplete", Message: "all line quantities and prices are required"})
	}
	return append(out, DuplicateLineFields(v)...)
}

// DuplicateLineFields checks the identity of complete draft lines.
func DuplicateLineFields(v Values) []FieldError {
	var out []FieldError
	seen := map[[3]string]bool{}
	for i, l := range v.Lines {
		p := fmt.Sprintf("lines[%d].", i)
		if l.Name != nil && l.Unit != nil {
			key := [3]string{
				lineIdentity(*l.Name),
				lineIdentity(submissionString(l.Spec)),
				lineIdentity(*l.Unit),
			}
			if seen[key] {
				out = append(out, FieldError{Field: p + "name", Code: "duplicate_line", Message: "same name, specification, and unit must be combined"})
			}
			seen[key] = true
		}
	}
	return out
}

func lineIdentity(value string) string {
	return strings.Map(func(letter rune) rune {
		if letter >= 'A' && letter <= 'Z' {
			return letter + 'a' - 'A'
		}
		return letter
	}, strings.TrimSpace(value))
}

func submissionString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// Package application parses and canonicalizes draft application values.

// Input 是解码后的原始草稿输入，所有文本字段都允许为空。
type Input struct {
	Title    *string     `json:"title"`
	Purpose  *string     `json:"purpose"`
	NeedDate *string     `json:"needDate"`
	Remarks  *string     `json:"remarks"`
	Lines    []LineInput `json:"lines"`
}

// LineInput 是原始行项目输入，金额以字符串形式接收、由 Normalize 解析。
type LineInput struct {
	LineID    string  `json:"lineId"`
	Name      *string `json:"name"`
	Spec      *string `json:"spec"`
	Unit      *string `json:"unit"`
	Quantity  *int64  `json:"quantity"`
	UnitPrice *string `json:"unitPrice"`
}

// Values 是规范化后的草稿值；AmountCents 由服务端根据行项目汇总计算。
type Values struct {
	Title       *string `json:"title"`
	Purpose     *string `json:"purpose"`
	NeedDate    *string `json:"needDate"`
	Remarks     *string `json:"remarks"`
	Lines       []Line  `json:"lines"`
	AmountCents *int64  `json:"-"`
}

// Line 是规范化后的行项目，同时保留规范化金额文本与分单位整数。
type Line struct {
	LineID         string  `json:"lineId"`
	Name           *string `json:"name"`
	Spec           *string `json:"spec"`
	Unit           *string `json:"unit"`
	Quantity       *int64  `json:"quantity"`
	UnitPrice      *string `json:"unitPrice"`
	UnitPriceCents *int64  `json:"-"`
	SubtotalCents  *int64  `json:"-"`
}

// FieldError 是提交或草稿保存时的字段级校验错误。
type FieldError struct {
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// DecodeJSON rejects malformed UTF-8, duplicate keys, unknown fields, wrong
// JSON types, trailing data, and a missing or null lines member.
func DecodeJSON(data []byte) (Input, error) {
	var input Input
	if !utf8.Valid(data) {
		return input, errors.New("request JSON is not valid UTF-8")
	}
	if err := jsoncheck.ValidateDocument(data, 0); err != nil {
		return input, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&input); err != nil {
		return input, err
	}
	var object map[string]json.RawMessage
	if err := json.Unmarshal(data, &object); err != nil {
		return input, err
	}
	raw, ok := object["lines"]
	if !ok || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return input, errors.New("lines is required and must be an array")
	}
	if input.Lines == nil {
		return input, errors.New("lines must be an array")
	}
	return input, nil
}

// Normalize 清洗并校验草稿值，返回规范化结果与字段错误；
// 空字符串会归一为 nil，金额与总额只在行项目完整时才会计算。
func Normalize(in Input) (Values, []FieldError) {
	out := Values{Title: in.Title, Purpose: in.Purpose, NeedDate: in.NeedDate, Remarks: in.Remarks, Lines: make([]Line, 0, len(in.Lines))}
	var errs []FieldError
	if in.Lines == nil {
		errs = append(errs, FieldError{"lines", "required", "must be an array"})
	}
	validateText := func(field string, value **string, max int, trim bool) {
		if *value == nil {
			return
		}
		s := **value
		if !utf8.ValidString(s) {
			errs = append(errs, FieldError{field, "invalid_utf8", "must be valid UTF-8"})
			*value = nil
			return
		}
		if strings.IndexByte(s, 0) >= 0 {
			errs = append(errs, FieldError{field, "invalid_value", "NUL is not allowed"})
			*value = nil
			return
		}
		if trim {
			s = strings.TrimSpace(s)
			if s == "" {
				*value = nil
				return
			}
		} else if strings.TrimSpace(s) == "" {
			*value = nil
			return
		}
		if utf8.RuneCountInString(s) > max {
			errs = append(errs, FieldError{field, "too_long", fmt.Sprintf("must be at most %d Unicode code points", max)})
			return
		}
		*value = &s
	}
	validateText("title", &out.Title, 100, true)
	validateText("purpose", &out.Purpose, 500, true)
	validateText("remarks", &out.Remarks, 1000, true)
	if out.NeedDate != nil {
		if strings.IndexByte(*out.NeedDate, 0) >= 0 {
			errs = append(errs, FieldError{"needDate", "invalid_date", "must be a real YYYY-MM-DD date"})
			out.NeedDate = nil
		} else if t, err := time.Parse("2006-01-02", *out.NeedDate); err != nil || t.Year() < 1 || t.Format("2006-01-02") != *out.NeedDate {
			errs = append(errs, FieldError{"needDate", "invalid_date", "must be a real YYYY-MM-DD date"})
		}
	}
	// 行项目上限 50；超出时直接报错，不做静默截断。
	if len(in.Lines) > MaxPurchaseLines {
		errs = append(errs, FieldError{"lines", "too_many", fmt.Sprintf("must contain at most %d lines", MaxPurchaseLines)})
	}
	seen := map[string]bool{}
	complete := len(in.Lines) > 0
	var total int64
	for i, src := range in.Lines {
		prefix := fmt.Sprintf("lines[%d].", i)
		line := Line{LineID: src.LineID, Name: src.Name, Spec: src.Spec, Unit: src.Unit, Quantity: src.Quantity}
		if !identifier.ValidUUID(src.LineID) {
			errs = append(errs, FieldError{prefix + "lineId", "invalid_uuid", "must be a UUID"})
		}
		key := strings.ToLower(src.LineID)
		if seen[key] {
			errs = append(errs, FieldError{prefix + "lineId", "duplicate", "line IDs must be unique"})
		}
		seen[key] = true
		validateText(prefix+"name", &line.Name, 100, true)
		validateText(prefix+"spec", &line.Spec, 100, true)
		validateText(prefix+"unit", &line.Unit, 10, true)
		if src.Quantity != nil && (*src.Quantity < 1 || *src.Quantity > MaxLineQuantity) {
			errs = append(errs, FieldError{prefix + "quantity", "out_of_range", fmt.Sprintf("must be an integer from 1 to %d", MaxLineQuantity)})
			line.Quantity = nil
		}
		if src.UnitPrice != nil {
			cents, canonical, ok := parsePrice(*src.UnitPrice)
			if !ok {
				errs = append(errs, FieldError{prefix + "unitPrice", "invalid_money", "must be a non-negative decimal with at most two places and at most " + FormatCents(MaxUnitPriceCents)})
			} else {
				line.UnitPrice = &canonical
				line.UnitPriceCents = &cents
			}
		}
		if line.Quantity == nil || line.UnitPriceCents == nil {
			complete = false
		} else {
			// 先做乘法溢出检查，再累加总额，避免 int64 截断产生错误金额。
			if *line.Quantity != 0 && *line.UnitPriceCents > math.MaxInt64 / *line.Quantity {
				errs = append(errs, FieldError{prefix + "unitPrice", "overflow", "line amount overflows"})
				complete = false
			} else {
				sub := *line.Quantity * *line.UnitPriceCents
				line.SubtotalCents = &sub
				if sub > math.MaxInt64-total {
					errs = append(errs, FieldError{"lines", "overflow", "total amount overflows"})
					complete = false
				} else {
					total += sub
				}
			}
		}
		out.Lines = append(out.Lines, line)
	}
	if total > MaxPurchaseAmountCents {
		errs = append(errs, FieldError{"lines", "total_out_of_range", "total must not exceed " + FormatCents(MaxPurchaseAmountCents)})
	} else if complete {
		out.AmountCents = &total
	}
	return out, errs
}

// parsePrice 解析非负金额字符串，返回分单位值、规范化文本与是否合法。
func parsePrice(s string) (int64, string, bool) {
	if s == "" {
		return 0, "", false
	}
	parts := strings.Split(s, ".")
	if len(parts) > 2 || len(parts[0]) == 0 {
		return 0, "", false
	}
	if len(parts[0]) > 1 && parts[0][0] == '0' {
		return 0, "", false
	}
	for _, r := range parts[0] {
		if r < '0' || r > '9' {
			return 0, "", false
		}
	}
	fraction := ""
	if len(parts) == 2 {
		fraction = parts[1]
		if len(fraction) < 1 || len(fraction) > 2 {
			return 0, "", false
		}
		for _, r := range fraction {
			if r < '0' || r > '9' {
				return 0, "", false
			}
		}
	}
	whole, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || whole > MaxUnitPriceCents/100 {
		return 0, "", false
	}
	frac := int64(0)
	if len(fraction) > 0 {
		f := fraction
		if len(f) == 1 {
			f += "0"
		}
		v, _ := strconv.ParseInt(f, 10, 64)
		frac = v
	}
	cents := whole*100 + frac
	if cents > MaxUnitPriceCents {
		return 0, "", false
	}
	canonical := strconv.FormatInt(whole, 10)
	if frac != 0 {
		if frac%10 == 0 {
			canonical += fmt.Sprintf(".%d", frac/10)
		} else {
			canonical += fmt.Sprintf(".%02d", frac)
		}
	}
	return cents, canonical, true
}

func FormatCents(cents int64) string { return fmt.Sprintf("%d.%02d", cents/100, cents%100) }
