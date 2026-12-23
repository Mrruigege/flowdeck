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
	"github.com/Mrruigege/flowdeck/core/internal/executor"
	"github.com/Mrruigege/flowdeck/core/internal/store"
)

func main() {
	executor.EnsureShellPATH()
	cfg := config.Default()
	cfg.ApplyEnv()

	_ = flag.String("mode", string(cfg.Mode), "runtime mode (local)")
	addrFlag := flag.String("addr", cfg.Addr, "HTTP listen address")
	dataDirFlag := flag.String("data-dir", cfg.DataDir, "data directory for local sqlite and workspaces")
	dbDSNFlag := flag.String("db-dsn", cfg.DBDSN, "SQLite database file path")
	flag.Parse()

	cfg.Mode = config.ModeLocal
	cfg.Addr = *addrFlag
	cfg.DataDir = *dataDirFlag
	cfg.DBDSN = strings.TrimSpace(*dbDSNFlag)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dsn := cfg.DBDSN
	if dsn == "" {
		dsn = filepath.Join(cfg.DataDir, "flowdeck.db")
	}
	db, err := store.OpenSQLite(dsn)
	if err != nil {
		log.Fatalf("[flowdeck-core] open sqlite failed: %v", err)
	}

	srv := api.NewServer(cfg, db)
	defer srv.Close()
	srv.AutopilotService().StartScheduler(ctx)

	httpSrv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("[flowdeck-core] listening on http://%s (local sqlite)", cfg.Addr)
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
