package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type cliConfig struct {
	ServerURL string `json:"serverUrl"`
	Token     string `json:"token,omitempty"`
	Username  string `json:"username,omitempty"`
}

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(1)
	}
	cmd := strings.ToLower(os.Args[1])
	cfg := loadCLIConfig()

	switch cmd {
	case "login":
		cmdLogin(cfg, os.Args[2:])
	case "create":
		cmdCreate(cfg, os.Args[2:])
	case "list":
		cmdList(cfg, os.Args[2:])
	case "promote":
		cmdPromote(cfg, os.Args[2:])
	case "runners":
		cmdRunners(cfg)
	default:
		printUsage()
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`FlowDeck CLI — 快捷需求收口与协同工具

用法:
  flowdeck login   <server-url> <username> <password>
  flowdeck create  "<标题>" [-space personal|team] [-desc "..."] [-repo .] [-run] [-dry-run]
  flowdeck list    [-scope ALL|PERSONAL|TEAM]
  flowdeck promote <requirement-uid>
  flowdeck runners

环境变量:
  FLOWDECK_API_URL   覆盖默认服务端地址（默认 http://127.0.0.1:18420）
  FLOWDECK_TOKEN     覆盖 Bearer Token`)
}

func cmdLogin(cfg cliConfig, args []string) {
	if len(args) < 3 {
		fmt.Fprintln(os.Stderr, "用法: flowdeck login <server-url> <username> <password>")
		os.Exit(1)
	}
	serverURL := strings.TrimRight(args[0], "/")
	var resp struct {
		Token string `json:"token"`
		User  struct {
			Username string `json:"username"`
			Role     string `json:"role"`
		} `json:"user"`
	}
	if err := callAPI(serverURL, "", http.MethodPost, "/api/v1/auth/login", map[string]string{
		"username": args[1],
		"password": args[2],
	}, &resp); err != nil {
		fatalf("登录失败: %v", err)
	}
	cfg.ServerURL = serverURL
	cfg.Token = resp.Token
	cfg.Username = resp.User.Username
	if err := saveCLIConfig(cfg); err != nil {
		fatalf("保存配置失败: %v", err)
	}
	fmt.Printf("已登录 %s (%s, role=%s)\nToken: %s\n", serverURL, resp.User.Username, resp.User.Role, resp.Token)
}

func cmdCreate(cfg cliConfig, args []string) {
	fs := flag.NewFlagSet("create", flag.ExitOnError)
	spaceScope := fs.String("space", "personal", "personal | team")
	desc := fs.String("desc", "", "requirement description")
	repo := fs.String("repo", "", "local git repo path (e.g. .)")
	autoRun := fs.Bool("run", false, "start 3-stage workflow immediately")
	dryRun := fs.Bool("dry-run", false, "run in sandbox dry-run mode")

	// Allow title before flags: `flowdeck create "Title" -space team`
	var title string
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		title = args[0]
		rest = args[1:]
	}
	_ = fs.Parse(rest)
	if title == "" && fs.NArg() > 0 {
		title = strings.Join(fs.Args(), " ")
	}
	if strings.TrimSpace(title) == "" {
		fatalf("请提供需求标题，例如: flowdeck create \"实现 Diff 审阅\"")
	}

	repoPath := strings.TrimSpace(*repo)
	if repoPath == "." {
		if cwd, err := os.Getwd(); err == nil {
			repoPath = cwd
		}
	}

	var spaces []struct {
		UID   string `json:"uid"`
		Scope string `json:"scope"`
	}
	_ = callAPI(cfg.ServerURL, cfg.Token, http.MethodGet, "/api/v1/spaces", nil, &spaces)
	targetScope := strings.ToUpper(*spaceScope)
	spaceUID := ""
	for _, sp := range spaces {
		if sp.Scope == targetScope {
			spaceUID = sp.UID
			break
		}
	}

	var created struct {
		UID   string `json:"uid"`
		Code  string `json:"code"`
		Scope string `json:"scope"`
		Title string `json:"title"`
	}
	if err := callAPI(cfg.ServerURL, cfg.Token, http.MethodPost, "/api/v1/requirements", map[string]any{
		"spaceUid":      spaceUID,
		"title":         title,
		"description":   *desc,
		"sourceType":    "CLI",
		"repoPath":      repoPath,
		"executionMode": map[bool]string{true: "LOCAL", false: "HYBRID"}[targetScope == "PERSONAL"],
	}, &created); err != nil {
		fatalf("创建需求失败: %v", err)
	}
	fmt.Printf("已创建需求 [%s] (%s) uid=%s — %s\n", created.Code, created.Scope, created.UID, created.Title)

	if *autoRun {
		var run struct {
			UID    string `json:"uid"`
			Status string `json:"status"`
			Branch string `json:"branchName"`
		}
		if err := callAPI(cfg.ServerURL, cfg.Token, http.MethodPost, "/api/v1/requirements/"+created.UID+"/runs", map[string]any{
			"templateUid": "wft_mvp_3stage",
			"repoPath":    repoPath,
			"dryRun":      *dryRun,
		}, &run); err != nil {
			fatalf("启动流水线失败: %v", err)
		}
		fmt.Printf("已启动流水线 uid=%s status=%s branch=%s\n", run.UID, run.Status, run.Branch)
	}
}

