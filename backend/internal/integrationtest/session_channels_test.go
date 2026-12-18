//go:build integration

package integrationtest

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
)

const webPath = "/api/session"
const mobilePath = "/api/mobile/session"

type channelTokens struct {
	session
	ID      string `json:"sessionId"`
	Refresh string `json:"refreshToken"`
	User    struct {
		ID string `json:"id"`
	} `json:"user"`
}

// Exercise the actual router and Redis rotation without relying on a browser cookie jar.
func (f fixture) checkSessionChannels(t *testing.T) {
	credentials := map[string]string{"account": "manager", "password": f.password}
	post := func(t *testing.T, path, source, cookie, bearer string, payload any, want int) channelTokens {
		t.Helper()
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if source != "" {
			req.Header.Set("Origin", source)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "flowline_refresh", Value: cookie})
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		recorder := httptest.NewRecorder()
		f.router.ServeHTTP(recorder, req)
		if recorder.Code != want {
			t.Fatalf("%s: expected %d, got %d", path, want, recorder.Code)
		}
		resp := recorder.Result()
		defer resp.Body.Close()
		mobile := strings.HasPrefix(path, mobilePath+"/")
		if mobile && len(resp.Header.Values("Set-Cookie")) != 0 {
			t.Fatal("mobile response set cookies")
		}
		if want != http.StatusOK {
			return channelTokens{}
		}
		tokens := decodeResponse[channelTokens](t, recorder)
		if !mobile {
			var raw map[string]json.RawMessage
			if json.Unmarshal(recorder.Body.Bytes(), &raw) != nil || raw["refreshToken"] != nil {
				t.Fatal("Web JSON exposed refresh field")
			}
			cookies := resp.Cookies()
			if len(cookies) != 1 || cookies[0].Name != "flowline_refresh" || !cookies[0].Secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Path != webPath+"/"+tokens.ID+"/" {
				t.Fatal("unexpected Web refresh cookie")
			}
			tokens.Refresh = cookies[0].Value
		}
		if !identifier.ValidUUID(tokens.ID) || tokens.AccessToken == "" || tokens.Refresh == "" || tokens.User.ID != "user-manager" || !identifier.ValidUUID(tokens.Generation) {
			t.Fatal("missing or mismatched session identity")
		}
		return tokens
	}
	post(t, webPath+"/login", "", "", "", credentials, 403)
	post(t, webPath+"/login", "https://example.invalid", "", "", credentials, 403)
	post(t, mobilePath+"/login", origin, "", "", credentials, 400)
	post(t, mobilePath+"/login", "", "", "", map[string]string{"account": "manager", "password": "wrong"}, 401)
	for _, first := range []string{"web", "android"} {
		t.Run(first+"-first", func(t *testing.T) {
			web := post(t, webPath+"/login", origin, "", "", credentials, 200)
			mobile := post(t, mobilePath+"/login", "", "", "", credentials, 200)
			if web.ID == mobile.ID || web.Refresh == mobile.Refresh || web.Generation != mobile.Generation {
				t.Fatal("session separation failed")
			}
			mutate := func(base string, s channelTokens, action string, want int) channelTokens {
				t.Helper()
				access := ""
				if action == "logout" {
					access = s.AccessToken
				}
				path := base + "/" + s.ID + "/" + action
				if base == webPath {
					return post(t, path, origin, s.Refresh, access, struct{}{}, want)
				}
				return post(t, path, "", "", access, map[string]string{"refreshToken": s.Refresh}, want)
			}
			post(t, mobilePath+"/"+web.ID+"/refresh", "", web.Refresh, "", struct{}{}, 400)
			for _, action := range []string{"refresh", "logout"} {
				mutate(webPath, mobile, action, 401)
				mutate(mobilePath, web, action, 401)
			}
			post(t, mobilePath+"/"+mobile.ID+"/logout", "", "", web.AccessToken, map[string]string{"refreshToken": mobile.Refresh}, 401)
			post(t, webPath+"/"+mobile.ID+"/logout", origin, "", mobile.AccessToken, struct{}{}, 401)
			post(t, mobilePath+"/"+web.ID+"/logout", "", "", web.AccessToken, struct{}{}, 401)
			rotate := func(base string, s channelTokens) channelTokens {
				next := mutate(base, s, "refresh", 200)
				if next.ID != s.ID || next.Refresh == s.Refresh || next.Generation != s.Generation {
					t.Fatal("rotation did not preserve identity and replace refresh token")
				}
				call[json.RawMessage](t, f, next.session, http.MethodGet, "/api/tasks", nil, 200)
				return next
			}
			revoke := func(base string, s channelTokens) {
				mutate(base, s, "logout", 204)
				call[apiError](t, f, s.session, http.MethodGet, "/api/tasks", nil, 401)
				mutate(base, s, "refresh", 401)
			}
			web = rotate(webPath, web)
			mobile = rotate(mobilePath, mobile)
			if first == "web" {
				revoke(webPath, web)
				revoke(mobilePath, rotate(mobilePath, mobile))
			} else {
				revoke(mobilePath, mobile)
				revoke(webPath, rotate(webPath, web))
			}
		})
	}
}
