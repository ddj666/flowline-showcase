// Package envfile 读取本地环境文件，环境变量优先于文件值。
package envfile

import (
	"bufio"
	"errors"
	"os"
	"strconv"
	"strings"
)

var (
	ErrOpen   = errors.New("environment file cannot be opened")
	ErrFormat = errors.New("environment file format is invalid")
	ErrRead   = errors.New("environment file cannot be read")
)

type Values map[string]string

func Read(path string) (Values, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, ErrOpen
	}
	defer file.Close()
	values := Values{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(key) == "" {
			return nil, ErrFormat
		}
		values[strings.TrimSpace(key)] = strings.TrimSpace(value)
	}
	if scanner.Err() != nil {
		return nil, ErrRead
	}
	return values, nil
}

func (v Values) Get(key string) string {
	if value, ok := os.LookupEnv(key); ok {
		return value
	}
	return v[key]
}

// ParsePort uses fallback when the setting is empty and validates an explicit port.
func ParsePort(raw string, fallback int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 65535 {
		return 0, errors.New("invalid port")
	}
	return n, nil
}

func OrDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
