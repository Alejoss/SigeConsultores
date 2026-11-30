import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";
import { getDatabasePool, getDb } from "../db";
import { appRouter } from "../routers";
import type { TrpcContext } from "../_core/context";
import { assertAnnualIntegrationDatabase } from "./helpers/annualTestSafety";
import { closeAnnualWorkspace, createAnnualWorkspace, PRESERVE_STRATEGY } from "../annual/store";
import { namespaceTable, quoteIdentifier } from "../annual/manifest";

// Refuse review/production before any connection. All rows are synthetic and owned.
assertAnnualIntegrationDatabase();
const C = 998752001, OTHER = 998752002, A = 998752011, CHIEF = 998752012, P = 998752021;
const OE = 998752031, SECOND = 998752032, FOREIGN = 998752033, ROLE = 998752091;
const OLD = 998752051, MIDDLE = 998752052, LATEST = 998752053, SECOND_ROW = 998752054, FOREIGN_ROW = 998752055, NEXT = 998752071;
let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
let claimed = false, targetId = 0;
const owned = new Map<any, number[]>();
const q = async (sql: string, args: any[] = []) => (await getDatabasePool().query(sql, args))[0] as any[];
const actor = { role: "manager", companyId: C, accountId: A };
function caller(year = 2026, chief = false) {
  const ctx: TrpcContext = {
    req: { headers: { "x-isge-company-id": String(C), "x-isge-year": String(year) } } as never,
    res: {} as never, user: null,
    manager: chief ? null : { companyId: C, companyName: "OE delete TEST", managerEmail: "oe-delete-fixture@example.invalid" },
    processLeader: chief ? { companyId: C, processId: P, processLeaderId: CHIEF, companyName: "OE delete TEST", leaderName: "Synthetic chief", leaderEmail: "oe-delete-chief@example.invalid" } : null,
  };
  return appRouter.createCaller(ctx).strategicObjectives;
}
async function seed(table: any, values: any[]) {
  await db.insert(table).values(values);
  owned.set(table, values.map(v => v.id));
}
const snapshot = () => q("SELECT * FROM strategicObjectiveMeasurements WHERE companyId IN (?,?) ORDER BY id", [C, OTHER]);
const remove = (measurementId: number, objectiveId = OE, year = 2026) => caller(year).deleteMeasurement({ companyId: C, objectiveId, measurementId });
const detail = (year = 2026, objectiveId = OE) => caller(year).getMeasurementDetail({ companyId: C, objectiveId });
const forbidden = async (promise: Promise<unknown>) => expect(promise).rejects.toMatchObject({ code: "FORBIDDEN" });

beforeAll(async () => {
  assertAnnualIntegrationDatabase();
  db = (await getDb())!;
  if (!db) throw new Error("Dedicated MySQL TEST database required");
  const ids = new Map<any, number[]>([
    [schema.accounts, [A, CHIEF]], [schema.companies, [C, OTHER]], [schema.processes, [P]],
    [schema.accountRoles, [ROLE]], [schema.strategicObjectives, [OE, SECOND, FOREIGN]],
    [schema.strategicObjectiveMeasurementConfigs, [998752041, 998752042]],
    [schema.strategicObjectiveMeasurements, [OLD, MIDDLE, LATEST, SECOND_ROW, FOREIGN_ROW]],
  ]);
  for (const [table, values] of ids) {
    if ((await q(`SELECT id FROM ${quoteIdentifier(getTableConfig(table).name)} WHERE id IN (${values.map(() => "?").join(",")})`, values)).length) throw new Error("Fixture ownership collision");
  }
  if ((await q("SELECT id FROM annualWorkspaces WHERE companyId IN (?,?)", [C, OTHER])).length) throw new Error("Annual fixture ownership collision");
  const [role] = await db.select().from(schema.roles).where(eq(schema.roles.slug, "process_leader"));
  if (!role) throw new Error("Canonical TEST roles required");
  await seed(schema.accounts, [A, CHIEF].map(id => ({ id, openId: `oe-delete-fixture-${id}`, name: "Synthetic OE deletion account", email: `oe-delete-${id}@example.invalid`, status: "active" })));
  await seed(schema.companies, [C, OTHER].map(id => ({ id, ownerAccountId: A, name: `OE deletion synthetic company ${id}`, status: "Activa" })));
  claimed = true;
  await seed(schema.processes, [{ id: P, companyId: C, name: "Synthetic process", processType: "soporte" }]);
  await seed(schema.accountRoles, [{ id: ROLE, accountId: CHIEF, companyId: C, processId: P, roleId: role.id, status: "active" }]);
  await seed(schema.strategicObjectives, [OE, SECOND, FOREIGN].map((id, index) => ({ id, companyId: id === FOREIGN ? OTHER : C, objective: `Synthetic OE ${id}`, description: "Preserved definition", target: "Preserved target text", startYear: 2026, endYear: 2027, orderIndex: index })));
  await seed(schema.strategicObjectiveMeasurementConfigs, [OE, SECOND].map((objectiveId, index) => ({ id: 998752041 + index, companyId: C, objectiveId, initialSituation: "Synthetic initial", expectedResult: "Synthetic result", indicator: "Synthetic indicator", baseline: 0, goal: 100, weight: 50, unit: "%", deadline: "2027-11-01" })));
  await seed(schema.strategicObjectiveMeasurements, [OLD, MIDDLE, LATEST, SECOND_ROW, FOREIGN_ROW].map((id, index) => ({ id, companyId: id === FOREIGN_ROW ? OTHER : C, objectiveId: id === SECOND_ROW ? SECOND : id === FOREIGN_ROW ? FOREIGN : OE, measurementDate: ["2026-10-01", "2026-11-10", "2026-11-27", "2026-11-20", "2026-11-21"][index], value: (index + 1) * 10, percent: (index + 1) * 10, observation: `Preserved observation ${id}`, evidence: "Plain synthetic reference", definitionSnapshot: JSON.stringify({ fixture: id }) })));
}, 60_000);

