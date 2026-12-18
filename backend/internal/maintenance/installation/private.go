// 随机值生成与受保护文件写入，配合平台文件权限实现。
package installation

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
)

func secret() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// Keep the existing installation password format, including password-policy classes.
func accountSecret() (string, error) {
	value, err := secret()
	if err != nil {
		return "", err
	}
	return "Aa1_" + value[:60], nil
}

// privateWrite 以 0600 权限写文件：非独占时先写临时文件再 rename，保证原子性；
// exclusive=true 时要求目标不存在，用于防止覆盖既有密钥或回执。
func privateWrite(path string, data []byte, exclusive bool) error {
	if !exclusive {
		suffix, err := secret()
		if err != nil {
			return err
		}
		temporary := path + ".tmp-" + suffix[:16]
		if err = privateWrite(temporary, data, true); err != nil {
			return err
		}
		defer os.Remove(temporary)
		return os.Rename(temporary, path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	flags := os.O_WRONLY | os.O_CREATE
	flags |= os.O_EXCL
	f, err := os.OpenFile(path, flags, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = protectFile(path); err != nil {
		return err
	}
	if _, err = f.Write(data); err != nil {
		return err
	}
	return f.Sync()
}
