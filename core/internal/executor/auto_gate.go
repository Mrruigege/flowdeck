package executor

import (
	"bufio"
	"context"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"sync"
)

// RunAutoGate executes a shell verification command (e.g., `go test ./...`) in workDir and streams output.
func RunAutoGate(ctx context.Context, command, workDir string, emit func(StreamEvent)) (string, error) {
	command = strings.TrimSpace(command)
	if command == "" {
		return "no command configured", nil
	}
	emit(StreamEvent{
		Type:    "tool_call",
		Content: fmt.Sprintf("执行自动门禁命令: %s", command),
		Meta:    map[string]any{"cmd": command, "workDir": workDir},
	})

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(ctx, "cmd", "/C", command)
	} else {
		cmd = exec.CommandContext(ctx, "sh", "-c", command)
	}
	if strings.TrimSpace(workDir) != "" {
		cmd.Dir = workDir
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return "", err
	}
	if err := cmd.Start(); err != nil {
		return "", err
	}

	var out strings.Builder
	var mu sync.Mutex
	var wg sync.WaitGroup
	wg.Add(2)

	readPipe := func(r interface{ Read([]byte) (int, error) }) {
		defer wg.Done()
		sc := bufio.NewScanner(r)
		sc.Buffer(make([]byte, 0, 32*1024), 1024*1024)
		for sc.Scan() {
			line := sc.Text()
			mu.Lock()
			out.WriteString(line)
			out.WriteByte('\n')
			emit(StreamEvent{Type: "text", Content: line + "\n"})
			mu.Unlock()
		}
	}
	go readPipe(stdout)
	go readPipe(stderr)
	wg.Wait()

	err = cmd.Wait()
	return out.String(), err
}
