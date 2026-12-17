import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { companyReadProcedure, companyProcedure, router } from "../_core/trpc";
import { assertProcessAccessById } from "../_core/companyPermissions";
import { assertCompanyReadAccess } from "../_core/companyPermissions";
import { getDb, getBaseDb } from "../db";
import { getConsolidatedScheduleActivities } from "../lib/consolidatedScheduleActivities";
import { getAnnualScope, runInAnnualScope } from "../annual/runtime";
import { getWorkspaceForScope, getProcessWorkspaceStatus, incorporateApprovedProcess, listWorkspaces } from "../annual/store";
import { additionalActivitySnapshot } from "../annual/additionalActivities";
import { exactOtgSnapshot, parseOtgMatrix } from "../annual/otgActivities";
import { annualHash } from "../annual/migration";
import {
  accounts,
  annualWorkspaces,
  annualProcessStates,
  participantWorkerAssignments,
  participantWorkerKpis,
  participantWorkerKpiValues,
  planningCycleActivations,
  planningCycleDecisions,
  planningCycleOperationalItems,
  planningCycleSnapshots,
  planningCycles,
  processCharacterizations,
  processFODA,
  processParticipants,
  processes,
} from "../../drizzle/schema";

const ITEM_TYPES = ["ote", "otg", "stakeholder_action", "compliance", "participant_kpi", "linked_commitment", "output_release"] as const;
type CycleItemType = typeof ITEM_TYPES[number];
type CycleDecision = "pending" | "migrate" | "close" | "review";

type CycleCandidate = {
  itemType: CycleItemType;
  sourceItemKey: string;
  title: string;
  description: string | null;
  completionPercent: number;
  sourcePayloadJson: string;
};

const companyInput = z.object({ companyId: z.number().int().positive() });

const asNumber = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const average = (values: number[]) => values.length
  ? values.reduce((sum, value) => sum + value, 0) / values.length
  : 0;

const clampPercent = (value: unknown) => Math.max(0, Math.min(100, asNumber(value)));

function calculateOteProgress(planningData: unknown) {
  if (!planningData) return 0;
  try {
    const data = typeof planningData === "string" ? JSON.parse(planningData) : planningData as any;
    const resultKeys = Array.isArray(data?.resultKeys) ? data.resultKeys : [];
    const values = resultKeys.map((resultKey: any) => {
      if (resultKey?.porcentajeAlcanzado !== undefined) return clampPercent(resultKey.porcentajeAlcanzado);
      const tasks = Array.isArray(resultKey?.tasks) ? resultKey.tasks : [];
      return tasks.length ? average(tasks.map((task: any) => clampPercent(task?.percentageCompleted))) : 0;
    });
    return average(values);
  } catch {
    return 0;
  }
}

function calculateKpiProgress(monthlyTarget: unknown, values: Array<{ actualValue: unknown }>) {
  const target = asNumber(monthlyTarget);
  if (target <= 0 || values.length === 0) return 0;
  return average(values.map((value) => (asNumber(value.actualValue) / target) * 100));
}

