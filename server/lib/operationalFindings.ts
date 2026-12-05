import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  audits,
  inspections,
  linkedCommitmentEvidence,
  linkedCommitments,
  operationalFindingBaselines,
  operationalFindings,
  operationalFindingTasks,
} from "../../drizzle/schema";
import type { getDb } from "../db";
import { storageDelete } from "../storage";

export const findingClassifications = [
  "major_nc",
  "minor_nc",
  "observation",
  "improvement_opportunity",
] as const;

export type FindingClassification = (typeof findingClassifications)[number];
export type FindingSourceType = "audit" | "inspection";
type Db = Pick<NonNullable<Awaited<ReturnType<typeof getDb>>>, "select" | "insert" | "update" | "delete">;

type FindingTotals = {
  findingsMajorNC: number;
  findingsMinorNC: number;
  findingsObservations: number;
  findingsOM: number;
  closuresMajorNC: number;
  closuresMinorNC: number;
  closuresObservations: number;
  closuresOM: number;
};

function emptyTotals(): FindingTotals {
  return {
    findingsMajorNC: 0,
    findingsMinorNC: 0,
    findingsObservations: 0,
    findingsOM: 0,
    closuresMajorNC: 0,
    closuresMinorNC: 0,
    closuresObservations: 0,
    closuresOM: 0,
  };
}

function addFinding(totals: FindingTotals, finding: {
  classification: FindingClassification;
  completed: boolean;
}) {
  const closure = finding.completed ? 1 : 0;
  if (finding.classification === "major_nc") {
    totals.findingsMajorNC += 1;
    totals.closuresMajorNC += closure;
  } else if (finding.classification === "minor_nc") {
    totals.findingsMinorNC += 1;
    totals.closuresMinorNC += closure;
  } else if (finding.classification === "observation") {
    totals.findingsObservations += 1;
    totals.closuresObservations += closure;
  } else {
    totals.findingsOM += 1;
    totals.closuresOM += closure;
  }
}

function plus(left: FindingTotals, right: FindingTotals): FindingTotals {
  return {
    findingsMajorNC: left.findingsMajorNC + right.findingsMajorNC,
    findingsMinorNC: left.findingsMinorNC + right.findingsMinorNC,
    findingsObservations: left.findingsObservations + right.findingsObservations,
    findingsOM: left.findingsOM + right.findingsOM,
    closuresMajorNC: left.closuresMajorNC + right.closuresMajorNC,
    closuresMinorNC: left.closuresMinorNC + right.closuresMinorNC,
    closuresObservations: left.closuresObservations + right.closuresObservations,
    closuresOM: left.closuresOM + right.closuresOM,
  };
}

/** Captura una única base histórica antes de añadir el primer hallazgo detallado. */
export async function ensureOperationalFindingBaseline(
  db: Db,
  companyId: number,
  sourceType: FindingSourceType,
  sourceId: number
) {
  const [existing] = await db
    .select()
    .from(operationalFindingBaselines)
    .where(
      and(
        eq(operationalFindingBaselines.companyId, companyId),
        eq(operationalFindingBaselines.sourceType, sourceType),
        eq(operationalFindingBaselines.sourceId, sourceId)
      )
    )
    .limit(1);
  if (existing) return existing;

  if (sourceType === "audit") {
    const [audit] = await db
      .select()
      .from(audits)
      .where(and(eq(audits.id, sourceId), eq(audits.companyId, companyId)))
      .limit(1);
    if (!audit) throw new Error("La auditoría no existe en esta empresa.");
    await db.insert(operationalFindingBaselines).values({
      companyId,
      sourceType,
      sourceId,
      findingsMajorNC: audit.findingsMajorNC,
      findingsMinorNC: audit.findingsMinorNC,
      findingsObservations: audit.findingsObservations,
      findingsOM: audit.findingsOM,
      closuresMajorNC: audit.closuresMajorNC,
      closuresMinorNC: audit.closuresMinorNC,
      closuresObservations: audit.closuresObservations,
      closuresOM: audit.closuresOM,
    });
  } else {
    const [inspection] = await db
      .select()
      .from(inspections)
      .where(and(eq(inspections.id, sourceId), eq(inspections.companyId, companyId)))
      .limit(1);
    if (!inspection) throw new Error("La inspección no existe en esta empresa.");
    await db.insert(operationalFindingBaselines).values({
      companyId,
      sourceType,
      sourceId,
      findingsObservations: inspection.findings,
      closuresObservations: inspection.closures,
    });
  }

  const [created] = await db
    .select()
    .from(operationalFindingBaselines)
    .where(
      and(
        eq(operationalFindingBaselines.companyId, companyId),
        eq(operationalFindingBaselines.sourceType, sourceType),
        eq(operationalFindingBaselines.sourceId, sourceId)
      )
    )
    .limit(1);
  if (!created) throw new Error("No se pudo crear la base histórica de hallazgos.");
  return created;
}

