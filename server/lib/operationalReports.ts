import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lte, sql, type SQL } from "drizzle-orm";
import {
  annualWorkspaces,
  operationalReports as reports,
  operationalReportEvents as events,
  operationalReportFiles as files,
  processes,
} from "../../drizzle/schema";
import type {
  OperationalReport,
  OperationalReportFile,
} from "../../shared/operationalReports";
import type { TrpcContext } from "../_core/context";
import {
  assertCompanyReadAccess,
  assertProcessAccess,
} from "../_core/companyPermissions";
import { getDb } from "../db";
import { getAnnualScope, validateAnnualWriteAccess } from "../annual/runtime";
import { storageDelete, storageGet, storagePut } from "../storage";
import {
  checkReportVersion,
  decodeReportFile,
  isReportHistorical,
  reportBelongsToYear,
  reportDate,
  reportError,
  validateReportDates,
} from "./operationalReportRules";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type ReportRow = typeof reports.$inferSelect;
type EventRow = typeof events.$inferSelect;
export type ReportScopeInput = { companyId: number; processId: number };
export type ReportIdentity = ReportScopeInput & {
  id: number;
  expectedVersion: number;
};
export type ReportDraft = ReportScopeInput & {
  id?: number;
  expectedVersion?: number;
  clientKey: string;
  title: string;
  description: string;
  location: string;
  priority: "normal" | "urgent";
  responsibleProcessId?: number | null;
};
export type ReportAttention = ReportIdentity & {
  visitDate?: string;
  estimatedSolutionDate?: string;
  note?: string;
  resolved?: boolean;
  clientEventKey?: string;
};
// Match the second-resolution annual close metadata; IDs order same-second events.
const reportNow = () => new Date(Math.floor(Date.now() / 1000) * 1000);
// Flat conjunctions preserve parameter binding and avoid interpreting WHERE (
// as a function in the existing closed-year SQL allowlist. No guard bypass.
const readAnd = (...conditions: (SQL | undefined)[]) => sql.join(conditions.filter((condition): condition is SQL => !!condition), sql` AND `);
function annual(input: ReportScopeInput) {
  const workspace = getAnnualScope()?.workspace;
  if (workspace && workspace.companyId !== input.companyId)
    reportError("La empresa no coincide con el año seleccionado.", "FORBIDDEN");
  const year = workspace?.year ?? 2026;
  return {
    workspace,
    year,
    historical: isReportHistorical(year, workspace?.status ?? "open"),
  };
}
function actor(ctx: TrpcContext) {
  return (
    ctx.processLeader?.leaderName ||
    ctx.manager?.managerEmail ||
    ctx.user?.name ||
    "Usuario autorizado"
  ).slice(0, 255);
}
async function access(
  ctx: TrpcContext,
  input: ReportScopeInput,
  write = false
) {
  const scope = annual(input);
  assertCompanyReadAccess(ctx, input.companyId);
  assertProcessAccess(
    { ...ctx, requestMode: write ? "write" : "read" },
    { id: input.processId, companyId: input.companyId }
  );
  if (write && scope.historical)
    reportError(
      "Este año es histórico y solo permite consultar Reportes.",
      "FORBIDDEN"
    );
  if (write) await validateAnnualWriteAccess();
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible.");
  await processExists(db, input.companyId, input.processId);
  return { db, ...scope };
}
async function processExists(
  db: Db | Tx,
  companyId: number,
  processId: number
) {
  const [process] = await db
    .select({ id: processes.id })
    .from(processes)
    .where(readAnd(eq(processes.id, processId), eq(processes.companyId, companyId)))
    .limit(1);
  if (!process) reportError("El área no pertenece a esta empresa.");
}
function canWrite(
  ctx: TrpcContext,
  companyId: number,
  processId: number
): boolean {
  try {
    assertProcessAccess(
      { ...ctx, requestMode: "write" },
      { id: processId, companyId }
    );
    return true;
  } catch {
    return false;
  }
}
async function cutoffFor(input: ReportScopeInput) {
  const { workspace, year, historical } = annual(input);
  if (!historical) return undefined;
  let cutoff = new Date(Date.UTC(year + 1, 0, 1) - 1);
  if (workspace?.status === "closed") {
    const db = await getDb();
    if (!db) throw new Error("Base de datos no disponible.");
    const [metadata] = await db
      .select({ closedAt: annualWorkspaces.closedAt })
      .from(annualWorkspaces)
      .where(
        readAnd(
          eq(annualWorkspaces.id, workspace.id),
          eq(annualWorkspaces.companyId, input.companyId)
        )
      )
      .limit(1);
    if (!metadata?.closedAt)
      throw new Error("No se pudo recuperar la fecha de cierre del año.");
    cutoff = new Date(Math.min(cutoff.getTime(), metadata.closedAt.getTime()));
  }
  return cutoff;
}
export function reportSnapshotAt(
  row: ReportRow,
  history: EventRow[],
  cutoff?: Date
): ReportRow | undefined {
  if (!cutoff) return row;
  const last = [...history]
    .filter(e => e.createdAt <= cutoff)
    .sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id
    )
    .at(-1);
  if (!last) return undefined;
  const snapshot = JSON.parse(last.snapshotJson) as ReportRow;
  // Definition/state comes ONLY from the immutable event, never future live fields.
  return snapshot;
}
async function present(
  ctx: TrpcContext,
  input: ReportScopeInput,
  rows: ReportRow[],
  includeFiles = true
): Promise<OperationalReport[]> {
  if (!rows.length) return [];
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible.");
  const cutoff = await cutoffFor(input);
  const { year, historical } = annual(input);
  const ids = rows.map(r => r.id);
  const history = await db
    .select()
    .from(events)
    .where(
      readAnd(
        inArray(events.reportId, ids),
        cutoff ? lte(events.createdAt, cutoff) : undefined
      )
    )
    .orderBy(asc(events.createdAt), asc(events.id));
  const attachments = includeFiles
    ? await db
        .select()
        .from(files)
        .where(
          readAnd(
            inArray(files.reportId, ids),
            cutoff ? lte(files.createdAt, cutoff) : undefined
          )
        )
        .orderBy(asc(files.id))
    : [];
  const catalog = await db
    .select({ id: processes.id, name: processes.name })
    .from(processes)
    .where(eq(processes.companyId, input.companyId));
  const names = new Map(catalog.map(p => [p.id, p.name]));
  const output: OperationalReport[] = [];
  for (const live of rows) {
    const reportHistory = history.filter(e => e.reportId === live.id);
    const row = reportSnapshotAt(live, reportHistory, cutoff);
    if (!row || !reportBelongsToYear(row, year)) continue;
    if (row.status === "draft" && row.sourceProcessId !== input.processId)
      continue;
    const writable =
      !historical && canWrite(ctx, input.companyId, input.processId);
    const canEditDraft =
      writable &&
      row.sourceProcessId === input.processId &&
      row.status === "draft" &&
      row.originYear === year;
    const canAttend =
      writable &&
      row.responsibleProcessId === input.processId &&
      row.status !== "draft";
    const reportFiles: OperationalReportFile[] = [];
    for (const file of attachments.filter(f => f.reportId === live.id)) {
      const { url } = await storageGet(file.fileKey);
      reportFiles.push({
        id: file.id,
        fileName: file.fileName,
        mimeType: file.mimeType,
        kind: file.kind,
        createdAt: file.createdAt,
        url,
      });
    }
    output.push({
      ...row,
      sourceProcessName: names.get(row.sourceProcessId) ?? "Área de origen",
      responsibleProcessName: row.responsibleProcessId
        ? (names.get(row.responsibleProcessId) ?? "Área responsable")
        : null,
      events: reportHistory
        .filter(e => e.kind !== "draft_saved")
        .map(({ id, kind, note, actorName, attentionYear, createdAt }) => ({
          id,
          kind,
          note,
          actorName,
          attentionYear,
          createdAt,
        })),
      files: reportFiles,
      canEditDraft,
      canAttend,
      readOnly: !canEditDraft && !canAttend,
    });
  }
  return output;
}
export async function listOperationalReports(
  ctx: TrpcContext,
  input: ReportScopeInput,
  direction: "sent" | "received"
) {
  const { db, year } = await access(ctx, input);
  const rows = await db
    .select()
    .from(reports)
    .where(
      readAnd(
        eq(reports.companyId, input.companyId),
        eq(
          direction === "sent"
            ? reports.sourceProcessId
            : reports.responsibleProcessId,
          input.processId
        ),
        lte(reports.originYear, year)
      )
    )
    .orderBy(desc(reports.id));
  return (await present(ctx, input, rows)).filter(
    r => direction !== "received" || r.status !== "draft"
  );
}
export async function listReportAssignableProcesses(
  ctx: TrpcContext,
  input: ReportScopeInput
) {
  const { db } = await access(ctx, input);
  // A destination catalogue does not grant access to another area's contents.
  return db
    .select({
      id: processes.id,
      name: processes.name,
      processType: processes.processType,
    })
    .from(processes)
    .where(eq(processes.companyId, input.companyId))
    .orderBy(asc(processes.name));
}
async function locked(tx: Tx, input: ReportScopeInput & { id: number }) {
  const [row] = await tx
    .select()
    .from(reports)
    .where(
      and(eq(reports.id, input.id), eq(reports.companyId, input.companyId))
    )
    .limit(1)
    .for("update");
  if (!row) reportError("Reporte no encontrado.", "NOT_FOUND");
  if (
    row.sourceProcessId !== input.processId &&
    row.responsibleProcessId !== input.processId
  )
    reportError(
      "Este reporte no corresponde al área seleccionada.",
      "FORBIDDEN"
    );
  if (!reportBelongsToYear(row, annual(input).year))
    reportError(
      "El reporte no está disponible en el año seleccionado.",
      "FORBIDDEN"
    );
  return row;
}
function source(row: ReportRow, input: ReportScopeInput) {
  if (row.sourceProcessId !== input.processId)
    reportError(
      "Solo el área emisora puede editar o enviar su borrador.",
      "FORBIDDEN"
    );
}
function receiver(row: ReportRow, input: ReportScopeInput) {
  if (row.responsibleProcessId !== input.processId || row.status === "draft")
    reportError(
      "Solo el área destinataria puede atender un reporte enviado.",
      "FORBIDDEN"
    );
}
async function append(
  tx: Tx,
  row: ReportRow,
  ctx: TrpcContext,
  input: ReportScopeInput,
  kind: string,
  note: string | null = null,
  clientEventKey?: string
) {
  await tx
    .insert(events)
    .values({
      reportId: row.id,
      kind,
      note,
      actorName: actor(ctx),
      attentionYear: annual(input).year,
      snapshotJson: JSON.stringify(row),
      clientEventKey: clientEventKey ?? null,
      createdAt: reportNow(),
    });
}
async function change(
  tx: Tx,
  row: ReportRow,
  patch: Partial<ReportRow>,
  ctx: TrpcContext,
  input: ReportScopeInput,
  kind: string,
  note: string | null = null,
  key?: string
) {
  const next: ReportRow = {
    ...row,
    ...patch,
    version: row.version + 1,
    updatedAt: reportNow(),
  };
  await tx
    .update(reports)
    .set({ ...patch, version: next.version, updatedAt: next.updatedAt })
    .where(and(eq(reports.id, row.id), eq(reports.companyId, input.companyId)));
  await append(tx, next, ctx, input, kind, note, key);
  return next;
}
async function response(
  ctx: TrpcContext,
  input: ReportScopeInput,
  row: ReportRow
) {
  const [result] = await present(ctx, input, [row]);
  if (!result)
    reportError("Reporte no disponible en el año seleccionado.", "NOT_FOUND");
  return result;
}
export async function saveReportDraft(ctx: TrpcContext, input: ReportDraft) {
  const { db, year, workspace } = await access(ctx, input, true);
  const row = await db.transaction(async tx => {
    if (input.responsibleProcessId)
      await processExists(tx, input.companyId, input.responsibleProcessId);
    const patch = {
      title: input.title,
      description: input.description,
      location: input.location,
      priority: input.priority,
      responsibleProcessId: input.responsibleProcessId ?? null,
    };
    if (!input.id) {
      // INSERT ... ON DUPLICATE KEY locks the exact idempotency key. A retry never
      // overwrites a previously saved definition, even after it has been sent.
      const now = reportNow();
      await tx
        .insert(reports)
        .values({
          ...patch,
          companyId: input.companyId,
          sourceProcessId: input.processId,
          clientKey: input.clientKey,
          originYear: year,
          originWorkspaceId: workspace?.id ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onDuplicateKeyUpdate({ set: { clientKey: input.clientKey } });
      const [existing] = await tx
        .select()
        .from(reports)
        .where(
          and(
            eq(reports.companyId, input.companyId),
            eq(reports.sourceProcessId, input.processId),
            eq(reports.clientKey, input.clientKey)
          )
        )
        .limit(1)
        .for("update");
      if (!existing || existing.originYear !== year)
        reportError(
          "La clave del borrador ya pertenece a otro año.",
          "CONFLICT"
        );
      const [firstEvent] = await tx
        .select({ id: events.id })
        .from(events)
        .where(eq(events.reportId, existing.id))
        .limit(1);
      if (!firstEvent) await append(tx, existing, ctx, input, "draft_saved");
      return existing;
    }
    const existing = await locked(tx, { ...input, id: input.id });
    source(existing, input);
    if (existing.status !== "draft")
      reportError(
        "La definición de un reporte enviado no se modifica.",
        "FORBIDDEN"
      );
    if (existing.clientKey !== input.clientKey)
      reportError("La clave no corresponde al borrador.", "CONFLICT");
    checkReportVersion(existing.version, input.expectedVersion);
    return change(tx, existing, patch, ctx, input, "draft_saved");
  });
  return response(ctx, input, row);
}
export async function sendReport(ctx: TrpcContext, input: ReportIdentity) {
  const { db } = await access(ctx, input, true);
  const row = await db.transaction(async tx => {
    const existing = await locked(tx, input);
    source(existing, input);
    if (existing.status !== "draft") return existing; // exactly one send event
    checkReportVersion(existing.version, input.expectedVersion);
    if (
      !existing.title.trim() ||
      !existing.description.trim() ||
      !existing.responsibleProcessId
    )
      reportError(
        "Completa asunto, descripción y área responsable antes de vincular y enviar."
      );
    await processExists(tx, input.companyId, existing.responsibleProcessId);
    return change(tx, existing, { status: "sent" }, ctx, input, "sent");
  });
  return response(ctx, input, row);
}
export async function acknowledgeReport(
  ctx: TrpcContext,
  input: ReportIdentity
) {
  const { db } = await access(ctx, input, true);
  const row = await db.transaction(async tx => {
    const existing = await locked(tx, input);
    receiver(existing, input);
    if (existing.receivedAt) return existing;
    checkReportVersion(existing.version, input.expectedVersion);
    return change(
      tx,
      existing,
      { status: "received", receivedAt: reportNow(), receivedBy: actor(ctx) },
      ctx,
      input,
      "received"
    );
  });
  return response(ctx, input, row);
}
export async function updateReportAttention(
  ctx: TrpcContext,
  input: ReportAttention
) {
  const { db, year } = await access(ctx, input, true);
  const row = await db.transaction(async tx => {
    const existing = await locked(tx, input);
    receiver(existing, input);
    if (!existing.receivedAt)
      reportError("Primero marca el reporte como Recibido.");
    if (input.clientEventKey) {
      const [repeated] = await tx
        .select({ id: events.id })
        .from(events)
        .where(
          and(
            eq(events.reportId, input.id),
            eq(events.clientEventKey, input.clientEventKey)
          )
        )
        .limit(1);
      if (repeated) return existing;
    }
    checkReportVersion(existing.version, input.expectedVersion);
    const visitDate = reportDate(input.visitDate, existing.visitDate);
    const estimatedSolutionDate = reportDate(
      input.estimatedSolutionDate,
      existing.estimatedSolutionDate
    );
    validateReportDates(visitDate, estimatedSolutionDate);
    let status = existing.status;
    let kind = "attention_updated";
    const patch: Partial<ReportRow> = { visitDate, estimatedSolutionDate };
    if (input.resolved === true && existing.status !== "resolved") {
      status = "resolved";
      kind = "resolved";
      patch.resolvedAt = reportNow();
      patch.resolvedYear = year;
    } else if (input.resolved === false && existing.status === "resolved") {
      status = "in_attention";
      kind = "reopened";
      patch.resolvedAt = null;
      patch.resolvedYear = null;
    } else if (
      existing.status !== "resolved" &&
      (visitDate || estimatedSolutionDate || input.note?.trim())
    )
      status = "in_attention";
    const note = input.note?.trim() ? input.note : null;
    if (
      status === existing.status &&
      visitDate === existing.visitDate &&
      estimatedSolutionDate === existing.estimatedSolutionDate &&
      !note
    )
      return existing;
    patch.status = status;
    return change(
      tx,
      existing,
      patch,
      ctx,
      input,
      kind,
      note,
      input.clientEventKey
    );
  });
  return response(ctx, input, row);
}
export async function uploadReportFile(
  ctx: TrpcContext,
  input: ReportScopeInput & {
    id: number;
    fileName: string;
    mimeType: string;
    fileBase64: string;
  }
): Promise<OperationalReportFile> {
  const { db } = await access(ctx, input, true);
  const data = decodeReportFile(input.fileBase64, input.mimeType);
  const contentHash = createHash("sha256").update(data).digest("hex");
  let uploadedKey: string | undefined;
  let committed = false;
  try {
    const row = await db.transaction(async tx => {
      const report = await locked(tx, input);
      const kind =
        report.status === "draft" && report.sourceProcessId === input.processId
          ? "request"
          : "evidence";
      if (kind === "request") source(report, input);
      else {
        receiver(report, input);
        if (!report.receivedAt)
          reportError("Primero marca el reporte como Recibido.");
      }
      const [repeat] = await tx
        .select()
        .from(files)
        .where(
          and(
            eq(files.reportId, report.id),
            eq(files.kind, kind),
            eq(files.fileName, input.fileName),
            eq(files.contentHash, contentHash)
          )
        )
        .limit(1);
      if (repeat) return repeat;
      // All ACL and year checks occur before storing a private random key.
      const result = await storagePut(
        `operational-reports/${input.companyId}/${input.id}/${randomUUID()}`,
        data,
        input.mimeType
      );
      uploadedKey = result.key;
      const [inserted] = await tx
        .insert(files)
        .values({
          reportId: report.id,
          fileName: input.fileName,
          mimeType: input.mimeType,
          fileKey: result.key,
          contentHash,
          kind,
          createdAt: reportNow(),
        })
        .$returningId();
      await change(
        tx,
        report,
        {},
        ctx,
        input,
        "file_added",
        `Archivo añadido: ${input.fileName}`
      );
      const [saved] = await tx
        .select()
        .from(files)
        .where(eq(files.id, inserted.id))
        .limit(1);
      return saved;
    });
    committed = true;
    const { url } = await storageGet(row.fileKey);
    return {
      id: row.id,
      fileName: row.fileName,
      mimeType: row.mimeType,
      kind: row.kind,
      createdAt: row.createdAt,
      url,
    };
  } catch (error) {
    if (uploadedKey && !committed) {
      try {
        await storageDelete(uploadedKey);
      } catch {
        console.warn(
          "[Reportes] No se pudo limpiar un archivo nuevo no registrado."
        );
      }
    }
    throw error;
  }
}
/** Schedule/alerts use this SAME annual projection, without signing files or
 * granting access. Their caller already authorizes the selected process. */
export async function listReportsForSchedule(
  companyId: number,
  processId: number
) {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible.");
  const input = { companyId, processId };
  const { year } = annual(input);
  const rows = await db
    .select()
    .from(reports)
    .where(
      readAnd(
        eq(reports.companyId, companyId),
        eq(reports.responsibleProcessId, processId),
        lte(reports.originYear, year)
      )
    );
  const cutoff = await cutoffFor(input);
  if (!rows.length) return [];
  const history = cutoff
    ? await db
        .select()
        .from(events)
        .where(
          readAnd(
            inArray(
              events.reportId,
              rows.map(r => r.id)
            ),
            lte(events.createdAt, cutoff)
          )
        )
        .orderBy(asc(events.createdAt), asc(events.id))
    : [];
  return rows
    .map(r =>
      reportSnapshotAt(
        r,
        history.filter(e => e.reportId === r.id),
        cutoff
      )
    )
    .filter(
      (r): r is ReportRow =>
        !!r &&
        reportBelongsToYear(r, year) &&
        r.status !== "draft" &&
        !!r.estimatedSolutionDate
    );
}

export async function listReportsForScheduleProcess(processId: number) {
  const selectedCompany = getAnnualScope()?.workspace.companyId;
  if (selectedCompany)
    return listReportsForSchedule(selectedCompany, processId);
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible.");
  const [process] = await db
    .select({ companyId: processes.companyId })
    .from(processes)
    .where(eq(processes.id, processId))
    .limit(1);
  return process ? listReportsForSchedule(process.companyId, processId) : [];
}
