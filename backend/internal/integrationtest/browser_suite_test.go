//go:build integration && browser

package integrationtest

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestIsolatedBrowserSuite connects the frontend's Playwright scenario to an isolated Go API.
func TestIsolatedBrowserSuite(t *testing.T) {
	dist := os.Getenv("FLOWLINE_BROWSER_DIST")
	script := os.Getenv("FLOWLINE_BROWSER_SCRIPT")
	output := os.Getenv("FLOWLINE_BROWSER_OUTPUT")
	if !filepath.IsAbs(dist) || !filepath.IsAbs(script) || !filepath.IsAbs(output) {
		t.Fatal("browser suite requires absolute build, script and output paths")
	}
	staticFS := os.DirFS(dist)
	if _, err := fs.Stat(staticFS, "index.html"); err != nil {
		t.Fatal("production build index.html is unavailable")
	}

	server := httptest.NewUnstartedServer(http.NotFoundHandler())
	defer server.Close()
	frontendOrigin := "https://" + server.Listener.Addr().String()
	f := openFixtureWithOrigin(t, frontendOrigin)
	defer auditFixture(t, f.db)
	f.login(t, "applicant")
	static := http.FileServer(http.FS(staticFS))
	index := filepath.Join(dist, "index.html")
	server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			f.router.ServeHTTP(w, r)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if fs.ValidPath(name) {
			if _, err := fs.Stat(staticFS, name); err == nil {
				static.ServeHTTP(w, r)
				return
			}
		}
		if filepath.Ext(name) != "" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, index)
	})
	server.StartTLS()

	command := exec.CommandContext(t.Context(), "node", script)
	command.Env = append(os.Environ(), "FLOWLINE_BROWSER_ORIGIN="+server.URL, "FLOWLINE_BROWSER_PASSWORD="+f.password)
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr
	if err := command.Run(); err != nil {
		t.Fatalf("browser suite: %v", err)
	}
}
