package ptyterm

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/netguard"
	"github.com/creack/pty"
	"github.com/gorilla/websocket"
)

const maxScrollback = 64 * 1024

type wsMsg struct {
	Type string `json:"type"` // input | resize | output | exited
	Data string `json:"data,omitempty"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

type termSession struct {
	uid     string
	workDir string
	cmd     *exec.Cmd
	ptmx    *os.File

	mu         sync.Mutex
	scrollback []byte
	subs       map[chan []byte]struct{}
	closed     bool
}

func (s *termSession) appendScrollback(chunk []byte) {
	s.mu.Lock()
	s.scrollback = append(s.scrollback, chunk...)
	if len(s.scrollback) > maxScrollback {
		s.scrollback = append([]byte(nil), s.scrollback[len(s.scrollback)-maxScrollback:]...)
	}
	subs := make([]chan []byte, 0, len(s.subs))
	for ch := range s.subs {
		subs = append(subs, ch)
	}
	s.mu.Unlock()

	cp := append([]byte(nil), chunk...)
	for _, ch := range subs {
		select {
		case ch <- cp:
		default:
		}
	}
}

func (s *termSession) subscribe() ([]byte, chan []byte, func()) {
	s.mu.Lock()
	hist := append([]byte(nil), s.scrollback...)
	ch := make(chan []byte, 128)
	s.subs[ch] = struct{}{}
	s.mu.Unlock()

	return hist, ch, func() {
		s.mu.Lock()
		delete(s.subs, ch)
		s.mu.Unlock()
	}
}

func (s *termSession) close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	s.mu.Unlock()
	if s.ptmx != nil {
		_ = s.ptmx.Close()
	}
	if s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
}

// Manager manages persistent per-Worktree interactive PTY terminals (preserving scrollback across tab switches).
type Manager struct {
	upgrader websocket.Upgrader
	mu       sync.Mutex
	sessions map[string]*termSession
	starting map[string]chan struct{}
}

func NewManager() *Manager {
	return &Manager{
		upgrader: websocket.Upgrader{
			ReadBufferSize:  8192,
			WriteBufferSize: 8192,
			CheckOrigin:     netguard.CheckWSOrigin,
		},
		sessions: make(map[string]*termSession),
		starting: make(map[string]chan struct{}),
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	list := make([]*termSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		list = append(list, s)
	}
	m.sessions = make(map[string]*termSession)
	m.mu.Unlock()

	for _, s := range list {
		s.close()
	}
}

func (m *Manager) Kill(sessionUID string) {
	m.mu.Lock()
	s := m.sessions[sessionUID]
	delete(m.sessions, sessionUID)
	m.mu.Unlock()
	if s != nil {
		s.close()
	}
}

func (m *Manager) getOrStart(sessionUID, workDir, initialCmd string, extraEnv map[string]string) (*termSession, error) {
	// Serialize per-session startup (B17) so concurrent WebSocket connections never spawn duplicate shells.
	for {
		m.mu.Lock()
		if cur, ok := m.sessions[sessionUID]; ok {
			cur.mu.Lock()
			alive := !cur.closed
			cur.mu.Unlock()
			if alive {
				m.mu.Unlock()
				return cur, nil
			}
			delete(m.sessions, sessionUID)
		}
		if waitCh, busy := m.starting[sessionUID]; busy {
			m.mu.Unlock()
			<-waitCh
			continue
		}
		readyCh := make(chan struct{})
		m.starting[sessionUID] = readyCh
		m.mu.Unlock()
		defer func() {
			m.mu.Lock()
			delete(m.starting, sessionUID)
			close(readyCh)
			m.mu.Unlock()
		}()
		break
	}

	shell := strings.TrimSpace(os.Getenv("SHELL"))
	if shell == "" {
		if _, err := os.Stat("/bin/zsh"); err == nil {
			shell = "/bin/zsh"
		} else {
			shell = "/bin/sh"
		}
	}

	var cmd *exec.Cmd
	if strings.TrimSpace(initialCmd) != "" && initialCmd != "shell" {
		cmd = exec.Command(shell, "-l", "-i", "-c", initialCmd)
	} else {
		cmd = exec.Command(shell, "-l")
	}
	if strings.TrimSpace(workDir) != "" {
		cmd.Dir = workDir
	}
	env := make([]string, 0, len(os.Environ())+len(extraEnv)+3)
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "CLAUDECODE=") || strings.HasPrefix(kv, "CLAUDE_CODE_ENTRYPOINT=") {
			continue
		}
		env = append(env, kv)
	}
	env = append(env,
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"FLOWDECK_SESSION_UID="+sessionUID,
	)
	for k, v := range extraEnv {
		env = append(env, k+"="+v)
	}
	cmd.Env = env

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: 28, Cols: 110})
	if err != nil {
		return nil, err
	}

	ts := &termSession{
		uid:     sessionUID,
		workDir: workDir,
		cmd:     cmd,
		ptmx:    ptmx,
		subs:    make(map[chan []byte]struct{}),
	}

	m.mu.Lock()
	m.sessions[sessionUID] = ts
	m.mu.Unlock()

	go func() {
		buf := make([]byte, 4096)
		for {
			n, rErr := ptmx.Read(buf)
			if n > 0 {
				ts.appendScrollback(buf[:n])
			}
			if rErr != nil {
				if rErr != io.EOF {
					ts.appendScrollback([]byte("\r\n[terminal session ended]\r\n"))
				}
				break
			}
		}
		_ = cmd.Wait()
		ts.mu.Lock()
		ts.closed = true
		ts.mu.Unlock()
		m.mu.Lock()
		if cur, ok := m.sessions[sessionUID]; ok && cur == ts {
			delete(m.sessions, sessionUID)
		}
		m.mu.Unlock()
	}()

	return ts, nil
}

func (m *Manager) HandleWebSocket(w http.ResponseWriter, r *http.Request, sessionUID, workDir, initialCmd string, extraEnv map[string]string) {
	conn, err := m.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	ts, err := m.getOrStart(sessionUID, workDir, initialCmd, extraEnv)
	if err != nil {
		_ = conn.WriteJSON(wsMsg{Type: "output", Data: "\r\n[Failed to start PTY: " + err.Error() + "]\r\n"})
		return
	}

	hist, ch, unsub := ts.subscribe()
	stopWriter := make(chan struct{})
	defer func() {
		close(stopWriter)
		unsub()
	}()

	var writeMu sync.Mutex
	sendOut := func(data []byte) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
		return conn.WriteJSON(wsMsg{Type: "output", Data: string(data)})
	}

	if len(hist) > 0 {
		if err := sendOut(hist); err != nil {
			return
		}
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-stopWriter:
				return
			case chunk, ok := <-ch:
				if !ok {
					return
				}
				if err := sendOut(chunk); err != nil {
					return
				}
			}
		}
	}()

	for {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var msg wsMsg
		if json.Unmarshal(raw, &msg) == nil && msg.Type != "" {
			switch msg.Type {
			case "input":
				_, _ = ts.ptmx.Write([]byte(msg.Data))
			case "resize":
				if msg.Cols > 0 && msg.Rows > 0 {
					_ = pty.Setsize(ts.ptmx, &pty.Winsize{Cols: msg.Cols, Rows: msg.Rows})
				}
			}
		} else {
			_, _ = ts.ptmx.Write(raw)
		}
	}
}
