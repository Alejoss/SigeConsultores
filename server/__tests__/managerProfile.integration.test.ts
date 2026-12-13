import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { accounts, accountRoles, companies } from "../../drizzle/schema";
import { getDb } from "../db";
import { getRoleIdBySlug } from "../accountAuth";
import { managerAuthRouter } from "../routers/managerAuth";
import type { TrpcContext } from "../_core/context";
import { assertAnnualIntegrationDatabase } from "./helpers/annualTestSafety";

// Hard refusal before connecting; no production/review or availability skip.
assertAnnualIntegrationDatabase();
const tag = `manager-profile-${randomUUID()}`;
const emails = [`previous-${tag}@example.invalid`, `current-${tag}@example.invalid`];
const passwords = ["PreviousFixture123!", "CurrentFixture123!"];
const next = "NewFixturePassword456!";
let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
let companyId: number | undefined;
const ids: number[] = [];
let roleId: number;
let hashes: string[];
function context(email = emails[1], admin = false): TrpcContext {
  return { req: { headers: {} } as never, res: {} as never, processLeader: null,
    user: admin ? { id: 1, openId: "fixture-admin", name: "Fixture admin", email: "admin@example.invalid", role: "admin" } : null,
    manager: admin ? null : { companyId: companyId!, companyName: "Manager profile fixture", managerEmail: email } };
}
const caller = (email = emails[1], admin = false) => managerAuthRouter.createCaller(context(email, admin));
const rows = () => db.select().from(accounts).where(inArray(accounts.id, ids));
const hashesById = async () => Object.fromEntries((await rows()).map(row => [row.id, row.passwordHash]));
beforeAll(async () => {
  assertAnnualIntegrationDatabase();
  db = (await getDb())!; if (!db) throw new Error("Dedicated MySQL TEST database required");
  const configuredRole = await getRoleIdBySlug(db, "company_manager");
  if (!configuredRole) throw new Error("Canonical TEST manager role required"); roleId = configuredRole;
  hashes = await Promise.all(passwords.map(password => bcrypt.hash(password, 4)));
  for (let index = 0; index < 2; index++) {
    const inserted = await db.insert(accounts).values({ openId: `${tag}-${index}`, email: emails[index], passwordHash: hashes[index], status: "active" });
    ids.push(Number(inserted[0].insertId));
  }
  const company = await db.insert(companies).values({ name: "Manager profile synthetic fixture", ownerAccountId: ids[0] });
  companyId = Number(company[0].insertId);
  await db.insert(accountRoles).values(ids.map(accountId => ({ accountId, companyId: companyId!, processId: 0, roleId, status: "active" as const })));
});
beforeEach(async () => {
  for (let index = 0; index < ids.length; index++) await db.update(accounts).set({ email: emails[index], passwordHash: hashes[index], status: "active" }).where(eq(accounts.id, ids[index]));
  await db.update(accountRoles).set({ status: "active" }).where(inArray(accountRoles.accountId, ids));
});
afterAll(async () => {
  if (!db || !ids.length) return;
  // Only rows this suite inserted are removed; no broad ranges or schema changes.
  await db.delete(accountRoles).where(inArray(accountRoles.accountId, ids));
  if (companyId) await db.delete(companies).where(eq(companies.id, companyId));
  await db.delete(accounts).where(inArray(accounts.id, ids));
});

describe("Manager profile credentials in dedicated MySQL TEST", () => {
  it("changes only the authenticated manager when the previous manager was inserted first", async () => {
    const original = await hashesById();
    await expect(caller().updateManagerPassword({ companyId: companyId!, currentPassword: passwords[1], newPassword: next })).resolves.toMatchObject({ success: true });
    const updated = await hashesById();
    expect(updated[ids[0]]).toBe(original[ids[0]]);
    expect(await bcrypt.compare(next, updated[ids[1]]!)).toBe(true);
    expect(await bcrypt.compare(passwords[1], updated[ids[1]]!)).toBe(false);
  });
  it("normalizes the authenticated email while matching the actual SQL identity", async () => {
    await expect(caller(` ${emails[1].toUpperCase()} `).updateManagerPassword({ companyId: companyId!, currentPassword: passwords[1], newPassword: next })).resolves.toMatchObject({ success: true });
    expect((await hashesById())[ids[0]]).toBe(hashes[0]);
  });
  it("rejects another manager's current password without changing any account", async () => {
    const original = await hashesById();
    await expect(caller().updateManagerPassword({ companyId: companyId!, currentPassword: passwords[0], newPassword: next })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await hashesById()).toEqual(original);
  });
  it("ignores a suspended manager role rather than falling back to another account", async () => {
    await db.update(accountRoles).set({ status: "suspended" }).where(eq(accountRoles.accountId, ids[1]));
    const original = await hashesById();
    await expect(caller().updateManagerPassword({ companyId: companyId!, currentPassword: passwords[1], newPassword: next })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await hashesById()).toEqual(original);
  });
  it("rejects a disabled account with an otherwise active manager role", async () => {
    await db.update(accounts).set({ status: "disabled" }).where(eq(accounts.id, ids[1]));
    const original = await hashesById();
    await expect(caller().updateManagerPassword({ companyId: companyId!, currentPassword: passwords[1], newPassword: next })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await hashesById()).toEqual(original);
  });
  it("does not select an arbitrary manager for an administrator", async () => {
    const original = await hashesById();
    await expect(caller(emails[1], true).updateManagerPassword({ companyId: companyId!, currentPassword: passwords[1], newPassword: next })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await hashesById()).toEqual(original);
  });
  it("updates only the logged-in manager email and preserves both password hashes", async () => {
    await expect(caller().updateManagerEmail({ companyId: companyId!, newEmail: `updated-${tag}@example.invalid` })).resolves.toMatchObject({ success: true });
    const updated = await rows();
    expect(updated.find(row => row.id === ids[0])!.email).toBe(emails[0]);
    expect(updated.find(row => row.id === ids[1])!.email).toBe(`updated-${tag}@example.invalid`);
    expect(await hashesById()).toEqual({ [ids[0]]: hashes[0], [ids[1]]: hashes[1] });
  });
});
