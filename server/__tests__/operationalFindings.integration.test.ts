import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  accountRoles,
  accounts,
  audits,
  companies,
  inspections,
  linkedCommitmentEvidence,
  linkedCommitments,
  operationalFindingBaselines,
  operationalFindings,
  operationalFindingTasks,
  processes,
  roles,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { getConsolidatedScheduleActivities } from "../lib/consolidatedScheduleActivities";
import { linkedCommitmentsRouter } from "../routers/linkedCommitments";
import { operationalFindingsRouter } from "../routers/operationalFindings";
vi.mock("../storage", () => ({ storageGet: vi.fn(async () => ({url:"/test-evidence"})), storageDelete: vi.fn(async () => {}) }));
// Preserve the production tRPC path used by annual scope and ACL checks.
const integrationRouter = router({
  operationalFindings: operationalFindingsRouter,
  linkedCommitments: linkedCommitmentsRouter,
});

const testName = `Hallazgos operativos ${Date.now()}`;
let companyId = 0;
const accountIds: number[] = [];
let firstLeaderAccountId = 0;
let secondLeaderAccountId = 0;
let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
let auditId = 0;
let inspectionId = 0;
let processOneId = 0;
let processTwoId = 0;
let auditFindingId = 0;
let inspectionFindingId = 0;

function managerCaller() {
  return integrationRouter.createCaller({
    user: { role: "admin" },
    manager: null,
    processLeader: null,
    req: {} as never,
    res: {} as never,
  } as never).operationalFindings;
}

function linkManagerCaller() {
  return integrationRouter.createCaller({
    user: { role: "admin" },
    manager: null,
    processLeader: null,
    req: {} as never,
    res: {} as never,
  } as never).linkedCommitments;
}

function leaderCaller(processId: number) {
  return integrationRouter.createCaller({
    user: null,
    manager: null,
    processLeader: {
      processLeaderId: processId === processOneId ? firstLeaderAccountId : secondLeaderAccountId,
      leaderName: "Jefe de prueba",
      leaderEmail: "hallazgos-prueba@example.test",
      processId,
      companyId,
      companyName: "Empresa temporal de hallazgos",
    },
    req: {} as never,
    res: {} as never,
  } as never).linkedCommitments;
}

beforeAll(async () => {
  db = (await getDb()) as NonNullable<Awaited<ReturnType<typeof getDb>>>;
  if (!db) throw new Error("La base aislada de hallazgos no está disponible.");
  const [leaderRole] = await db.select({ id: roles.id }).from(roles)
    .where(eq(roles.slug, "process_leader")).limit(1);
  if (!leaderRole) throw new Error("Rol process_leader no disponible.");
  for (const suffix of ["owner", "leader-one", "leader-two"]) {
    const result = await db.insert(accounts).values({
      openId: `finding-${suffix}-${Date.now()}`,
      name: `${testName} ${suffix}`,
      email: `finding-${suffix}-${Date.now()}@example.test`,
      status: "active",
    });
    accountIds.push(Number(result[0].insertId));
  }
  [, firstLeaderAccountId, secondLeaderAccountId] = accountIds;
  const company = await db.insert(companies).values({
    name: testName,
    ownerAccountId: accountIds[0],
    status: "En Proceso",
  });
  companyId = Number(company[0].insertId);

  const firstProcess = await db.insert(processes).values({
    companyId,
    name: "Proceso temporal uno",
    processType: "misional",
  });
  const secondProcess = await db.insert(processes).values({
    companyId,
    name: "Proceso temporal dos",
    processType: "soporte",
  });
  processOneId = Number(firstProcess[0].insertId);
  processTwoId = Number(secondProcess[0].insertId);

  await db.insert(accountRoles).values([
    { accountId: firstLeaderAccountId, roleId: leaderRole.id, companyId, processId: processOneId, status: "active" },
    { accountId: secondLeaderAccountId, roleId: leaderRole.id, companyId, processId: processTwoId, status: "active" },
  ]);

  const audit = await db.insert(audits).values({
    companyId,
    managementSystem: "Auditoría temporal",
    findingsMajorNC: 2,
    closuresMajorNC: 1,
    orderIndex: 0,
  });
  auditId = Number(audit[0].insertId);
  const inspection = await db.insert(inspections).values({
    companyId,
    managementSystem: "Inspección temporal",
    findings: 3,
    closures: 1,
    orderIndex: 0,
  });
  inspectionId = Number(inspection[0].insertId);
});