/**
 * Recalcula el resumen operativo del origen. El histórico se resguarda para
 * consulta, pero deja de mezclarse con el indicador principal cuando existen
 * hallazgos detallados gestionados dentro de la plataforma.
 */
export async function synchronizeOperationalFindingSummary(
  db: Db,
  companyId: number,
  sourceType: FindingSourceType,
  sourceId: number
) {
  const [baseline] = await db
    .select()
    .from(operationalFindingBaselines)
    .where(
      and(
        eq(operationalFindingBaselines.companyId, companyId),
        eq(operationalFindingBaselines.sourceType, sourceType),
        eq(operationalFindingBaselines.sourceId, sourceId)
      )
    )
    .limit(1);
  if (!baseline) return;

  const details = await db
    .select({
      classification: operationalFindings.classification,
      completed: operationalFindings.completed,
    })
    .from(operationalFindings)
    .where(
      and(
        eq(operationalFindings.companyId, companyId),
        eq(operationalFindings.sourceType, sourceType),
        eq(operationalFindings.sourceId, sourceId)
      )
    );

  const detailed = emptyTotals();
  for (const detail of details) {
    addFinding(detailed, {
      classification: detail.classification as FindingClassification,
      completed: Boolean(detail.completed),
    });
  }
  // Un origen sin detalle conserva su histórico. En cuanto se registra el
  // primer hallazgo operativo, la tarjeta principal pasa a reflejar solamente
  // registros con trazabilidad y cierres confirmados por procesos.
  const summary = details.length > 0 ? detailed : baseline;

  if (sourceType === "audit") {
    await db
      .update(audits)
      .set({
        findingsMajorNC: summary.findingsMajorNC,
        findingsMinorNC: summary.findingsMinorNC,
        findingsObservations: summary.findingsObservations,
        findingsOM: summary.findingsOM,
        closuresMajorNC: summary.closuresMajorNC,
        closuresMinorNC: summary.closuresMinorNC,
        closuresObservations: summary.closuresObservations,
        closuresOM: summary.closuresOM,
      })
      .where(and(eq(audits.id, sourceId), eq(audits.companyId, companyId)));
  } else {
    const totalFindings =
      summary.findingsMajorNC +
      summary.findingsMinorNC +
      summary.findingsObservations +
      summary.findingsOM;
    const totalClosures =
      summary.closuresMajorNC +
      summary.closuresMinorNC +
      summary.closuresObservations +
      summary.closuresOM;
    await db
      .update(inspections)
      .set({ findings: totalFindings, closures: totalClosures })
      .where(and(eq(inspections.id, sourceId), eq(inspections.companyId, companyId)));
  }
}

export function linkedSourceTypeForFinding(sourceType: FindingSourceType) {
  return sourceType === "audit" ? "audit_finding" : "inspection_finding";
}

/** IDs negativos solo en persistencia; la API recibe taskId positivo opcional. */
export function findingTaskSourceSubId(findingId: number, taskId?: number | null) {
  return taskId == null ? findingId : -taskId;
}

export async function findAdditionalFindingTask(db: Db, companyId: number, findingId: number, taskId: number) {
  const [task] = await db.select().from(operationalFindingTasks).where(and(
    eq(operationalFindingTasks.id, taskId),
    eq(operationalFindingTasks.companyId, companyId),
    eq(operationalFindingTasks.findingId, findingId)
  )).limit(1);
  if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "La tarea no existe en este hallazgo y empresa." });
  return task;
}

