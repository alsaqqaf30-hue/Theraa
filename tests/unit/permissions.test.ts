import { describe, expect, it } from "vitest";
import { PERMISSIONS, ROLE_PERMISSIONS, effectivePermissions } from "@/server/authz/permissions";

describe("M24-F08 permission model", () => {
  it("gives the owner every permission (M24-F02)", () => {
    expect([...effectivePermissions("owner")].sort()).toEqual([...PERMISSIONS].sort());
  });

  it("keeps viewers read-only", () => {
    const viewer = effectivePermissions("viewer");
    for (const p of viewer) expect(p.endsWith(":read")).toBe(true);
    expect(viewer.has("transactions:write")).toBe(false);
  });

  it("applies allow grants, then deny grants (deny wins)", () => {
    const set = effectivePermissions("viewer", [
      { permission: "data:export", effect: "allow" },
      { permission: "reports:read", effect: "deny" },
      { permission: "data:export", effect: "deny" },
    ]);
    expect(set.has("data:export")).toBe(false);
    expect(set.has("reports:read")).toBe(false);
    expect(set.has("workspace:read")).toBe(true);
  });

  it("ignores unknown permission strings", () => {
    const set = effectivePermissions("viewer", [{ permission: "everything:all", effect: "allow" }]);
    expect(set.size).toBe(ROLE_PERMISSIONS.viewer.length);
  });
});
