package contract

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Forwarding declarations stay with the code that passes an error code through.
const forwardDirective = "//flowline:error-forward "

type emittedCodes map[string]bool

type errorScan struct {
	fset       *token.FileSet
	codes      emittedCodes
	bySite     map[string]emittedCodes
	forwards   map[string]bool
	declared   map[string]string
	unresolved []string
}

func newErrorScan() *errorScan {
	return &errorScan{fset: token.NewFileSet(), codes: emittedCodes{}, bySite: map[string]emittedCodes{}, forwards: map[string]bool{}, declared: map[string]string{}}
}

func (scan *errorScan) file(path string, source any) error {
	file, err := parser.ParseFile(scan.fset, path, source, parser.ParseComments)
	if err != nil {
		return err
	}
	pkg := file.Name.Name
	sharedAliases := map[string]bool{}
	controllerAliases := map[string]bool{}
	for _, spec := range file.Imports {
		if spec.Path.Value == `"github.com/ddj666/flowline-showcase/backend/internal/controller"` {
			name := "controller"
			if spec.Name != nil {
				name = spec.Name.Name
			}
			controllerAliases[name] = true
		}
		if spec.Path.Value == `"github.com/ddj666/flowline-showcase/backend/internal/service/shared"` {
			name := "shared"
			if spec.Name != nil {
				name = spec.Name.Name
			}
			sharedAliases[name] = true
		}
	}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		owner := pkg + "." + fn.Name.Name
		if fn.Doc != nil {
			for _, comment := range fn.Doc.List {
				text, ok := strings.CutPrefix(comment.Text, forwardDirective)
				if !ok {
					continue
				}
				parts := strings.Split(text, "|")
				if len(parts) != 3 || parts[0] == "" || parts[1] == "" || parts[2] == "" {
					return fmt.Errorf("%s: invalid error forwarding declaration", scan.fset.Position(comment.Pos()))
				}
				key := owner + "/" + parts[0] + "/" + parts[1]
				if _, exists := scan.declared[key]; exists {
					return fmt.Errorf("%s: duplicate error forwarding declaration", scan.fset.Position(comment.Pos()))
				}
				scan.declared[key] = parts[2]
			}
		}
		assignments := localCodeAssignments(fn.Body)
		ast.Inspect(fn.Body, func(node ast.Node) bool {
			switch expr := node.(type) {
			case *ast.CallExpr:
				sink, index := codeArgument(pkg, expr.Fun, sharedAliases, controllerAliases)
				if index >= 0 && len(expr.Args) > index {
					scan.expression(owner, sink, expr.Args[index], assignments)
				}
			case *ast.CompositeLit:
				sharedError := isSharedName(pkg, expr.Type, "Error", sharedAliases)
				rawMap := isWireMap(expr.Type)
				for _, elt := range expr.Elts {
					field, ok := elt.(*ast.KeyValueExpr)
					if !ok {
						continue
					}
					if name, ok := field.Key.(*ast.Ident); sharedError && ok && name.Name == "Code" {
						scan.expression(owner, "Error.Code", field.Value, assignments)
					}
					if key, ok := literalCode(field.Key); rawMap && ok && key == "code" {
						scan.expression(owner, "stored code", field.Value, assignments)
					}
				}
			}
			return true
		})
	}
	return nil
}

func isWireMap(value ast.Expr) bool {
	switch name := value.(type) {
	case *ast.MapType:
		return true
	case *ast.SelectorExpr:
		return name.Sel.Name == "H" && expressionName(name.X) == "gin"
	}
	return false
}

func isSharedName(pkg string, expr ast.Expr, name string, aliases map[string]bool) bool {
	switch expr := expr.(type) {
	case *ast.Ident:
		return pkg == "shared" && expr.Name == name
	case *ast.SelectorExpr:
		return expr.Sel.Name == name && aliases[expressionName(expr.X)]
	}
	return false
}

