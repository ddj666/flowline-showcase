package notification

import "testing"

func TestSameEvent(t *testing.T) {
	event := Event{
		SchemaVersion:            2,
		EventID:                  "event",
		Generation:               "generation",
		EventType:                "task.activated",
		ApplicationID:            "application",
		TaskID:                   "task",
		RecipientID:              "recipient",
		OccurredAt:               "2026-12-04T08:00:00.1Z",
		SourceApplicationEventID: "source",
	}
	tests := []struct {
		name   string
		change func(*Event)
		want   bool
	}{
		{name: "same event", change: func(*Event) {}, want: true},
		{name: "same instant with fractional padding", change: func(e *Event) { e.OccurredAt = "2026-12-04T08:00:00.100Z" }, want: true},
		{name: "different instant", change: func(e *Event) { e.OccurredAt = "2026-12-04T08:00:00.2Z" }},
		{name: "different schema", change: func(e *Event) { e.SchemaVersion++ }},
		{name: "different event ID", change: func(e *Event) { e.EventID = "other" }},
		{name: "different generation", change: func(e *Event) { e.Generation = "other" }},
		{name: "different event type", change: func(e *Event) { e.EventType = "application.approved" }},
		{name: "different application", change: func(e *Event) { e.ApplicationID = "other" }},
		{name: "different task", change: func(e *Event) { e.TaskID = "other" }},
		{name: "different recipient", change: func(e *Event) { e.RecipientID = "other" }},
		{name: "different source", change: func(e *Event) { e.SourceApplicationEventID = "other" }},
		{name: "invalid timestamp", change: func(e *Event) { e.OccurredAt = "invalid" }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			other := event
			tt.change(&other)
			if SameEvent(event, other) != tt.want || SameEvent(other, event) != tt.want {
				t.Fatalf("comparison result differs from %t", tt.want)
			}
		})
	}
}
