import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  companies,
  processes,
  operationalReports,
  operationalReportEvents,
  operationalReportFiles,
  annualWorkspaces,
  annualProcessStates,
  companyTeamProcessAccess,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { router } from "../_core/trpc";
import { operationalReportsRouter } from "../routers/operationalReports";
import { getConsolidatedScheduleActivities } from "../lib/consolidatedScheduleActivities";
import {
  assertCanonicalFixtureDatabase,
  createCanonicalChiefFixtures,
} from "./helpers/canonicalChiefFixtures";
import { runInAnnualScope } from "../annual/runtime";
import {
  listOperationalReports,
  updateReportAttention,
} from "../lib/operationalReports";
import type { TrpcContext } from "../_core/context";
const storage = vi.hoisted(() => ({
  put: vi.fn(async (key: string) => ({
    key: `uploads/${key}`,
    url: "https://files.example.test/new",
  })),
  get: vi.fn(async (key: string) => ({
    key,
    url: "https://files.example.test/fresh",
  })),
  remove: vi.fn(async () => {}),
}));
vi.mock("../storage", () => ({
  storagePut: storage.put,
  storageGet: storage.get,
  storageDelete: storage.remove,
}));
const api = router({ operationalReports: operationalReportsRouter });
const chiefs = createCanonicalChiefFixtures("operationalReports");
let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
let companyId = 0,
  otherCompanyId = 0,
  source = 0,
  receiver = 0,
  extra = 0,
  foreign = 0;
const ownedReportIds: number[] = [];
const scope = (processId: number) => ({ companyId, processId });
function context(processId?: number, year = 2026): TrpcContext {
  return {
    user: processId ? null : { role: "admin", name: "Administrador sintético" },
    manager: null,
    processLeader: processId
      ? {
          processLeaderId: chiefs.accountId(companyId, processId),
          leaderName: `Jefe sintético ${processId}`,
          leaderEmail: "test@example.test",
          companyId,
          companyName: "Empresa ficticia de Reportes",
          processId,
        }
      : null,
    req: {
      headers: {
        "x-isge-company-id": String(companyId),
        "x-isge-year": String(year),
      },
    },
    res: {},
  } as TrpcContext;
}
const caller = (processId?: number) =>
  api.createCaller(context(processId)).operationalReports;
