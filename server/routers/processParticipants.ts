import { z } from "zod";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { companyProcedure, router } from "../_core/trpc";
import {
  assertProcessCharacterizationAccess,
  assertProcessParticipantAccess,
} from "../_core/companyPermissions";
import { getDb } from "../db";
import {
  participantWorkerAssignments,
  participantWorkerKpis,
  participantWorkerKpiValues,
  payrollEmployees,
  processCharacterizations,
  processParticipantCompetencies,
  processParticipants,
  processes,
} from "../../drizzle/schema";
import { PROCESS_PARTICIPANT_COMPETENCY_LEVELS, PROCESS_PARTICIPANT_COMPETENCY_TYPES } from "../../shared/processParticipantCompetencies";
import {
  canonicalizePayrollAreas,
  isPayrollAreaEligible,
  normalizePayrollArea,
  resolvePayrollAreaSelection,
  samePayrollArea,
  serializePayrollAreaSelection,
} from "../lib/payrollAreaSelection";
import { recoveredProcessSelectionInTest, recoveredCompanySelectionInTest } from "../annual/recoveredReadsTest";
import { realProcessSelection, realCompanySelection } from "../annual/ownerReads";

/** Normaliza nombres de Áreas para comparar mayúsculas, tildes y separadores. */
const normalizeArea = normalizePayrollArea;
const sameArea = samePayrollArea;

const suggestedArea = (processName: string, areas: string[]) => {
  const processKey = normalizeArea(processName);
  const matches = areas.filter((area) => {
    const areaKey = normalizeArea(area);
    return areaKey && (areaKey === processKey || processKey.endsWith(` ${areaKey}`));
  });
  return matches.length === 1 ? matches[0] : null;
};

const toNumber = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const average = (values: Array<number | null>) => {
  const evaluated = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return evaluated.length ? evaluated.reduce((sum, value) => sum + value, 0) / evaluated.length : null;
};

const kpiPercentage = (monthlyTarget: unknown, values: Array<{ actualValue: unknown }>) => {
  const target = toNumber(monthlyTarget);
  if (target <= 0 || values.length === 0) return null;
  return average(values.map((value) => (toNumber(value.actualValue) / target) * 100));
};

const companyInput = z.object({ companyId: z.number().int().positive() });

type ParticipantsDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

async function assignPayrollWorkersToParticipant(
  db: ParticipantsDb,
  companyId: number,
  processParticipantId: number,
  payrollEmployeeIds: number[],
) {
  const uniqueEmployeeIds = Array.from(new Set(payrollEmployeeIds));
  return db.transaction(async tx => {
    const [participant] = await tx.select({
      id: processParticipants.id,
      payrollArea: processCharacterizations.payrollArea,
      payrollAreaSelection: processCharacterizations.payrollAreaSelection,
    })
      .from(processParticipants)
      .innerJoin(processCharacterizations, or(
        eq(processParticipants.processCharacterizationId, processCharacterizations.id),
        eq(processParticipants.processCharacterizationId, processCharacterizations.processId),
      ))
      .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
      .where(and(eq(processParticipants.id, processParticipantId), eq(processes.companyId, companyId)))
      .for("update")
      .limit(1);
    if (!participant) throw new Error("No se encontró el Puesto de Trabajo de esta empresa");

    const selection = resolvePayrollAreaSelection(participant.payrollAreaSelection, participant.payrollArea);
    if (selection.mode === "none") throw new Error("Primero selecciona las áreas de Nómina asociadas al proceso");

    const employees = await tx.select({
      id: payrollEmployees.id,
      area: payrollEmployees.area,
      currentProcessParticipantId: payrollEmployees.currentProcessParticipantId,
    })
      .from(payrollEmployees)
      .where(and(
        eq(payrollEmployees.companyId, companyId),
        eq(payrollEmployees.status, "activo"),
        inArray(payrollEmployees.id, uniqueEmployeeIds),
      ))
      .for("update");
    if (employees.length !== uniqueEmployeeIds.length) {
      throw new Error("Uno o más trabajadores seleccionados ya no están activos o no pertenecen a esta empresa");
    }
    if (employees.some(employee => !isPayrollAreaEligible(selection, employee.area))) {
      throw new Error("Uno o más trabajadores no pertenecen a las áreas de Nómina asociadas a este proceso");
    }
    if (employees.some(employee => employee.currentProcessParticipantId !== null && employee.currentProcessParticipantId !== processParticipantId)) {
      throw new Error("Uno o más trabajadores ya están vinculados a otro Puesto de Trabajo. Retíralos primero para poder vincularlos aquí.");
    }

    const existing = await tx.select({ payrollEmployeeId: participantWorkerAssignments.payrollEmployeeId })
      .from(participantWorkerAssignments)
      .where(and(
        eq(participantWorkerAssignments.processParticipantId, processParticipantId),
        inArray(participantWorkerAssignments.payrollEmployeeId, uniqueEmployeeIds),
      ));
    const existingEmployeeIds = new Set(existing.map(assignment => assignment.payrollEmployeeId));
    const employeesToAdd = employees.filter(employee => employee.currentProcessParticipantId !== processParticipantId);
    for (const employee of employeesToAdd) {
      if (!existingEmployeeIds.has(employee.id)) {
        await tx.insert(participantWorkerAssignments).values({ processParticipantId, payrollEmployeeId: employee.id });
      }
    }
    if (employeesToAdd.length) {
      await tx.update(payrollEmployees)
        .set({ currentProcessParticipantId: processParticipantId, updatedAt: new Date() })
        .where(inArray(payrollEmployees.id, employeesToAdd.map(employee => employee.id)));
    }
    return {
      success: true,
      addedCount: employeesToAdd.length,
      alreadyLinkedCount: uniqueEmployeeIds.length - employeesToAdd.length,
    };
  });
}

