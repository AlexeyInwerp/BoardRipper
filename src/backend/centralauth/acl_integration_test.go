package centralauth

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
)

func TestVaultACLExplicitDenyOverridesInheritedAllow(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "central"))
	if err != nil { t.Fatal(err) }
	defer store.Close()
	ctx := context.Background()
	accounts := []AccountInput{
		{Username: "rootadmin", Password: "a-very-long-test-password-1", Role: RoleSuperAdmin},
		{Username: "repairuser", Password: "a-very-long-test-password-2", Role: RoleUser},
	}
	if err := store.bootstrap(ctx, "bootstrap-secret", "bootstrap-secret", accounts, nil); err != nil { t.Fatal(err) }
	var userID int64
	if err := store.db.QueryRowContext(ctx, "SELECT id FROM central_users WHERE username='repairuser'").Scan(&userID); err != nil { t.Fatal(err) }

	allowID, err := store.SetACLRule(ctx, ACLRule{SubjectType:"role", SubjectID:"user", ResourcePath:"*", Permission:"read", Effect:"allow", Inherit:true})
	if err != nil { t.Fatal(err) }
	defer store.DeleteACLRule(ctx, allowID)
	denyID, err := store.SetACLRule(ctx, ACLRule{SubjectType:"user", SubjectID:fmt.Sprint(userID), ResourcePath:"Apple/820-0001", Permission:"read", Effect:"deny", Inherit:true})
	if err != nil { t.Fatal(err) }
	defer store.DeleteACLRule(ctx, denyID)

	allowed, err := store.CheckVaultAccess(ctx, userID, "Apple/820-0001/board.brd", "read")
	if err != nil { t.Fatal(err) }
	if allowed { t.Fatal("explicit inherited deny must override the role-wide allow") }

	allowed, err = store.CheckVaultAccess(ctx, userID, "Apple/820-0002/board.brd", "read")
	if err != nil { t.Fatal(err) }
	if !allowed { t.Fatal("role-wide inherited allow should apply outside the denied folder") }
}