function parsePayload(value: string): Record<string, any> {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// A schedule activity keeps its identity even when its type changes.
function cycleItemKey(item: Pick<CycleCandidate, "itemType" | "sourceItemKey">): string {
  return item.sourceItemKey.startsWith("schedule:") ? item.sourceItemKey : `${item.itemType}:${item.sourceItemKey}`;
}

function uniqueCycleItems<T extends Pick<CycleCandidate, "itemType" | "sourceItemKey">>(items: T[], label: string): Map<string, T> {
  const byKey = new Map<string, T>();
  for (const item of items) {
    const key = cycleItemKey(item);
    if (byKey.has(key)) throw new Error(`Identidad duplicada ${key} en ${label}; se requiere revisión antes de actualizar la preparación.`);
    byKey.set(key, item);
  }
  return byKey;
}

function comparableCyclePayload(value: string): unknown {
  try {
    const payload = JSON.parse(value);
    if (payload?.activity && typeof payload.activity === "object" && !Array.isArray(payload.activity)) {
      const { daysRemaining: _daysRemaining, ...activity } = payload.activity;
      return { ...payload, activity };
    }
    return payload;
  } catch {
    // An invalid legacy snapshot is different from a valid current candidate.
    return value;
  }
}

function moveDateToTargetYear(value: unknown, targetYear: number): Date | null {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return new Date(Date.UTC(targetYear, date.getUTCMonth(), date.getUTCDate()));
}

function plannedDateForTargetCycle(payload: Record<string, any>, targetYear: number): Date | null {
  const activity = payload.activity || {};
  return moveDateToTargetYear(
    activity.dueDate || payload.dueDate || payload.deadline || payload.endDate || payload.validUntil,
    targetYear,
  );
}

async function buildCandidates(companyId: number, processId: number, sourceYear: number): Promise<CycleCandidate[]> {
  const source = await getWorkspaceForScope(companyId, sourceYear);
  if (await getProcessWorkspaceStatus(source.id, processId) !== "incorporated") {
    throw new Error(`Primero debe incorporarse el proceso en ${sourceYear}; no se puede preparar el año siguiente con una caracterización pendiente.`);
  }
  return runInAnnualScope(source, () => buildScopedCandidates(companyId, processId, sourceYear));
}

async function buildScopedCandidates(companyId: number, processId: number, sourceYear: number): Promise<CycleCandidate[]> {
  const db = await getDb();
  if (!db) throw new Error("Base de datos no disponible");

  const processRows = await db.select().from(processes)
    .where(and(eq(processes.id, processId), eq(processes.companyId, companyId)))
    .limit(1);
  if (!processRows[0]) throw new Error("El proceso no corresponde a la empresa seleccionada");

  const candidates: CycleCandidate[] = [];
  const [scheduleActivities, characterizations, fodaRecords] = await Promise.all([
    getConsolidatedScheduleActivities(processId),
    db.select().from(processCharacterizations).where(eq(processCharacterizations.processId, processId)).limit(1),
    db.select().from(processFODA).where(eq(processFODA.processId, processId)).orderBy(desc(processFODA.updatedAt)).limit(1),
  ]);
  const fodaRecord = fodaRecords[0];
  // Validate real tasks even if an incomplete date prevented a schedule entry.
  if (fodaRecord?.matrixData) parseOtgMatrix(fodaRecord.matrixData);
  const sourceWorkspace = await getWorkspaceForScope(companyId, sourceYear);

  // La transición anual toma como referencia exacta las actividades del Cronograma Consolidado.
  // De este modo, una tarea que existe en el cronograma siempre requiere una decisión en Ciclos.
  const scheduleTypeToCycleType: Record<string, CycleItemType> = {
    stakeholder: "stakeholder_action",
    foda: "otg",
    objective: "ote",
    compliance: "compliance",
    linked_commitment: "linked_commitment",
    output_release: "output_release",
  };
  for (const activity of scheduleActivities) {
    const itemType = scheduleTypeToCycleType[activity.type];
    if (!itemType) continue;
    const annualSource = ["linked_commitment", "output_release"].includes(activity.type)
      ? await additionalActivitySnapshot(await getWorkspaceForScope(companyId, sourceYear), activity)
      : undefined;
    const annualOtgSource = activity.navigation.destination === "foda"
      ? exactOtgSnapshot(sourceWorkspace.id, fodaRecord, activity.navigation)
      : undefined;
    candidates.push({
      itemType,
      sourceItemKey: `schedule:${activity.id}`,
      title: activity.action,
      description: `${activity.badge} · ${activity.element} · Fecha planificada: ${activity.dueDate.toLocaleDateString("es-EC")}`,
      completionPercent: clampPercent(activity.completionPercentage),
      sourcePayloadJson: JSON.stringify({ source: "consolidated_schedule", activity, ...(annualSource && { annualSource }), ...(annualOtgSource && { annualOtgSource }) }),
    });
  }

  const characterization = characterizations[0];
  if (characterization) {
    // Se contemplan ambos identificadores para mantener compatibilidad con participantes históricos.
    const participants = await db.select().from(processParticipants)
      .where(inArray(processParticipants.processCharacterizationId, [characterization.id, processId]));
    const participantIds = participants.map((participant) => participant.id);
    if (participantIds.length) {
      const assignments = await db.select().from(participantWorkerAssignments)
        .where(inArray(participantWorkerAssignments.processParticipantId, participantIds));
      const assignmentIds = assignments.map((assignment) => assignment.id);
      if (assignmentIds.length) {
        const kpis = await db.select().from(participantWorkerKpis)
          .where(and(inArray(participantWorkerKpis.participantWorkerAssignmentId, assignmentIds), eq(participantWorkerKpis.year, sourceYear)));
        const kpiIds = kpis.map((kpi) => kpi.id);
        const values = kpiIds.length
          ? await db.select().from(participantWorkerKpiValues).where(inArray(participantWorkerKpiValues.participantWorkerKpiId, kpiIds))
          : [];
        const valuesByKpi = new Map<number, Array<{ actualValue: unknown }>>();
        values.forEach((value) => {
          const group = valuesByKpi.get(value.participantWorkerKpiId) || [];
          group.push(value);
          valuesByKpi.set(value.participantWorkerKpiId, group);
        });
        const assignmentParticipant = new Map(assignments.map((assignment) => [assignment.id, assignment.processParticipantId]));
        const participantPosition = new Map(participants.map((participant) => [participant.id, participant.position]));
        for (const kpi of kpis) {
          candidates.push({
            itemType: "participant_kpi",
            sourceItemKey: String(kpi.id),
            title: kpi.name,
            description: `KPI ${sourceYear} · ${participantPosition.get(assignmentParticipant.get(kpi.participantWorkerAssignmentId) || 0) || "Participante"}`,
            completionPercent: calculateKpiProgress(kpi.monthlyTarget, valuesByKpi.get(kpi.id) || []),
            sourcePayloadJson: JSON.stringify(kpi),
          });
        }
      }
    }
  }

  return candidates;
}

async function getOrCreateActivation(companyId: number, targetYear: number, accountId?: number) {
  const db = await getBaseDb();
  if (!db) throw new Error("Base de datos no disponible");
  const existing = await db.select().from(planningCycleActivations)
    .where(and(eq(planningCycleActivations.companyId, companyId), eq(planningCycleActivations.targetYear, targetYear)))
    .limit(1);
  if (existing[0]) return existing[0];
  await db.insert(planningCycleActivations).values({
    companyId,
    targetYear,
    status: "draft",
    createdByAccountId: accountId || null,
  });
  const created = await db.select().from(planningCycleActivations)
    .where(and(eq(planningCycleActivations.companyId, companyId), eq(planningCycleActivations.targetYear, targetYear)))
    .limit(1);
  return created[0];
}

function assertCompanyCycleManagement(
  ctx: { user: { role?: string } | null; manager: { companyId: number } | null },
  companyId: number
) {
  if (ctx.user?.role === "admin") return;
  if (ctx.manager?.companyId === companyId) return;
  throw new Error("Solo el Gerente General de la empresa o el Administrador puede gestionar el ciclo empresarial");
}

async function assertCycleProcess(ctx: Parameters<typeof assertProcessAccessById>[0], companyId: number, processId: number) {
  assertCompanyReadAccess(ctx, companyId);
  const process = await assertProcessAccessById(ctx, processId);
  if (process.companyId !== companyId) throw new Error("El proceso no corresponde a la empresa del ciclo");
}

export const planningCyclesRouter = router({
  activeYear: companyReadProcedure
    .input(companyInput)
    .query(async ({ input }) => {
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [activation] = await db.select().from(planningCycleActivations)
        .where(and(
          eq(planningCycleActivations.companyId, input.companyId),
          eq(planningCycleActivations.status, "active"),
        ))
        .orderBy(desc(planningCycleActivations.targetYear))
        .limit(1);
      return {
        year: getAnnualScope()?.workspace.year || activation?.targetYear || 2026,
        isActive: Boolean(activation),
      };
    }),

  overview: companyProcedure
    .input(companyInput.extend({ processId: z.number().int().positive(), targetYear: z.number().int().min(2020).max(2100) }))
    .query(async ({ input, ctx }) => {
      await assertCycleProcess(ctx, input.companyId, input.processId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [activation] = await db.select().from(planningCycleActivations)
        .where(and(eq(planningCycleActivations.companyId, input.companyId), eq(planningCycleActivations.targetYear, input.targetYear)))
        .limit(1);
      const [cycle] = await db.select().from(planningCycles)
        .where(and(
          eq(planningCycles.companyId, input.companyId),
          eq(planningCycles.processId, input.processId),
          eq(planningCycles.cycleYear, input.targetYear),
        ))
        .limit(1);
      const decisions = cycle
        ? await db.select().from(planningCycleDecisions)
          .where(eq(planningCycleDecisions.targetCycleId, cycle.id))
          .orderBy(asc(planningCycleDecisions.itemType), asc(planningCycleDecisions.title))
        : [];
      const snapshots = await db.select().from(planningCycleSnapshots)
        .where(eq(planningCycleSnapshots.cycleId, cycle?.sourceCycleId || -1))
        .orderBy(asc(planningCycleSnapshots.itemType), asc(planningCycleSnapshots.title));
      const operationalItems = cycle
        ? await db.select().from(planningCycleOperationalItems)
          .where(eq(planningCycleOperationalItems.targetCycleId, cycle.id))
          .orderBy(asc(planningCycleOperationalItems.itemType), asc(planningCycleOperationalItems.title))
        : [];
      const pendingCount = decisions.filter((decision) => decision.decision === "pending").length;
      return {
        sourceYear: input.targetYear - 1,
        activation: activation || null,
        cycle: cycle || null,
        decisions,
        snapshots,
        operationalItems,
        pendingCount,
        ready: Boolean(cycle && ["in_review", "ready"].includes(cycle.status)) && pendingCount === 0,
      };
    }),

  prepareDraft: companyProcedure
    .input(companyInput.extend({ processId: z.number().int().positive(), targetYear: z.number().int().min(2020).max(2100) }))
    .mutation(async ({ input, ctx }) => {
      await assertCycleProcess(ctx, input.companyId, input.processId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const sourceYear = input.targetYear - 1;
      const existingTarget = await db.select().from(planningCycles).where(and(
        eq(planningCycles.companyId, input.companyId),
        eq(planningCycles.processId, input.processId),
        eq(planningCycles.cycleYear, input.targetYear),
      )).limit(1);
      if (existingTarget[0]) {
        const existing = existingTarget[0];
        if (!["in_review", "ready"].includes(existing.status)) return { cycleId: existing.id, created: false, itemCount: 0 };
        const destination = (await listWorkspaces(input.companyId)).find(w => w.year === input.targetYear);
        if (destination && (destination.status !== "open" || await getProcessWorkspaceStatus(destination.id, input.processId) === "incorporated")) {
          return { cycleId: existing.id, created: false, itemCount: 0 };
        }
        const candidates = await buildCandidates(input.companyId, input.processId, sourceYear);
        return db.transaction(async tx => {
          // Same lock order as incorporation: workspace -> process state -> cycle.
          // The cycle can remain ready after incorporation; status alone is not sufficient.
          if (destination) {
            const [workspace] = await tx.select().from(annualWorkspaces).where(eq(annualWorkspaces.id, destination.id)).for("update");
            const [state] = await tx.select().from(annualProcessStates).where(and(eq(annualProcessStates.workspaceId, destination.id), eq(annualProcessStates.processId, input.processId))).for("update");
            if (!workspace || workspace.status !== "open" || state?.status === "incorporated") return { cycleId: existing.id, created: false, itemCount: 0 };
          }
          const [locked] = await tx.select().from(planningCycles).where(eq(planningCycles.id, existing.id)).for("update");
          if (!locked || !["in_review", "ready"].includes(locked.status)) throw new Error("El ciclo cambió mientras se preparaba; no se modifica un proceso incorporado");
          const prior = await tx.select().from(planningCycleDecisions).where(eq(planningCycleDecisions.targetCycleId, locked.id)).for("update");
          const candidatesByKey = uniqueCycleItems(candidates, "las actividades fuente");
          const priorByKey = uniqueCycleItems(prior, "las decisiones previas");
          const disappeared = prior.filter(decision => !candidatesByKey.has(cycleItemKey(decision)));
          if (disappeared.length) {
            throw new Error(`Hay elementos de la preparación que ya no existen en la fuente (${disappeared.map(d => d.sourceItemKey).join(", ")}); se requiere revisión. No se borraron ni inventaron decisiones.`);
          }
          const missing = candidates.filter(candidate => !priorByKey.has(cycleItemKey(candidate)));
          const updated = candidates.flatMap(candidate => {
            const decision = priorByKey.get(cycleItemKey(candidate));
            if (!decision) return [];
            const unchanged = decision.itemType === candidate.itemType
              && decision.title === candidate.title
              && decision.description === candidate.description
              && String(decision.completionPercent) === candidate.completionPercent.toFixed(2)
              && annualHash(comparableCyclePayload(decision.sourcePayloadJson)) === annualHash(comparableCyclePayload(candidate.sourcePayloadJson));
            return unchanged ? [] : [{ decision, candidate }];
          });
          if (missing.length || updated.length) {
            await tx.update(planningCycles).set({
              status: "in_review", managerApprovalStatus: "pending", managerReviewedByAccountId: null,
              managerReviewedAt: null, managerReviewNote: null,
            }).where(eq(planningCycles.id, locked.id));
            for (const { decision, candidate } of updated) {
              await tx.update(planningCycleDecisions).set({
                itemType: candidate.itemType, title: candidate.title, description: candidate.description,
                completionPercent: candidate.completionPercent.toFixed(2), sourcePayloadJson: candidate.sourcePayloadJson,
                decision: "pending", decisionNote: null, decidedByAccountId: null, decidedAt: null,
              }).where(and(eq(planningCycleDecisions.id, decision.id), eq(planningCycleDecisions.targetCycleId, locked.id)));
            }
          }
          if (missing.length) {
            await tx.insert(planningCycleDecisions).values(missing.map(candidate => ({
              targetCycleId: locked.id, sourceCycleId: locked.sourceCycleId, itemType: candidate.itemType,
              sourceItemKey: candidate.sourceItemKey, title: candidate.title, description: candidate.description,
              completionPercent: candidate.completionPercent.toFixed(2), sourcePayloadJson: candidate.sourcePayloadJson,
              decision: "pending" as const,
            })));
          }
          // Unchanged snapshots and choices stay intact. Refresh is explicit,
          // never a GET and never approval inheritance for changed/new items.
          return { cycleId: locked.id, created: false, itemCount: missing.length + updated.length, addedCount: missing.length, updatedCount: updated.length };
        });
      }

      const candidates = await buildCandidates(input.companyId, input.processId, sourceYear);
      uniqueCycleItems(candidates, "las actividades fuente");
      const activation = await getOrCreateActivation(input.companyId, input.targetYear, ctx.user?.id);
      let [sourceCycle] = await db.select().from(planningCycles).where(and(
        eq(planningCycles.companyId, input.companyId),
        eq(planningCycles.processId, input.processId),
        eq(planningCycles.cycleYear, sourceYear),
      )).limit(1);
      if (!sourceCycle) {
        await db.insert(planningCycles).values({
          companyId: input.companyId,
          processId: input.processId,
          cycleYear: sourceYear,
          status: "active",
        });
        [sourceCycle] = await db.select().from(planningCycles).where(and(
          eq(planningCycles.companyId, input.companyId),
          eq(planningCycles.processId, input.processId),
          eq(planningCycles.cycleYear, sourceYear),
        )).limit(1);
      }

      await db.insert(planningCycles).values({
        activationId: activation.id,
        sourceCycleId: sourceCycle.id,
        companyId: input.companyId,
        processId: input.processId,
        cycleYear: input.targetYear,
        status: "in_review",
        preparedByAccountId: ctx.user?.id || null,
        preparedAt: new Date(),
      });
      const [targetCycle] = await db.select().from(planningCycles).where(and(
        eq(planningCycles.companyId, input.companyId),
        eq(planningCycles.processId, input.processId),
        eq(planningCycles.cycleYear, input.targetYear),
      )).limit(1);

      if (candidates.length) {
        await db.insert(planningCycleDecisions).values(candidates.map((candidate) => ({
          targetCycleId: targetCycle.id,
          sourceCycleId: sourceCycle.id,
          itemType: candidate.itemType,
          sourceItemKey: candidate.sourceItemKey,
          title: candidate.title,
          description: candidate.description,
          completionPercent: candidate.completionPercent.toFixed(2),
          sourcePayloadJson: candidate.sourcePayloadJson,
          decision: "pending" as const,
        })));
      }
      return { cycleId: targetCycle.id, created: true, itemCount: candidates.length };
    }),

  updateDecision: companyProcedure
    .input(companyInput.extend({
      decisionId: z.number().int().positive(),
      decision: z.enum(["migrate", "close", "review"]),
      note: z.string().max(2000).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      assertCompanyReadAccess(ctx, input.companyId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [decision] = await db.select().from(planningCycleDecisions)
        .where(eq(planningCycleDecisions.id, input.decisionId)).limit(1);
      if (!decision) throw new Error("Decisión no encontrada");
      const [cycle] = await db.select().from(planningCycles)
        .where(eq(planningCycles.id, decision.targetCycleId)).limit(1);
      if (!cycle || cycle.companyId !== input.companyId || !["in_review", "ready"].includes(cycle.status)) {
        throw new Error("El borrador no está disponible para cambios");
      }
      await assertProcessAccessById(ctx, cycle.processId);
      await db.transaction(async (tx) => {
        // An approval belongs to the exact decisions reviewed, not to future edits.
        // Lock/update the cycle first, matching the migrator's locking order.
        await tx.update(planningCycles).set({
          status: "in_review",
          managerApprovalStatus: "pending",
          managerReviewedByAccountId: null,
          managerReviewedAt: null,
          managerReviewNote: null,
        }).where(eq(planningCycles.id, cycle.id));
        await tx.update(planningCycleDecisions).set({
          decision: input.decision as CycleDecision,
          decisionNote: input.note?.trim() || null,
          decidedByAccountId: ctx.user?.id || null,
          decidedAt: new Date(),
        }).where(eq(planningCycleDecisions.id, input.decisionId));
      });
      return { success: true };
    }),

  markReady: companyProcedure
    .input(companyInput.extend({ cycleId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      assertCompanyReadAccess(ctx, input.companyId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [cycle] = await db.select().from(planningCycles).where(eq(planningCycles.id, input.cycleId)).limit(1);
      if (!cycle || cycle.companyId !== input.companyId) throw new Error("Ciclo no encontrado");
      if (!["in_review", "ready"].includes(cycle.status)) throw new Error("El ciclo no está disponible para preparación");
      await assertProcessAccessById(ctx, cycle.processId);
      const decisions = await db.select().from(planningCycleDecisions)
        .where(eq(planningCycleDecisions.targetCycleId, input.cycleId));
      if (decisions.some((decision) => decision.decision === "pending")) {
        throw new Error("Debe decidir el destino de todos los elementos antes de marcar el ciclo como listo");
      }
      await db.update(planningCycles).set({
        status: "ready",
        preparedByAccountId: ctx.user?.id || null,
        preparedAt: new Date(),
        managerApprovalStatus: "pending",
        managerReviewedByAccountId: null,
        managerReviewedAt: null,
        managerReviewNote: null,
      }).where(eq(planningCycles.id, input.cycleId));
      return { success: true };
    }),

  reviewByManager: companyProcedure
    .input(companyInput.extend({
      cycleId: z.number().int().positive(),
      decision: z.enum(["approved", "returned"]),
      note: z.string().max(2000).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      assertCompanyCycleManagement(ctx, input.companyId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [cycle] = await db.select().from(planningCycles).where(eq(planningCycles.id, input.cycleId)).limit(1);
      if (!cycle || cycle.companyId !== input.companyId || cycle.status !== "ready") {
        throw new Error("El proceso no está disponible para revisión gerencial");
      }
      const [managerAccount] = ctx.manager
        ? await db.select({ id: accounts.id }).from(accounts)
          .where(eq(accounts.email, ctx.manager.managerEmail)).limit(1)
        : [];
      await db.update(planningCycles).set({
        status: input.decision === "returned" ? "in_review" : "ready",
        managerApprovalStatus: input.decision,
        managerReviewedByAccountId: managerAccount?.id || null,
        managerReviewedAt: new Date(),
        managerReviewNote: input.note?.trim() || null,
      }).where(eq(planningCycles.id, input.cycleId));
      return { success: true };
    }),

  managerOverview: companyProcedure
    .input(companyInput.extend({ targetYear: z.number().int().min(2020).max(2100) }))
    .query(async ({ input, ctx }) => {
      assertCompanyCycleManagement(ctx, input.companyId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [activation] = await db.select().from(planningCycleActivations).where(and(
        eq(planningCycleActivations.companyId, input.companyId),
        eq(planningCycleActivations.targetYear, input.targetYear),
      )).limit(1);
      const companyProcesses = await db.select().from(processes)
        .where(eq(processes.companyId, input.companyId)).orderBy(asc(processes.name));
      const cycles = await db.select().from(planningCycles).where(and(
        eq(planningCycles.companyId, input.companyId),
        eq(planningCycles.cycleYear, input.targetYear),
      ));
      const decisions = cycles.length
        ? await db.select({ targetCycleId: planningCycleDecisions.targetCycleId, decision: planningCycleDecisions.decision })
          .from(planningCycleDecisions)
          .where(inArray(planningCycleDecisions.targetCycleId, cycles.map((cycle) => cycle.id)))
        : [];
      const summaryByCycle = new Map<number, { total: number; migrate: number; close: number; review: number; pending: number }>();
      for (const decision of decisions) {
        const summary = summaryByCycle.get(decision.targetCycleId) || { total: 0, migrate: 0, close: 0, review: 0, pending: 0 };
        summary.total += 1;
        if (decision.decision === "migrate") summary.migrate += 1;
        else if (decision.decision === "close") summary.close += 1;
        else if (decision.decision === "review") summary.review += 1;
        else summary.pending += 1;
        summaryByCycle.set(decision.targetCycleId, summary);
      }
      const cycleByProcess = new Map(cycles.map((cycle) => [cycle.processId, cycle]));
      return {
        activation: activation || null,
        processes: companyProcesses.map((process) => ({
          id: process.id,
          name: process.name,
          macroProcess: process.macroProcess,
          cycle: cycleByProcess.get(process.id) || null,
          summary: cycleByProcess.get(process.id) ? summaryByCycle.get(cycleByProcess.get(process.id)!.id) || { total: 0, migrate: 0, close: 0, review: 0, pending: 0 } : null,
        })),
      };
    }),

  setDeadline: companyProcedure
    .input(companyInput.extend({ targetYear: z.number().int().min(2020).max(2100), deadline: z.string().nullable().optional() }))
    .mutation(async ({ input, ctx }) => {
      assertCompanyCycleManagement(ctx, input.companyId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const activation = await getOrCreateActivation(input.companyId, input.targetYear, ctx.user?.id);
      if (!["draft", "active"].includes(activation.status)) throw new Error("El ciclo empresarial no permite cambiar su fecha límite");
      await db.update(planningCycleActivations).set({
        deadline: input.deadline ? new Date(`${input.deadline}T00:00:00`) : null,
      }).where(eq(planningCycleActivations.id, activation.id));
      return { success: true };
    }),

  activateCompanyCycle: companyProcedure
    .input(companyInput.extend({ targetYear: z.number().int().min(2020).max(2100) }))
    .mutation(async ({ input, ctx }) => {
      assertCompanyCycleManagement(ctx, input.companyId);
      const db = await getBaseDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [activation] = await db.select().from(planningCycleActivations).where(and(
        eq(planningCycleActivations.companyId, input.companyId),
        eq(planningCycleActivations.targetYear, input.targetYear),
      )).limit(1);
      if (!activation) throw new Error("Primero debe configurarse el ciclo empresarial");
      if (!["draft", "active"].includes(activation.status)) throw new Error("El ciclo empresarial no está disponible para activación");

      const targetCycles = await db.select().from(planningCycles).where(and(
        eq(planningCycles.companyId, input.companyId),
        eq(planningCycles.cycleYear, input.targetYear),
      ));
      const annualWorkspace = (await listWorkspaces(input.companyId)).find((workspace) => workspace.year === input.targetYear);
      if (annualWorkspace?.storage === "namespace") {
        if (annualWorkspace.status !== "open") throw new Error(`El año ${input.targetYear} está cerrado y es de solo lectura.`);
        let activatedCycles = 0;
        for (const cycle of targetCycles) {
          if (!["ready", "active"].includes(cycle.status) || cycle.managerApprovalStatus !== "approved") continue;
          await incorporateApprovedProcess({
            companyId: input.companyId,
            year: input.targetYear,
            processId: cycle.processId,
            actor: ctx,
          });
          activatedCycles += 1;
        }
        // Annual incorporation owns its transaction. Never create legacy KPI copies,
        // rewrite source snapshots or close 2026 merely by activating 2027.
        return { success: true, activatedCycles, alreadyActive: activation.status === "active", annualWorkspace: true };
      }
      if (input.targetYear > 2026) {
        throw new Error(`Gerencia debe crear primero el espacio anual ${input.targetYear} en Gestionar años; esta activación no puede cerrar ni modificar el año fuente.`);
      }
      const sourceCyclesToClose = new Set<number>();
      for (const cycle of targetCycles) {
        if (cycle.status !== "ready" || cycle.managerApprovalStatus !== "approved") continue;
        const decisions = await db.select().from(planningCycleDecisions)
          .where(eq(planningCycleDecisions.targetCycleId, cycle.id));
        for (const decision of decisions) {
          // Los ciclos listos no contienen pendientes; se conserva esta salvaguarda para que
          // un snapshot histórico nunca reciba un estado no permitido.
          const migrationDecision = decision.decision === "pending" ? "review" : decision.decision;
          await db.insert(planningCycleSnapshots).values({
            cycleId: decision.sourceCycleId || cycle.sourceCycleId || cycle.id,
            itemType: decision.itemType,
            sourceItemKey: decision.sourceItemKey,
            title: decision.title,
            description: decision.description,
            completionPercent: String(decision.completionPercent),
            snapshotJson: decision.sourcePayloadJson,
            migrationDecision,
            migratedToCycleId: decision.decision === "migrate" ? cycle.id : null,
          }).onDuplicateKeyUpdate({ set: {
            completionPercent: String(decision.completionPercent),
            snapshotJson: decision.sourcePayloadJson,
            migrationDecision,
            migratedToCycleId: decision.decision === "migrate" ? cycle.id : null,
          } });

          if (decision.decision !== "migrate") continue;
          const payload = parsePayload(decision.sourcePayloadJson);
          await db.insert(planningCycleOperationalItems).values({
            targetCycleId: cycle.id,
            sourceDecisionId: decision.id,
            itemType: decision.itemType,
            title: decision.title,
            description: decision.description,
            plannedDate: plannedDateForTargetCycle(payload, input.targetYear),
            sourceCompletionPercent: String(decision.completionPercent),
            sourcePayloadJson: decision.sourcePayloadJson,
            status: "active",
          }).onDuplicateKeyUpdate({ set: {
            title: decision.title,
            description: decision.description,
            plannedDate: plannedDateForTargetCycle(payload, input.targetYear),
            sourceCompletionPercent: String(decision.completionPercent),
            sourcePayloadJson: decision.sourcePayloadJson,
            status: "active",
          } });

          // Un KPI migrado conserva solamente su definición: trabajador, nombre y meta.
          // Los resultados mensuales nunca se trasladan al nuevo año.
          if (decision.itemType === "participant_kpi") {
            const assignmentId = Number(payload.participantWorkerAssignmentId);
            const name = typeof payload.name === "string" ? payload.name.trim() : "";
            if (assignmentId > 0 && name) {
              const existingKpi = await db.select().from(participantWorkerKpis).where(and(
                eq(participantWorkerKpis.participantWorkerAssignmentId, assignmentId),
                eq(participantWorkerKpis.year, input.targetYear),
                eq(participantWorkerKpis.name, name),
              )).limit(1);
              if (!existingKpi[0]) {
                await db.insert(participantWorkerKpis).values({
                  participantWorkerAssignmentId: assignmentId,
                  year: input.targetYear,
                  name,
                  monthlyTarget: String(payload.monthlyTarget ?? 0),
                });
              }
            }
          }
        }
        if (cycle.sourceCycleId) sourceCyclesToClose.add(cycle.sourceCycleId);
        await db.update(planningCycles).set({ status: "active", activatedAt: new Date() }).where(eq(planningCycles.id, cycle.id));
      }
      for (const sourceCycleId of Array.from(sourceCyclesToClose)) {
        await db.update(planningCycles).set({ status: "closed", closedAt: new Date() }).where(eq(planningCycles.id, sourceCycleId));
      }
      const activatedCycles = targetCycles.filter((cycle) => cycle.status === "ready" && cycle.managerApprovalStatus === "approved").length;
      await db.update(planningCycleActivations).set({
        status: "active",
        activatedAt: activation.activatedAt || new Date(),
        activatedByAccountId: activation.activatedByAccountId || ctx.user?.id || null,
      }).where(eq(planningCycleActivations.id, activation.id));
      return { success: true, activatedCycles, alreadyActive: activation.status === "active" };
    }),
});
