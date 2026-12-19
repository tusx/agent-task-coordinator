package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestOpenTaskDir(t *testing.T) {
	home := t.TempDir()
	outside := t.TempDir()
	other := filepath.Join(home, "other")
	if err := os.Mkdir(other, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(home, "escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("other", filepath.Join(home, "inside")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "ordinary"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(home)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, tc := range []struct {
		name, path string
		create     bool
		want       error
	}{
		{"unchanged default", ".", false, nil},
		{"missing without flag", "missing", false, errDirectoryUnavailable},
		{"nested opt-in", "new/inner", true, nil},
		{"existing with flag", "new/inner", true, nil},
		{"safe symlink", "inside/nested", true, nil},
		{"outside symlink", "escape", false, errDirectoryUnavailable},
		{"outside symlink with mkdir", "escape/new", true, errDirectoryUnavailable},
		{"traversal even within home", "new/../other", true, errDirectoryInvalid},
		{"absolute path", outside, true, errDirectoryInvalid},
		{"outside traversal", "../elsewhere", true, errDirectoryInvalid},
		{"file as directory", "ordinary", false, errDirectoryInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, e := openTaskDir(root, tc.path, tc.create)
			if d != nil {
				defer d.Close()
			}
			if !errors.Is(e, tc.want) {
				t.Fatalf("got %v, want %v", e, tc.want)
			}
		})
	}
	if _, e := os.Stat(filepath.Join(outside, "new")); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("created a path outside home")
	}
}
