// Package jsoncheck checks the structure of JSON without decoding business fields.
package jsoncheck

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

var errInvalidValue = errors.New("invalid JSON value")

// ValidateDocument checks a complete JSON document for duplicate keys and trailing data.
// A maxDepth of zero uses the JSON decoder's own depth limit.
func ValidateDocument(data []byte, maxDepth int) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	if err := ValidateValue(decoder, 0, maxDepth); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		if err == nil {
			return errors.New("trailing JSON value")
		}
		return err
	}
	return nil
}

// ValidateValue consumes one value from a decoder at its given depth.
func ValidateValue(decoder *json.Decoder, depth, maxDepth int) error {
	token, err := decoder.Token()
	if err != nil {
		return err
	}
	delim, compound := token.(json.Delim)
	if !compound {
		return nil
	}
	if maxDepth > 0 && depth >= maxDepth {
		return errInvalidValue
	}
	switch delim {
	case '{':
		seen := map[string]bool{}
		for decoder.More() {
			keyToken, err := decoder.Token()
			if err != nil {
				return err
			}
			key, ok := keyToken.(string)
			if !ok {
				return errInvalidValue
			}
			if seen[key] {
				return fmt.Errorf("duplicate JSON field %q", key)
			}
			seen[key] = true
			if err := ValidateValue(decoder, depth+1, maxDepth); err != nil {
				return err
			}
		}
		closing, err := decoder.Token()
		if err != nil || closing != json.Delim('}') {
			return errInvalidValue
		}
	case '[':
		for decoder.More() {
			if err := ValidateValue(decoder, depth+1, maxDepth); err != nil {
				return err
			}
		}
		closing, err := decoder.Token()
		if err != nil || closing != json.Delim(']') {
			return errInvalidValue
		}
	default:
		return errInvalidValue
	}
	return nil
}
