import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import bcrypt from "bcryptjs";
import type { TrpcContext } from "../../_core/context";
import { managerAuthRouter } from "../managerAuth";

// Exercise the actual profile procedures and bcrypt with an in-memory database.
// Annual storage/policy hydration have their own security tests; no SQL is run.
vi.mock("../../annual/requestScope", () => ({ runInAnnualRequestScope: async (_options: unknown, operation: () => unknown) => operation() }));
vi.mock("../../_core/teamAccessPolicy", () => ({ hydrateTeamAccessContext: async (ctx: TrpcContext) => ctx }));
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), getRoleIdBySlug: vi.fn() }));
vi.mock("../../db", () => ({ getDb: mocks.getDb }));
vi.mock("../../accountAuth", () => ({ getRoleIdBySlug: mocks.getRoleIdBySlug }));

const C = 71, ROLE = 9;
const CURRENT = "CurrentFixture123!", NEXT = "NextFixture456!";
type Account = { id: number; email: string | null; passwordHash: string | null; status: string };
type Role = { accountId: number; roleId: number; companyId: number; processId: number; status: string };
let accounts: Account[], assignments: Role[];
const dialect = new MySqlDialect();
let db: any;
function matches(predicate: any, value: (table: string, field: string) => unknown) {
  const query = dialect.sqlToQuery(predicate);
  const fields = [...query.sql.matchAll(/(LOWER\()?`([^`]+)`\.`([^`]+)`\)? = \?/g)];
  if (fields.length !== query.params.length) throw new Error(`Unexpected predicate: ${query.sql}`);
  return fields.every((match, index) => {
    const actual = value(match[2], match[3]);
    return (match[1] ? String(actual).toLowerCase() : actual) === query.params[index];
  });
}
function context(email = "current@example.invalid", companyId = C): TrpcContext {
  return { req: { headers: {} } as never, res: {} as never, user: null, processLeader: null,
    manager: { companyId, companyName: "Fixture company", managerEmail: email } };
}
function adminContext(): TrpcContext {
  return { ...context(), manager: null, user: { id: 500, openId: "fixture-admin", email: "admin@example.invalid", name: "Fixture admin", role: "admin" } };
}
function caller(ctx = context()) { return managerAuthRouter.createCaller(ctx); }
function role(accountId: number, status = "active", companyId = C, processId = 0): Role {
  return { accountId, roleId: ROLE, companyId, processId, status };
}
beforeEach(async () => {
  vi.clearAllMocks();
  accounts = [
    { id: 10, email: "previous@example.invalid", passwordHash: await bcrypt.hash("PreviousFixture123!", 4), status: "active" },
    { id: 20, email: "current@example.invalid", passwordHash: await bcrypt.hash(CURRENT, 4), status: "active" },
  ];
  assignments = [role(10), role(20)];
  db = {
    select: vi.fn(() => {
      let predicate: any;
      const builder: any = {
        from: () => builder, innerJoin: () => builder,
        where: (value: any) => { predicate = value; return builder; },
        limit: async (limit: number) => assignments.flatMap(assignment => {
          const account = accounts.find(row => row.id === assignment.accountId);
          if (!account) return [];
          return matches(predicate, (table, field) => {
            const source: Record<string, unknown> = table === "accounts" ? { ...account } : { ...assignment };
            return source[field];
          })
            ? [{ account: { ...account } }] : [];
        }).slice(0, limit),
      };
      return builder;
    }),
    update: vi.fn(() => ({ set: (values: Partial<Account>) => ({ where: async (predicate: any) => {
      for (const account of accounts) if (matches(predicate, (_table, field) => account[field as keyof Account])) Object.assign(account, values);
    } }) })),
  };
  mocks.getDb.mockResolvedValue(db); mocks.getRoleIdBySlug.mockResolvedValue(ROLE);
});

