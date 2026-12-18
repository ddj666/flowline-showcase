package command_test

import (
	"strings"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/command"
)

func TestNormalizeDecisionOpinion(t *testing.T) {
	for _, test := range []struct {
		name  string
		input string
		want  *string
	}{
		{"trim surrounding whitespace", "  同意采购 \t", new("同意采购")},
		{"blank becomes absent", "  \t", nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := command.NormalizeDecisionOpinion(&test.input)
			if err != nil {
				t.Fatalf("normalize opinion: %v", err)
			}
			if test.want == nil {
				if got != nil {
					t.Fatalf("want absent opinion, got %q", *got)
				}
			} else if got == nil || *got != *test.want {
				t.Errorf("want normalized opinion %q", *test.want)
			}
		})
	}
	t.Run("reject over 500 characters", func(t *testing.T) {
		input := strings.Repeat("购", 501)
		if _, err := command.NormalizeDecisionOpinion(&input); err == nil {
			t.Fatal("expected an error for a 501-character opinion")
		}
	})
}
