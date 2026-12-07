/**
 * Permission model (M24-F08). Permissions are `resource:action` strings.
 * A membership's effective set = role defaults + allow grants - deny grants.
 *
 * Only `owner` can exist in Phase 1 (M24-F02). The other role defaults are a
 * PROVISIONAL proposal for Phase 4 (M24-F03..F06) and are not yet reachable:
 * nothing in checkpoint A can create a non-owner membership.
 */
export const PERMISSIONS = [
  "workspace:read",
  "workspace:update",
  "workspace:archive",
  "members:read",
  "members:manage",
  "accounts:read",
  "accounts:write",
  "categories:read",
  "categories:write",
  "transactions:read",
  "transactions:write",
  "transactions:post",
  "transactions:void",
  "budgets:read",
  "budgets:write",
  "reports:read",
  "data:export",
  "audit:read",
  "periods:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type Role = "owner" | "admin" | "accountant" | "manager" | "contributor" | "viewer";

const READ: Permission[] = [
  "workspace:read",
  "accounts:read",
  "categories:read",
  "transactions:read",
  "budgets:read",
  "reports:read",
];

/**
 * Phase 4 role defaults (M24-F02..F06, F09). `transactions:write` lets a
 * member prepare drafts; `transactions:post` is the approval that turns a
 * draft into money, so a contributor's (staff) expense stays unposted until
 * someone with `transactions:post` approves it (M24-F09). Membership changes
 * stay with the owner. Personal workspaces cannot be shared (invitations are
 * refused there), so business roles never reach an owner's personal data.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS.filter((p) => p !== "workspace:archive" && p !== "members:manage"),
  accountant: [...READ, "accounts:write", "categories:write", "budgets:write", "transactions:write", "transactions:post", "transactions:void", "data:export", "audit:read"],
  manager: [...READ, "members:read", "transactions:write", "transactions:post"],
  contributor: ["workspace:read", "accounts:read", "categories:read", "transactions:write"],
  viewer: READ,
};

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

export interface PermissionGrant {
  permission: string;
  effect: "allow" | "deny";
}

export function effectivePermissions(role: Role, grants: readonly PermissionGrant[] = []): ReadonlySet<Permission> {
  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  for (const g of grants) if (g.effect === "allow" && isPermission(g.permission)) set.add(g.permission);
  for (const g of grants) if (g.effect === "deny" && isPermission(g.permission)) set.delete(g.permission);
  return set;
}
