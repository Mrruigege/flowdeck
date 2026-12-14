package runner

import (
	"context"
	"sync"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
)

// RemoteBridge lets a local-mode core dynamically register/unregister itself as a Personal Local Runner
// against a remote Team Server when the user signs in from the Desktop/Web UI.
type RemoteBridge struct {
	dataDir  string
	registry *executor.Registry

	mu     sync.Mutex
	agent  *Agent
	cancel context.CancelFunc
}

func NewRemoteBridge(dataDir string, reg *executor.Registry) *RemoteBridge {
	return &RemoteBridge{
		dataDir:  dataDir,
		registry: reg,
	}
}

func (b *RemoteBridge) Connect(serverURL, token, name string, tags []string) AgentStatus {
	b.Disconnect()

	b.mu.Lock()
	ctx, cancel := context.WithCancel(context.Background())
	agent := NewAgent(AgentConfig{
		ServerURL: serverURL,
		Token:     token,
		Name:      name,
		Scope:     domain.ScopePersonal,
		Tags:      tags,
		DataDir:   b.dataDir,
	}, b.registry)
	b.agent = agent
	b.cancel = cancel
	b.mu.Unlock()

	go agent.RunWithReconnect(ctx)
	return agent.Status()
}

func (b *RemoteBridge) Disconnect() {
	b.mu.Lock()
	cancel := b.cancel
	b.cancel = nil
	b.agent = nil
	b.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (b *RemoteBridge) Status() AgentStatus {
	b.mu.Lock()
	agent := b.agent
	b.mu.Unlock()
	if agent == nil {
		return AgentStatus{Connected: false}
	}
	return agent.Status()
}
