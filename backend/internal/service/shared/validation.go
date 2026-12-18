// 查询参数校验与业务日期区间。
package shared

import (
	"github.com/ddj666/flowline-showcase/backend/internal/domain/businessdate"
	"time"
	"unicode/utf8"
)

// OneOf 判断 v 是否属于白名单；用于查询参数的枚举校验。
func OneOf(v string, allowed ...string) bool {
	for _, x := range allowed {
		if v == x {
			return true
		}
	}
	return false
}

// ValidatePage 校验分页参数，页大小只允许 10/20/50 三档。
func ValidatePage(page, size int) (int, int, error) {
	if page < 1 || (size != 10 && size != 20 && size != 50) {
		return 0, 0, ErrReadInvalidInput
	}
	return page, size, nil
}

// ValidatePageForOffset 校验分页参数，并确保页码与页大小的乘积可用 int 表示。
func ValidatePageForOffset(page, size int) error {
	if _, _, err := ValidatePage(page, size); err != nil {
		return err
	}
	if page > int(^uint(0)>>1)/size {
		return ErrReadInvalidInput
	}
	return nil
}

// ValidateText 校验文本是合法 UTF-8 且字符数不超过上限（按 rune 计）。
func ValidateText(value string, max int) bool {
	return utf8.ValidString(value) && utf8.RuneCountInString(value) <= max
}

// DateRange 把 yyyy-MM-dd 的起止日期解析为上海时区的半开区间 [start, end)。
// 结束日期会加一天作为排他上界，便于 SQL 直接用 `< end` 过滤。
func DateRange(from, to string) (*time.Time, *time.Time, error) {
	start, end, err := businessdate.Range(from, to)
	if err != nil {
		return nil, nil, ErrReadInvalidInput
	}
	return start, end, nil
}

// ClampPage finds the last page for a validated page size.
func ClampPage(page, size int, total int64) int {
	if total == 0 {
		return 1
	}
	last := (total-1)/int64(size) + 1
	if int64(page) > last {
		return int(last)
	}
	return page
}
