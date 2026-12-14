package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Mrruigege/flowdeck/core/internal/config"
	"github.com/Mrruigege/flowdeck/core/internal/domain"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type ctxKey string

const userCtxKey ctxKey = "flowdeck_user"

// HashPassword produces a salted iterated SHA-256 password hash (stdlib-only, zero external deps).
func HashPassword(password string) string {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	return hashWithSalt(password, salt)
}

func hashWithSalt(password string, salt []byte) string {
	h := sha256.Sum256(append(append([]byte{}, salt...), []byte(password)...))
	for i := 0; i < 10000; i++ {
		h = sha256.Sum256(append(h[:], salt...))
	}
	return fmt.Sprintf("sha256$%s$%s", hex.EncodeToString(salt), hex.EncodeToString(h[:]))
}

func VerifyPassword(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 3 || parts[0] != "sha256" {
		return false
	}
	salt, err := hex.DecodeString(parts[1])
	if err != nil {
		return false
	}
	expected := hashWithSalt(password, salt)
	return subtle.ConstantTimeCompare([]byte(expected), []byte(encoded)) == 1
}

func HashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func GenerateRawToken() string {
	buf := make([]byte, 24)
	_, _ = rand.Read(buf)
	return "fdt_" + hex.EncodeToString(buf)
}

// Service handles authentication, token issuance, and RBAC evaluation.
type Service struct {
	db   *gorm.DB
	mode config.Mode
}

func NewService(db *gorm.DB, mode config.Mode) *Service {
	return &Service{db: db, mode: mode}
}

func (s *Service) Authenticate(username, password string) (*domain.User, string, error) {
	username = strings.ToLower(strings.TrimSpace(username))
	if username == "" || password == "" {
		return nil, "", fmt.Errorf("username and password are required")
	}
	var user domain.User
	if err := s.db.Where("username = ? AND active = ?", username, true).First(&user).Error; err != nil {
		return nil, "", fmt.Errorf("invalid username or password")
	}
	if !VerifyPassword(password, user.PasswordHash) {
		return nil, "", fmt.Errorf("invalid username or password")
	}
	token, err := s.IssueToken(user.UID, "login-session", 30*24*time.Hour)
	if err != nil {
		return nil, "", err
	}
	return &user, token, nil
}

func (s *Service) Register(username, displayName, email, password string) (*domain.User, string, error) {
	username = strings.ToLower(strings.TrimSpace(username))
	if len(username) < 2 {
		return nil, "", fmt.Errorf("username must be at least 2 characters")
	}
	if len(password) < 4 {
		return nil, "", fmt.Errorf("password must be at least 4 characters")
	}
	var existing int64
	s.db.Model(&domain.User{}).Where("username = ?", username).Count(&existing)
	if existing > 0 {
		return nil, "", fmt.Errorf("username %q already exists", username)
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = username
	}
	user := domain.User{
		UID:          "usr_" + uuid.NewString()[:8],
		Username:     username,
		DisplayName:  strings.TrimSpace(displayName),
		Email:        strings.TrimSpace(email),
		PasswordHash: HashPassword(password),
		Role:         domain.RoleMember,
		Active:       true,
	}
	if err := s.db.Create(&user).Error; err != nil {
		return nil, "", err
	}
	token, err := s.IssueToken(user.UID, "register-session", 30*24*time.Hour)
	if err != nil {
		return nil, "", err
	}
	return &user, token, nil
}

func (s *Service) IssueToken(userUID, label string, ttl time.Duration) (string, error) {
	raw := GenerateRawToken()
	var exp *time.Time
	if ttl > 0 {
		t := time.Now().UTC().Add(ttl)
		exp = &t
	}
	rec := domain.AuthToken{
		UID:       "tok_" + uuid.NewString()[:8],
		UserUID:   userUID,
		TokenHash: HashToken(raw),
		Label:     label,
		ExpiresAt: exp,
	}
	if err := s.db.Create(&rec).Error; err != nil {
		return "", err
	}
	return raw, nil
}

func (s *Service) ResolveToken(raw string) (*domain.User, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, fmt.Errorf("empty token")
	}
	var tok domain.AuthToken
	if err := s.db.Where("token_hash = ?", HashToken(raw)).First(&tok).Error; err != nil {
		return nil, fmt.Errorf("invalid token")
	}
	if tok.ExpiresAt != nil && time.Now().UTC().After(*tok.ExpiresAt) {
		return nil, fmt.Errorf("token expired")
	}
	var user domain.User
	if err := s.db.Where("uid = ? AND active = ?", tok.UserUID, true).First(&user).Error; err != nil {
		return nil, fmt.Errorf("user inactive or missing")
	}
	return &user, nil
}

func (s *Service) ResolveRequestUser(r *http.Request) (*domain.User, error) {
	raw := extractBearer(r)
	if raw != "" {
		return s.ResolveToken(raw)
	}
	// In local desktop mode, default seamlessly to the local owner (ADMIN) so zero login friction is needed.
	if s.mode == config.ModeLocal {
		var admin domain.User
		if err := s.db.Where("role = ?", domain.RoleAdmin).Order("id ASC").First(&admin).Error; err == nil {
			return &admin, nil
		}
		return &domain.User{
			UID:         "usr_local_owner",
			Username:    "local",
			DisplayName: "Local Developer",
			Role:        domain.RoleAdmin,
			Active:      true,
		}, nil
	}
	return nil, fmt.Errorf("authentication required in server mode")
}

func WithUser(ctx context.Context, u *domain.User) context.Context {
	return context.WithValue(ctx, userCtxKey, u)
}

func UserFromContext(ctx context.Context) *domain.User {
	if u, ok := ctx.Value(userCtxKey).(*domain.User); ok {
		return u
	}
	return nil
}

// HasMinRole checks RBAC hierarchy: ADMIN > MAINTAINER > MEMBER > VIEWER.
func HasMinRole(role, required domain.Role) bool {
	return roleRank(role) >= roleRank(required)
}

func roleRank(r domain.Role) int {
	switch r {
	case domain.RoleAdmin:
		return 4
	case domain.RoleMaintainer:
		return 3
	case domain.RoleMember:
		return 2
	case domain.RoleViewer:
		return 1
	default:
		return 0
	}
}

func extractBearer(r *http.Request) string {
	hdr := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(hdr), "bearer ") {
		return strings.TrimSpace(hdr[7:])
	}
	// Allow ?token= query param for EventSource (SSE) and WebSocket clients in browsers.
	if q := strings.TrimSpace(r.URL.Query().Get("token")); q != "" {
		return q
	}
	return ""
}