export function findingTaskProgress(links: Array<{ status: string; processId: number }>) {
  const fulfilled = links.filter(link => link.status === "completed").length;
  return { completed: links.length > 0 && fulfilled === links.length, total: links.length, fulfilled, processIds: links.map(link => link.processId) };
}

/** La primera tarea no se copia ni se migra: proviene siempre del hallazgo. */
export async function listOperationalFindingTasks(db: Db, finding: typeof operationalFindings.$inferSelect) {
  const additional = await db.select().from(operationalFindingTasks).where(and(
    eq(operationalFindingTasks.companyId, finding.companyId),
    eq(operationalFindingTasks.findingId, finding.id)
  )).orderBy(asc(operationalFindingTasks.orderIndex), asc(operationalFindingTasks.id));
  const links = await db.select().from(linkedCommitments).where(and(
    eq(linkedCommitments.companyId, finding.companyId),
    eq(linkedCommitments.sourceType, linkedSourceTypeForFinding(finding.sourceType)),
    eq(linkedCommitments.sourceId, finding.id),
    isNull(linkedCommitments.sourceWorkspaceId)
  ));
  const tasks = [{ taskId: null as number | null, ...finding }, ...additional.map(task => ({ ...task, taskId: task.id }))];
  return tasks.map(task => ({
    taskId: task.taskId,
    closureTask: task.closureTask,
    referenceResponsible: task.referenceResponsible,
    targetDate: task.targetDate,
    ...findingTaskProgress(links.filter(link => link.sourceSubId === findingTaskSourceSubId(finding.id, task.taskId))),
  }));
}

/** Un hallazgo cuenta una sola vez y requiere todas sus tareas vinculadas y cumplidas. */
export async function synchronizeOperationalFindingClosure(db: Db, companyId: number, findingId: number, sourceType?: FindingSourceType) {
  const [finding] = await db.select().from(operationalFindings).where(and(
    eq(operationalFindings.id, findingId), eq(operationalFindings.companyId, companyId),
    sourceType ? eq(operationalFindings.sourceType, sourceType) : undefined
  )).limit(1);
  if (!finding) return;
  const tasks = await listOperationalFindingTasks(db, finding);
  const completed = tasks.every(task => task.completed);
  await db.update(operationalFindings).set({ completed, completedAt: completed ? finding.completedAt ?? new Date() : null })
    .where(and(eq(operationalFindings.id, findingId), eq(operationalFindings.companyId, companyId)));
  await synchronizeOperationalFindingSummary(db, companyId, finding.sourceType, finding.sourceId);
  return completed;
}

/** Exact task when supplied, every local task when omitted; never historical references. */
export async function deleteOperationalFindingLinks(db: Db, companyId: number, finding: { id: number; sourceType: FindingSourceType }, taskId?: number) {
  const links = await db.select({ id: linkedCommitments.id }).from(linkedCommitments).where(and(
    eq(linkedCommitments.companyId, companyId),
    eq(linkedCommitments.sourceType, linkedSourceTypeForFinding(finding.sourceType)),
    eq(linkedCommitments.sourceId, finding.id),
    taskId === undefined ? undefined : eq(linkedCommitments.sourceSubId, findingTaskSourceSubId(finding.id, taskId)),
    isNull(linkedCommitments.sourceWorkspaceId)
  ));
  if (!links.length) return [];
  const ids = links.map(link => link.id);
  const evidence = await db.select({ fileKey: linkedCommitmentEvidence.fileKey }).from(linkedCommitmentEvidence).where(and(
    eq(linkedCommitmentEvidence.companyId, companyId), inArray(linkedCommitmentEvidence.linkedCommitmentId, ids)
  ));
  await db.delete(linkedCommitmentEvidence).where(and(eq(linkedCommitmentEvidence.companyId, companyId), inArray(linkedCommitmentEvidence.linkedCommitmentId, ids)));
  await db.delete(linkedCommitments).where(and(eq(linkedCommitments.companyId, companyId), inArray(linkedCommitments.id, ids)));
  return evidence.map(item => item.fileKey);
}

/** Ejecutar después del commit; un error de almacenamiento no invalida el borrado. */
export async function deleteFindingEvidenceFiles(fileKeys: string[]) {
  for (const fileKey of fileKeys) {
    try { await storageDelete(fileKey); } catch { /* La referencia ya fue retirada. */ }
  }
}
