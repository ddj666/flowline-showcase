//go:build !windows

package lifecycle

import "errors"

var ErrBusy = errors.New("another operation owns the local lifecycle lock")

func Lock(string) (func(), error) {
	return nil, errors.New("the local installation lifecycle requires Windows")
}
