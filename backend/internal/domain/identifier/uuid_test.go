package identifier_test

import (
	"regexp"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
)

func TestNewV4(t *testing.T) {
	id, err := identifier.NewV4()
	if err != nil {
		t.Fatalf("generate UUID: %v", err)
	}
	const shape = `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
	if !regexp.MustCompile(shape).MatchString(id) || !identifier.ValidUUID(id) {
		t.Fatalf("want RFC 4122 version 4 UUID, got %q", id)
	}
}

func TestValidUUIDShape(t *testing.T) {
	const upper = "ABCDEF01-2345-6789-ABCD-EF0123456789"
	const extraSeparator = "-BCDEF01-2345-6789-ABCD-EF0123456789"
	if !identifier.ValidUUID(upper) || identifier.ValidUUID(extraSeparator) {
		t.Fatal("expected uppercase hexadecimal UUIDs and rejected extra separators")
	}
}
