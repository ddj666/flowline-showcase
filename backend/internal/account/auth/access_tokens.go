package auth

import (
	"errors"
	jwt "github.com/golang-jwt/jwt/v5"
	"time"

	"github.com/ddj666/flowline-showcase/backend/internal/domain/identifier"
)

const (
	AccessTokenLifetime  = 5 * time.Minute
	MaxAccessTokenLength = 1024
	accessIssuer         = "flowline"
	accessAudience       = "flowline-api"
	accessTokenType      = "at+jwt"
)

var ErrAccessTokenExpired = errors.New("access token expired")

type accessClaims struct {
	SessionID  string `json:"sid"`
	Generation string `json:"environmentGeneration"`
	jwt.RegisteredClaims
}

type AccessTokens struct {
	key    []byte
	parser *jwt.Parser
}

func NewAccessTokens(key []byte) (*AccessTokens, error) {
	if len(key) != 32 {
		return nil, errors.New("access signing key must be exactly 32 bytes")
	}
	return &AccessTokens{
		key: append([]byte(nil), key...),
		parser: jwt.NewParser(jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
			jwt.WithStrictDecoding(), jwt.WithoutClaimsValidation()),
	}, nil
}

func (a *AccessTokens) issue(userID, sessionID, generation string, issuedAt, sessionExpiresAt time.Time) (string, time.Time, error) {
	if a == nil || !validPrincipalID(userID) || !identifier.ValidUUID(sessionID) || !identifier.ValidUUID(generation) {
		return "", time.Time{}, ErrStorageUnavailable
	}
	issuedAt = issuedAt.UTC().Truncate(time.Second)
	expiresAt := issuedAt.Add(AccessTokenLifetime)
	if sessionExpiresAt.Before(expiresAt) {
		expiresAt = sessionExpiresAt.UTC().Truncate(time.Second)
	}
	if !time.Now().Before(expiresAt) {
		return "", time.Time{}, ErrUnauthenticated
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, accessClaims{
		SessionID: sessionID, Generation: generation,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer: accessIssuer, Audience: jwt.ClaimStrings{accessAudience}, Subject: userID,
			IssuedAt: jwt.NewNumericDate(issuedAt), ExpiresAt: jwt.NewNumericDate(expiresAt),
		},
	})
	token.Header["typ"] = accessTokenType
	raw, err := token.SignedString(a.key)
	return raw, expiresAt, err
}

// ValidateRequest runs before business handlers and may request a safe refresh.
func (a *AccessTokens) ValidateRequest(token, generation string) error {
	_, err := a.verify(token, generation, time.Now())
	return err
}

func (a *AccessTokens) ExpiresAt(token, generation string) (time.Time, error) {
	claims, err := a.verify(token, generation, time.Now())
	if err != nil {
		return time.Time{}, err
	}
	return claims.ExpiresAt.Time, nil
}

func (a *AccessTokens) verify(raw, generation string, now time.Time) (accessClaims, error) {
	if a == nil {
		return accessClaims{}, ErrStorageUnavailable
	}
	if raw == "" || len(raw) > MaxAccessTokenLength {
		return accessClaims{}, ErrUnauthenticated
	}
	var claims accessClaims
	token, err := a.parser.ParseWithClaims(raw, &claims, func(token *jwt.Token) (any, error) {
		if token.Method != jwt.SigningMethodHS256 || token.Header["typ"] != accessTokenType {
			return nil, ErrUnauthenticated
		}
		return a.key, nil
	})
	if err != nil || !token.Valid || claims.Issuer != accessIssuer ||
		len(claims.Audience) != 1 || claims.Audience[0] != accessAudience ||
		!validPrincipalID(claims.Subject) || !identifier.ValidUUID(claims.SessionID) || !identifier.ValidUUID(claims.Generation) ||
		claims.IssuedAt == nil || claims.ExpiresAt == nil {
		return accessClaims{}, ErrUnauthenticated
	}
	issued, expires := claims.IssuedAt.Time, claims.ExpiresAt.Time
	if issued.After(now) || !expires.After(issued) || expires.After(issued.Add(AccessTokenLifetime)) ||
		(claims.NotBefore != nil && claims.NotBefore.Time.After(now)) {
		return accessClaims{}, ErrUnauthenticated
	}
	if generation != "" && generation != claims.Generation {
		return accessClaims{}, ErrEnvironmentReset
	}
	if !now.Before(expires) {
		// 仅退出时可用已验签的过期身份匹配刷新凭证，业务鉴权仍返回过期错误。
		return claims, ErrAccessTokenExpired
	}
	return claims, nil
}

func (s *Service) authenticateAccess(token, generation string) (accessClaims, error) {
	claims, err := s.access.verify(token, generation, time.Now())
	if errors.Is(err, ErrAccessTokenExpired) {
		// A token that expires after routing cannot authorize replay of the request.
		return accessClaims{}, ErrUnauthenticated
	}
	return claims, err
}
