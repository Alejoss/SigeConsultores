import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { audits, inspections, linkedCommitments, operationalFindings, operationalFindingTasks } from "../../drizzle/schema";
import { getDb } from "../db";
import type { TrpcContext } from "../_core/context";
import { companyReadProcedure, companyProcedure, router } from "../_core/trpc";
import { assertCompanyManagementAccess, assertCompanyReadAccess } from "../_core/companyPermissions";
import {
  deleteFindingEvidenceFiles,
  deleteOperationalFindingLinks,
  ensureOperationalFindingBaseline,
  findAdditionalFindingTask,
  findingClassifications,
  findingTaskSourceSubId,
  linkedSourceTypeForFinding,
  listOperationalFindingTasks,
  synchronizeOperationalFindingClosure,
  synchronizeOperationalFindingSummary,
  type FindingSourceType,
} from "../lib/operationalFindings";

const sourceTypeSchema = z.enum(["audit", "inspection"]);
const classificationSchema = z.enum(findingClassifications);
const isoDateSchema = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]);
const taskReference = z.object({ companyId: z.number().int().positive(), findingId: z.number().int().positive() });
const taskFields = {
  closureTask: z.string().trim().min(1).max(500000),
  referenceResponsible: z.string().trim().max(255).nullable().optional(),
  targetDate: isoDateSchema.nullable().optional(),
};
type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type QueryDb = Pick<Db, "select" | "insert" | "update" | "delete">;

async function assertManagementAccess(ctx: TrpcContext, companyId: number) {
  await assertCompanyManagementAccess(ctx, companyId);
}

async function requireDb() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Base de datos no disponible." });
  return db;
}

function asDate(value?: string | null) {
  return value ? new Date(`${value}T00:00:00.000Z`) : null;
}

