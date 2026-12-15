package api

import (
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strings"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/Mrruigege/flowdeck/core/internal/mcp"
	"github.com/google/uuid"
)

var groupSlugSanitizeRe = regexp.MustCompile(`[^a-z0-9_-]+`)

func normalizeGroupSlug(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = groupSlugSanitizeRe.ReplaceAllString(s, "_")
	s = strings.Trim(s, "_-")
	if s == "" {
		return "default"
	}
	if len(s) > 48 {
		s = s[:48]
	}
	return s
}

func defaultGroupDisplayName(slug string) string {
	switch strings.ToLower(strings.TrimSpace(slug)) {
	case "jenkins":
		return "Jenkins CI/CD"
	case "github":
		return "GitHub REST API"
	case "gitlab":
		return "GitLab API"
	case "jira":
		return "Jira"
	case "feishu", "lark":
		return "飞书开放平台"
	case "default":
		return "默认接口分组"
	default:
		if len(slug) == 0 {
			return "默认接口分组"
		}
		return strings.ToUpper(slug[:1]) + slug[1:]
	}
}

func maskSecretHint(secret string) string {
	s := strings.TrimSpace(secret)
	if s == "" {
		return ""
	}
	r := []rune(s)
	if len(r) <= 4 {
		return "••••"
	}
	return "••••" + string(r[len(r)-4:])
}

// MCPHttpGroupView is the safe API projection for an aggregated HTTP-to-MCP service group.
// Plaintext secrets and variable values are NEVER returned; only masked hints and readiness status are exposed.
type MCPHttpGroupView struct {
	UID               string            `json:"uid"`
	Slug              string            `json:"slug"`
	DisplayName       string            `json:"displayName"`
	Description       string            `json:"description,omitempty"`
	BaseURL           string            `json:"baseUrl,omitempty"`
	AuthType          string            `json:"authType"`
	AuthHeaderName    string            `json:"authHeaderName,omitempty"`
	AuthUsername      string            `json:"authUsername,omitempty"`
	HasAuthSecret     bool              `json:"hasAuthSecret"`
	AuthSecretHint    string            `json:"authSecretHint,omitempty"`
	HeadersJSON       string            `json:"headersJson,omitempty"`
	VariableKeys      []string          `json:"variableKeys"`
	VariableHints     map[string]string `json:"variableHints"`
	RequiredVariables []string          `json:"requiredVariables"`
	MissingVariables  []string          `json:"missingVariables"`
	ToolCount         int               `json:"toolCount"`
	AuthReady         bool              `json:"authReady"`
	MCPRPCURL         string            `json:"mcpRpcUrl"`
	Enabled           bool              `json:"enabled"`
}

func (s *Server) ensureMCPHttpGroup(slug, sampleURL string) domain.MCPHttpGroup {
	cleanSlug := normalizeGroupSlug(slug)
	var grp domain.MCPHttpGroup
	if err := s.db.Where("LOWER(slug) = ?", cleanSlug).First(&grp).Error; err == nil {
		return grp
	}
	baseURL := ""
	if strings.HasPrefix(sampleURL, "http://") || strings.HasPrefix(sampleURL, "https://") {
		if idx := strings.Index(sampleURL, "://"); idx > 0 {
			rest := sampleURL[idx+3:]
			if slash := strings.Index(rest, "/"); slash > 0 {
				baseURL = sampleURL[:idx+3+slash]
			}
		}
	}
	grp = domain.MCPHttpGroup{
		UID:         "mhg_" + uuid.NewString()[:8],
		Slug:        cleanSlug,
		DisplayName: defaultGroupDisplayName(cleanSlug),
		BaseURL:     baseURL,
		AuthType:    "none",
		Enabled:     true,
	}
	_ = s.db.Create(&grp).Error
	return grp
}

