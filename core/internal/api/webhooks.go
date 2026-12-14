package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/service"
	"github.com/google/uuid"
)

// handleWebhookIntake receives GitHub / Gitee / Generic webhook payloads and converges them into Requirements.
func (s *Server) handleWebhookIntake(w http.ResponseWriter, r *http.Request) {
	provider := strings.ToLower(strings.TrimSpace(r.PathValue("provider")))
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, 2*1024*1024))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "failed to read request body")
		return
	}

	if secret := strings.TrimSpace(s.cfg.WebhookSecret); secret != "" {
		if !verifyWebhookSignature(provider, r, rawBody, secret) {
			writeErr(w, http.StatusUnauthorized, "invalid webhook signature")
			return
		}
	}

	var (
		title      string
		desc       string
		priority   = "MEDIUM"
		sourceType = "WEBHOOK"
		sourceRef  string
		assignee   string
		spaceUID   string
		repoPath   string
		autoRun    bool
		dryRun     bool
	)

	switch provider {
	case "github":
		var gh struct {
			Action     string `json:"action"`
			Repository struct {
				FullName string `json:"full_name"`
			} `json:"repository"`
			Issue *struct {
				Number  int    `json:"number"`
				Title   string `json:"title"`
				Body    string `json:"body"`
				HTMLURL string `json:"html_url"`
				User    struct {
					Login string `json:"login"`
				} `json:"user"`
				Labels []struct {
					Name string `json:"name"`
				} `json:"labels"`
			} `json:"issue"`
			PullRequest *struct {
				Number  int    `json:"number"`
				Title   string `json:"title"`
				Body    string `json:"body"`
				HTMLURL string `json:"html_url"`
			} `json:"pull_request"`
		}
		if err := json.Unmarshal(rawBody, &gh); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid GitHub webhook JSON")
			return
		}
		if gh.Issue != nil {
			sourceType = "GITHUB_ISSUE"
			title = strings.TrimSpace(gh.Issue.Title)
			desc = strings.TrimSpace(gh.Issue.Body)
			if gh.Issue.HTMLURL != "" {
				desc = strings.TrimSpace(desc + "\n\n来源链接: " + gh.Issue.HTMLURL)
			}
			sourceRef = fmt.Sprintf("%s#%d", fallback(gh.Repository.FullName, "github"), gh.Issue.Number)
			assignee = gh.Issue.User.Login
			for _, lbl := range gh.Issue.Labels {
				l := strings.ToLower(lbl.Name)
				if strings.Contains(l, "p0") || strings.Contains(l, "urgent") || strings.Contains(l, "high") {
					priority = "HIGH"
				}
			}
		} else if gh.PullRequest != nil {
			sourceType = "GITHUB_PR"
			title = strings.TrimSpace(gh.PullRequest.Title)
			desc = strings.TrimSpace(gh.PullRequest.Body)
			sourceRef = fmt.Sprintf("%s!%d", fallback(gh.Repository.FullName, "github"), gh.PullRequest.Number)
		} else {
			writeOK(w, map[string]any{"ignored": true, "reason": "unsupported github event payload"})
			return
		}

	case "gitee":
		var ge struct {
			Action  string `json:"action"`
			Project struct {
				PathWithNamespace string `json:"path_with_namespace"`
			} `json:"project"`
			Issue *struct {
				Number  string `json:"number"`
				Title   string `json:"title"`
				Body    string `json:"body"`
				HTMLURL string `json:"html_url"`
				User    struct {
					Login string `json:"login"`
				} `json:"user"`
			} `json:"issue"`
		}
		if err := json.Unmarshal(rawBody, &ge); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid Gitee webhook JSON")
			return
		}
		if ge.Issue == nil {
			writeOK(w, map[string]any{"ignored": true, "reason": "no issue object in gitee payload"})
			return
		}
		sourceType = "GITEE_ISSUE"
		title = strings.TrimSpace(ge.Issue.Title)
		desc = strings.TrimSpace(ge.Issue.Body)
		if ge.Issue.HTMLURL != "" {
			desc = strings.TrimSpace(desc + "\n\n来源链接: " + ge.Issue.HTMLURL)
		}
		sourceRef = fmt.Sprintf("%s#%s", fallback(ge.Project.PathWithNamespace, "gitee"), ge.Issue.Number)
		assignee = ge.Issue.User.Login

	case "generic", "":
		var gen struct {
			Title       string `json:"title"`
			Description string `json:"description"`
			Priority    string `json:"priority"`
			SourceType  string `json:"sourceType"`
			SourceRef   string `json:"sourceRef"`
			Assignee    string `json:"assignee"`
			SpaceUID    string `json:"spaceUid"`
			RepoPath    string `json:"repoPath"`
			AutoRun     bool   `json:"autoRun"`
			DryRun      bool   `json:"dryRun"`
		}
		if err := json.Unmarshal(rawBody, &gen); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid generic webhook JSON")
			return
		}
		title = strings.TrimSpace(gen.Title)
		desc = strings.TrimSpace(gen.Description)
		priority = fallback(strings.ToUpper(strings.TrimSpace(gen.Priority)), "MEDIUM")
		sourceType = fallback(strings.ToUpper(strings.TrimSpace(gen.SourceType)), "WEBHOOK")
		sourceRef = strings.TrimSpace(gen.SourceRef)
		assignee = strings.TrimSpace(gen.Assignee)
		spaceUID = strings.TrimSpace(gen.SpaceUID)
		repoPath = strings.TrimSpace(gen.RepoPath)
		autoRun = gen.AutoRun
		dryRun = gen.DryRun

	default:
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("unsupported webhook provider %q (use github, gitee, or generic)", provider))
		return
	}

	if title == "" {
		writeErr(w, http.StatusBadRequest, "webhook payload missing title")
		return
	}

	// Idempotent deduplication by (source_type, source_ref)
	if sourceRef != "" {
		var existing domain.Requirement
		if err := s.db.Where("source_type = ? AND source_ref = ?", sourceType, sourceRef).First(&existing).Error; err == nil {
			_ = s.db.Model(&existing).Updates(map[string]any{
				"title":       title,
				"description": desc,
				"priority":    priority,
			}).Error
			_ = s.db.Where("uid = ?", existing.UID).First(&existing).Error
			writeOK(w, map[string]any{
				"deduplicated": true,
				"requirement":  existing,
			})
			return
		}
	}

	var space domain.Space
	if spaceUID != "" {
		if err := s.db.Where("uid = ?", spaceUID).First(&space).Error; err != nil {
			writeErr(w, http.StatusBadRequest, "target space not found")
			return
		}
	} else {
		// Webhooks default to the shared Team Workspace!
		if err := s.db.Where("scope = ?", domain.ScopeTeam).First(&space).Error; err != nil {
			_ = s.db.Order("id ASC").First(&space).Error
		}
	}

	var total int64
	s.db.Model(&domain.Requirement{}).Count(&total)
	req := domain.Requirement{
		UID:           "req_" + uuid.NewString()[:8],
		Code:          fmt.Sprintf("FD-%d", 101+total),
		SpaceUID:      space.UID,
		Scope:         space.Scope,
		Title:         title,
		Description:   desc,
		Status:        "BACKLOG",
		Priority:      priority,
		SourceType:    sourceType,
		SourceRef:     sourceRef,
		Assignee:      assignee,
		RepoPath:      repoPath,
		ExecutionMode: "HYBRID",
	}
	if err := s.db.Create(&req).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	resp := map[string]any{
		"deduplicated": false,
		"requirement":  req,
	}
	if autoRun {
		if run, err := s.workflow.StartRun(r.Context(), service.StartRunInput{
			RequirementUID: req.UID,
			RepoPath:       repoPath,
			DryRun:         dryRun,
		}); err == nil {
			resp["run"] = run
		}
	}
	writeOK(w, resp)
}

func verifyWebhookSignature(provider string, r *http.Request, body []byte, secret string) bool {
	if provider == "gitee" {
		if tok := strings.TrimSpace(r.Header.Get("X-Gitee-Token")); tok != "" {
			return hmac.Equal([]byte(tok), []byte(secret))
		}
	}
	sig := strings.TrimSpace(r.Header.Get("X-Hub-Signature-256"))
	if sig == "" {
		sig = strings.TrimSpace(r.Header.Get("X-FlowDeck-Signature"))
	}
	sig = strings.TrimPrefix(sig, "sha256=")
	if sig == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(strings.ToLower(sig)), []byte(expected))
}
