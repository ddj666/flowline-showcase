package readmodel

import "time"

type PageMeta struct {
	Total         int64     `json:"total"`
	Page          int       `json:"page"`
	PageSize      int       `json:"pageSize"`
	DataUpdatedAt time.Time `json:"dataUpdatedAt"`
}