export const processParticipantsRouter = router({
  list: companyProcedure
    .input(companyInput.extend({ processCharacterizationId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const recovered = recoveredProcessSelectionInTest(ctx,input.processCharacterizationId,'characterization') ?? realProcessSelection(ctx,input.processCharacterizationId,'characterization');
      if (recovered) return recovered.participants.sort((a,b)=>a.orderIndex-b.orderIndex).map(participant=>({
        ...participant,competencies:recovered.rows.processParticipantCompetencies.filter(row=>row.processParticipantId===participant.id).sort((a,b)=>a.id-b.id),
      }));
      await assertProcessCharacterizationAccess(ctx, input.processCharacterizationId);
      const db = await getDb();
      if (!db) return [];
      const [characterization] = await db.select({
        id: processCharacterizations.id,
        processId: processCharacterizations.processId,
      })
        .from(processCharacterizations)
        .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
        .where(and(
          or(
            eq(processCharacterizations.id, input.processCharacterizationId),
            eq(processCharacterizations.processId, input.processCharacterizationId),
          ),
          eq(processes.companyId, input.companyId),
        ))
        .limit(1);
      // Un proceso recién creado todavía puede no tener caracterización. En ese
      // caso no existen puestos que listar; devolver una lista vacía evita los
      // reintentos de la interfaz y no crea ni modifica ningún dato.
      if (!characterization) return [];

      // Algunas caracterizaciones antiguas guardaron los puestos con el id del
      // proceso. Se consultan ambos identificadores para conservar ese contenido.
      const participantRows = await db.select().from(processParticipants)
        .where(inArray(processParticipants.processCharacterizationId, [characterization.id, characterization.processId]))
        .orderBy(asc(processParticipants.orderIndex));
      if (!participantRows.length) return [];
      const competencyRows = await db.select().from(processParticipantCompetencies)
        .where(inArray(processParticipantCompetencies.processParticipantId, participantRows.map(participant => participant.id)))
        .orderBy(asc(processParticipantCompetencies.id));
      const competenciesByParticipantId = new Map<number, typeof competencyRows>();
      for (const competency of competencyRows) {
        const competencies = competenciesByParticipantId.get(competency.processParticipantId) || [];
        competencies.push(competency);
        competenciesByParticipantId.set(competency.processParticipantId, competencies);
      }
      return participantRows.map(participant => ({
        ...participant,
        competencies: competenciesByParticipantId.get(participant.id) || [],
      }));
    }),

  payrollAreaOptions: companyProcedure
    .input(companyInput.extend({ processCharacterizationId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const recovered = recoveredProcessSelectionInTest(ctx,input.processCharacterizationId,'characterization') ?? realProcessSelection(ctx,input.processCharacterizationId,'characterization');
      if (recovered) {
        const areas=Array.from(new Set(recovered.rows.payrollEmployees.filter(row=>row.status==='activo').map(row=>row.area.trim()).filter(Boolean))).sort((a,b)=>a.localeCompare(b,'es'));
        const c=recovered.characterization;
        const payrollAreaSelection=resolvePayrollAreaSelection(c.payrollAreaSelection,c.payrollArea);
        return {payrollArea:c.payrollArea,payrollAreaSelection,suggestedPayrollArea:payrollAreaSelection.mode==='none'?suggestedArea(recovered.process.name,areas):null,areas};
      }
      await assertProcessCharacterizationAccess(ctx, input.processCharacterizationId);
      const db = await getDb();
      if (!db) return {
        payrollArea: null,
        payrollAreaSelection: { mode: "none" as const },
        suggestedPayrollArea: null,
        areas: [] as string[],
      };

      const [characterization] = await db.select({
        payrollArea: processCharacterizations.payrollArea,
        payrollAreaSelection: processCharacterizations.payrollAreaSelection,
        processName: processes.name,
      })
        .from(processCharacterizations)
        .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
        .where(and(
          or(
            eq(processCharacterizations.id, input.processCharacterizationId),
            eq(processCharacterizations.processId, input.processCharacterizationId),
          ),
          eq(processes.companyId, input.companyId),
        ))
        .limit(1);
      if (!characterization) {
        const [process] = await db.select({ processName: processes.name })
          .from(processes)
          .where(and(eq(processes.id, input.processCharacterizationId), eq(processes.companyId, input.companyId)))
          .limit(1);
        const rows = await db.select({ area: payrollEmployees.area })
          .from(payrollEmployees)
          .where(and(eq(payrollEmployees.companyId, input.companyId), eq(payrollEmployees.status, "activo")));
        const areas = Array.from(new Set(rows.map((row) => row.area.trim()).filter(Boolean)))
          .sort((left, right) => left.localeCompare(right, "es"));
        return {
          payrollArea: null,
          payrollAreaSelection: { mode: "none" as const },
          suggestedPayrollArea: process ? suggestedArea(process.processName, areas) : null,
          areas,
        };
      }

      const rows = await db.select({ area: payrollEmployees.area })
        .from(payrollEmployees)
        .where(and(eq(payrollEmployees.companyId, input.companyId), eq(payrollEmployees.status, "activo")));
      const areas = Array.from(new Set(rows.map((row) => row.area.trim()).filter(Boolean)))
        .sort((left, right) => left.localeCompare(right, "es"));
      const payrollAreaSelection = resolvePayrollAreaSelection(
        characterization.payrollAreaSelection,
        characterization.payrollArea,
      );
      return {
        payrollArea: characterization.payrollArea,
        payrollAreaSelection,
        suggestedPayrollArea: payrollAreaSelection.mode === "none"
          ? suggestedArea(characterization.processName, areas)
          : null,
        areas,
      };
    }),

  setPayrollArea: companyProcedure
    .input(companyInput.extend({
      processCharacterizationId: z.number().int().positive(),
      payrollArea: z.string().trim().min(1).max(255),
    }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessCharacterizationAccess(ctx, input.processCharacterizationId);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [characterization] = await db.select({
        id: processCharacterizations.id,
        processId: processCharacterizations.processId,
        payrollArea: processCharacterizations.payrollArea,
      })
        .from(processCharacterizations)
        .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
        .where(and(
          or(
            eq(processCharacterizations.id, input.processCharacterizationId),
            eq(processCharacterizations.processId, input.processCharacterizationId),
          ),
          eq(processes.companyId, input.companyId),
        ))
        .limit(1);
      if (!characterization) throw new Error("No se encontró el proceso caracterizado de esta empresa");

      const [area] = await db.select({ area: payrollEmployees.area })
        .from(payrollEmployees)
        .where(and(
          eq(payrollEmployees.companyId, input.companyId),
          eq(payrollEmployees.status, "activo"),
          eq(payrollEmployees.area, input.payrollArea),
        ))
        .limit(1);
      if (!area) throw new Error("Selecciona una Área activa existente en Nómina");
      if (characterization.payrollArea && !sameArea(characterization.payrollArea, area.area)) {
        const participantRows = await db.select({ id: processParticipants.id })
          .from(processParticipants)
          .where(inArray(processParticipants.processCharacterizationId, [characterization.id, characterization.processId]));
        const participantIds = participantRows.map((participant) => participant.id);
        const activeAssignments = participantIds.length
          ? await db.select({ id: payrollEmployees.id })
            .from(payrollEmployees)
            .where(and(
              eq(payrollEmployees.companyId, input.companyId),
              inArray(payrollEmployees.currentProcessParticipantId, participantIds),
            ))
          : [];
        if (activeAssignments.length) {
          throw new Error("No puedes cambiar la Área mientras existan trabajadores vinculados. Reasígnalos o retíralos primero.");
        }
      }

      await db.update(processCharacterizations)
        .set({
          payrollArea: area.area,
          payrollAreaSelection: serializePayrollAreaSelection({ mode: "selected", areas: [area.area] }),
          updatedAt: new Date(),
        })
        .where(eq(processCharacterizations.id, characterization.id));
      return { success: true, payrollArea: area.area };
    }),

  setPayrollAreaSelection: companyProcedure
    .input(companyInput.extend({
      processCharacterizationId: z.number().int().positive(),
      selection: z.discriminatedUnion("mode", [
        z.object({ mode: z.literal("all") }),
        z.object({
          mode: z.literal("selected"),
          areas: z.array(z.string().trim().min(1).max(255)).min(1).max(100),
        }),
      ]),
    }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessCharacterizationAccess(ctx, input.processCharacterizationId);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      return db.transaction(async tx => {
        const [characterization] = await tx.select({
          id: processCharacterizations.id,
          processId: processCharacterizations.processId,
        })
          .from(processCharacterizations)
          .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
          .where(and(
            or(
              eq(processCharacterizations.id, input.processCharacterizationId),
              eq(processCharacterizations.processId, input.processCharacterizationId),
            ),
            eq(processes.companyId, input.companyId),
          ))
          .for("update")
          .limit(1);
        if (!characterization) throw new Error("No se encontró el proceso caracterizado de esta empresa");

        const activeEmployees = await tx.select({ area: payrollEmployees.area })
          .from(payrollEmployees)
          .where(and(eq(payrollEmployees.companyId, input.companyId), eq(payrollEmployees.status, "activo")));
        const activeAreas = Array.from(new Set(activeEmployees.map(employee => employee.area.trim()).filter(Boolean)));
        const selection = input.selection.mode === "all"
          ? { mode: "all" as const }
          : { mode: "selected" as const, areas: canonicalizePayrollAreas(input.selection.areas, activeAreas) };

        const participantRows = await tx.select({ id: processParticipants.id })
          .from(processParticipants)
          .where(inArray(processParticipants.processCharacterizationId, [characterization.id, characterization.processId]));
        const participantIds = participantRows.map(participant => participant.id);
        const assignedEmployees = participantIds.length
          ? await tx.select({ area: payrollEmployees.area })
            .from(payrollEmployees)
            .where(and(eq(payrollEmployees.companyId, input.companyId), inArray(payrollEmployees.currentProcessParticipantId, participantIds)))
          : [];
        if (assignedEmployees.some(employee => !isPayrollAreaEligible(selection, employee.area))) {
          throw new Error("No puedes quitar un área que contiene trabajadores ya vinculados. Reasígnalos o incluye nuevamente esa área antes de guardar.");
        }
        await tx.update(processCharacterizations)
          .set({ payrollAreaSelection: serializePayrollAreaSelection(selection), updatedAt: new Date() })
          .where(eq(processCharacterizations.id, characterization.id));
        return { success: true, payrollAreaSelection: selection };
      });
    }),

  create: companyProcedure
    .input(z.object({
      processCharacterizationId: z.number(),
      position: z.string(),
      objective: z.string().optional(),
      responsibility: z.string().optional(),
      authority: z.string().optional(),
      orderIndex: z.number(),
    }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessCharacterizationAccess(ctx, input.processCharacterizationId);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");

      await db.insert(processParticipants).values({
        processCharacterizationId: input.processCharacterizationId,
        position: input.position,
        objective: input.objective || null,
        responsibility: input.responsibility || null,
        authority: input.authority || null,
        orderIndex: input.orderIndex,
      });

      return { success: true };
    }),

  update: companyProcedure
    .input(z.object({
      id: z.number(),
      position: z.string(),
      objective: z.string().optional(),
      responsibility: z.string().optional(),
      authority: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessParticipantAccess(ctx, input.id);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");

      await db.update(processParticipants)
        .set({
          position: input.position,
          objective: input.objective || null,
          responsibility: input.responsibility || null,
          authority: input.authority || null,
        })
        .where(eq(processParticipants.id, input.id));

      return { success: true };
    }),

  createCompetency: companyProcedure.input(companyInput.extend({
    processParticipantId: z.number().int().positive(),
    name: z.string().trim().min(1).max(255),
    competencyType: z.enum(PROCESS_PARTICIPANT_COMPETENCY_TYPES),
    competencyLevel: z.enum(PROCESS_PARTICIPANT_COMPETENCY_LEVELS),
  })).mutation(async ({ input, ctx }) => {
    const processReference = await assertProcessParticipantAccess(ctx, input.processParticipantId);
    if (processReference.companyId !== input.companyId) {
      throw new Error("El Puesto de Trabajo no pertenece a esta empresa.");
    }
    const db = await getDb();
    if (!db) throw new Error("Base de datos no disponible");
    const inserted = await db.insert(processParticipantCompetencies).values({
      processParticipantId: input.processParticipantId,
      name: input.name,
      competencyType: input.competencyType,
      competencyLevel: input.competencyLevel,
    });
    const competencyId = Number((inserted as any)[0]?.insertId || (inserted as any).insertId);
    const [competency] = await db.select().from(processParticipantCompetencies)
      .where(eq(processParticipantCompetencies.id, competencyId)).limit(1);
    return { success: true, competency };
  }),

  updateCompetency: companyProcedure.input(companyInput.extend({
    competencyId: z.number().int().positive(),
    name: z.string().trim().min(1).max(255),
    competencyType: z.enum(PROCESS_PARTICIPANT_COMPETENCY_TYPES),
    competencyLevel: z.enum(PROCESS_PARTICIPANT_COMPETENCY_LEVELS),
  })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Base de datos no disponible");
    const [competency] = await db.select({ processParticipantId: processParticipantCompetencies.processParticipantId })
      .from(processParticipantCompetencies).where(eq(processParticipantCompetencies.id, input.competencyId)).limit(1);
    if (!competency) throw new Error("No se encontró la competencia.");
    const processReference = await assertProcessParticipantAccess(ctx, competency.processParticipantId);
    if (processReference.companyId !== input.companyId) throw new Error("La competencia no pertenece a esta empresa.");
    await db.update(processParticipantCompetencies).set({
      name: input.name,
      competencyType: input.competencyType,
      competencyLevel: input.competencyLevel,
      updatedAt: new Date(),
    }).where(eq(processParticipantCompetencies.id, input.competencyId));
    return { success: true };
  }),

  deleteCompetency: companyProcedure.input(companyInput.extend({
    competencyId: z.number().int().positive(),
  })).mutation(async ({ input, ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Base de datos no disponible");
    const [competency] = await db.select({ processParticipantId: processParticipantCompetencies.processParticipantId })
      .from(processParticipantCompetencies).where(eq(processParticipantCompetencies.id, input.competencyId)).limit(1);
    if (!competency) throw new Error("No se encontró la competencia.");
    const processReference = await assertProcessParticipantAccess(ctx, competency.processParticipantId);
    if (processReference.companyId !== input.companyId) throw new Error("La competencia no pertenece a esta empresa.");
    await db.delete(processParticipantCompetencies).where(eq(processParticipantCompetencies.id, input.competencyId));
    return { success: true };
  }),

  delete: companyProcedure
    .input(companyInput.extend({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessParticipantAccess(ctx, input.id);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [participant] = await db.select({ id: processParticipants.id })
        .from(processParticipants)
        .innerJoin(processCharacterizations, or(
          eq(processParticipants.processCharacterizationId, processCharacterizations.id),
          eq(processParticipants.processCharacterizationId, processCharacterizations.processId),
        ))
        .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
        .where(and(eq(processParticipants.id, input.id), eq(processes.companyId, input.companyId)))
        .limit(1);
      if (!participant) throw new Error("No se encontró el Puesto de Trabajo de esta empresa");

      await db.update(payrollEmployees)
        .set({ currentProcessParticipantId: null, updatedAt: new Date() })
        .where(and(
          eq(payrollEmployees.companyId, input.companyId),
          eq(payrollEmployees.currentProcessParticipantId, input.id),
        ));
      const assignments = await db.select({ id: participantWorkerAssignments.id })
        .from(participantWorkerAssignments)
        .where(eq(participantWorkerAssignments.processParticipantId, input.id));
      const assignmentIds = assignments.map((assignment) => assignment.id);
      if (assignmentIds.length) {
        const kpis = await db.select({ id: participantWorkerKpis.id })
          .from(participantWorkerKpis)
          .where(inArray(participantWorkerKpis.participantWorkerAssignmentId, assignmentIds));
        const kpiIds = kpis.map((kpi) => kpi.id);
        if (kpiIds.length) {
          await db.delete(participantWorkerKpiValues)
            .where(inArray(participantWorkerKpiValues.participantWorkerKpiId, kpiIds));
          await db.delete(participantWorkerKpis)
            .where(inArray(participantWorkerKpis.id, kpiIds));
        }
        await db.delete(participantWorkerAssignments)
          .where(inArray(participantWorkerAssignments.id, assignmentIds));
      }
      await db.delete(processParticipants)
        .where(eq(processParticipants.id, input.id));

      return { success: true };
    }),

  performanceDashboard: companyProcedure
    .input(companyInput.extend({
      processCharacterizationId: z.number().int().positive(),
      year: z.number().int().min(2020).max(2100),
    }))
    .query(async ({ input, ctx }) => {
      const recovered = recoveredProcessSelectionInTest(ctx,input.processCharacterizationId,'characterization') ?? realProcessSelection(ctx,input.processCharacterizationId,'characterization');
      if (!recovered) await assertProcessCharacterizationAccess(ctx, input.processCharacterizationId);
      const db = await getDb();
      if (!db) return {
        participants: [],
        totalPositions: 0,
        totalAssignedWorkers: 0,
        pendingEvaluations: 0,
        totalPerformance: null,
      };

      const [characterization] = recovered ? [recovered.characterization] : await db.select({
        id: processCharacterizations.id,
        processId: processCharacterizations.processId,
        payrollArea: processCharacterizations.payrollArea,
        payrollAreaSelection: processCharacterizations.payrollAreaSelection,
      })
        .from(processCharacterizations)
        .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
        .where(and(
          or(
            eq(processCharacterizations.id, input.processCharacterizationId),
            eq(processCharacterizations.processId, input.processCharacterizationId),
          ),
          eq(processes.companyId, input.companyId),
        ))
        .limit(1);
      // Los procesos nuevos se muestran sin puestos ni evaluaciones hasta que
      // su responsable agregue información; no deben producir un error de carga.
      if (!characterization) return {
        payrollArea: null,
        participants: [],
        totalPositions: 0,
        totalAssignedWorkers: 0,
        pendingEvaluations: 0,
        totalPerformance: null,
      };
      const participants = recovered ? recovered.participants.sort((a,b)=>a.orderIndex-b.orderIndex) : await db.select().from(processParticipants)
        .where(inArray(processParticipants.processCharacterizationId, [characterization.id, characterization.processId]))
        .orderBy(asc(processParticipants.orderIndex));
      const activeEmployees = recovered ? recovered.rows.payrollEmployees.filter(row=>row.status==='activo').sort((a,b)=>a.fullName.localeCompare(b.fullName)) : await db.select().from(payrollEmployees)
        .where(and(eq(payrollEmployees.companyId, input.companyId), eq(payrollEmployees.status, "activo")))
        .orderBy(asc(payrollEmployees.fullName));
      const payrollAreaSelection = resolvePayrollAreaSelection(
        characterization.payrollAreaSelection,
        characterization.payrollArea,
      );
      const areaEmployees = activeEmployees.filter((employee) => isPayrollAreaEligible(payrollAreaSelection, employee.area));

      const participantIds = participants.map((participant) => participant.id);
      const assignments = recovered ? recovered.rows.participantWorkerAssignments.filter(row=>participantIds.includes(row.processParticipantId)) : participantIds.length
        ? await db.select().from(participantWorkerAssignments)
          .where(inArray(participantWorkerAssignments.processParticipantId, participantIds))
        : [];
      const assignmentIds = assignments.map((assignment) => assignment.id);
      const kpis = recovered ? recovered.rows.participantWorkerKpis.filter(row=>assignmentIds.includes(row.participantWorkerAssignmentId)&&row.year===input.year) : assignmentIds.length
        ? await db.select().from(participantWorkerKpis)
          .where(and(inArray(participantWorkerKpis.participantWorkerAssignmentId, assignmentIds), eq(participantWorkerKpis.year, input.year)))
        : [];
      const kpiIds = kpis.map((kpi) => kpi.id);
      const values = recovered ? recovered.rows.participantWorkerKpiValues.filter(row=>kpiIds.includes(row.participantWorkerKpiId)) : kpiIds.length
        ? await db.select().from(participantWorkerKpiValues)
          .where(inArray(participantWorkerKpiValues.participantWorkerKpiId, kpiIds))
        : [];

      const employeeById = new Map(activeEmployees.map((employee) => [employee.id, employee]));
      const valuesByKpi = new Map<number, Array<typeof values[number]>>();
      values.forEach((value) => {
        const current = valuesByKpi.get(value.participantWorkerKpiId) || [];
        current.push(value);
        valuesByKpi.set(value.participantWorkerKpiId, current);
      });
      const kpisByAssignment = new Map<number, Array<typeof kpis[number]>>();
      kpis.forEach((kpi) => {
        const current = kpisByAssignment.get(kpi.participantWorkerAssignmentId) || [];
        current.push(kpi);
        kpisByAssignment.set(kpi.participantWorkerAssignmentId, current);
      });
      const assignmentsByParticipant = new Map<number, Array<typeof assignments[number]>>();
      assignments.forEach((assignment) => {
        const current = assignmentsByParticipant.get(assignment.processParticipantId) || [];
        current.push(assignment);
        assignmentsByParticipant.set(assignment.processParticipantId, current);
      });

      const participantRows = participants.map((participant) => {
        // Los candidatos pertenecen al Área de RR.HH. asociada al proceso. Un
        // empleado puede estar en un único puesto funcional a la vez.
        const availableWorkers = areaEmployees;
        const linkedAssignments = (assignmentsByParticipant.get(participant.id) || [])
          .filter((assignment) => employeeById.has(assignment.payrollEmployeeId))
          .filter((assignment) => employeeById.get(assignment.payrollEmployeeId)?.currentProcessParticipantId === participant.id);
        const workers = linkedAssignments.map((assignment) => {
          const employee = employeeById.get(assignment.payrollEmployeeId)!;
          const workerKpis = (kpisByAssignment.get(assignment.id) || []).map((kpi) => ({
            ...kpi,
            values: (valuesByKpi.get(kpi.id) || []).sort((a, b) => a.month - b.month),
            percentage: kpiPercentage(kpi.monthlyTarget, valuesByKpi.get(kpi.id) || []),
          }));
          const performance = average(workerKpis.map((kpi) => kpi.percentage));
          return { assignment, employee, kpis: workerKpis, performance };
        });
        const managementPercentage = average(workers.map((worker) => worker.performance));
        return {
          participant,
          availableWorkers,
          workers,
          workerCount: workers.length,
          managementPercentage,
        };
      });

      const assignedWorkers = participantRows.flatMap((row) => row.workers);
      return {
        payrollArea: characterization.payrollArea || null,
        payrollAreaSelection,
        participants: participantRows,
        totalPositions: participants.length,
        totalAssignedWorkers: assignedWorkers.length,
        pendingEvaluations: assignedWorkers.filter((worker) => worker.performance === null).length,
        totalPerformance: average(participantRows.map((row) => row.managementPercentage)),
      };
    }),

  performanceByArea: companyProcedure
    .input(companyInput.extend({ year: z.number().int().min(2020).max(2100) }))
    .query(async ({ input, ctx }) => {
      const recovered = recoveredCompanySelectionInTest(ctx,input.companyId) ?? realCompanySelection(ctx,input.companyId);
      const db = await getDb();
      if (!db) return { areas: [], withoutEvaluation: 0 };

      const processRows = recovered ? recovered.rows.processCharacterizations.map(c=>{
        const p=recovered.rows.processes.find(p=>p.id===c.processId)!;
        return {processCharacterizationId:c.id,processId:p.id,processName:p.name};
      }).sort((a,b)=>a.processName.localeCompare(b.processName)) : await db.select({
        processCharacterizationId: processCharacterizations.id,
        processId: processes.id,
        processName: processes.name,
      })
        .from(processCharacterizations)
        .innerJoin(processes, eq(processCharacterizations.processId, processes.id))
        .where(eq(processes.companyId, input.companyId))
        .orderBy(asc(processes.name));
      const characterizationIds = processRows.map((process) => process.processCharacterizationId);
      if (!characterizationIds.length) return { areas: [], withoutEvaluation: 0 };

      // Los participantes históricos se registraron usando el identificador del proceso;
      // los nuevos usan el de su caracterización. Se consideran ambos sin modificar datos existentes.
      const participantReferenceIds = Array.from(new Set([
        ...characterizationIds,
        ...processRows.map((process) => process.processId),
      ]));
      const participants = recovered ? recovered.rows.processParticipants : await db.select().from(processParticipants)
        .where(inArray(processParticipants.processCharacterizationId, participantReferenceIds));
      const participantIds = participants.map((participant) => participant.id);
      const assignments = recovered ? recovered.rows.participantWorkerAssignments.filter(row=>participantIds.includes(row.processParticipantId)) : participantIds.length
        ? await db.select().from(participantWorkerAssignments)
          .where(inArray(participantWorkerAssignments.processParticipantId, participantIds))
        : [];
      const assignmentIds = assignments.map((assignment) => assignment.id);
      const kpis = recovered ? recovered.rows.participantWorkerKpis.filter(row=>assignmentIds.includes(row.participantWorkerAssignmentId)&&row.year===input.year) : assignmentIds.length
        ? await db.select().from(participantWorkerKpis)
          .where(and(inArray(participantWorkerKpis.participantWorkerAssignmentId, assignmentIds), eq(participantWorkerKpis.year, input.year)))
        : [];
      const kpiIds = kpis.map((kpi) => kpi.id);
      const values = recovered ? recovered.rows.participantWorkerKpiValues.filter(row=>kpiIds.includes(row.participantWorkerKpiId)) : kpiIds.length
        ? await db.select().from(participantWorkerKpiValues)
          .where(inArray(participantWorkerKpiValues.participantWorkerKpiId, kpiIds))
        : [];
      const activeEmployees = recovered ? recovered.rows.payrollEmployees.filter(row=>row.status==='activo') : await db.select().from(payrollEmployees)
        .where(and(eq(payrollEmployees.companyId, input.companyId), eq(payrollEmployees.status, "activo")));

      const activeEmployeeById = new Map(activeEmployees.map((employee) => [employee.id, employee]));
      const valuesByKpi = new Map<number, Array<typeof values[number]>>();
      values.forEach((value) => {
        const current = valuesByKpi.get(value.participantWorkerKpiId) || [];
        current.push(value);
        valuesByKpi.set(value.participantWorkerKpiId, current);
      });
      const kpisByAssignment = new Map<number, Array<typeof kpis[number]>>();
      kpis.forEach((kpi) => {
        const current = kpisByAssignment.get(kpi.participantWorkerAssignmentId) || [];
        current.push(kpi);
        kpisByAssignment.set(kpi.participantWorkerAssignmentId, current);
      });
      const assignmentsByParticipant = new Map<number, Array<typeof assignments[number]>>();
      assignments.forEach((assignment) => {
        const current = assignmentsByParticipant.get(assignment.processParticipantId) || [];
        current.push(assignment);
        assignmentsByParticipant.set(assignment.processParticipantId, current);
      });
      const participantsByCharacterization = new Map<number, Array<typeof participants[number]>>();
      participants.forEach((participant) => {
        const current = participantsByCharacterization.get(participant.processCharacterizationId) || [];
        current.push(participant);
        participantsByCharacterization.set(participant.processCharacterizationId, current);
      });

      const calculatedAreas = processRows.map((process) => {
        const processParticipantsRows = recovered ? recovered.participants.filter(p=>p.processId===process.processId).map(p=>p.row) : [
          ...(participantsByCharacterization.get(process.processCharacterizationId) || []),
          ...(participantsByCharacterization.get(process.processId) || []),
        ].filter((participant, index, rows) => rows.findIndex((row) => row.id === participant.id) === index);
        const participantPerformances = processParticipantsRows.map((participant) => {
          const workerPerformances = (assignmentsByParticipant.get(participant.id) || [])
            .filter((assignment) => activeEmployeeById.get(assignment.payrollEmployeeId)?.currentProcessParticipantId === participant.id)
            .map((assignment) => {
              const scores = (kpisByAssignment.get(assignment.id) || [])
                .map((kpi) => kpiPercentage(kpi.monthlyTarget, valuesByKpi.get(kpi.id) || []));
              return average(scores);
            });
          return average(workerPerformances);
        });
        const performance = average(participantPerformances);
        const evaluatedPositions = participantPerformances.filter((value) => value !== null).length;
        const evaluatedWorkers = processParticipantsRows.reduce((count, participant) => count + (assignmentsByParticipant.get(participant.id) || [])
          .filter((assignment) => activeEmployeeById.get(assignment.payrollEmployeeId)?.currentProcessParticipantId === participant.id)
          .filter((assignment) => average((kpisByAssignment.get(assignment.id) || [])
            .map((kpi) => kpiPercentage(kpi.monthlyTarget, valuesByKpi.get(kpi.id) || []))) !== null).length, 0);
        return {
          processId: process.processId,
          processName: process.processName,
          performance: performance === null ? null : Number(performance.toFixed(1)),
          totalPositions: processParticipantsRows.length,
          evaluatedPositions,
          evaluatedWorkers,
        };
      });

      return {
        areas: calculatedAreas.filter((area) => area.performance !== null),
        withoutEvaluation: calculatedAreas.filter((area) => area.performance === null).length,
      };
    }),

  assignWorker: companyProcedure
    .input(companyInput.extend({ processParticipantId: z.number().int().positive(), payrollEmployeeId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessParticipantAccess(ctx, input.processParticipantId);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      return assignPayrollWorkersToParticipant(
        db,
        input.companyId,
        input.processParticipantId,
        [input.payrollEmployeeId],
      );
    }),

  assignWorkers: companyProcedure
    .input(companyInput.extend({
      processParticipantId: z.number().int().positive(),
      payrollEmployeeIds: z.array(z.number().int().positive()).min(1).max(100),
    }))
    .mutation(async ({ input, ctx }) => {
      await assertProcessParticipantAccess(ctx, input.processParticipantId);
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      return assignPayrollWorkersToParticipant(
        db,
        input.companyId,
        input.processParticipantId,
        input.payrollEmployeeIds,
      );
    }),

  unassignWorker: companyProcedure
    .input(companyInput.extend({ assignmentId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [assignment] = await db.select({
        employeeId: payrollEmployees.id,
        processParticipantId: participantWorkerAssignments.processParticipantId,
        currentProcessParticipantId: payrollEmployees.currentProcessParticipantId,
      })
        .from(participantWorkerAssignments)
        .innerJoin(payrollEmployees, eq(participantWorkerAssignments.payrollEmployeeId, payrollEmployees.id))
        .where(and(eq(participantWorkerAssignments.id, input.assignmentId), eq(payrollEmployees.companyId, input.companyId)));
      if (!assignment) throw new Error("No se encontró la asignación del trabajador");
      await assertProcessParticipantAccess(ctx, assignment.processParticipantId);
      if (assignment.currentProcessParticipantId === assignment.processParticipantId) {
        await db.update(payrollEmployees)
          .set({ currentProcessParticipantId: null, updatedAt: new Date() })
          .where(eq(payrollEmployees.id, assignment.employeeId));
      }
      // El vínculo y sus KPI se mantienen como historial para no perder información.
      return { success: true };
    }),

  addKpi: companyProcedure
    .input(companyInput.extend({
      assignmentId: z.number().int().positive(),
      year: z.number().int().min(2020).max(2100),
      name: z.string().trim().min(2).max(255),
      monthlyTarget: z.number().positive(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [assignment] = await db.select({ id: participantWorkerAssignments.id, processParticipantId: participantWorkerAssignments.processParticipantId })
        .from(participantWorkerAssignments)
        .innerJoin(payrollEmployees, eq(participantWorkerAssignments.payrollEmployeeId, payrollEmployees.id))
        .where(and(eq(participantWorkerAssignments.id, input.assignmentId), eq(payrollEmployees.companyId, input.companyId)));
      if (!assignment) throw new Error("No se encontró la asignación del trabajador");
      await assertProcessParticipantAccess(ctx, assignment.processParticipantId);
      const result = await db.insert(participantWorkerKpis).values({
        participantWorkerAssignmentId: input.assignmentId,
        year: input.year,
        name: input.name,
        monthlyTarget: String(input.monthlyTarget),
      });
      return { success: true, id: Number(result[0].insertId) };
    }),

  updateKpi: companyProcedure
    .input(companyInput.extend({
      kpiId: z.number().int().positive(),
      name: z.string().trim().min(2).max(255),
      monthlyTarget: z.number().positive(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [kpi] = await db.select({ id: participantWorkerKpis.id, processParticipantId: participantWorkerAssignments.processParticipantId })
        .from(participantWorkerKpis)
        .innerJoin(participantWorkerAssignments, eq(participantWorkerKpis.participantWorkerAssignmentId, participantWorkerAssignments.id))
        .innerJoin(payrollEmployees, eq(participantWorkerAssignments.payrollEmployeeId, payrollEmployees.id))
        .where(and(eq(participantWorkerKpis.id, input.kpiId), eq(payrollEmployees.companyId, input.companyId)));
      if (!kpi) throw new Error("No se encontró el KPI seleccionado");
      await assertProcessParticipantAccess(ctx, kpi.processParticipantId);
      await db.update(participantWorkerKpis).set({
        name: input.name,
        monthlyTarget: String(input.monthlyTarget),
        updatedAt: new Date(),
      }).where(eq(participantWorkerKpis.id, input.kpiId));
      return { success: true };
    }),

  deleteKpi: companyProcedure
    .input(companyInput.extend({ kpiId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [kpi] = await db.select({ id: participantWorkerKpis.id, processParticipantId: participantWorkerAssignments.processParticipantId })
        .from(participantWorkerKpis)
        .innerJoin(participantWorkerAssignments, eq(participantWorkerKpis.participantWorkerAssignmentId, participantWorkerAssignments.id))
        .innerJoin(payrollEmployees, eq(participantWorkerAssignments.payrollEmployeeId, payrollEmployees.id))
        .where(and(eq(participantWorkerKpis.id, input.kpiId), eq(payrollEmployees.companyId, input.companyId)));
      if (!kpi) throw new Error("No se encontró el KPI seleccionado");
      await assertProcessParticipantAccess(ctx, kpi.processParticipantId);
      await db.delete(participantWorkerKpiValues).where(eq(participantWorkerKpiValues.participantWorkerKpiId, input.kpiId));
      await db.delete(participantWorkerKpis).where(eq(participantWorkerKpis.id, input.kpiId));
      return { success: true };
    }),

  setKpiValue: companyProcedure
    .input(companyInput.extend({
      kpiId: z.number().int().positive(),
      month: z.number().int().min(1).max(12),
      actualValue: z.number().nonnegative().nullable(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Base de datos no disponible");
      const [kpi] = await db.select({ id: participantWorkerKpis.id, processParticipantId: participantWorkerAssignments.processParticipantId })
        .from(participantWorkerKpis)
        .innerJoin(participantWorkerAssignments, eq(participantWorkerKpis.participantWorkerAssignmentId, participantWorkerAssignments.id))
        .innerJoin(payrollEmployees, eq(participantWorkerAssignments.payrollEmployeeId, payrollEmployees.id))
        .where(and(eq(participantWorkerKpis.id, input.kpiId), eq(payrollEmployees.companyId, input.companyId)));
      if (!kpi) throw new Error("No se encontró el KPI seleccionado");
      await assertProcessParticipantAccess(ctx, kpi.processParticipantId);
      const existing = await db.select().from(participantWorkerKpiValues).where(and(
        eq(participantWorkerKpiValues.participantWorkerKpiId, input.kpiId),
        eq(participantWorkerKpiValues.month, input.month),
      ));
      if (input.actualValue === null) {
        if (existing.length) await db.delete(participantWorkerKpiValues).where(eq(participantWorkerKpiValues.id, existing[0].id));
        return { success: true };
      }
      if (existing.length) {
        await db.update(participantWorkerKpiValues).set({ actualValue: String(input.actualValue), updatedAt: new Date() })
          .where(eq(participantWorkerKpiValues.id, existing[0].id));
      } else {
        await db.insert(participantWorkerKpiValues).values({
          participantWorkerKpiId: input.kpiId,
          month: input.month,
          actualValue: String(input.actualValue),
        });
      }
      return { success: true };
    }),
});