function displayDate(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function classificationLabel(value: z.infer<typeof classificationSchema>) {
  return { major_nc: "No conformidad mayor", minor_nc: "No conformidad menor", observation: "Observación", improvement_opportunity: "Oportunidad de mejora" }[value];
}

async function assertSource(db: QueryDb, companyId: number, sourceType: FindingSourceType, sourceId: number) {
  if (sourceType === "audit") {
    const [source] = await db.select({ id: audits.id }).from(audits).where(and(eq(audits.id, sourceId), eq(audits.companyId, companyId))).limit(1);
    if (source) return;
  } else {
    const [source] = await db.select({ id: inspections.id }).from(inspections).where(and(eq(inspections.id, sourceId), eq(inspections.companyId, companyId))).limit(1);
    if (source) return;
  }
  throw new TRPCError({ code: "NOT_FOUND", message: sourceType === "audit" ? "La auditoría no existe en esta empresa." : "La inspección o simulacro no existe en esta empresa." });
}

async function findFinding(db: QueryDb, companyId: number, id: number) {
  const [finding] = await db.select().from(operationalFindings).where(and(eq(operationalFindings.id, id), eq(operationalFindings.companyId, companyId))).limit(1);
  if (!finding) throw new TRPCError({ code: "NOT_FOUND", message: "Hallazgo no encontrado." });
  return finding;
}

async function synchronizeLinkedTaskMetadata(db: QueryDb, finding: typeof operationalFindings.$inferSelect, task: {
  closureTask: string; referenceResponsible: string | null; targetDate: unknown;
}, taskId?: number) {
  await db.update(linkedCommitments).set({
    title: task.closureTask.slice(0, 500),
    dueDate: asDate(displayDate(task.targetDate)),
    referenceResponsible: task.referenceResponsible,
    updatedAt: new Date(),
  }).where(and(
    eq(linkedCommitments.companyId, finding.companyId),
    eq(linkedCommitments.sourceType, linkedSourceTypeForFinding(finding.sourceType)),
    eq(linkedCommitments.sourceId, finding.id),
    eq(linkedCommitments.sourceSubId, findingTaskSourceSubId(finding.id, taskId)),
    isNull(linkedCommitments.sourceWorkspaceId)
  ));
}

export const operationalFindingsRouter = router({
  list: companyReadProcedure
    .input(z.object({ companyId: z.number().int().positive(), sourceType: sourceTypeSchema, sourceId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      assertCompanyReadAccess(ctx, input.companyId);
      const db = await requireDb();
      await assertSource(db, input.companyId, input.sourceType, input.sourceId);
      return db.select().from(operationalFindings).where(and(
        eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, input.sourceType), eq(operationalFindings.sourceId, input.sourceId)
      )).orderBy(asc(operationalFindings.orderIndex), asc(operationalFindings.createdAt));
    }),

  listTasks: companyReadProcedure.input(taskReference).query(async ({ input, ctx }) => {
    assertCompanyReadAccess(ctx, input.companyId);
    const db = await requireDb();
    return listOperationalFindingTasks(db, await findFinding(db, input.companyId, input.findingId));
  }),

  createTask: companyProcedure.input(taskReference.extend(taskFields)).mutation(async ({ input, ctx }) => {
    await assertManagementAccess(ctx, input.companyId);
    const db = await requireDb();
    return db.transaction(async tx => {
      const finding = await findFinding(tx, input.companyId, input.findingId);
      const [last] = await tx.select({ orderIndex: operationalFindingTasks.orderIndex }).from(operationalFindingTasks)
        .where(and(eq(operationalFindingTasks.companyId, input.companyId), eq(operationalFindingTasks.findingId, finding.id)))
        .orderBy(desc(operationalFindingTasks.orderIndex)).limit(1);
      const result = await tx.insert(operationalFindingTasks).values({
        companyId: input.companyId, findingId: finding.id, closureTask: input.closureTask,
        referenceResponsible: input.referenceResponsible || null,
        targetDate: input.targetDate === undefined ? finding.targetDate : asDate(input.targetDate),
        orderIndex: (last?.orderIndex ?? -1) + 1,
      });
      await synchronizeOperationalFindingClosure(tx, input.companyId, finding.id);
      return { id: Number(result[0].insertId) };
    });
  }),

  updateTask: companyProcedure.input(taskReference.extend({
    ...taskFields, closureTask: taskFields.closureTask.optional(), taskId: z.number().int().positive(),
  }).strict()).mutation(async ({ input, ctx }) => {
    await assertManagementAccess(ctx, input.companyId);
    const db = await requireDb();
    await db.transaction(async tx => {
      const finding = await findFinding(tx, input.companyId, input.findingId);
      const current = await findAdditionalFindingTask(tx, input.companyId, finding.id, input.taskId);
      const updateData: Partial<typeof operationalFindingTasks.$inferInsert> = {};
      if (input.closureTask !== undefined) updateData.closureTask = input.closureTask;
      if (input.referenceResponsible !== undefined) updateData.referenceResponsible = input.referenceResponsible || null;
      if (input.targetDate !== undefined) updateData.targetDate = asDate(input.targetDate);
      if (Object.keys(updateData).length) {
        await tx.update(operationalFindingTasks).set(updateData).where(and(
          eq(operationalFindingTasks.id, current.id), eq(operationalFindingTasks.companyId, input.companyId), eq(operationalFindingTasks.findingId, finding.id)
        ));
        const task = await findAdditionalFindingTask(tx, input.companyId, finding.id, current.id);
        await synchronizeLinkedTaskMetadata(tx, finding, task, current.id);
      }
      await synchronizeOperationalFindingClosure(tx, input.companyId, finding.id);
    });
    return { success: true };
  }),

  deleteTask: companyProcedure.input(taskReference.extend({ taskId: z.number().int().positive() })).mutation(async ({ input, ctx }) => {
    await assertManagementAccess(ctx, input.companyId);
    const db = await requireDb();
    const fileKeys = await db.transaction(async tx => {
      const finding = await findFinding(tx, input.companyId, input.findingId);
      const task = await findAdditionalFindingTask(tx, input.companyId, finding.id, input.taskId);
      const keys = await deleteOperationalFindingLinks(tx, input.companyId, finding, task.id);
      await tx.delete(operationalFindingTasks).where(and(
        eq(operationalFindingTasks.id, task.id), eq(operationalFindingTasks.companyId, input.companyId), eq(operationalFindingTasks.findingId, finding.id)
      ));
      await synchronizeOperationalFindingClosure(tx, input.companyId, finding.id);
      return keys;
    });
    await deleteFindingEvidenceFiles(fileKeys);
    return { success: true };
  }),

  create: companyProcedure.input(z.object({
    companyId: z.number().int().positive(), sourceType: sourceTypeSchema, sourceId: z.number().int().positive(), classification: classificationSchema,
    finding: z.string().trim().min(1).max(500000), closureTask: z.string().trim().min(1).max(500000),
    referenceResponsible: z.string().trim().max(255).optional(), targetDate: isoDateSchema.optional(),
  })).mutation(async ({ input, ctx }) => {
    await assertManagementAccess(ctx, input.companyId);
    const db = await requireDb();
    await assertSource(db, input.companyId, input.sourceType, input.sourceId);
    await ensureOperationalFindingBaseline(db, input.companyId, input.sourceType, input.sourceId);
    const [last] = await db.select({ orderIndex: operationalFindings.orderIndex }).from(operationalFindings).where(and(
      eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, input.sourceType), eq(operationalFindings.sourceId, input.sourceId)
    )).orderBy(desc(operationalFindings.orderIndex)).limit(1);
    const result = await db.insert(operationalFindings).values({
      companyId: input.companyId, sourceType: input.sourceType, sourceId: input.sourceId, classification: input.classification,
      finding: input.finding, closureTask: input.closureTask, referenceResponsible: input.referenceResponsible || null,
      targetDate: asDate(input.targetDate), orderIndex: (last?.orderIndex ?? -1) + 1,
    });
    await synchronizeOperationalFindingSummary(db, input.companyId, input.sourceType, input.sourceId);
    return { id: Number(result[0].insertId) };
  }),

  update: companyProcedure.input(z.object({
    id: z.number().int().positive(), companyId: z.number().int().positive(), classification: classificationSchema.optional(),
    finding: z.string().trim().min(1).max(500000).optional(), closureTask: z.string().trim().min(1).max(500000).optional(),
    referenceResponsible: z.string().trim().max(255).nullable().optional(), targetDate: isoDateSchema.optional(), completed: z.boolean().optional(),
  })).mutation(async ({ input, ctx }) => {
    await assertManagementAccess(ctx, input.companyId);
    const db = await requireDb();
    if (input.completed !== undefined) throw new TRPCError({ code: "BAD_REQUEST", message: "El cierre del hallazgo se confirma únicamente desde el proceso responsable vinculado." });
    await db.transaction(async tx => {
      const current = await findFinding(tx, input.companyId, input.id);
      const updateData: Partial<typeof operationalFindings.$inferInsert> = {};
      if (input.classification !== undefined) updateData.classification = input.classification;
      if (input.finding !== undefined) updateData.finding = input.finding;
      if (input.closureTask !== undefined) updateData.closureTask = input.closureTask;
      if (input.referenceResponsible !== undefined) updateData.referenceResponsible = input.referenceResponsible || null;
      if (input.targetDate !== undefined) updateData.targetDate = asDate(input.targetDate);
      if (!Object.keys(updateData).length) return;
      await tx.update(operationalFindings).set(updateData).where(and(eq(operationalFindings.id, current.id), eq(operationalFindings.companyId, input.companyId)));
      const updated = await findFinding(tx, input.companyId, current.id);
      if (input.closureTask !== undefined || input.referenceResponsible !== undefined || input.targetDate !== undefined) {
        await synchronizeLinkedTaskMetadata(tx, updated, updated);
      }
      if (input.finding !== undefined || input.classification !== undefined) {
        await tx.update(linkedCommitments).set({ description: `${classificationLabel(updated.classification)} — ${updated.finding}`, updatedAt: new Date() }).where(and(
          eq(linkedCommitments.companyId, input.companyId), eq(linkedCommitments.sourceType, linkedSourceTypeForFinding(updated.sourceType)),
          eq(linkedCommitments.sourceId, updated.id), isNull(linkedCommitments.sourceWorkspaceId)
        ));
      }
      await synchronizeOperationalFindingClosure(tx, input.companyId, current.id);
    });
    return { success: true };
  }),

  delete: companyProcedure.input(z.object({ id: z.number().int().positive(), companyId: z.number().int().positive() })).mutation(async ({ input, ctx }) => {
    await assertManagementAccess(ctx, input.companyId);
    const db = await requireDb();
    const keys = await db.transaction(async tx => {
      const finding = await findFinding(tx, input.companyId, input.id);
      const fileKeys = await deleteOperationalFindingLinks(tx, input.companyId, finding);
      await tx.delete(operationalFindingTasks).where(and(eq(operationalFindingTasks.companyId, input.companyId), eq(operationalFindingTasks.findingId, finding.id)));
      await tx.delete(operationalFindings).where(and(eq(operationalFindings.id, finding.id), eq(operationalFindings.companyId, input.companyId)));
      await synchronizeOperationalFindingSummary(tx, input.companyId, finding.sourceType, finding.sourceId);
      return fileKeys;
    });
    await deleteFindingEvidenceFiles(keys);
    return { success: true };
  }),
});