async function draft(values: Record<string, unknown> = {}) {
  const row = await caller(source).saveDraft({
    ...scope(source),
    clientKey: randomUUID(),
    title: " Reparar tomacorriente ",
    description: " Mantener espacios y descripción del daño. ",
    location: "Oficina ficticia",
    priority: "normal",
    responsibleProcessId: receiver,
    ...values,
  });
  ownedReportIds.push(row.id);
  return row;
}
async function sent() {
  const row = await draft();
  return caller(source).send({
    ...scope(source),
    id: row.id,
    expectedVersion: row.version,
  });
}
async function received() {
  const row = await sent();
  return caller(receiver).acknowledge({
    ...scope(receiver),
    id: row.id,
    expectedVersion: row.version,
  });
}
// Este circuito prepara 2026 y consulta su histórico desde 2027. Solo se fija
// Date; los temporizadores de conexiones, leases y MySQL siguen siendo reales.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());
beforeAll(async () => {
  assertCanonicalFixtureDatabase();
  db = (await getDb())!;
  const [first] = await db
    .insert(companies)
    .values({
      name: `Reportes TEST ${randomUUID()}`,
      ownerAccountId: 1,
      status: "En Proceso",
    })
    .$returningId();
  companyId = first.id;
  const [other] = await db
    .insert(companies)
    .values({
      name: `Otra empresa TEST ${randomUUID()}`,
      ownerAccountId: 1,
      status: "En Proceso",
    })
    .$returningId();
  otherCompanyId = other.id;
  for (const [name, set] of [
    ["Emisor", (id: number) => (source = id)],
    ["Mantenimiento", (id: number) => (receiver = id)],
    ["Tercera área", (id: number) => (extra = id)],
  ] as const) {
    const [row] = await db
      .insert(processes)
      .values({ companyId, name, processType: "soporte" })
      .$returningId();
    set(row.id);
    await chiefs.register(db, { companyId, processId: row.id });
  }
  const [f] = await db
    .insert(processes)
    .values({
      companyId: otherCompanyId,
      name: "Área ajena",
      processType: "soporte",
    })
    .$returningId();
  foreign = f.id;
}, 30000);
afterAll(async () => {
  if (!db) return;
  assertCanonicalFixtureDatabase();
  if (ownedReportIds.length) {
    await db
      .delete(operationalReportFiles)
      .where(inArray(operationalReportFiles.reportId, ownedReportIds));
    await db
      .delete(operationalReportEvents)
      .where(inArray(operationalReportEvents.reportId, ownedReportIds));
    await db
      .delete(operationalReports)
      .where(
        and(
          eq(operationalReports.companyId, companyId),
          inArray(operationalReports.id, ownedReportIds)
        )
      );
  }
  await chiefs.cleanup();
  const ws = await db
    .select({ id: annualWorkspaces.id })
    .from(annualWorkspaces)
    .where(eq(annualWorkspaces.companyId, companyId));
  if (ws.length)
    await db.delete(annualProcessStates).where(
      inArray(
        annualProcessStates.workspaceId,
        ws.map(w => w.id)
      )
    );
  await db
    .delete(annualWorkspaces)
    .where(eq(annualWorkspaces.companyId, companyId));
  await db
    .delete(processes)
    .where(
      inArray(processes.id, [source, receiver, extra, foreign].filter(Boolean))
    );
  await db
    .delete(companies)
    .where(inArray(companies.id, [companyId, otherCompanyId].filter(Boolean)));
}, 30000);
describe("Reportes entre áreas · circuito real TEST", () => {
  it("catálogo de toda la empresa no concede acceso de gestión al destinatario", async () => {
    const catalog = await caller(source).listAssignableProcesses(scope(source));
    expect(catalog.map(p => p.id)).toEqual(
      expect.arrayContaining([source, receiver, extra])
    );
    expect(catalog.some(p => p.id === foreign)).toBe(false);
    await expect(
      caller(source).listSent(scope(receiver))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      draft({ responsibleProcessId: foreign })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("autosave mantiene texto y la versión obsoleta no sobrescribe; clientKey es idempotente", async () => {
    const row = await draft();
    expect(row.title).toBe(" Reparar tomacorriente ");
    const retried = await caller(source).saveDraft({
      ...scope(source),
      clientKey: row.clientKey,
      title: "NO SOBRESCRIBIR",
      description: "",
      location: "",
      priority: "normal",
    });
    expect(retried.id).toBe(row.id);
    expect(retried.title).toBe(row.title);
    const updated = await caller(source).saveDraft({
      ...scope(source),
      id: row.id,
      expectedVersion: row.version,
      clientKey: row.clientKey,
      title: "Nuevo texto",
      description: row.description,
      location: row.location,
      priority: "urgent",
      responsibleProcessId: receiver,
    });
    await expect(
      caller(source).saveDraft({
        ...scope(source),
        id: row.id,
        expectedVersion: row.version,
        clientKey: row.clientKey,
        title: "Texto viejo",
        description: "",
        location: "",
        priority: "normal",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await caller(source).listSent(scope(source))).find(r => r.id === row.id)
        ?.title
    ).toBe(updated.title);
  });
  it("no muestra el borrador al receptor y exige envío completo; envío repetido genera un solo evento", async () => {
    const row = await draft({ title: "" });
    expect(
      (await caller(receiver).listReceived(scope(receiver))).some(
        r => r.id === row.id
      )
    ).toBe(false);
    await expect(
      caller(source).send({
        ...scope(source),
        id: row.id,
        expectedVersion: row.version,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const complete = await draft();
    const input = {
      ...scope(source),
      id: complete.id,
      expectedVersion: complete.version,
    };
    const [one, two] = await Promise.all([
      caller(source).send(input),
      caller(source).send(input),
    ]);
    expect(one.id).toBe(two.id);
    expect(
      (await caller(receiver).listReceived(scope(receiver)))
        .find(r => r.id === complete.id)
        ?.events.filter(e => e.kind === "sent")
    ).toHaveLength(1);
  });
  it("recibido es explícito e irreversible y no significa resuelto; solo recibe el destinatario", async () => {
    const row = await sent();
    const listed = (await caller(receiver).listReceived(scope(receiver))).find(
      r => r.id === row.id
    )!;
    expect(listed.receivedAt).toBeNull();
    await expect(
      caller(source).acknowledge({
        ...scope(source),
        id: row.id,
        expectedVersion: row.version,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(extra).acknowledge({
        ...scope(extra),
        id: row.id,
        expectedVersion: row.version,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const input = {
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
    };
    const acknowledged = await caller(receiver).acknowledge(input);
    const repeat = await caller(receiver).acknowledge(input);
    expect(acknowledged.status).toBe("received");
    expect(acknowledged.resolvedAt).toBeNull();
    expect(repeat.events.filter(e => e.kind === "received")).toHaveLength(1);
  });
  it("conserva bitácora, evita notas duplicadas, valida fechas y admite cierre/reapertura", async () => {
    let row = await received();
    const key = randomUUID();
    const input = {
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
      visitDate: "2026-12-21",
      estimatedSolutionDate: "2026-12-23",
      note: " Primera revisión ",
      clientEventKey: key,
    };
    row = await caller(receiver).updateAttention(input);
    row = await caller(receiver).updateAttention(input);
    expect(
      row.events.filter(e => e.note === " Primera revisión ")
    ).toHaveLength(1);
    await expect(
      caller(receiver).updateAttention({
        ...scope(receiver),
        id: row.id,
        expectedVersion: row.version,
        visitDate: "2026-12-25",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    row = await caller(receiver).updateAttention({
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
      note: "Reparación terminada",
      resolved: true,
    });
    expect(row.status).toBe("resolved");
    row = await caller(receiver).updateAttention({
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
      resolved: false,
      visitDate: "",
      estimatedSolutionDate: "",
    });
    expect(row.status).toBe("in_attention");
    expect(row.visitDate).toBeNull();
    expect(row.events.map(e => e.kind)).toEqual(
      expect.arrayContaining(["resolved", "reopened"])
    );
    expect(row.events.some(e => e.note === " Primera revisión ")).toBe(true);
  });
  it("cronograma usa una actividad por solución, no por visita, y solo resuelto alcanza 100%", async () => {
    let row = await received();
    row = await caller(receiver).updateAttention({
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
      visitDate: "2026-12-21",
    });
    expect(
      (await getConsolidatedScheduleActivities(receiver)).some(
        a => a.id === `operational-report:${row.id}`
      )
    ).toBe(false);
    row = await caller(receiver).updateAttention({
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
      estimatedSolutionDate: "2026-12-24",
    });
    let schedule = (await getConsolidatedScheduleActivities(receiver)).filter(
      a => a.id === `operational-report:${row.id}`
    );
    expect(schedule).toHaveLength(1);
    expect(schedule[0].completionPercentage).toBe(0);
    expect(schedule[0].navigation).toEqual({
      destination: "operational_report",
      reportId: row.id,
    });
    row = await caller(receiver).updateAttention({
      ...scope(receiver),
      id: row.id,
      expectedVersion: row.version,
      resolved: true,
    });
    schedule = (await getConsolidatedScheduleActivities(receiver)).filter(
      a => a.id === `operational-report:${row.id}`
    );
    expect(schedule[0].completionPercentage).toBe(100);
  });
  it("archivos son opcionales, privados, idempotentes y ACL/MIME se validan antes de almacenamiento", async () => {
    const row = await draft();
    const input = {
      ...scope(source),
      id: row.id,
      fileName: "foto.pdf",
      mimeType: "application/pdf" as const,
      fileBase64: Buffer.from("%PDF-1.7\nfixture").toString("base64"),
    };
    const attachment = await caller(source).uploadFile(input);
    const repeat = await caller(source).uploadFile(input);
    expect(repeat.id).toBe(attachment.id);
    expect(attachment.url).toContain("fresh");
    expect(storage.put.mock.calls.at(-1)?.[0]).toContain(
      `operational-reports/${companyId}/${row.id}/`
    );
    const calls = storage.put.mock.calls.length;
    await expect(
      caller(extra).uploadFile({ ...input, ...scope(extra) })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(source).uploadFile({
        ...input,
        fileBase64: Buffer.from("<script>bad</script>").toString("base64"),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(storage.put).toHaveBeenCalledTimes(calls);
    let fresh = (await caller(source).listSent(scope(source))).find(
      r => r.id === row.id
    )!;
    fresh = await caller(source).send({
      ...scope(source),
      id: row.id,
      expectedVersion: fresh.version,
    });
    await expect(caller(source).uploadFile(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller(receiver).uploadFile({ ...input, ...scope(receiver) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    fresh = await caller(receiver).acknowledge({
      ...scope(receiver),
      id: row.id,
      expectedVersion: fresh.version,
    });
    expect(
      (
        await caller(receiver).uploadFile({
          ...input,
          ...scope(receiver),
          fileName: "evidencia.pdf",
        })
      ).kind
    ).toBe("evidence");
  });
  it("grant de solo consulta no se convierte en permiso de atención", async () => {
    const row = await received();
    const accountId = chiefs.accountId(companyId, extra);
    const [grant] = await db
      .insert(companyTeamProcessAccess)
      .values({
        companyId,
        accountId,
        processId: receiver,
        accessLevel: "read",
      })
      .$returningId();
    try {
      const list = await caller(extra).listReceived(scope(receiver));
      expect(list.find(r => r.id === row.id)?.canAttend).toBe(false);
      await expect(
        caller(extra).updateAttention({
          ...scope(receiver),
          id: row.id,
          expectedVersion: row.version,
          note: "No autorizado",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await db
        .delete(companyTeamProcessAccess)
        .where(eq(companyTeamProcessAccess.id, grant.id));
    }
  });
  it("pendientes siguen en 2027 sin duplicar y el histórico 2026 excluye la resolución futura y archivos futuros", async () => {
    const row = await received();
    const [future] = await db
      .insert(annualWorkspaces)
      .values({
        companyId,
        year: 2027,
        sourceYear: 2026,
        status: "open",
        storage: "base",
        strategyJson: "{}",
      })
      .$returningId();
    const workspace = {
      id: future.id,
      companyId,
      year: 2027,
      sourceYear: 2026,
      status: "open" as const,
      storage: "base" as const,
      strategy: {
        purpose: true,
        mission: true,
        vision: true,
        values: true,
        policy: true,
        strategicObjectives: true,
      },
    };
    const admin = context();
    const pending = await runInAnnualScope(workspace, () =>
      listOperationalReports(admin, scope(receiver), "received")
    );
    expect(pending.find(r => r.id === row.id)?.originYear).toBe(2026);
    const resolved = await runInAnnualScope(workspace, () =>
      updateReportAttention(admin, {
        ...scope(receiver),
        id: row.id,
        expectedVersion: row.version,
        resolved: true,
        note: "Resolución del año siguiente",
      })
    );
    const last = await db
      .select()
      .from(operationalReportEvents)
      .where(
        and(
          eq(operationalReportEvents.reportId, row.id),
          eq(operationalReportEvents.kind, "resolved")
        )
      );
    await db
      .update(operationalReportEvents)
      .set({ createdAt: new Date("2027-01-03T00:00:00Z") })
      .where(eq(operationalReportEvents.id, last[0].id));
    await db
      .insert(operationalReportFiles)
      .values({
        reportId: row.id,
        fileName: "evidencia-futura.pdf",
        mimeType: "application/pdf",
        fileKey: "uploads/synthetic-future",
        contentHash: "synthetic",
        kind: "evidence",
        createdAt: new Date("2027-01-03T00:00:00Z"),
      });
    const [base] = await db
      .select()
      .from(annualWorkspaces)
      .where(
        and(
          eq(annualWorkspaces.companyId, companyId),
          eq(annualWorkspaces.year, 2026)
        )
      );
    await db
      .update(annualWorkspaces)
      .set({ status: "closed", closedAt: new Date("2026-12-31T23:59:59Z") })
      .where(eq(annualWorkspaces.id, base.id));
    const historical = await runInAnnualScope(
      {
        ...workspace,
        id: base.id,
        year: 2026,
        sourceYear: null,
        status: "closed",
      },
      () => listOperationalReports(admin, scope(receiver), "received")
    );
    const old = historical.find(r => r.id === row.id)!;
    expect(old.status).toBe("received");
    expect(
      old.events.some(e => e.note === "Resolución del año siguiente")
    ).toBe(false);
    expect(old.files.some(f => f.fileName === "evidencia-futura.pdf")).toBe(
      false
    );
    expect(old.readOnly).toBe(true);
    expect(resolved.id).toBe(row.id);
    await expect(
      runInAnnualScope(
        { ...workspace, id: base.id, year: 2026, status: "closed" },
        () =>
          updateReportAttention(admin, {
            ...scope(receiver),
            id: row.id,
            expectedVersion: resolved.version,
            note: "No permitido",
          })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const count = await db
      .select({ id: operationalReports.id })
      .from(operationalReports)
      .where(eq(operationalReports.id, row.id));
    expect(count).toHaveLength(1);
  });
});
