// Package businessdate 定义北京时间下的业务日期和左闭右开查询区间。
package businessdate

import (
	"errors"
	"time"
	_ "time/tzdata"
)

var shanghai = func() *time.Location {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		panic(err)
	}
	return loc
}()

func Location() *time.Location    { return shanghai }
func Date(value time.Time) string { return AddDays(value, 0) }
func AddDays(value time.Time, days int) string {
	return value.In(shanghai).AddDate(0, 0, days).Format(time.DateOnly)
}
func Bounds(now time.Time, days int) (time.Time, time.Time) {
	y, m, d := now.In(shanghai).Date()
	today := time.Date(y, m, d, 0, 0, 0, 0, shanghai)
	return today.AddDate(0, 0, 1-days), today.AddDate(0, 0, 1)
}
func Range(from, to string) (start, end *time.Time, err error) {
	if from != "" {
		d, e := time.ParseInLocation(time.DateOnly, from, shanghai)
		if e != nil {
			return nil, nil, e
		}
		start = &d
	}
	if to != "" {
		d, e := time.ParseInLocation(time.DateOnly, to, shanghai)
		if e != nil {
			return nil, nil, e
		}
		d = d.AddDate(0, 0, 1)
		end = &d
	}
	if start != nil && end != nil && !start.Before(*end) {
		return nil, nil, errors.New("invalid date range")
	}
	return start, end, nil
}
