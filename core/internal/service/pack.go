package service

import (
	"fmt"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

const PackSchemaVersion = "flowdeck.pack/v1"

type PackTemplate struct {
	UID         string `json:"uid,omitempty"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	GraphJSON   string `json:"graphJson"`
}

type PackBot struct {
	RoleKey      string              `json:"roleKey"`
	Name         string              `json:"name"`
	Description  string              `json:"description,omitempty"`
	ExecutorKind domain.ExecutorKind `json:"executorKind"`
	Provider     string              `json:"provider,omitempty"`
	Model        string              `json:"model,omitempty"`
	BaseURL      string              `json:"baseUrl,omitempty"`
	APIKeyEnv    string              `json:"apiKeyEnv,omitempty"`
	SystemPrompt string              `json:"systemPrompt,omitempty"`
	RunnerTag    string              `json:"runnerTag,omitempty"`
}

type PackMemory struct {
	Layer    string `json:"layer"`
	Category string `json:"category"`
	Title    string `json:"title"`
	Content  string `json:"content"`
	Pinned   bool   `json:"pinned"`
}

type PackMCPTool struct {
	Name            string `json:"name"`
	Description     string `json:"description"`
	Method          string `json:"method"`
	URLTemplate     string `json:"urlTemplate"`
	HeadersJSON     string `json:"headersJson,omitempty"`
	InputSchemaJSON string `json:"inputSchemaJson"`
	BodyTemplate    string `json:"bodyTemplate,omitempty"`
}

// WorkflowPack is a portable JSON bundle of Templates + Bots + Layered Memories + HTTP->MCP Tools.
type WorkflowPack struct {
	SchemaVersion string         `json:"schemaVersion"`
	Name          string         `json:"name"`
	Description   string         `json:"description,omitempty"`
	SourceScope   string         `json:"sourceScope"`
	ExportedAt    string         `json:"exportedAt"`
	Templates     []PackTemplate `json:"templates"`
	Bots          []PackBot      `json:"bots"`
	Memories      []PackMemory   `json:"memories"`
	MCPTools      []PackMCPTool  `json:"mcpTools"`
}

type ImportPackSummary struct {
	PackName          string `json:"packName"`
	TargetScope       string `json:"targetScope"`
	ImportedTemplates int    `json:"importedTemplates"`
	ImportedBots      int    `json:"importedBots"`
	ImportedMemories  int    `json:"importedMemories"`
	ImportedMCPTools  int    `json:"importedMcpTools"`
}

func (s *WorkflowService) ExportPack(scopeFilter, name, description string) (*WorkflowPack, error) {
	scopeFilter = strings.ToUpper(strings.TrimSpace(scopeFilter))
	if scopeFilter != "PERSONAL" && scopeFilter != "TEAM" {
		scopeFilter = "ALL"
	}

	var tpls []domain.WorkflowTemplate
	qTpl := s.db.Order("id ASC")
	if scopeFilter != "ALL" {
		qTpl = qTpl.Where("scope = ?", scopeFilter)
	}
	if err := qTpl.Find(&tpls).Error; err != nil {
		return nil, err
	}

	var bots []domain.BotAgent
	qBot := s.db.Order("id ASC")
	if scopeFilter != "ALL" {
		qBot = qBot.Where("scope = ?", scopeFilter)
	}
	if err := qBot.Find(&bots).Error; err != nil {
		return nil, err
	}

	var mems []domain.MemoryItem
	qMem := s.db.Order("id ASC")
	if scopeFilter != "ALL" {
		qMem = qMem.Where("scope = ?", scopeFilter)
	}
	if err := qMem.Find(&mems).Error; err != nil {
		return nil, err
	}

	var tools []domain.MCPTool
	qTool := s.db.Order("id ASC")
	if scopeFilter != "ALL" {
		qTool = qTool.Where("scope = ?", scopeFilter)
	}
	if err := qTool.Find(&tools).Error; err != nil {
		return nil, err
	}

	pack := &WorkflowPack{
		SchemaVersion: PackSchemaVersion,
		Name:          fallback(strings.TrimSpace(name), "FlowDeck Workflow Pack"),
		Description:   strings.TrimSpace(description),
		SourceScope:   scopeFilter,
		ExportedAt:    time.Now().UTC().Format(time.RFC3339),
		Templates:     make([]PackTemplate, 0, len(tpls)),
		Bots:          make([]PackBot, 0, len(bots)),
		Memories:      make([]PackMemory, 0, len(mems)),
		MCPTools:      make([]PackMCPTool, 0, len(tools)),
	}
	for _, t := range tpls {
		pack.Templates = append(pack.Templates, PackTemplate{
			UID:         t.UID,
			Name:        t.Name,
			Description: t.Description,
			GraphJSON:   t.GraphJSON,
		})
	}
	for _, b := range bots {
		pack.Bots = append(pack.Bots, PackBot{
			RoleKey:      b.RoleKey,
			Name:         b.Name,
			Description:  b.Description,
			ExecutorKind: b.ExecutorKind,
			Provider:     b.Provider,
			Model:        b.Model,
			BaseURL:      b.BaseURL,
			APIKeyEnv:    b.APIKeyEnv,
			SystemPrompt: b.SystemPrompt,
			RunnerTag:    b.RunnerTag,
		})
	}
	for _, m := range mems {
		pack.Memories = append(pack.Memories, PackMemory{
			Layer:    fallback(m.Layer, string(m.Scope)),
			Category: m.Category,
			Title:    m.Title,
			Content:  m.Content,
			Pinned:   m.Pinned,
		})
	}
	for _, tl := range tools {
		pack.MCPTools = append(pack.MCPTools, PackMCPTool{
			Name:            tl.Name,
			Description:     tl.Description,
			Method:          tl.Method,
			URLTemplate:     tl.URLTemplate,
			HeadersJSON:     tl.HeadersJSON,
			InputSchemaJSON: tl.InputSchemaJSON,
			BodyTemplate:    tl.BodyTemplate,
		})
	}
	return pack, nil
}

func (s *WorkflowService) ImportPack(pack WorkflowPack, targetScope domain.Scope, targetSpaceUID string) (*ImportPackSummary, error) {
	if pack.SchemaVersion != "" && pack.SchemaVersion != PackSchemaVersion {
		return nil, fmt.Errorf("unsupported pack schemaVersion %q (expected %s)", pack.SchemaVersion, PackSchemaVersion)
	}
	if targetScope != domain.ScopeTeam {
		targetScope = domain.ScopePersonal
	}
	var sp domain.Space
	if strings.TrimSpace(targetSpaceUID) != "" {
		if err := s.db.Where("uid = ?", targetSpaceUID).First(&sp).Error; err != nil {
			return nil, fmt.Errorf("target space not found")
		}
		targetScope = sp.Scope
	} else {
		if err := s.db.Where("scope = ?", targetScope).First(&sp).Error; err != nil {
			return nil, fmt.Errorf("default space for scope %s not found", targetScope)
		}
	}

	summary := &ImportPackSummary{
		PackName:    fallback(strings.TrimSpace(pack.Name), "Imported Pack"),
		TargetScope: string(targetScope),
	}

	err := s.db.Transaction(func(tx *gorm.DB) error {
		for _, t := range pack.Templates {
			if strings.TrimSpace(t.Name) == "" || strings.TrimSpace(t.GraphJSON) == "" {
				continue
			}
			var existing domain.WorkflowTemplate
			if tx.Where("name = ? AND space_uid = ?", t.Name, sp.UID).First(&existing).Error == nil {
				_ = tx.Model(&existing).Updates(map[string]any{
					"description": t.Description,
					"graph_json":  t.GraphJSON,
				}).Error
			} else {
				rec := domain.WorkflowTemplate{
					UID:         "wft_" + uuid.NewString()[:8],
					SpaceUID:    sp.UID,
					Scope:       targetScope,
					Name:        t.Name,
					Description: t.Description,
					GraphJSON:   t.GraphJSON,
				}
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
			}
			summary.ImportedTemplates++
		}

		for _, b := range pack.Bots {
			if strings.TrimSpace(b.Name) == "" || strings.TrimSpace(b.RoleKey) == "" {
				continue
			}
			var existing domain.BotAgent
			if tx.Where("role_key = ? AND name = ? AND space_uid = ?", b.RoleKey, b.Name, sp.UID).First(&existing).Error == nil {
				_ = tx.Model(&existing).Updates(map[string]any{
					"description":   b.Description,
					"executor_kind": b.ExecutorKind,
					"provider":      b.Provider,
					"model":         b.Model,
					"base_url":      b.BaseURL,
					"api_key_env":   b.APIKeyEnv,
					"system_prompt": b.SystemPrompt,
					"runner_tag":    b.RunnerTag,
				}).Error
			} else {
				rec := domain.BotAgent{
					UID:          "bot_" + uuid.NewString()[:8],
					SpaceUID:     sp.UID,
					Scope:        targetScope,
					RoleKey:      b.RoleKey,
					Name:         b.Name,
					Description:  b.Description,
					ExecutorKind: b.ExecutorKind,
					Provider:     b.Provider,
					Model:        b.Model,
					BaseURL:      b.BaseURL,
					APIKeyEnv:    b.APIKeyEnv,
					SystemPrompt: b.SystemPrompt,
					RunnerTag:    b.RunnerTag,
					Enabled:      true,
				}
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
			}
			summary.ImportedBots++
		}

		for _, m := range pack.Memories {
			if strings.TrimSpace(m.Title) == "" || strings.TrimSpace(m.Content) == "" {
				continue
			}
			layer := strings.ToUpper(strings.TrimSpace(m.Layer))
			if layer != "TEAM_GLOBAL" && layer != "TEAM_PROJECT" && layer != "PERSONAL" {
				if targetScope == domain.ScopeTeam {
					layer = "TEAM_PROJECT"
				} else {
					layer = "PERSONAL"
				}
			}
			var existing domain.MemoryItem
			if tx.Where("title = ? AND space_uid = ?", m.Title, sp.UID).First(&existing).Error == nil {
				_ = tx.Model(&existing).Updates(map[string]any{
					"layer":    layer,
					"category": fallback(m.Category, "GUIDELINE"),
					"content":  m.Content,
					"pinned":   m.Pinned,
				}).Error
			} else {
				rec := domain.MemoryItem{
					UID:      "mem_" + uuid.NewString()[:8],
					SpaceUID: sp.UID,
					Scope:    targetScope,
					Layer:    layer,
					Category: fallback(m.Category, "GUIDELINE"),
					Title:    m.Title,
					Content:  m.Content,
					Pinned:   m.Pinned,
				}
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
			}
			summary.ImportedMemories++
		}

		for _, tl := range pack.MCPTools {
			if strings.TrimSpace(tl.Name) == "" || strings.TrimSpace(tl.URLTemplate) == "" {
				continue
			}
			var existing domain.MCPTool
			if tx.Where("name = ?", tl.Name).First(&existing).Error == nil {
				_ = tx.Model(&existing).Updates(map[string]any{
					"description":       tl.Description,
					"method":            fallback(strings.ToUpper(tl.Method), "GET"),
					"url_template":      tl.URLTemplate,
					"headers_json":      tl.HeadersJSON,
					"input_schema_json": fallback(tl.InputSchemaJSON, `{"type":"object","properties":{}}`),
					"body_template":     tl.BodyTemplate,
				}).Error
			} else {
				rec := domain.MCPTool{
					UID:             "mcp_" + uuid.NewString()[:8],
					SpaceUID:        sp.UID,
					Scope:           targetScope,
					Name:            tl.Name,
					Description:     tl.Description,
					Method:          fallback(strings.ToUpper(tl.Method), "GET"),
					URLTemplate:     tl.URLTemplate,
					HeadersJSON:     tl.HeadersJSON,
					InputSchemaJSON: fallback(tl.InputSchemaJSON, `{"type":"object","properties":{}}`),
					BodyTemplate:    tl.BodyTemplate,
					Enabled:         true,
				}
				if err := tx.Create(&rec).Error; err != nil {
					return err
				}
			}
			summary.ImportedMCPTools++
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return summary, nil
}
