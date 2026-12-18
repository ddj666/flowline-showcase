package logging

import (
	"context"
	"log/slog"
	"regexp"
	"strings"
)

type redactingHandler struct{ next slog.Handler }

func (h redactingHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.next.Enabled(ctx, level)
}
func (h redactingHandler) Handle(ctx context.Context, record slog.Record) error {
	clean := slog.NewRecord(record.Time, record.Level, redactMessage(record.Message), record.PC)
	record.Attrs(func(attr slog.Attr) bool { clean.AddAttrs(redactAttr(attr)); return true })
	return h.next.Handle(ctx, clean)
}
func (h redactingHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	clean := make([]slog.Attr, len(attrs))
	for i, attr := range attrs {
		clean[i] = redactAttr(attr)
	}
	return redactingHandler{next: h.next.WithAttrs(clean)}
}
func (h redactingHandler) WithGroup(name string) slog.Handler {
	return redactingHandler{next: h.next.WithGroup(name)}
}

func NewJSONHandler(w interface{ Write([]byte) (int, error) }) slog.Handler {
	return redactingHandler{next: slog.NewJSONHandler(w, &slog.HandlerOptions{Level: slog.LevelInfo})}
}

func redactAttr(attr slog.Attr) slog.Attr {
	key := strings.ToLower(attr.Key)
	for _, marker := range []string{"password", "token", "authorization", "dsn", "secret", "credential", "payload", "body", "purpose", "opinion", "remarks"} {
		if strings.Contains(key, marker) {
			return slog.String(attr.Key, "[REDACTED]")
		}
	}
	attr.Value = attr.Value.Resolve()
	if attr.Value.Kind() == slog.KindAny {
		return slog.String(attr.Key, "[REDACTED]")
	}
	if attr.Value.Kind() == slog.KindString {
		attr.Value = slog.StringValue(redactMessage(attr.Value.String()))
	}
	if attr.Value.Kind() == slog.KindGroup {
		group := attr.Value.Group()
		for i := range group {
			group[i] = redactAttr(group[i])
		}
		attr.Value = slog.GroupValue(group...)
	}
	return attr
}

// 敏感值模式只替换具体的凭据值，保留事件名、请求编号和业务上下文。
// 整条替换会把“refresh token reuse detected”这类告警也吞掉，排查时只剩占位符。
var sensitiveValuePatterns = []struct {
	pattern     *regexp.Regexp
	replacement string
}{
	{regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`), "Bearer [REDACTED]"},
	{regexp.MustCompile(`(?i)\b(password|passwd|token|secret|credential)\s*([=:])\s*[^\s,;]+`), `${1}${2}[REDACTED]`},
	{regexp.MustCompile(`(?i)\b(password|passwd|token|secret|credential)\s+is\s+[^\s,;]+`), `${1} is [REDACTED]`},
	{regexp.MustCompile(`\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b`), "[REDACTED]"},
	{regexp.MustCompile(`[^\s@:/]+:[^\s@/]+@tcp\(`), "[REDACTED]@tcp("},
}

func redactMessage(message string) string {
	redacted := message
	for _, rule := range sensitiveValuePatterns {
		redacted = rule.pattern.ReplaceAllString(redacted, rule.replacement)
	}
	return redacted
}
