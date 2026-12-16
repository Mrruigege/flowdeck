package executor

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

var pathOnce sync.Once

// EnsureShellPATH augments os.Getenv("PATH") on macOS/Linux so GUI-launched desktop apps
// (like FlowDeck.app from Finder/Dock) can discover locally installed CLIs such as
// claude, codex, gemini, ollama, npx, uvx, node, python3, and git.
func EnsureShellPATH() {
	pathOnce.Do(func() {
		if runtime.GOOS == "windows" {
			return
		}
		var parts []string
		seen := make(map[string]struct{})
		addDir := func(dir string) {
			dir = strings.TrimSpace(dir)
			if dir == "" {
				return
			}
			if _, ok := seen[dir]; ok {
				return
			}
			if st, err := os.Stat(dir); err == nil && st.IsDir() {
				seen[dir] = struct{}{}
				parts = append(parts, dir)
			}
		}

		// 1. Existing PATH first
		for _, p := range filepath.SplitList(os.Getenv("PATH")) {
			addDir(p)
		}

		// 2. Ask the user's login shell for its PATH (short timeout to avoid slow rc stalls)
		shell := strings.TrimSpace(os.Getenv("SHELL"))
		if shell == "" {
			shell = "/bin/zsh"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if out, err := exec.CommandContext(ctx, shell, "-ilc", `printf "%s" "$PATH"`).Output(); err == nil {
			for _, p := range filepath.SplitList(strings.TrimSpace(string(out))) {
				addDir(p)
			}
		} else {
			ctx2, cancel2 := context.WithTimeout(context.Background(), 1500*time.Millisecond)
			defer cancel2()
			if out2, err2 := exec.CommandContext(ctx2, shell, "-lc", `printf "%s" "$PATH"`).Output(); err2 == nil {
				for _, p := range filepath.SplitList(strings.TrimSpace(string(out2))) {
					addDir(p)
				}
			}
		}

		// 3. Common macOS / Linux developer tool locations
		home, _ := os.UserHomeDir()
		common := []string{
			"/opt/homebrew/bin",
			"/opt/homebrew/sbin",
			"/usr/local/bin",
			"/usr/bin",
			"/bin",
			"/usr/sbin",
			"/sbin",
		}
		if home != "" {
			common = append(common,
				filepath.Join(home, ".local", "bin"),
				filepath.Join(home, ".opencode", "bin"),
				filepath.Join(home, ".kimi", "bin"),
				filepath.Join(home, ".cursor", "bin"),
				filepath.Join(home, ".kiro", "bin"),
				filepath.Join(home, ".cargo", "bin"),
				filepath.Join(home, ".volta", "bin"),
				filepath.Join(home, ".bun", "bin"),
				filepath.Join(home, ".npm-global", "bin"),
				filepath.Join(home, "go", "bin"),
				filepath.Join(home, ".fnm", "current", "bin"),
			)
			// Latest nvm / fnm node version bins if present
			for _, glob := range []string{
				filepath.Join(home, ".nvm", "versions", "node", "*", "bin"),
				filepath.Join(home, ".local", "share", "fnm", "node-versions", "*", "installation", "bin"),
				filepath.Join(home, "Library", "Application Support", "fnm", "node-versions", "*", "installation", "bin"),
			} {
				if matches, err := filepath.Glob(glob); err == nil && len(matches) > 0 {
					addDir(matches[len(matches)-1])
				}
			}
		}
		for _, dir := range common {
			addDir(dir)
		}

		if len(parts) > 0 {
			_ = os.Setenv("PATH", strings.Join(parts, string(os.PathListSeparator)))
		}
	})
}

// ProbeOllamaModels queries local Ollama (/api/tags) with a short timeout to list pulled models.
func ProbeOllamaModels() []string {
	baseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("OLLAMA_HOST")), "/")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:11434"
	}
	if !strings.HasPrefix(baseURL, "http://") && !strings.HasPrefix(baseURL, "https://") {
		baseURL = "http://" + baseURL
	}
	client := &http.Client{Timeout: 650 * time.Millisecond}
	resp, err := client.Get(baseURL + "/api/tags")
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	var payload struct {
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil
	}
	out := make([]string, 0, len(payload.Models))
	for _, m := range payload.Models {
		if n := strings.TrimSpace(m.Name); n != "" {
			out = append(out, n)
		}
	}
	return out
}