func cmdList(cfg cliConfig, args []string) {
	fs := flag.NewFlagSet("list", flag.ExitOnError)
	scope := fs.String("scope", "ALL", "ALL | PERSONAL | TEAM")
	_ = fs.Parse(args)

	path := "/api/v1/requirements"
	if s := strings.ToUpper(*scope); s == "PERSONAL" || s == "TEAM" {
		path += "?scope=" + s
	}
	var list []struct {
		UID    string `json:"uid"`
		Code   string `json:"code"`
		Scope  string `json:"scope"`
		Status string `json:"status"`
		Title  string `json:"title"`
	}
	if err := callAPI(cfg.ServerURL, cfg.Token, http.MethodGet, path, nil, &list); err != nil {
		fatalf("查询需求失败: %v", err)
	}
	for _, r := range list {
		fmt.Printf("%-8s %-12s %-9s %-15s %s\n", r.Code, r.UID, r.Scope, r.Status, r.Title)
	}
}

func cmdPromote(cfg cliConfig, args []string) {
	if len(args) < 1 {
		fatalf("用法: flowdeck promote <requirement-uid>")
	}
	var promoted struct {
		UID   string `json:"uid"`
		Code  string `json:"code"`
		Scope string `json:"scope"`
	}
	if err := callAPI(cfg.ServerURL, cfg.Token, http.MethodPost, "/api/v1/requirements/"+args[0]+"/promote", map[string]any{}, &promoted); err != nil {
		fatalf("发布到团队空间失败: %v", err)
	}
	fmt.Printf("已收敛到团队空间: [%s] uid=%s\n", promoted.Code, promoted.UID)
}

func cmdRunners(cfg cliConfig) {
	var list []struct {
		UID           string `json:"uid"`
		Name          string `json:"name"`
		Scope         string `json:"scope"`
		Status        string `json:"status"`
		TagsCSV       string `json:"tagsCsv"`
		OwnerUsername string `json:"ownerUsername"`
	}
	if err := callAPI(cfg.ServerURL, cfg.Token, http.MethodGet, "/api/v1/runners", nil, &list); err != nil {
		fatalf("查询 Runner 列表失败: %v", err)
	}
	if len(list) == 0 {
		fmt.Println("当前暂无已注册的 Runner 节点。")
		return
	}
	for _, r := range list {
		fmt.Printf("%-14s %-8s %-9s owner=%-12s tags=%-16s %s\n", r.UID, r.Status, r.Scope, r.OwnerUsername, r.TagsCSV, r.Name)
	}
}

func callAPI(serverURL, token, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, strings.TrimRight(serverURL, "/")+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	var env struct {
		OK    bool            `json:"ok"`
		Data  json.RawMessage `json:"data"`
		Error string          `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		return fmt.Errorf("HTTP %d: %w", resp.StatusCode, err)
	}
	if !env.OK {
		return fmt.Errorf("%s", env.Error)
	}
	if out != nil && len(env.Data) > 0 {
		return json.Unmarshal(env.Data, out)
	}
	return nil
}

func configPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".flowdeck", "cli.json")
}

func loadCLIConfig() cliConfig {
	cfg := cliConfig{ServerURL: "http://127.0.0.1:18420"}
	if b, err := os.ReadFile(configPath()); err == nil {
		_ = json.Unmarshal(b, &cfg)
	}
	if envURL := strings.TrimSpace(os.Getenv("FLOWDECK_API_URL")); envURL != "" {
		cfg.ServerURL = strings.TrimRight(envURL, "/")
	}
	if envTok := strings.TrimSpace(os.Getenv("FLOWDECK_TOKEN")); envTok != "" {
		cfg.Token = envTok
	}
	return cfg
}

func saveCLIConfig(cfg cliConfig) error {
	p := configPath()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(cfg, "", "  ")
	return os.WriteFile(p, b, 0o600)
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