func (s *Server) buildMCPHttpGroupView(grp domain.MCPHttpGroup, tools []domain.MCPTool) MCPHttpGroupView {
	varsMap := map[string]string{}
	if strings.TrimSpace(grp.VariablesJSON) != "" {
		_ = json.Unmarshal([]byte(grp.VariablesJSON), &varsMap)
	}
	varKeys := make([]string, 0, len(varsMap))
	varHints := make(map[string]string, len(varsMap))
	for k, v := range varsMap {
		if strings.TrimSpace(k) == "" || v == "" {
			continue
		}
		varKeys = append(varKeys, k)
		varHints[k] = maskSecretHint(v)
	}
	sort.Strings(varKeys)

	authType := strings.ToLower(strings.TrimSpace(grp.AuthType))
	if authType == "" {
		authType = "none"
	}
	hasAuthSecret := strings.TrimSpace(grp.AuthSecret) != ""
	groupCoversAuthorization := false
	if authType == "bearer" && hasAuthSecret {
		hdr := strings.TrimSpace(grp.AuthHeaderName)
		groupCoversAuthorization = hdr == "" || strings.EqualFold(hdr, "Authorization")
	} else if authType == "basic" && (strings.TrimSpace(grp.AuthUsername) != "" || hasAuthSecret) {
		hdr := strings.TrimSpace(grp.AuthHeaderName)
		groupCoversAuthorization = hdr == "" || strings.EqualFold(hdr, "Authorization")
	} else if authType == "api_key" && hasAuthSecret && strings.EqualFold(strings.TrimSpace(grp.AuthHeaderName), "Authorization") {
		groupCoversAuthorization = true
	}

	reqVarSet := map[string]struct{}{}
	missVarSet := map[string]struct{}{}

	checkVars := func(raw string, coveredByGroupAuth bool) {
		for _, vName := range mcp.ExtractEnvVarNames(raw) {
			reqVarSet[vName] = struct{}{}
			if varsMap[vName] != "" {
				continue
			}
			if envVal, ok := os.LookupEnv(vName); ok && envVal != "" {
				continue
			}
			if coveredByGroupAuth {
				continue
			}
			missVarSet[vName] = struct{}{}
		}
	}

	checkVars(grp.HeadersJSON, false)
	checkVars(grp.AuthSecret, false)
	for _, tl := range tools {
		checkVars(tl.URLTemplate, false)
		checkVars(tl.BodyTemplate, false)
		if strings.TrimSpace(tl.HeadersJSON) != "" {
			var hdrs map[string]string
			if json.Unmarshal([]byte(tl.HeadersJSON), &hdrs) == nil {
				for hk, hv := range hdrs {
					covered := groupCoversAuthorization && strings.EqualFold(hk, "Authorization")
					checkVars(hv, covered)
				}
			} else {
				checkVars(tl.HeadersJSON, false)
			}
		}
	}

	reqVars := make([]string, 0, len(reqVarSet))
	for k := range reqVarSet {
		reqVars = append(reqVars, k)
	}
	sort.Strings(reqVars)

	missVars := make([]string, 0, len(missVarSet))
	for k := range missVarSet {
		missVars = append(missVars, k)
	}
	sort.Strings(missVars)

	rpcBase := mcp.ResolveLocalGatewayRPCURL(s.cfg.Addr)
	return MCPHttpGroupView{
		UID:               grp.UID,
		Slug:              grp.Slug,
		DisplayName:       fallback(strings.TrimSpace(grp.DisplayName), defaultGroupDisplayName(grp.Slug)),
		Description:       grp.Description,
		BaseURL:           grp.BaseURL,
		AuthType:          authType,
		AuthHeaderName:    grp.AuthHeaderName,
		AuthUsername:      grp.AuthUsername,
		HasAuthSecret:     hasAuthSecret,
		AuthSecretHint:    maskSecretHint(grp.AuthSecret),
		HeadersJSON:       grp.HeadersJSON,
		VariableKeys:      varKeys,
		VariableHints:     varHints,
		RequiredVariables: reqVars,
		MissingVariables:  missVars,
		ToolCount:         len(tools),
		AuthReady:         len(missVars) == 0,
		MCPRPCURL:         rpcBase + "?group=" + grp.Slug,
		Enabled:           grp.Enabled,
	}
}

func (s *Server) handleListMCPHttpGroups(w http.ResponseWriter, r *http.Request) {
	var tools []domain.MCPTool
	if err := s.db.Order("id ASC").Find(&tools).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	toolsBySlug := map[string][]domain.MCPTool{}
	for _, tl := range tools {
		slug := mcp.EffectiveToolGroup(tl)
		if strings.TrimSpace(tl.GroupName) == "" {
			_ = s.db.Model(&domain.MCPTool{}).Where("id = ?", tl.ID).Update("group_name", slug).Error
			tl.GroupName = slug
		}
		toolsBySlug[slug] = append(toolsBySlug[slug], tl)
		s.ensureMCPHttpGroup(slug, tl.URLTemplate)
	}

	var groups []domain.MCPHttpGroup
	if err := s.db.Order("id ASC").Find(&groups).Error; err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	views := make([]MCPHttpGroupView, 0, len(groups))
	for _, grp := range groups {
		views = append(views, s.buildMCPHttpGroupView(grp, toolsBySlug[strings.ToLower(grp.Slug)]))
	}
	writeOK(w, views)
}

type upsertMCPHttpGroupInput struct {
	Slug            string            `json:"slug"`
	DisplayName     *string           `json:"displayName"`
	Description     *string           `json:"description"`
	BaseURL         *string           `json:"baseUrl"`
	AuthType        *string           `json:"authType"`
	AuthHeaderName  *string           `json:"authHeaderName"`
	AuthUsername    *string           `json:"authUsername"`
	AuthSecret      *string           `json:"authSecret"`
	ClearAuthSecret bool              `json:"clearAuthSecret"`
	HeadersJSON     *string           `json:"headersJson"`
	SetVariables    map[string]string `json:"setVariables"`
	DeleteVariables []string          `json:"deleteVariables"`
	Enabled         *bool             `json:"enabled"`
}

