package auth

import (
	"testing"

	"github.com/Mrruigege/flowdeck/core/internal/domain"
)

func TestPasswordHashingAndRBACHierarchy(t *testing.T) {
	hash := HashPassword("secret-pass")
	if !VerifyPassword("secret-pass", hash) {
		t.Fatalf("expected password verification to pass")
	}
	if VerifyPassword("wrong-pass", hash) {
		t.Fatalf("expected wrong password to fail")
	}

	if !HasMinRole(domain.RoleAdmin, domain.RoleMaintainer) {
		t.Fatalf("ADMIN should satisfy MAINTAINER")
	}
	if !HasMinRole(domain.RoleMember, domain.RoleViewer) {
		t.Fatalf("MEMBER should satisfy VIEWER")
	}
	if HasMinRole(domain.RoleViewer, domain.RoleMember) {
		t.Fatalf("VIEWER must not satisfy MEMBER")
	}
	if HasMinRole(domain.RoleMember, domain.RoleAdmin) {
		t.Fatalf("MEMBER must not satisfy ADMIN")
	}
}
