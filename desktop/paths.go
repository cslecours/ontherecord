package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// ResolvedBinaries holds the discovered executable paths for local mode.
type ResolvedBinaries struct {
	OnTheRecord string `json:"ontherecord"`
	FFmpeg      string `json:"ffmpeg"`
	FFprobe     string `json:"ffprobe"`
	Postgres    string `json:"postgres"`
	InitDB      string `json:"initdb"`
	PGCtl       string `json:"pg_ctl"`
	CreateDB    string `json:"createdb"`
	PGIsReady   string `json:"pg_isready"`
	PGLibDir    string `json:"pg_lib_dir"`
}

// HasManagedPostgres reports whether all binaries required to manage a local
// PostgreSQL 18 cluster are available.
func (b ResolvedBinaries) HasManagedPostgres() bool {
	return b.Postgres != "" && b.InitDB != "" && b.PGCtl != ""
}

// DiscoverBinaries locates bundled, dev-tree, Homebrew, or PATH binaries.
func DiscoverBinaries() ResolvedBinaries {
	exePath, _ := os.Executable()
	exeDir := filepath.Dir(exePath)
	cwd, _ := os.Getwd()
	return discoverBinariesFrom(exeDir, cwd)
}

func discoverBinariesFrom(exeDir, cwd string) ResolvedBinaries {
	binDirs := candidateBinDirs(exeDir, cwd)
	pgDirs := candidatePostgresBinDirs(exeDir, cwd)

	res := ResolvedBinaries{
		OnTheRecord: findExecutable(os.Getenv("ONTHERECORD_BIN"), "ontherecord", binDirs),
		FFmpeg:      findExecutable(os.Getenv("FFMPEG_BIN"), "ffmpeg", binDirs),
		FFprobe:     findExecutable(os.Getenv("FFPROBE_BIN"), "ffprobe", binDirs),
		Postgres:    findExecutable("", "postgres", pgDirs),
		InitDB:      findExecutable("", "initdb", pgDirs),
		PGCtl:       findExecutable("", "pg_ctl", pgDirs),
		CreateDB:    findExecutable("", "createdb", pgDirs),
		PGIsReady:   findExecutable("", "pg_isready", pgDirs),
	}

	if res.Postgres != "" {
		pgRoot := filepath.Dir(filepath.Dir(res.Postgres))
		libDir := filepath.Join(pgRoot, "lib")
		if info, err := os.Stat(libDir); err == nil && info.IsDir() {
			res.PGLibDir = libDir
		}
	}
	return res
}

func candidateBinDirs(exeDir, cwd string) []string {
	var dirs []string
	add := func(p string) {
		if p != "" {
			dirs = append(dirs, filepath.Clean(p))
		}
	}

	if exeDir != "" {
		// macOS .app bundle layout: Contents/MacOS/<exe> -> Contents/Resources/bin
		add(filepath.Join(exeDir, "..", "Resources", "bin"))
		// Windows / Linux bundled layout
		add(filepath.Join(exeDir, "resources", "bin"))
		add(filepath.Join(exeDir, "bin"))
		add(exeDir)
	}
	if cwd != "" {
		// Local repo dev runs (from repo root or desktop/)
		add(filepath.Join(cwd, "dist"))
		add(filepath.Join(cwd, "..", "dist"))
		add(filepath.Join(cwd, "resources", "bin"))
	}
	if runtime.GOOS == "darwin" {
		add("/opt/homebrew/bin")
		add("/usr/local/bin")
	}
	return dirs
}

func candidatePostgresBinDirs(exeDir, cwd string) []string {
	var dirs []string
	add := func(p string) {
		if p != "" {
			dirs = append(dirs, filepath.Clean(p))
		}
	}

	if envDir := strings.TrimSpace(os.Getenv("POSTGRES_BIN_DIR")); envDir != "" {
		add(envDir)
	}
	if exeDir != "" {
		add(filepath.Join(exeDir, "..", "Resources", "postgres", "bin"))
		add(filepath.Join(exeDir, "resources", "postgres", "bin"))
		add(filepath.Join(exeDir, "postgres", "bin"))
	}
	if cwd != "" {
		add(filepath.Join(cwd, "resources", "postgres", "bin"))
		add(filepath.Join(cwd, "desktop", "resources", "postgres", "bin"))
	}
	if runtime.GOOS == "darwin" {
		add("/opt/homebrew/opt/postgresql@18/bin")
		add("/usr/local/opt/postgresql@18/bin")
		add("/Applications/Postgres.app/Contents/Versions/18/bin")
		add("/Applications/Postgres.app/Contents/Versions/latest/bin")
	}
	if runtime.GOOS == "linux" {
		add("/usr/lib/postgresql/18/bin")
	}
	return dirs
}

func findExecutable(override, name string, dirs []string) string {
	if override = strings.TrimSpace(override); override != "" {
		if isExecutableFile(override) {
			return override
		}
	}
	exeName := name
	if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(exeName), ".exe") {
		exeName += ".exe"
	}
	for _, dir := range dirs {
		cand := filepath.Join(dir, exeName)
		if isExecutableFile(cand) {
			return cand
		}
	}
	if found, err := exec.LookPath(exeName); err == nil {
		return found
	}
	return ""
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	if runtime.GOOS == "windows" {
		return true
	}
	return info.Mode()&0o111 != 0
}