func (s *Server) handleCreateMCPHttpGroup(w http.ResponseWriter, r *http.Request) {
	var in upsertMCPHttpGroupInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	slug := normalizeGroupSlug(in.Slug)
	if strings.TrimSpace(in.Slug) == "" {
		writeErr(w, http.StatusBadRequest, "slug is required")
		return
	}
	s.upsertMCPHttpGroup(w, slug, in)
}

func (s *Server) handleUpdateMCPHttpGroup(w http.ResponseWriter, r *http.Request) {
	slug := normalizeGroupSlug(r.PathValue("slug"))
	var in upsertMCPHttpGroupInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	s.upsertMCPHttpGroup(w, slug, in)
}

func (s *Server) upsertMCPHttpGroup(w http.ResponseWriter, slug string, in upsertMCPHttpGroupInput) {
	var grp domain.MCPHttpGroup
	err := s.db.Where("LOWER(slug) = ?", slug).First(&grp).Error
	isNew := err != nil
	if isNew {
		grp = domain.MCPHttpGroup{
			UID:         "mhg_" + uuid.NewString()[:8],
			Slug:        slug,
			DisplayName: defaultGroupDisplayName(slug),
			AuthType:    "none",
			Enabled:     true,
		}
	}

	if in.DisplayName != nil && strings.TrimSpace(*in.DisplayName) != "" {
		grp.DisplayName = strings.TrimSpace(*in.DisplayName)
	}
	if in.Description != nil {
		grp.Description = strings.TrimSpace(*in.Description)
	}
	if in.BaseURL != nil {
		grp.BaseURL = strings.TrimRight(strings.TrimSpace(*in.BaseURL), "/")
	}
	if in.AuthType != nil {
		at := strings.ToLower(strings.TrimSpace(*in.AuthType))
		switch at {
		case "none", "bearer", "basic", "api_key":
			grp.AuthType = at
		default:
			grp.AuthType = "none"
		}
	}
	if in.AuthHeaderName != nil {
		grp.AuthHeaderName = strings.TrimSpace(*in.AuthHeaderName)
	}
	if in.AuthUsername != nil {
		grp.AuthUsername = strings.TrimSpace(*in.AuthUsername)
	}
	if in.ClearAuthSecret {
		grp.AuthSecret = ""
	} else if in.AuthSecret != nil && strings.TrimSpace(*in.AuthSecret) != "" {
		grp.AuthSecret = strings.TrimSpace(*in.AuthSecret)
	}
	if in.HeadersJSON != nil {
		grp.HeadersJSON = strings.TrimSpace(*in.HeadersJSON)
	}
	if in.Enabled != nil {
		grp.Enabled = *in.Enabled
	}

	varsMap := map[string]string{}
	if strings.TrimSpace(grp.VariablesJSON) != "" {
		_ = json.Unmarshal([]byte(grp.VariablesJSON), &varsMap)
	}
	for _, delKey := range in.DeleteVariables {
		delete(varsMap, strings.TrimSpace(delKey))
	}
	for k, v := range in.SetVariables {
		ck := strings.TrimSpace(k)
		if ck == "" {
			continue
		}
		if strings.TrimSpace(v) != "" {
			varsMap[ck] = strings.TrimSpace(v)
		}
	}
	if len(varsMap) > 0 {
		rawVars, _ := json.Marshal(varsMap)
		grp.VariablesJSON = string(rawVars)
	} else {
		grp.VariablesJSON = ""
	}

	if isNew {
		if err := s.db.Create(&grp).Error; err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	} else {
		if err := s.db.Save(&grp).Error; err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	var tools []domain.MCPTool
	_ = s.db.Where("LOWER(group_name) = ?", slug).Order("id ASC").Find(&tools).Error
	writeOK(w, s.buildMCPHttpGroupView(grp, tools))
}

func (s *Server) handleDeleteMCPHttpGroup(w http.ResponseWriter, r *http.Request) {
	slug := normalizeGroupSlug(r.PathValue("slug"))
	cascade := strings.EqualFold(r.URL.Query().Get("cascade"), "true")
	if cascade {
		_ = s.db.Where("LOWER(group_name) = ?", slug).Delete(&domain.MCPTool{}).Error
	} else {
		_ = s.db.Model(&domain.MCPTool{}).Where("LOWER(group_name) = ?", slug).Update("group_name", "default").Error
	}
	res := s.db.Where("LOWER(slug) = ?", slug).Delete(&domain.MCPHttpGroup{})
	if res.Error != nil {
		writeErr(w, http.StatusInternalServerError, res.Error.Error())
		return
	}
	writeOK(w, map[string]any{"deleted": slug, "cascade": cascade})
}
