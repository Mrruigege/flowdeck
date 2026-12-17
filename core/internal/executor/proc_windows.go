//go:build windows

package executor

import (
	"os/exec"
	"time"
)

func configureCancelableProcess(cmd *exec.Cmd) {
	cmd.WaitDelay = 2 * time.Second
}
