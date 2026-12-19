package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

var errDirectoryUnavailable = errors.New("directory unavailable")
var errDirectoryInvalid = errors.New("invalid directory")

// openTaskDir keeps both the access and the optional creation behind the same
// symlink-safe os.Root used by the worker, and returns an open directory handle.
func openTaskDir(root *os.Root, rel string, create bool) (*os.File, error) {
	if !filepath.IsLocal(rel) || strings.ContainsRune(rel, 0) {
		return nil, errDirectoryInvalid
	}
	for _, segment := range strings.Split(rel, string(filepath.Separator)) {
		if segment == ".." {
			return nil, errDirectoryInvalid
		}
	}
	if create {
		if err := root.MkdirAll(rel, 0700); err != nil {
			return nil, errDirectoryUnavailable
		}
	}
	dir, err := root.Open(rel)
	if err != nil {
		return nil, errDirectoryUnavailable
	}
	st, err := dir.Stat()
	if err != nil || !st.IsDir() {
		dir.Close()
		return nil, errDirectoryInvalid
	}
	return dir, nil
}