afterAll(async () => {
  if (!db) return;
  // Only the freshly inserted company and accounts belong to this suite.
  if (companyId) {
    await db.delete(linkedCommitmentEvidence).where(eq(linkedCommitmentEvidence.companyId, companyId));
    await db.delete(linkedCommitments).where(eq(linkedCommitments.companyId, companyId));
    await db.delete(operationalFindingTasks).where(eq(operationalFindingTasks.companyId, companyId));
    await db.delete(operationalFindings).where(eq(operationalFindings.companyId, companyId));
    await db.delete(operationalFindingBaselines).where(eq(operationalFindingBaselines.companyId, companyId));
    await db.delete(accountRoles).where(eq(accountRoles.companyId, companyId));
    await db.delete(processes).where(eq(processes.companyId, companyId));
    await db.delete(audits).where(eq(audits.companyId, companyId));
    await db.delete(inspections).where(eq(inspections.companyId, companyId));
    await db.delete(companies).where(eq(companies.id, companyId));
  }
  if (accountIds.length) await db.delete(accounts).where(inArray(accounts.id, accountIds));
});

describe("Hallazgos operativos: integración aislada", () => {
  it("preserva el histórico de Auditoría y bloquea cierres manuales fuera del proceso vinculado", async () => {
    const manager = managerCaller();
    const created = await manager.create({
      companyId,
      sourceType: "audit",
      sourceId: auditId,
      classification: "observation",
      finding: "Hallazgo temporal de auditoría",
      closureTask: "Corregir el hallazgo temporal",
      targetDate: "2026-10-15",
    });
    auditFindingId = created.id;

    let [audit] = await db.select().from(audits).where(eq(audits.id, auditId));
    expect(audit).toMatchObject({
      findingsMajorNC: 0,
      closuresMajorNC: 0,
      findingsObservations: 1,
      closuresObservations: 0,
    });

    await expect(manager.update({ id: auditFindingId, companyId, completed: true })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    [audit] = await db.select().from(audits).where(eq(audits.id, auditId));
    expect(audit.closuresObservations).toBe(0);
  });

  it("solo cierra el hallazgo de Auditoría cuando todos los procesos vinculados cumplen y lo muestra en Cronograma", async () => {
    const links = await linkManagerCaller().createLinks({
      companyId,
      sourceType: "audit_finding",
      sourceId: auditFindingId,
      processIds: [processOneId, processTwoId],
    });
    expect(links.created).toBe(2);

    const rows = await db
      .select()
      .from(linkedCommitments)
      .where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceType, "audit_finding")));
    await leaderCaller(processOneId).updateProgress({
      id: rows.find(row => row.processId === processOneId)!.id,
      companyId,
      status: "completed",
    });
    let [finding] = await db.select().from(operationalFindings).where(eq(operationalFindings.id, auditFindingId));
    expect(finding.completed).toBe(false);

    await leaderCaller(processTwoId).updateProgress({
      id: rows.find(row => row.processId === processTwoId)!.id,
      companyId,
      status: "completed",
    });
    [finding] = await db.select().from(operationalFindings).where(eq(operationalFindings.id, auditFindingId));
    expect(finding.completed).toBe(true);

    const [audit] = await db.select().from(audits).where(eq(audits.id, auditId));
    expect(audit.closuresObservations).toBe(1);
    const schedule = await getConsolidatedScheduleActivities(processOneId);
    expect(schedule.some(item => item.id === `linked-commitment-${rows[0].id}`)).toBe(true);
  });

  it("elimina desde Auditorías el hallazgo y todas sus responsabilidades vinculadas", async () => {
    const manager = managerCaller();
    await manager.delete({ id: auditFindingId, companyId });

    const deletedFinding = await db
      .select()
      .from(operationalFindings)
      .where(eq(operationalFindings.id, auditFindingId));
    expect(deletedFinding).toHaveLength(0);
    const remainingLinks = await db
      .select()
      .from(linkedCommitments)
      .where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceType, "audit_finding")));
    expect(remainingLinks).toHaveLength(0);
    const [audit] = await db.select().from(audits).where(eq(audits.id, auditId));
    expect(audit).toMatchObject({ findingsObservations: 0, closuresObservations: 0 });
    const schedule = await getConsolidatedScheduleActivities(processOneId);
    expect(schedule.some(item => item.id.startsWith("linked-commitment-"))).toBe(false);
  });

  it("aplica el mismo detalle y cierre automático en Inspecciones y Simulacros", async () => {
    const manager = managerCaller();
    const created = await manager.create({
      companyId,
      sourceType: "inspection",
      sourceId: inspectionId,
      classification: "major_nc",
      finding: "Hallazgo temporal de inspección",
      closureTask: "Corregir condición identificada",
      targetDate: "2026-11-20",
    });
    inspectionFindingId = created.id;
    let [inspection] = await db.select().from(inspections).where(eq(inspections.id, inspectionId));
    expect(inspection).toMatchObject({ findings: 1, closures: 0 });

    await linkManagerCaller().createLinks({
      companyId,
      sourceType: "inspection_finding",
      sourceId: inspectionFindingId,
      processIds: [processOneId],
    });
    const [link] = await db
      .select()
      .from(linkedCommitments)
      .where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceType, "inspection_finding")));
    await leaderCaller(processOneId).updateProgress({ id: link.id, companyId, status: "completed" });

    [inspection] = await db.select().from(inspections).where(eq(inspections.id, inspectionId));
    expect(inspection).toMatchObject({ findings: 1, closures: 1 });
  });

  it("conserva la primera tarea, permite responsables independientes y cierra un solo hallazgo al cumplir todas", async () => {
    const manager = managerCaller(), links = linkManagerCaller();
    const { id } = await manager.create({ companyId, sourceType: "audit", sourceId: auditId, classification: "minor_nc", finding: "Hallazgo único", closureTask: "Primera tarea intacta", referenceResponsible: "Compras", targetDate: "2026-12-15" });
    const [before] = await db.select().from(operationalFindings).where(eq(operationalFindings.id, id));
    const extra = await manager.createTask({ companyId, findingId: id, closureTask: "Segunda tarea independiente", referenceResponsible: "SIG" });
    const [after] = await db.select().from(operationalFindings).where(eq(operationalFindings.id, id));
    for (const field of ["finding", "closureTask", "referenceResponsible", "targetDate"] as const) expect(after[field]).toEqual(before[field]);
    expect(await manager.listTasks({ companyId, findingId: id })).toMatchObject([{ taskId: null, closureTask: before.closureTask, completed: false }, { taskId: extra.id, closureTask: "Segunda tarea independiente", completed: false, targetDate: before.targetDate }]);
    await links.createLinks({ companyId, sourceType: "audit_finding", sourceId: id, processIds: [processOneId] });
    await links.createLinks({ companyId, sourceType: "audit_finding", sourceId: id, taskId: extra.id, processIds: [processTwoId] });
    expect((await manager.listTasks({ companyId, findingId: id })).map(t => t.processIds)).toEqual([[processOneId], [processTwoId]]);
    const rows = await db.select().from(linkedCommitments).where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceId, id), eq(linkedCommitments.sourceType, "audit_finding")));
    const original = rows.find(r => r.sourceSubId === id)!, second = rows.find(r => r.sourceSubId === -extra.id)!;
    await leaderCaller(processOneId).updateProgress({ id: original.id, companyId, status: "completed" });
    expect((await manager.listTasks({ companyId, findingId: id })).map(t => t.completed)).toEqual([true, false]);
    expect((await db.select().from(operationalFindings).where(eq(operationalFindings.id, id)))[0].completed).toBe(false);
    await expect(leaderCaller(processOneId).updateProgress({ id: second.id, companyId, status: "completed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await leaderCaller(processTwoId).updateProgress({ id: second.id, companyId, status: "completed" });
    expect((await db.select().from(operationalFindings).where(eq(operationalFindings.id, id)))[0].completed).toBe(true);
    expect((await db.select().from(audits).where(eq(audits.id, auditId)))[0]).toMatchObject({ findingsMinorNC: 1, closuresMinorNC: 1 });
    const originalSnapshot = (await db.select().from(linkedCommitments).where(eq(linkedCommitments.id, original.id)))[0];
    await manager.updateTask({ companyId, findingId: id, taskId: extra.id, closureTask: "Segunda tarea corregida", referenceResponsible: "Otro responsable", targetDate: "2026-12-20" });
    expect((await db.select().from(linkedCommitments).where(eq(linkedCommitments.id, original.id)))[0]).toEqual(originalSnapshot);
    expect((await db.select().from(linkedCommitments).where(eq(linkedCommitments.id, second.id)))[0]).toMatchObject({ title: "Segunda tarea corregida", referenceResponsible: "Otro responsable" });
    expect((await links.createLinks({ companyId, sourceType: "audit_finding", sourceId: id, taskId: extra.id, processIds: [processTwoId] })).created).toBe(0);
    expect((await links.createLinks({ companyId, sourceType: "audit_finding", sourceId: id, taskId: extra.id, processIds: [processOneId] })).created).toBe(1);
    const [shared] = await db.select().from(linkedCommitments).where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceId, id), eq(linkedCommitments.sourceSubId, -extra.id), eq(linkedCommitments.processId, processOneId)));
    expect((await db.select().from(operationalFindings).where(eq(operationalFindings.id, id)))[0].completed).toBe(false);
    await leaderCaller(processOneId).updateProgress({ id: shared.id, companyId, status: "completed" });
    const third = await manager.createTask({ companyId, findingId: id, closureTask: "Tercera tarea sin vínculo" });
    expect((await db.select().from(operationalFindings).where(eq(operationalFindings.id, id)))[0].completed).toBe(false);
    await manager.deleteTask({ companyId, findingId: id, taskId: third.id });
    expect((await db.select().from(operationalFindings).where(eq(operationalFindings.id, id)))[0].completed).toBe(true);
    const schedule = await getConsolidatedScheduleActivities(processOneId);
    expect(schedule.filter(r => [`linked-commitment-${original.id}`, `linked-commitment-${shared.id}`].includes(r.id))).toHaveLength(2);
    await expect(manager.updateTask({ companyId, findingId: id, taskId: extra.id, completed: true } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(manager.deleteTask({ companyId, findingId: inspectionFindingId, taskId: extra.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(links.createLinks({ companyId, sourceType: "inspection_finding", sourceId: id, taskId: extra.id, processIds: [processOneId] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(links.listSourceProgress({ companyId, sourceType: "audit_finding", sourceId: id, taskId: -extra.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(links.listSourceEvidence({ companyId, sourceType: "company_compliance", sourceId: id, taskId: extra.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(manager.listTasks({ companyId: companyId + 1, findingId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const leaderManagement = integrationRouter.createCaller({ user: null, manager: null, processLeader: { processLeaderId: firstLeaderAccountId, processId: processOneId, companyId }, req: {}, res: {} } as never).operationalFindings;
    await expect(leaderManagement.createTask({ companyId, findingId: id, closureTask: "No autorizado" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await manager.delete({ companyId, id });
    expect(await db.select().from(operationalFindingTasks).where(eq(operationalFindingTasks.findingId, id))).toHaveLength(0);
  });

  it("aísla las evidencias y retira una tarea adicional sin alterar la original ni sus vínculos", async () => {
    const manager = managerCaller(), links = linkManagerCaller();
    const { id } = await manager.create({ companyId, sourceType: "audit", sourceId: auditId, classification: "observation", finding: "Borrado acotado", closureTask: "Original conservada" });
    const extra = await manager.createTask({ companyId, findingId: id, closureTask: "Adicional a retirar" });
    await links.createLinks({ companyId, sourceType: "audit_finding", sourceId: id, processIds: [processOneId] });
    await links.createLinks({ companyId, sourceType: "audit_finding", sourceId: id, taskId: extra.id, processIds: [processTwoId] });
    const rows = await db.select().from(linkedCommitments).where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceId, id), eq(linkedCommitments.sourceType, "audit_finding")));
    const original = rows.find(r => r.sourceSubId === id)!, second = rows.find(r => r.sourceSubId === -extra.id)!;
    await db.insert(linkedCommitmentEvidence).values([original, second].map((r, i) => ({ companyId, linkedCommitmentId: r.id, fileName: `task-${i}.pdf`, fileKey: `test-only-task-${r.id}.pdf`, fileUrl: "/fixture", mimeType: "application/pdf" })));
    expect((await links.listSourceEvidence({ companyId, sourceType: "audit_finding", sourceId: id })).map(e => e.fileName)).toEqual(["task-0.pdf"]);
    expect((await links.listSourceEvidence({ companyId, sourceType: "audit_finding", sourceId: id, taskId: extra.id })).map(e => e.fileName)).toEqual(["task-1.pdf"]);
    await manager.update({ companyId, id, finding: "Descripción compartida corregida" });
    const updated = await db.select().from(linkedCommitments).where(and(eq(linkedCommitments.companyId, companyId), eq(linkedCommitments.sourceId, id)));
    expect(updated.every(r => r.description === "Observación — Descripción compartida corregida")).toBe(true);
    const preserved = updated.find(r => r.id === original.id)!;
    await manager.deleteTask({ companyId, findingId: id, taskId: extra.id });
    expect((await db.select().from(linkedCommitments).where(eq(linkedCommitments.id, original.id)))[0]).toEqual(preserved);
    expect(await db.select().from(linkedCommitments).where(eq(linkedCommitments.id, second.id))).toHaveLength(0);
    expect((await links.listSourceEvidence({ companyId, sourceType: "audit_finding", sourceId: id })).map(e => e.fileName)).toEqual(["task-0.pdf"]);
    expect(await db.select().from(linkedCommitmentEvidence).where(eq(linkedCommitmentEvidence.linkedCommitmentId, second.id))).toHaveLength(0);
    await manager.delete({ companyId, id });
    expect(await db.select().from(linkedCommitmentEvidence).where(eq(linkedCommitmentEvidence.linkedCommitmentId, original.id))).toHaveLength(0);
  });
});