describe("Gerencia profile uses the authenticated active account", () => {
  it("updates the logged-in account rather than the first manager and preserves the other hash", async () => {
    const previousHash = accounts[0].passwordHash;
    await expect(caller().updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).resolves.toMatchObject({ success: true });
    expect(accounts[0].passwordHash).toBe(previousHash);
    expect(await bcrypt.compare(NEXT, accounts[1].passwordHash!)).toBe(true);
    expect(await bcrypt.compare(CURRENT, accounts[1].passwordHash!)).toBe(false);
    expect(db.update).toHaveBeenCalledOnce();
  });
  it("normalizes the authenticated email, without normalizing passwords", async () => {
    accounts[1].email = "Current@Example.Invalid";
    await expect(caller(context(" CURRENT@EXAMPLE.INVALID ")).updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).resolves.toMatchObject({ success: true });
  });
  it.each(["WrongFixture123!", " CurrentFixture123!", "currentFixture123!"])("rejects a wrong current password without changing either account (%s)", async password => {
    const hashes = accounts.map(row => row.passwordHash);
    await expect(caller().updateManagerPassword({ companyId: C, currentPassword: password, newPassword: NEXT })).rejects.toMatchObject({ code: "UNAUTHORIZED", message: "Contraseña actual incorrecta" });
    expect(accounts.map(row => row.passwordHash)).toEqual(hashes); expect(db.update).not.toHaveBeenCalled();
  });
  it("does not use the previous account when the session email has no active match", async () => {
    await expect(caller(context("unknown@example.invalid")).updateManagerPassword({ companyId: C, currentPassword: "PreviousFixture123!", newPassword: NEXT })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.update).not.toHaveBeenCalled();
  });
  it.each(["suspended-role", "disabled-account", "foreign-company", "process-assignment"])("rejects inactive or out-of-scope identity: %s", async variant => {
    if (variant === "suspended-role") assignments[1].status = "suspended";
    if (variant === "disabled-account") accounts[1].status = "disabled";
    if (variant === "foreign-company") assignments[1].companyId = C + 1;
    if (variant === "process-assignment") assignments[1].processId = 77;
    await expect(caller().updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.update).not.toHaveBeenCalled();
  });
  it("rejects another company before looking up credentials", async () => {
    await expect(caller().updateManagerPassword({ companyId: C + 1, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("rejects a process leader and an anonymous request", async () => {
    const leader = { ...context(), manager: null, processLeader: { processLeaderId: 20, leaderName: "Fixture leader", leaderEmail: "current@example.invalid", companyId: C, companyName: "Fixture company", processId: 77 } };
    await expect(caller(leader).updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller({ ...context(), manager: null }).updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it("does not choose an arbitrary account for an administrator when two managers are active", async () => {
    await expect(caller(adminContext()).updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.update).not.toHaveBeenCalled();
  });
  it("preserves administrator support for a company with one active manager, still requiring that password", async () => {
    assignments[0].status = "suspended";
    await expect(caller(adminContext()).updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).resolves.toMatchObject({ success: true });
    expect(await bcrypt.compare(NEXT, accounts[1].passwordHash!)).toBe(true);
  });
  it("rejects ambiguous duplicate email records instead of changing the first", async () => {
    accounts[0].email = accounts[1].email;
    await expect(caller().updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.update).not.toHaveBeenCalled();
  });
  it("rejects missing role configuration or a missing hash without writing", async () => {
    mocks.getRoleIdBySlug.mockResolvedValueOnce(null);
    await expect(caller().updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "NOT_FOUND" });
    accounts[1].passwordHash = null;
    await expect(caller().updateManagerPassword({ companyId: C, currentPassword: CURRENT, newPassword: NEXT })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.update).not.toHaveBeenCalled();
  });
  it("uses the same authenticated identity for email updates, preserving every password", async () => {
    const hashes = accounts.map(row => row.passwordHash);
    await expect(caller().updateManagerEmail({ companyId: C, newEmail: "updated@example.invalid" })).resolves.toMatchObject({ success: true });
    expect(accounts.map(row => row.email)).toEqual(["previous@example.invalid", "updated@example.invalid"]);
    expect(accounts.map(row => row.passwordHash)).toEqual(hashes);
  });
});
