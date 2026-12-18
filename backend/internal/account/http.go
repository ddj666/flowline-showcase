package account

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	controller "github.com/ddj666/flowline-showcase/backend/internal/controller"
	identitydomain "github.com/ddj666/flowline-showcase/backend/internal/domain/account"

	"github.com/gin-gonic/gin"
)

// 登录请求体只在登录入口使用。
type loginRequest struct {
	Account  string `json:"account"`
	Password string `json:"password"`
}

type SessionService interface {
	Login(context.Context, string, string, auth.Channel) (auth.SessionTokens, error)
	Refresh(ctx context.Context, sessionID, refreshToken, source string, channel auth.Channel) (auth.SessionTokens, error)
	Current(context.Context, string, string) (auth.Session, error)
	Logout(ctx context.Context, sessionID, accessToken, refreshToken string, channel auth.Channel) error
}

type LoginLimiter interface {
	CheckLogin(context.Context, string, string) (time.Duration, error)
}

func Login(service SessionService, limiter LoginLimiter, channel auth.Channel, slots chan struct{}) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		var input loginRequest
		body, err := controller.ReadJSONBody(c, 16*1024)
		if err != nil {
			_ = c.Error(auth.ErrInvalidInput)
			return
		}
		if _, err := controller.DecodeRequestObject(body, "account", "password"); err != nil {
			_ = c.Error(auth.ErrInvalidInput)
			return
		}
		if json.Unmarshal(body, &input) != nil || input.Account == "" || utf8.RuneCountInString(input.Account) > 64 || !identitydomain.ValidPassword(input.Password) {
			_ = c.Error(auth.ErrInvalidInput)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()
		source, err := authSource(c)
		if err != nil || limiter == nil {
			_ = c.Error(auth.ErrTemporarilyUnavailable)
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			c.Header("Retry-After", "1")
			c.JSON(http.StatusTooManyRequests, controller.ErrorBody(c, "LOGIN_BUSY", "Too many concurrent login requests", true))
			return
		}
		wait, err := limiter.CheckLogin(ctx, input.Account, source)
		if err != nil {
			_ = c.Error(auth.ErrTemporarilyUnavailable)
			return
		}
		if wait > 0 {
			sessionRateLimit(c, wait, "LOGIN_RATE_LIMITED", "Too many login attempts")
			return
		}
		result, err := service.Login(ctx, input.Account, input.Password, channel)
		if err != nil {
			_ = c.Error(err)
			return
		}
		writeSessionTokens(c, result, channel)
	}
}

// RequireAccessToken runs before a handler can begin a business write.
func RequireAccessToken(tokens *auth.AccessTokens) gin.HandlerFunc {
	return func(c *gin.Context) {
		err := controller.ValidateAccessHeaders(c, tokens)
		if err == nil {
			c.Next()
			return
		}
		c.Header("Cache-Control", "no-store")
		controller.MarkAccessScope(c)
		_ = c.Error(err)
		c.Abort()
	}
}

