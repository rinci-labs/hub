import { afterEach, describe, expect, it } from "bun:test";

import { AuthRepository } from "../src/modules/auth/repository";
import type { AuthContext } from "../src/modules/auth/types";
import { TenantRepository } from "../src/modules/tenants/repository";
import { TenantService } from "../src/modules/tenants/service";

const admin: AuthContext = {
  user: { id: "admin-1", email: "admin@acme.test", role: "user" },
  method: "session",
  provider: "better-auth",
  scopes: ["user"],
  tenant: { id: "tenant-1", slug: "acme", name: "Acme", role: "admin", settings: {} },
};

const originalTenantRepo = { ...TenantRepository };
const originalUpsertUser = AuthRepository.upsertUser;
const originalSafe = AuthRepository.safe;
const originalLog = AuthRepository.recordLog;

afterEach(() => {
  Object.assign(TenantRepository, originalTenantRepo);
  AuthRepository.upsertUser = originalUpsertUser;
  AuthRepository.safe = originalSafe;
  AuthRepository.recordLog = originalLog;
});

function stubUser(calls: Array<Parameters<typeof AuthRepository.upsertUser>[0]>) {
  // Existing account: the domain allowlist only applies to new ones.
  TenantRepository.findUserByEmail = (async (email: string) => ({ id: "user-2", email })) as unknown as typeof TenantRepository.findUserByEmail;
  AuthRepository.upsertUser = (async (input) => {
    calls.push(input);
    return { id: "user-2", email: input.email, name: "Existing Name", role: "user" };
  }) as typeof AuthRepository.upsertUser;
  AuthRepository.safe = (async () => undefined) as typeof AuthRepository.safe;
  AuthRepository.recordLog = (async () => undefined) as typeof AuthRepository.recordLog;
}

describe("adding tenant members", () => {
  it("refuses to re-add an existing member, so an admin cannot demote an owner this way", async () => {
    const userCalls: Array<Parameters<typeof AuthRepository.upsertUser>[0]> = [];
    stubUser(userCalls);
    let roleWritten: string | null = null;
    TenantRepository.getMembership = async () => "owner";
    TenantRepository.upsertMember = (async (_tenant: string, _user: string, role: string) => {
      roleWritten = role;
    }) as typeof TenantRepository.upsertMember;

    await expect(
      TenantService.addMember(admin, { email: "owner@acme.test", role: "member" }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(roleWritten).toBeNull();
  });

  it("never renames an existing account", async () => {
    const userCalls: Array<Parameters<typeof AuthRepository.upsertUser>[0]> = [];
    stubUser(userCalls);
    TenantRepository.getMembership = async () => null;
    TenantRepository.upsertMember = (async () => undefined) as typeof TenantRepository.upsertMember;
    TenantRepository.listMembers = (async () => [
      {
        userId: "user-2",
        email: "new@acme.test",
        name: "Existing Name",
        role: "member",
        joinedAt: new Date(),
        lastSeenAt: null,
        apiKeyCount: 0,
      },
    ]) as unknown as typeof TenantRepository.listMembers;

    const member = await TenantService.addMember(admin, { email: "new@acme.test", name: "Renamed", role: "member" });
    expect(userCalls[0]).toMatchObject({ email: "new@acme.test", name: "Renamed", keepExistingName: true });
    expect(member.role).toBe("member");
  });

  it("still lets owners be granted only by owners", async () => {
    stubUser([]);
    TenantRepository.getMembership = async () => null;
    await expect(
      TenantService.addMember(admin, { email: "x@acme.test", role: "owner" }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
