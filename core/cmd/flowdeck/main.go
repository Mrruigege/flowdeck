package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(1)
	}
	cmd := strings.ToLower(os.Args[1])
	baseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("FLOWDECK_API_URL")), "/")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:18420"
	}

	switch cmd {
	case "create":
		cmdCreate(baseURL, os.Args[2:])
	case "list":
		cmdList(baseURL)
	default:
		printUsage()
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`FlowDeck CLI — 本地需求与多 Agent 流水线快捷工具

用法:
  flowdeck create  "<标题>" [-desc "..."] [-repo .] [-run] [-dry-run]
  flowdeck list

环境变量:
  FLOWDECK_API_URL   覆盖默认本地核心地址（默认 http://127.0.0.1:18420）`)
}

func cmdCreate(baseURL string, args []string) {
	fs := flag.NewFlagSet("create", flag.ExitOnError)
	desc := fs.String("desc", "", "requirement description")
	repo := fs.String("repo", "", "local git repo path (e.g. .)")
	autoRun := fs.Bool("run", false, "start 3-stage workflow immediately")
	dryRun := fs.Bool("dry-run", false, "run in sandbox dry-run mode")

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

	var created struct {
		UID   string `json:"uid"`
		Code  string `json:"code"`
		Title string `json:"title"`
	}
	if err := callAPI(baseURL, http.MethodPost, "/api/v1/requirements", map[string]any{
		"title":         title,
		"description":   *desc,
		"sourceType":    "CLI",
		"repoPath":      repoPath,
		"executionMode": "LOCAL",
	}, &created); err != nil {
		fatalf("创建需求失败: %v", err)
	}
	fmt.Printf("已创建需求 [%s] uid=%s — %s\n", created.Code, created.UID, created.Title)

	if *autoRun {
		var run struct {
			UID    string `json:"uid"`
			Status string `json:"status"`
			Branch string `json:"branchName"`
		}
		if err := callAPI(baseURL, http.MethodPost, "/api/v1/requirements/"+created.UID+"/runs", map[string]any{
			"templateUid": "wft_mvp_3stage",
			"repoPath":    repoPath,
			"dryRun":      *dryRun,
		}, &run); err != nil {
			fatalf("启动流水线失败: %v", err)
		}
		fmt.Printf("已启动流水线 uid=%s status=%s branch=%s\n", run.UID, run.Status, run.Branch)
	}
}

func cmdList(baseURL string) {
	var list []struct {
		UID    string `json:"uid"`
		Code   string `json:"code"`
		Status string `json:"status"`
		Title  string `json:"title"`
	}
	if err := callAPI(baseURL, http.MethodGet, "/api/v1/requirements", nil, &list); err != nil {
		fatalf("查询需求失败: %v", err)
	}
	for _, r := range list {
		fmt.Printf("%-8s %-12s %-15s %s\n", r.Code, r.UID, r.Status, r.Title)
	}
}

func callAPI(serverURL, method, path string, body any, out any) error {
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
	if out != nil {
		return json.Unmarshal(env.Data, out)
	}
	return nil
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