func CurrentSession(service SessionService, tokens *auth.AccessTokens) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		token, err := controller.BearerToken(c)
		if err == nil {
			err = tokens.ValidateRequest(token, "")
		}
		if err != nil {
			controller.MarkAccessScope(c)
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()
		result, err := service.Current(ctx, token, "")
		if err != nil {
			_ = c.Error(err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
}

func RequireSessionOrigin(origin string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		values := c.Request.Header.Values("Origin")
		if origin == "" || len(values) != 1 || values[0] != origin {
			c.AbortWithStatusJSON(http.StatusForbidden, controller.ErrorBody(c, "ORIGIN_NOT_ALLOWED", "Request origin is not allowed", false))
			return
		}
		c.Next()
	}
}

func RefreshSession(service SessionService, channel auth.Channel) gin.HandlerFunc {
	return func(c *gin.Context) {
		source, err := authSource(c)
		if err != nil {
			_ = c.Error(err)
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 8*time.Second)
		defer cancel()
		id := c.Param("sessionId")
		result, err := service.Refresh(ctx, id, requestRefreshToken(c, channel), source, channel)
		var limited *auth.RefreshRateLimit
		switch {
		case errors.As(err, &limited):
			sessionRateLimit(c, limited.RetryAfter, "REFRESH_RATE_LIMITED", "Too many refresh attempts")
		case errors.Is(err, auth.ErrRefreshSessionGone):
			if channel == auth.Web {
				clearRefreshCookie(c, id)
			}
			_ = c.Error(auth.ErrUnauthenticated)
		case err != nil:
			_ = c.Error(err)
		default:
			writeSessionTokens(c, result, channel)
		}
	}
}

func Logout(service SessionService, channel auth.Channel) gin.HandlerFunc {
	return func(c *gin.Context) {
		accessToken, _ := controller.BearerToken(c)
		ctx, cancel := context.WithTimeout(c.Request.Context(), 7*time.Second)
		defer cancel()
		id := c.Param("sessionId")
		token := requestRefreshToken(c, channel)
		if err := service.Logout(ctx, id, accessToken, token, channel); err != nil {
			_ = c.Error(err)
			return
		}
		if channel == auth.Web {
			clearRefreshCookie(c, id)
		}
		c.Status(http.StatusNoContent)
	}
}

const refreshCookieName = "flowline_refresh"

func MobileSession(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if len(c.Request.Header.Values("Origin")) > 0 || c.ContentType() != "application/json" || len(c.Request.CookiesNamed(refreshCookieName)) > 0 {
		_ = c.Error(auth.ErrInvalidInput)
		c.Abort()
		return
	}
	c.Next()
}

func requestRefreshToken(c *gin.Context, channel auth.Channel) string {
	if channel == auth.Android {
		body, err := controller.ReadJSONBody(c, 2048)
		if err != nil {
			return ""
		}
		if _, err = controller.DecodeRequestObject(body, "refreshToken"); err != nil {
			return ""
		}
		var input struct {
			Token string `json:"refreshToken"`
		}
		if json.Unmarshal(body, &input) != nil {
			return ""
		}
		return input.Token
	}
	cookies := c.Request.CookiesNamed(refreshCookieName)
	if len(cookies) != 1 {
		return ""
	}
	return cookies[0].Value
}

func writeSessionTokens(c *gin.Context, result auth.SessionTokens, channel auth.Channel) {
	if channel == auth.Android {
		c.JSON(http.StatusOK, struct {
			auth.SessionTokens
			Refresh string `json:"refreshToken"`
		}{result, result.RefreshToken})
		return
	}
	setRefreshCookie(c, result.SessionID, result.RefreshToken, result.SessionExpiresAt, 0)
	// 浏览器先接收新凭证，再解除跨页面的短时等待。此标记不参与认证。
	marker := "flowline_rotating_" + result.SessionID
	if _, err := c.Request.Cookie(marker); err == nil {
		http.SetCookie(c.Writer, &http.Cookie{Name: marker, Path: "/", MaxAge: -1, Secure: true, SameSite: http.SameSiteStrictMode})
	}
	c.JSON(http.StatusOK, result)
}

func clearRefreshCookie(c *gin.Context, id string) {
	setRefreshCookie(c, id, "", time.Unix(1, 0), -1)
}

func setRefreshCookie(c *gin.Context, id, value string, expires time.Time, maxAge int) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name: refreshCookieName, Value: value, Path: "/api/session/" + id + "/",
		HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode,
		Expires: expires.UTC().Truncate(time.Second), MaxAge: maxAge,
	})
}

func authSource(c *gin.Context) (string, error) {
	addr, err := netip.ParseAddrPort(c.Request.RemoteAddr)
	if err != nil {
		return "", auth.ErrTemporarilyUnavailable
	}
	return addr.Addr().Unmap().WithZone("").String(), nil
}

//flowline:error-forward errorBody|code|sessionRateLimit calls
func sessionRateLimit(c *gin.Context, wait time.Duration, code, message string) {
	c.Header("Retry-After", strconv.FormatInt(int64((wait-1)/time.Second+1), 10))
	c.JSON(http.StatusTooManyRequests, controller.ErrorBody(c, code, message, true))
}
