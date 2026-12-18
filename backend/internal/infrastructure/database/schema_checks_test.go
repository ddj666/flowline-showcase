package database

import (
	"strings"
	"testing"
)

func TestSchemaDrift(t *testing.T) {
	required := requiredColumns()
	var tables []string
	var columns []columnInfo
	for table, names := range required {
		tables = append(tables, table)
		for _, name := range names {
			c := columnInfo{TableName: table, ColumnName: name, IsNullable: "YES"}
			if name == "active_application_id" {
				c.Extra = "STORED GENERATED"
				c.GenerationExpression = "if(status='todo',application_id,null)"
			}
			columns = append(columns, c)
		}
	}
	var constraints []constraintInfo
	for _, k := range requiredConstraints {
		typ := "FOREIGN KEY"
		if strings.HasPrefix(k.ObjectName, "chk_") {
			typ = "CHECK"
		}
		constraints = append(constraints, constraintInfo{k.TableName, k.ObjectName, typ, "YES"})
	}
	if err := validateSchema(required, tables, columns, constraints, requiredIndexes); err != nil {
		t.Fatal(err)
	}
	reject := func(name string, err error) {
		t.Helper()
		if err == nil {
			t.Errorf("accepted %s", name)
		}
	}
	for i, c := range columns {
		if c.ColumnName != "active_application_id" {
			continue
		}
		columns[i].GenerationExpression = "(case when (`status` = _utf8mb4\\'todo\\') then `application_id` else NULL end)"
		if err := validateSchema(required, tables, columns, constraints, requiredIndexes); err != nil {
			t.Fatal(err)
		}
		for _, expr := range []string{"case when status='todo' then id else null end", "case when status<>'todo' then application_id else null end", "case when status='todo' then application_id else id end"} {
			columns[i].GenerationExpression = expr
			reject(expr, validateSchema(required, tables, columns, constraints, requiredIndexes))
		}
		columns[i] = c
	}
	reject("missing table", validateSchema(required, tables[1:], columns, constraints, requiredIndexes))
	reject("missing column", validateSchema(required, tables, columns[1:], constraints, requiredIndexes))
	disabled := append([]constraintInfo(nil), constraints...)
	for i := range disabled {
		if disabled[i].ConstraintType == "CHECK" {
			disabled[i].Enforced = "NO"
			break
		}
	}
	reject("disabled check", validateSchema(required, tables, columns, disabled, requiredIndexes))
	for name, change := range map[string]func(*indexInfo){
		"nonunique":   func(idx *indexInfo) { idx.NonUnique = 1 },
		"wrong order": func(idx *indexInfo) { idx.ColumnList = "node_id,application_id" },
		"wrong table": func(idx *indexInfo) { idx.TableName = "applications" },
	} {
		indexes := append([]indexInfo(nil), requiredIndexes...)
		for i := range indexes {
			if indexes[i].IndexName == "uq_tasks_application_step" {
				change(&indexes[i])
			}
		}
		reject(name, validateSchema(required, tables, columns, constraints, indexes))
	}
	legacy := append([]indexInfo{{TableName: "approval_tasks", IndexName: "uq_tasks_application"}}, requiredIndexes...)
	reject("single task index", validateSchema(required, tables, columns, constraints, legacy))
}