func codeArgument(pkg string, fn ast.Expr, aliases, controllerAliases map[string]bool) (string, int) {
	for _, name := range []string{"ServiceError", "DesignFieldError"} {
		if isSharedName(pkg, fn, name, aliases) {
			return name, 0
		}
	}
	switch fn := fn.(type) {
	case *ast.Ident:
		switch {
		case fn.Name == "reject" && fn.Obj != nil && fn.Obj.Kind == ast.Var:
			return "reject closure", 0
		case pkg == "controller" && (fn.Name == "ErrorBody" || fn.Name == "errorBody"):
			return "errorBody", 1
		case pkg == "account" && fn.Name == "sessionRateLimit":
			return fn.Name, 2
		}
	case *ast.SelectorExpr:
		switch {
		case pkg == "application" && fn.Sel.Name == "rejectDraftCommand":
			return fn.Sel.Name, 4
		case fn.Sel.Name == "ErrorBody" && controllerAliases[expressionName(fn.X)]:
			return "errorBody", 1
		case pkg == "approval" && fn.Sel.Name == "rejectDecision":
			return fn.Sel.Name, 4
		case pkg == "flow" && fn.Sel.Name == "rejectInTx":
			return fn.Sel.Name, 4
		}
	}
	return "", -1
}

func localCodeAssignments(body *ast.BlockStmt) map[*ast.Object][]ast.Expr {
	values := map[*ast.Object][]ast.Expr{}
	ast.Inspect(body, func(node ast.Node) bool {
		switch stmt := node.(type) {
		case *ast.AssignStmt:
			for index, lhs := range stmt.Lhs {
				ident, ok := lhs.(*ast.Ident)
				if !ok || ident.Obj == nil {
					continue
				}
				var rhs ast.Expr
				if (stmt.Tok == token.DEFINE || stmt.Tok == token.ASSIGN) && len(stmt.Lhs) == len(stmt.Rhs) {
					rhs = stmt.Rhs[index]
				}
				values[ident.Obj] = append(values[ident.Obj], rhs)
			}
		case *ast.ValueSpec:
			for index, ident := range stmt.Names {
				var rhs ast.Expr
				if len(stmt.Names) == len(stmt.Values) {
					rhs = stmt.Values[index]
				}
				values[ident.Obj] = append(values[ident.Obj], rhs)
			}
		}
		return true
	})
	return values
}

func expressionName(expr ast.Expr) string {
	switch expr := expr.(type) {
	case *ast.Ident:
		return expr.Name
	case *ast.SelectorExpr:
		return expressionName(expr.X) + "." + expr.Sel.Name
	}
	return ""
}

func literalCode(expr ast.Expr) (string, bool) {
	literal, ok := expr.(*ast.BasicLit)
	if !ok || literal.Kind != token.STRING {
		return "", false
	}
	code, err := strconv.Unquote(literal.Value)
	return code, err == nil
}

func (scan *errorScan) expression(owner, sink string, expr ast.Expr, assignments map[*ast.Object][]ast.Expr) {
	forward := owner + "/" + sink + "/" + expressionName(expr)
	if _, allowed := scan.declared[forward]; allowed {
		// Allowed forwarding expressions must still match their original binding.
		if ident, ok := expr.(*ast.Ident); !ok || len(assignments[ident.Obj]) == 0 {
			scan.forwards[forward] = true
			return
		}
	}
	site := owner + "/" + sink
	if !scan.resolve(site, expr, assignments, map[*ast.Object]bool{}) {
		scan.unresolved = append(scan.unresolved, fmt.Sprintf("%s: unresolved code at %s", scan.fset.Position(expr.Pos()), site))
	}
}

func (scan *errorScan) resolve(site string, expr ast.Expr, assignments map[*ast.Object][]ast.Expr, visiting map[*ast.Object]bool) bool {
	if code, ok := literalCode(expr); ok {
		scan.codes[code] = true
		if scan.bySite[site] == nil {
			scan.bySite[site] = emittedCodes{}
		}
		scan.bySite[site][code] = true
		return true
	}
	ident, ok := expr.(*ast.Ident)
	if !ok || ident.Obj == nil || visiting[ident.Obj] || len(assignments[ident.Obj]) == 0 {
		return false
	}
	visiting[ident.Obj] = true
	defer delete(visiting, ident.Obj)
	for _, value := range assignments[ident.Obj] {
		if !scan.resolve(site, value, assignments, visiting) {
			return false
		}
	}
	return true
}

func (scan *errorScan) missingCodes() []string {
	var missing []string
	for _, code := range slices.Sorted(maps.Keys(scan.codes)) {
		if !slices.Contains(publicErrorCodes, code) {
			missing = append(missing, code)
		}
	}
	return missing
}

func loadAPIErrorSources(t *testing.T) *errorScan {
	t.Helper()
	scan := newErrorScan()
	for _, directory := range []string{"../controller", "../service", "../procurement", "../account", "../flow", "../dashboard", "../statistics", "../notification", "../operation"} {
		err := filepath.WalkDir(directory, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			return scan.file(path, nil)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	return scan
}
