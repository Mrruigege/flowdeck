package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/api"
	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/runner"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func main() {
	executor.EnsureShellPATH()
	cfg := config.Default()
	cfg.ApplyEnv()

	modeFlag := flag.String("mode", string(cfg.Mode), "runtime mode: local | server | runner")
	addrFlag := flag.String("addr", cfg.Addr, "HTTP listen address")
	dataDirFlag := flag.String("data-dir", cfg.DataDir, "data directory for local sqlite and workspaces")
	dbDriverFlag := flag.String("db-driver", cfg.DBDriver, "database driver: sqlite | mysql (mysql recommended for team server)")
	dbDSNFlag := flag.String("db-dsn", cfg.DBDSN, "database DSN (MySQL DSN or SQLite file path)")
	serverURLFlag := flag.String("server-url", cfg.ServerURL, "Team Server URL for runner/hybrid mode")
	tokenFlag := flag.String("token", cfg.RunnerToken, "Bearer token for runner registration")
	runnerNameFlag := flag.String("runner-name", cfg.RunnerName, "Display name of this Runner node")
	runnerTagsFlag := flag.String("runner-tags", strings.Join(cfg.RunnerTags, ","), "Comma-separated routing tags (e.g. local,mac or linux-build,gpu)")
	runnerScopeFlag := flag.String("runner-scope", cfg.RunnerScope, "Runner scope: PERSONAL | TEAM")
	flag.Parse()

	cfg.Mode = config.Mode(*modeFlag)
	cfg.Addr = *addrFlag
	cfg.DataDir = *dataDirFlag
	cfg.DBDriver = strings.ToLower(strings.TrimSpace(*dbDriverFlag))
	cfg.DBDSN = strings.TrimSpace(*dbDSNFlag)
	cfg.ServerURL = strings.TrimRight(strings.TrimSpace(*serverURLFlag), "/")
	cfg.RunnerToken = strings.TrimSpace(*tokenFlag)
	cfg.RunnerName = strings.TrimSpace(*runnerNameFlag)
	cfg.RunnerScope = strings.ToUpper(strings.TrimSpace(*runnerScopeFlag))
	if tagsRaw := strings.TrimSpace(*runnerTagsFlag); tagsRaw != "" {
		parts := strings.Split(tagsRaw, ",")
		tags := make([]string, 0, len(parts))
		for _, p := range parts {
			if t := strings.TrimSpace(p); t != "" {
				tags = append(tags, t)
			}
		}
		if len(tags) > 0 {
			cfg.RunnerTags = tags
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Dedicated Runner Mode (--mode=runner): connects outbound via reverse WebSocket to Team Server Hub.
	if cfg.Mode == config.ModeRunner {
		if cfg.ServerURL == "" {
			log.Fatalf("[flowdeck-runner] --server-url (or FLOWDECK_SERVER_URL) is required in runner mode")
		}
		scope := domain.ScopePersonal
		if cfg.RunnerScope == string(domain.ScopeTeam) {
			scope = domain.ScopeTeam
		}
		agent := runner.NewAgent(runner.AgentConfig{
			ServerURL: cfg.ServerURL,
			Token:     cfg.RunnerToken,
			Name:      cfg.RunnerName,
			Scope:     scope,
			Tags:      cfg.RunnerTags,
			DataDir:   cfg.DataDir,
		}, executor.NewRegistry())
		log.Printf("[flowdeck-runner] connecting to %s as %q (scope=%s, tags=%v)", cfg.ServerURL, cfg.RunnerName, scope, cfg.RunnerTags)
		agent.RunWithReconnect(ctx)
		log.Println("[flowdeck-runner] stopped gracefully.")
		return
	}

	dsn := cfg.DBDSN
	if cfg.DBDriver == "" || cfg.DBDriver == "sqlite" {
		cfg.DBDriver = "sqlite"
		if dsn == "" {
			dsn = filepath.Join(cfg.DataDir, "flowdeck.db")
		}
	}
	db, err := store.Open(cfg.DBDriver, dsn)
	if err != nil {
		log.Fatalf("[flowdeck-core] open database (%s) failed: %v", cfg.DBDriver, err)
	}

	srv := api.NewServer(cfg, db)
	defer srv.Close()
	srv.AutopilotService().StartScheduler(ctx)

	// Optional hybrid auto-connect on startup in local mode when FLOWDECK_SERVER_URL + token are set.
	if cfg.Mode == config.ModeLocal && cfg.ServerURL != "" {
		srv.RemoteBridge().Connect(cfg.ServerURL, cfg.RunnerToken, cfg.RunnerName, cfg.RunnerTags)
		log.Printf("[flowdeck-core] hybrid local runner bridge connecting to %s", cfg.ServerURL)
	}

	httpSrv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
	}

	go func() {
		log.Printf("[flowdeck-core] listening on http://%s (mode=%s, db=%s)", cfg.Addr, cfg.Mode, cfg.DBDriver)
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[flowdeck-core] server failed: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("[flowdeck-core] shutting down gracefully...")
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutCtx)
}
