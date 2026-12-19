package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	pgUser = "ontherecord"
	pgDB   = "ontherecord"
)

// PostgresManager supervises a bundled or locally installed PostgreSQL 18 cluster
// initialized inside the desktop user's AppData directory.
type PostgresManager struct {
	dirs   AppDirs
	bins   ResolvedBinaries
	logs   *LogRing
	logger func(string)

	mu      sync.Mutex
	running bool
	port    int
	dsn     string
}

func NewPostgresManager(dirs AppDirs, bins ResolvedBinaries, logs *LogRing) *PostgresManager {
	return &PostgresManager{
		dirs: dirs,
		bins: bins,
		logs: logs,
	}
}

func (m *PostgresManager) Start(ctx context.Context, preferredPort int) (string, error) {
	m.mu.Lock()
	if m.running && m.dsn != "" {
		dsn := m.dsn
		m.mu.Unlock()
		return dsn, nil
	}
	m.mu.Unlock()

	if !m.bins.HasManagedPostgres() {
		return "", errors.New("bundled or local PostgreSQL 18 binaries (postgres, initdb, pg_ctl) not found")
	}

	if err := m.dirs.Ensure(); err != nil {
		return "", err
	}

	// Recover cleanly if a previous desktop crash left a stale postmaster.pid.
	if err := m.initClusterIfNeeded(ctx); err != nil {
		return "", err
	}

	port, err := pickPort(preferredPort)
	if err != nil {
		return "", fmt.Errorf("select postgres port: %w", err)
	}

	pgLogPath := filepath.Join(m.dirs.Logs, "postgres.log")
	opts := fmt.Sprintf("-h 127.0.0.1 -p %d -k %s", port, m.dirs.PGSocket)
	if runtime.GOOS == "windows" {
		opts = fmt.Sprintf("-h 127.0.0.1 -p %d", port)
	}

	m.logs.Addf("[postgres] starting PostgreSQL on 127.0.0.1:%d (data=%s)", port, m.dirs.PGData)
	cmd := exec.CommandContext(ctx, m.bins.PGCtl,
		"-D", m.dirs.PGData,
		"-l", pgLogPath,
		"-o", opts,
		"-w",
		"-t", "30",
		"start",
	)
	cmd.Env = m.pgEnv()
	if out, err := cmd.CombinedOutput(); err != nil {
		tail := readLogTail(pgLogPath, 20)
		m.logs.Addf("[postgres] start failed: %v %s", err, strings.TrimSpace(string(out)))
		if tail != "" {
			m.logs.Add("[postgres] " + tail)
		}
		return "", fmt.Errorf("start bundled postgres: %w (%s)", err, strings.TrimSpace(string(out)))
	}

	if err := waitForTCP(ctx, fmt.Sprintf("127.0.0.1:%d", port), 15*time.Second); err != nil {
		_ = m.Stop()
		return "", fmt.Errorf("postgres failed readiness check: %w", err)
	}

	if err := m.ensureDatabase(ctx, port); err != nil {
		_ = m.Stop()
		return "", err
	}

	dsn := fmt.Sprintf("postgres://%s@127.0.0.1:%d/%s?sslmode=disable", pgUser, port, pgDB)
	m.mu.Lock()
	m.running = true
	m.port = port
	m.dsn = dsn
	m.mu.Unlock()

	m.logs.Addf("[postgres] ready on 127.0.0.1:%d", port)
	return dsn, nil
}

func (m *PostgresManager) initClusterIfNeeded(ctx context.Context) error {
	versionFile := filepath.Join(m.dirs.PGData, "PG_VERSION")
	if _, err := os.Stat(versionFile); err == nil {
		return nil
	}
	if err := os.MkdirAll(m.dirs.PGData, 0o700); err != nil {
		return fmt.Errorf("create pgdata dir: %w", err)
	}
	m.logs.Addf("[postgres] initializing new PostgreSQL cluster at %s", m.dirs.PGData)
	cmd := exec.CommandContext(ctx, m.bins.InitDB,
		"-D", m.dirs.PGData,
		"-U", pgUser,
		"--encoding=UTF8",
		"--auth=trust",
		"--no-instructions",
	)
	cmd.Env = m.pgEnv()
	out, err := cmd.CombinedOutput()
	if err != nil {
		m.logs.Addf("[postgres] initdb failed: %s", strings.TrimSpace(string(out)))
		return fmt.Errorf("initdb failed: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (m *PostgresManager) ensureDatabase(ctx context.Context, port int) error {
	if m.bins.CreateDB == "" {
		return nil
	}
	cmd := exec.CommandContext(ctx, m.bins.CreateDB,
		"-h", "127.0.0.1",
		"-p", strconv.Itoa(port),
		"-U", pgUser,
		pgDB,
	)
	cmd.Env = m.pgEnv()
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.ToLower(string(out))
		if strings.Contains(msg, "already exists") {
			return nil
		}
		m.logs.Addf("[postgres] createdb failed: %s", strings.TrimSpace(string(out)))
		return fmt.Errorf("createdb %s: %w: %s", pgDB, err, strings.TrimSpace(string(out)))
	}
	m.logs.Addf("[postgres] created database %q", pgDB)
	return nil
}

func (m *PostgresManager) Stop() error {
	m.mu.Lock()
	wasRunning := m.running
	m.running = false
	m.dsn = ""
	m.mu.Unlock()

	if !wasRunning || m.bins.PGCtl == "" {
		return nil
	}
	m.logs.Add("[postgres] stopping PostgreSQL cleanly")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, m.bins.PGCtl,
		"-D", m.dirs.PGData,
		"-m", "fast",
		"-w",
		"-t", "12",
		"stop",
	)
	cmd.Env = m.pgEnv()
	if out, err := cmd.CombinedOutput(); err != nil {
		m.logs.Addf("[postgres] stop warning: %v %s", err, strings.TrimSpace(string(out)))
		return err
	}
	m.logs.Add("[postgres] stopped")
	return nil
}

func (m *PostgresManager) pgEnv() []string {
	env := append([]string{}, os.Environ()...)
	if m.bins.PGLibDir != "" {
		switch runtime.GOOS {
		case "darwin":
			env = append(env, "DYLD_LIBRARY_PATH="+m.bins.PGLibDir)
		case "linux":
			env = append(env, "LD_LIBRARY_PATH="+m.bins.PGLibDir)
		}
	}
	return env
}

func pickPort(preferred int) (int, error) {
	if preferred > 0 {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", preferred))
		if err == nil {
			_ = ln.Close()
			return preferred, nil
		}
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port, nil
}

func waitForTCP(ctx context.Context, addr string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		conn, err := net.DialTimeout("tcp", addr, 500*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("timed out waiting for %s", addr)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

func readLogTail(path string, maxLines int) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return strings.Join(lines, "\n")
}
