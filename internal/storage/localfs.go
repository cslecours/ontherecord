package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ReadSeekCloser is satisfied by *os.File and S3 range readers.
type ReadSeekCloser interface {
	io.Reader
	io.Seeker
	io.Closer
}

// Backend defines the pluggable audio object storage interface (LocalFS now, S3/R2 later).
type Backend interface {
	Name() string
	ObjectKey(stationID string, startedAtUTC time.Time, ext string) string
	PutFromFile(ctx context.Context, key string, srcPath string) (sizeBytes int64, sha256Hex string, err error)
	Open(ctx context.Context, key string) (ReadSeekCloser, int64, error)
	Delete(ctx context.Context, key string) error
	UsageBytes(ctx context.Context) (int64, error)
}

// LocalPathProvider is optionally implemented by filesystem-backed storage drivers
// so ffmpeg clip concatenation can read files directly without copying to /tmp.
type LocalPathProvider interface {
	LocalPath(key string) (string, bool)
}

// LocalFS implements Backend on a local filesystem / ZFS dataset.
type LocalFS struct {
	root        string
	stagingPath string
}

// NewLocalFS prepares a local storage backend rooted at root.
func NewLocalFS(root, stagingPath string) (*LocalFS, error) {
	if err := os.MkdirAll(root, 0o755); err != nil {
		return nil, fmt.Errorf("create storage root %q: %w", root, err)
	}
	if stagingPath != "" {
		if err := os.MkdirAll(stagingPath, 0o755); err != nil {
			return nil, fmt.Errorf("create staging dir %q: %w", stagingPath, err)
		}
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	absStaging := ""
	if stagingPath != "" {
		absStaging, _ = filepath.Abs(stagingPath)
	}
	return &LocalFS{root: absRoot, stagingPath: absStaging}, nil
}

func (l *LocalFS) Name() string { return "local" }

func (l *LocalFS) LocalPath(key string) (string, bool) {
	full, err := l.resolvePath(key)
	if err != nil {
		return "", false
	}
	return full, true
}

// ObjectKey builds a deterministic, S3-compatible object key:
// stations/<stationID>/<YYYY>/<MM>/<DD>/<YYYYMMDDTHHMMSSZ>.<ext>
func (l *LocalFS) ObjectKey(stationID string, startedAtUTC time.Time, ext string) string {
	t := startedAtUTC.UTC()
	ext = strings.TrimPrefix(ext, ".")
	if ext == "" {
		ext = "ogg"
	}
	return fmt.Sprintf("stations/%s/%04d/%02d/%02d/%s.%s",
		stationID, t.Year(), t.Month(), t.Day(), t.Format("20060102T150405Z"), ext)
}

func (l *LocalFS) resolvePath(key string) (string, error) {
	clean := filepath.Clean(filepath.FromSlash(key))
	if strings.HasPrefix(clean, "..") || filepath.IsAbs(clean) {
		return "", fmt.Errorf("invalid object key %q", key)
	}
	full := filepath.Join(l.root, clean)
	if !strings.HasPrefix(full, l.root+string(os.PathSeparator)) {
		return "", fmt.Errorf("object key escapes root %q", key)
	}
	return full, nil
}

func (l *LocalFS) PutFromFile(_ context.Context, key string, srcPath string) (int64, string, error) {
	dstPath, err := l.resolvePath(key)
	if err != nil {
		return 0, "", err
	}
	if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
		return 0, "", fmt.Errorf("mkdir for %q: %w", key, err)
	}

	size, sum, err := hashFile(srcPath)
	if err != nil {
		return 0, "", fmt.Errorf("hash staging file: %w", err)
	}

	// Fast path: atomic rename when staging and storage share the same filesystem.
	if err := os.Rename(srcPath, dstPath); err == nil {
		return size, sum, nil
	}

	// Fallback for cross-device move: copy to temp sibling, fsync, rename, delete source.
	tmpDst := dstPath + ".tmp"
	if err := copyFileAtomic(srcPath, tmpDst, dstPath); err != nil {
		return 0, "", err
	}
	_ = os.Remove(srcPath)
	return size, sum, nil
}

func (l *LocalFS) Open(_ context.Context, key string) (ReadSeekCloser, int64, error) {
	full, err := l.resolvePath(key)
	if err != nil {
		return nil, 0, err
	}
	f, err := os.Open(full)
	if err != nil {
		return nil, 0, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, 0, err
	}
	return f, st.Size(), nil
}

func (l *LocalFS) Delete(_ context.Context, key string) error {
	full, err := l.resolvePath(key)
	if err != nil {
		return err
	}
	if err := os.Remove(full); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	// Best-effort cleanup of empty YYYY/MM/DD directories beneath stations/.
	dir := filepath.Dir(full)
	for i := 0; i < 3; i++ {
		if dir == l.root || !strings.HasPrefix(dir, l.root+string(os.PathSeparator)) {
			break
		}
		if err := os.Remove(dir); err != nil {
			break // non-empty
		}
		dir = filepath.Dir(dir)
	}
	return nil
}

func (l *LocalFS) UsageBytes(ctx context.Context) (int64, error) {
	var total int64
	stationsDir := filepath.Join(l.root, "stations")
	if _, err := os.Stat(stationsDir); errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	err := filepath.WalkDir(stationsDir, func(path string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			return nil
		}
		if l.stagingPath != "" && path == l.stagingPath {
			return filepath.SkipDir
		}
		if !d.IsDir() {
			if info, statErr := d.Info(); statErr == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total, err
}

func hashFile(path string) (int64, string, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()

	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func copyFileAtomic(src, tmpDst, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.Create(tmpDst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(tmpDst)
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		_ = os.Remove(tmpDst)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmpDst)
		return err
	}
	return os.Rename(tmpDst, dst)
}
