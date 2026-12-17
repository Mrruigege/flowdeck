//go:build !windows

package executor

import (
	"os/exec"
	"syscall"
	"time"
)

// configureCancelableProcess puts the child CLI in its own process group so cancelling ctx
// terminates both the CLI and any nested tool/shell subprocesses cleanly with zero orphans.
func configureCancelableProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 2 * time.Second
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		// Negative PID signals the entire process group.
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		time.AfterFunc(500*time.Millisecond, func() {
			if cmd.Process != nil {
				_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			}
		})
		return nil
	}
}
