//go:build !windows

package installation

import "os"

func protectFile(path string) error { return os.Chmod(path, 0600) }