afterAll(async () => {
  if (!db) return;
  if (claimed) {
    const spaces = await q("SELECT id FROM annualWorkspaces WHERE companyId=?", [C]);
    for (const { id } of spaces) {
      // Only namespaces allocated to this absent-before-seeding company are touched.
      // Remove exact fixture IDs, never DROP/TRUNCATE or reuse a namespace.
      for (const [table, ids] of [
        ["strategicObjectiveMeasurements", [OLD, MIDDLE, LATEST, SECOND_ROW, NEXT]],
        ["strategicObjectiveMeasurementConfigs", [998752041, 998752042]],
        ["strategicObjectives", [OE, SECOND]], ["processes", [P]],
      ] as Array<[string, number[]]>) {
        const name = namespaceTable(Number(id), table);
        const exists = await q("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?", [name]);
        if (exists.length) await q(`DELETE FROM ${quoteIdentifier(name)} WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
      }
      for (const table of ["annualEntityLineage", "annualProcessStates", "annualFileRetentions"]) await q(`DELETE FROM ${quoteIdentifier(table)} WHERE workspaceId=?`, [id]);
      await q("DELETE FROM annualHistoricalResolutions WHERE targetWorkspaceId=?", [id]);
    }
    await q("DELETE FROM annualWorkspaces WHERE companyId=?", [C]);
  }
  for (const [table, ids] of [...owned].reverse()) await db.delete(table).where(inArray(table.id, ids));
}, 60_000);

describe("OE individual deletion — exact rows, real MySQL and annual guards", () => {
  it("rejects reader, foreign company/objective/measurement and unknown IDs without writing", async () => {
    const before = await snapshot();
    await forbidden(caller(2026, true).deleteMeasurement({ companyId: C, objectiveId: OE, measurementId: OLD }));
    await forbidden(caller().deleteMeasurement({ companyId: OTHER, objectiveId: FOREIGN, measurementId: FOREIGN_ROW }));
    for (const [objectiveId, measurementId] of [[FOREIGN, FOREIGN_ROW], [SECOND, OLD], [OE, FOREIGN_ROW], [OE, NEXT]]) await expect(remove(measurementId, objectiveId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await snapshot()).toEqual(before);
  });
  it("deletes only the old row; survivors, objective and config remain byte-identical", async () => {
    const before = await snapshot();
    const definitions = await q("SELECT * FROM strategicObjectives WHERE companyId=? ORDER BY id", [C]);
    const configs = await q("SELECT * FROM strategicObjectiveMeasurementConfigs WHERE companyId=? ORDER BY id", [C]);
    await expect(remove(OLD)).resolves.toMatchObject({ success: true });
    expect(await snapshot()).toEqual(before.filter(row => row.id !== OLD));
    expect(await q("SELECT * FROM strategicObjectives WHERE companyId=? ORDER BY id", [C])).toEqual(definitions);
    expect(await q("SELECT * FROM strategicObjectiveMeasurementConfigs WHERE companyId=? ORDER BY id", [C])).toEqual(configs);
    expect((await detail()).objective.latestMeasurement?.id).toBe(LATEST);
    await expect(remove(OLD)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("deleting the latest uses the surviving latest value in detail, list and overview", async () => {
    const before = await snapshot();
    await remove(LATEST);
    expect(await snapshot()).toEqual(before.filter(row => row.id !== LATEST));
    expect((await detail()).objective).toMatchObject({ percent: 20, latestMeasurement: { id: MIDDLE, value: 20 } });
    expect((await caller().list({ companyId: C })).find(row => row.id === OE)?.percent).toBe(20);
    expect((await caller().getMeasurementOverview({ companyId: C })).objectives.find(row => row.id === OE)?.percent).toBe(20);
  });
  it("deleting the final row yields null/unmeasured, not a fabricated zero", async () => {
    await remove(MIDDLE);
    const result = await detail();
    expect(result.measurements).toEqual([]);
    expect(result.objective.latestMeasurement).toBeNull();
    expect(result.objective.percent).toBeNull();
    expect((await caller().getMeasurementOverview({ companyId: C })).globalPercent).toBeNull();
    expect((await snapshot()).map(row => row.id)).toEqual([SECOND_ROW, FOREIGN_ROW]);
  });
  it("2026 and 2027 reject IDs absent from the selected annual namespace", async () => {
    const target = await createAnnualWorkspace({ companyId: C, year: 2027, sourceYear: 2026, strategy: { ...PRESERVE_STRATEGY }, actor });
    targetId = target.id;
    const table = quoteIdentifier(namespaceTable(targetId, "strategicObjectiveMeasurements"));
    await q(`INSERT INTO ${table}(id,companyId,objectiveId,measurementDate,value,percent,observation,evidence,definitionSnapshot) VALUES(?,?,?,'2027-01-01',95,95,'2027 fixture','Plain reference','{}'),(?,?,?,'2027-01-02',99,99,'2027 fixture','Plain reference','{}')`, [SECOND_ROW, C, SECOND, NEXT, C, OE]);
    const before = await snapshot();
    await expect(remove(NEXT, OE, 2026)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(remove(FOREIGN_ROW, OE, 2027)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await snapshot()).toEqual(before);
    expect((await detail(2027)).objective.latestMeasurement?.value).toBe(99);
  }, 60_000);
  it("an equal local ID in both years deletes exclusively the selected year's row", async () => {
    const before = await snapshot();
    await remove(SECOND_ROW, SECOND, 2027);
    expect(await snapshot()).toEqual(before);
    expect((await detail(2026, SECOND)).objective.latestMeasurement?.value).toBe(40);
    expect((await detail(2027, SECOND)).measurements).toEqual([]);
    await expect(remove(SECOND_ROW, SECOND, 2027)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await snapshot()).toEqual(before);
  });
  it("closed 2027 denies deletion and preserves its snapshot", async () => {
    const table = quoteIdentifier(namespaceTable(targetId, "strategicObjectiveMeasurements"));
    const before = await q(`SELECT * FROM ${table} ORDER BY id`);
    await closeAnnualWorkspace({ companyId: C, year: 2027, actor });
    await forbidden(remove(NEXT, OE, 2027));
    expect(await q(`SELECT * FROM ${table} ORDER BY id`)).toEqual(before);
  }, 60_000);
  it("closed 2026 also denies deletion without altering canonical business rows", async () => {
    const before = await snapshot();
    const closed = await closeAnnualWorkspace({ companyId: C, year: 2026, actor });
    const table = quoteIdentifier(namespaceTable(closed.id, "strategicObjectiveMeasurements"));
    const closedBefore = await q(`SELECT * FROM ${table} ORDER BY id`);
    await forbidden(remove(SECOND_ROW, SECOND, 2026));
    expect(await snapshot()).toEqual(before);
    expect(await q(`SELECT * FROM ${table} ORDER BY id`)).toEqual(closedBefore);
  }, 60_000);
});
