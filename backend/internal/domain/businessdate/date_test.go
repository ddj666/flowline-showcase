package businessdate

import (
	"testing"
	"time"
)

func TestCalendar(t *testing.T) {
	now := time.Date(2024, 12, 31, 16, 0, 0, 0, time.UTC)
	if Date(now.Add(-time.Second)) != "2024-12-31" || Date(now) != "2025-01-01" || AddDays(now, -1) != "2024-12-31" {
		t.Fatal("midnight")
	}
	start, end := Bounds(now, 7)
	if Date(start) != "2024-12-26" || Date(end) != "2025-01-02" {
		t.Fatal(start, end)
	}
	for _, v := range []struct{ from, to, a, b string }{
		{"", "", "", ""}, {"2024-02-29", "", "2024-02-29", ""}, {"", "2024-02-29", "", "2024-03-01"}, {"2024-02-29", "2024-02-29", "2024-02-29", "2024-03-01"},
	} {
		a, b, e := Range(v.from, v.to)
		if e != nil || (a == nil) != (v.a == "") || (b == nil) != (v.b == "") || a != nil && Date(*a) != v.a || b != nil && Date(*b) != v.b {
			t.Fatal(v, a, b, e)
		}
	}
	for _, pair := range [][2]string{{"2023-02-29", ""}, {"2024-03-02", "2024-03-01"}} {
		if _, _, e := Range(pair[0], pair[1]); e == nil {
			t.Fatal(pair)
		}
	}
}
