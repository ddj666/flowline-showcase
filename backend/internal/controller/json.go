package controller

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"unicode/utf8"

	"github.com/ddj666/flowline-showcase/backend/internal/account/auth"
	"github.com/ddj666/flowline-showcase/backend/internal/jsoncheck"

	"github.com/gin-gonic/gin"
)

// readJSONBody shares transport checks; endpoint-specific limits stay at the caller.
func ReadJSONBody(c *gin.Context, limit int64) ([]byte, error) {
	media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || media != "application/json" {
		return nil, auth.ErrInvalidInput
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, limit))
	if err != nil || !utf8.Valid(body) {
		return nil, auth.ErrInvalidInput
	}
	return body, nil
}

// DecodeRequestObject preserves top-level uniqueness without changing nested field rules.
func DecodeRequestObject(body []byte, allowed ...string) (map[string]json.RawMessage, error) {
	return decodeRequestObject(body, false, allowed...)
}

// ReadCommandObject enforces the transport limit and checks unique keys and depth
// while collecting the allowed top-level fields.
func ReadCommandObject(c *gin.Context, limit int64, allowed ...string) (map[string]json.RawMessage, error) {
	body, err := ReadJSONBody(c, limit)
	if err != nil {
		return nil, err
	}
	return DecodeCommandObject(body, allowed...)
}

// DecodeCommandObject checks a command body that has already passed transport checks.
func DecodeCommandObject(body []byte, allowed ...string) (map[string]json.RawMessage, error) {
	return decodeRequestObject(body, true, allowed...)
}

func decodeRequestObject(body []byte, strict bool, allowed ...string) (map[string]json.RawMessage, error) {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	start, err := decoder.Token()
	if err != nil || start != json.Delim('{') {
		return nil, auth.ErrInvalidInput
	}
	names := Fields(allowed...)
	result := map[string]json.RawMessage{}
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		key, ok := token.(string)
		if !ok || !names[key] {
			return nil, auth.ErrInvalidInput
		}
		if _, exists := result[key]; exists {
			return nil, auth.ErrInvalidInput
		}
		raw, err := readObjectField(decoder, body, strict)
		if err != nil {
			return nil, auth.ErrInvalidInput
		}
		result[key] = raw
	}
	if end, err := decoder.Token(); err != nil || end != json.Delim('}') {
		return nil, auth.ErrInvalidInput
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, auth.ErrInvalidInput
	}
	return result, nil
}

func readObjectField(decoder *json.Decoder, body []byte, strict bool) (json.RawMessage, error) {
	if !strict {
		var raw json.RawMessage
		err := decoder.Decode(&raw)
		return raw, err
	}

	start := decoder.InputOffset()
	// The root object is at depth zero. Read each value at its original depth
	// and keep its bytes for the endpoint's existing field-level decoding.
	if err := jsoncheck.ValidateValue(decoder, 1, MaxCommandJSONDepth); err != nil {
		return nil, err
	}
	_, value, found := bytes.Cut(body[start:decoder.InputOffset()], []byte(":"))
	if !found {
		return nil, auth.ErrInvalidInput
	}
	return bytes.TrimSpace(value), nil
}

func DecodeUniqueObject(raw []byte) (map[string]json.RawMessage, error) {
	var object map[string]json.RawMessage
	if len(raw) == 0 || raw[0] != '{' || json.Unmarshal(raw, &object) != nil || object == nil {
		return nil, auth.ErrInvalidInput
	}
	return object, nil
}

func Fields(names ...string) map[string]bool {
	result := make(map[string]bool, len(names))
	for _, name := range names {
		result[name] = true
	}
	return result
}

const MaxCommandJSONDepth = 16
