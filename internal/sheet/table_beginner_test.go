package sheet

import (
	"encoding/json"
	"fmt"
	"testing"
)

func TestGenerateBeginnerTableOrdered(t *testing.T) {
	for table := 2; table <= 12; table++ {
		for grade := 1; grade <= 5; grade++ {
			sh, err := GenerateTableMode(table, 4, true, grade, TableModeBeginner)
			if err != nil || sh.Grade != grade || len(sh.Questions) != 4 {
				t.Fatalf("table %d grade %d: %+v, %v", table, grade, sh, err)
			}
			for i, a := range []int{1, 2, 5, 10} {
				q := sh.Questions[i]
				if q.Prompt != fmt.Sprintf("%d × %d", a, table) || q.Op != OpMul || q.answer != whole(a*table) {
					t.Fatalf("table %d grade %d question %d: %+v", table, grade, i, q)
				}
			}
		}
	}
}

func TestGenerateBeginnerTableMixed(t *testing.T) {
	for _, table := range []int{5, 7} {
		for range 10 {
			sh, err := GenerateTableMode(table, 4, false, 3, TableModeBeginner)
			if err != nil {
				t.Fatal(err)
			}
			remaining := map[int]bool{1: true, 2: true, 5: true, 10: true}
			for _, q := range sh.Questions {
				var x, y int
				if _, err := fmt.Sscanf(q.Prompt, "%d × %d", &x, &y); err != nil {
					t.Fatal(err)
				}
				a := x
				if x == table {
					a = y
				}
				if !remaining[a] || (a%2 == 1 && x != table) || (a%2 == 0 && y != table) || q.answer != whole(a*table) || q.Op != OpMul {
					t.Fatalf("table %d: %+v", table, q)
				}
				delete(remaining, a)
			}
			if len(remaining) > 0 {
				t.Fatalf("missing %v", remaining)
			}
		}
	}
}

func TestGenerateTableModeValidation(t *testing.T) {
	for _, tc := range []struct {
		table, count, grade int
		mode                TableMode
	}{
		{7, 0, 3, TableModeBeginner}, {7, 5, 3, TableModeBeginner}, {7, 12, 3, TableModeBeginner}, {7, 24, 3, TableModeBeginner}, {7, 30, 3, TableModeBeginner},
		{7, 4, 3, TableModeFull}, {7, 12, 3, "beginer"}, {1, 4, 3, TableModeBeginner}, {13, 4, 3, TableModeBeginner}, {7, 4, 0, TableModeBeginner}, {7, 4, 6, TableModeBeginner},
	} {
		if _, err := GenerateTableMode(tc.table, tc.count, true, tc.grade, tc.mode); err == nil {
			t.Errorf("accepted %+v", tc)
		}
	}
	if _, err := GenerateTable(7, 4, true, 3); err == nil {
		t.Error("legacy call accepted four")
	}
}

func TestTableModeJSON(t *testing.T) {
	for _, want := range []TableMode{TableModeFull, TableModeBeginner} {
		var mode TableMode
		if err := json.Unmarshal([]byte(fmt.Sprintf("%q", want)), &mode); err != nil || mode != want {
			t.Errorf("mode %q: got %q, %v", want, mode, err)
		}
	}
	for _, raw := range []string{`""`, `"BEGINNER"`, `" "`, `"beginer"`, `null`, `[]`, `{}`, `false`, `4`} {
		var mode TableMode
		if err := json.Unmarshal([]byte(raw), &mode); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}

func TestFullTableModes(t *testing.T) {
	for _, mode := range []TableMode{"", TableModeFull} {
		for _, count := range []int{12, 24} {
			sh, err := GenerateTableMode(7, count, true, 3, mode)
			if err != nil || len(sh.Questions) != count {
				t.Fatalf("mode %q count %d: %+v %v", mode, count, sh, err)
			}
			for i, q := range sh.Questions {
				if q.Prompt != fmt.Sprintf("%d × 7", i%12+1) {
					t.Errorf("question %d: %s", i, q.Prompt)
				}
			}
		}
	}
}

func TestBeginnerTableGrading(t *testing.T) {
	s := NewStore()
	sh, err := GenerateTableMode(7, 4, true, 3, TableModeBeginner)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(sh); err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{3, 5} {
		if _, err := s.Grade(sh.ID, make([]string, n)); err == nil {
			t.Fatalf("accepted %d answers", n)
		}
	}
	results, err := s.Grade(sh.ID, []string{"7", "14", "35", ""})
	if err != nil || len(results) != 4 || !results[0].Right || !results[1].Right || !results[2].Right || results[3].Right || results[3].Correct != "70" || results[3].Given != "" {
		t.Fatalf("grade: %+v %v", results, err)
	}
	if _, ok := s.Peek(sh.ID); ok {
		t.Fatal("sheet not consumed")
	}
}
