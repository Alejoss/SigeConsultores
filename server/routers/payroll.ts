import { z } from "zod";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  participantWorkerAssignments,
  participantWorkerKpis,
  participantWorkerKpiValues,
  payrollEmployees,
  payrollEmploymentPeriods,
  processCharacterizations,
  processParticipantCompetencies,
  processParticipants,
  processes,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { companyPersonnelManagementProcedure, companyProcedure, companyReadProcedure, router } from "../_core/trpc";
import { getAnnualScope } from "../annual/runtime";
import { recoveredCompanySelectionInTest } from "../annual/recoveredReadsTest";
import { realCompanySelection } from "../annual/ownerReads";

const employeeInput = z.object({
  companyId: z.number(),
  fullName: z.string().trim().min(2).max(255),
  identityCard: z.string().trim().min(5).max(20),
  hireDate: z.string().min(8),
  area: z.string().trim().min(1).max(255),
  position: z.string().trim().min(1).max(255),
});

const externalEmployeeInput = employeeInput.omit({ companyId: true }).extend({
  terminationDate: z.string().min(8).nullable().optional(),
  sourceRow: z.number().int().positive().optional(),
});

const externalSyncInput = z.object({
  companyId: z.number(),
  rows: z.array(externalEmployeeInput).min(1).max(5000),
});

type ExternalSyncRow = z.infer<typeof externalEmployeeInput>;

const normalizeIdentityCard = (identityCard: string) =>
  identityCard.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
const toDate = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`);
const dateKey = (value: Date | string | null | undefined) => {
  if (!value) return "";
  if (value instanceof Date)
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
  return match?.[0] || "";
};
const toNumber = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};
const average = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;

const archiveClosedEmploymentPeriod = async (
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  employee: {
    id: number;
    companyId: number;
    fullName: string;
    identityCard: string;
    hireDate: Date | string;
    terminationDate: Date | string | null;
    area: string;
    position: string;
  }
) => {
  if (!employee.terminationDate) {
    throw new Error(
      "Corrige la fecha de desvinculación antes de reincorporar al trabajador."
    );
  }
  await db.insert(payrollEmploymentPeriods).values({
    payrollEmployeeId: employee.id,
    companyId: employee.companyId,
    fullName: employee.fullName,
    identityCard: employee.identityCard,
    hireDate: employee.hireDate instanceof Date ? employee.hireDate : toDate(String(employee.hireDate)),
    terminationDate:
      employee.terminationDate instanceof Date
        ? employee.terminationDate
        : toDate(String(employee.terminationDate)),
    area: employee.area,
    position: employee.position,
  });
};

type SyncAction =
  | "new_active"
  | "new_inactive"
  | "update_active"
  | "move_to_inactive"
  | "update_inactive"
  | "unchanged";
type ExistingPayrollEmployee = {
  id: number;
  fullName: string;
  identityCard: string;
  hireDate: Date | string;
  area: string;
  position: string;
  status: "activo" | "pasivo";
  terminationDate: Date | string | null;
};
type PreparedExternalRow = {
  row: ExternalSyncRow;
  identityCard: string;
  action: SyncAction;
  existing?: ExistingPayrollEmployee;
};

const getExternalSyncPreview = async (
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  companyId: number,
  rows: ExternalSyncRow[]
) => {
  const errors: Array<{ row: number; message: string }> = [];
  const seenIdentityCards = new Set<string>();
  const duplicatedIdentityCards = new Set<string>();
  const normalizedRows = rows.map((row, index) => ({
    ...row,
    sourceRow: row.sourceRow ?? index + 2,
    identityCard: normalizeIdentityCard(row.identityCard),
  }));

  normalizedRows.forEach(row => {
    if (seenIdentityCards.has(row.identityCard))
      duplicatedIdentityCards.add(row.identityCard);
    seenIdentityCards.add(row.identityCard);
  });
  normalizedRows.forEach(row => {
    if (duplicatedIdentityCards.has(row.identityCard))
      errors.push({
        row: row.sourceRow!,
        message: `La C.I. ${row.identityCard} se repite dentro del archivo.`,
      });
    if (
      row.terminationDate &&
      row.terminationDate.slice(0, 10) < row.hireDate.slice(0, 10)
    ) {
      errors.push({
        row: row.sourceRow!,
        message:
          "La fecha de salida no puede ser anterior a la fecha de ingreso.",
      });
    }
  });

  const existingEmployees = await db
    .select()
    .from(payrollEmployees)
    .where(eq(payrollEmployees.companyId, companyId));
  const existingByIdentity = new Map(
    existingEmployees.map(employee => [
      employee.identityCard,
      employee as ExistingPayrollEmployee,
    ])
  );
  const prepared: PreparedExternalRow[] = [];

  normalizedRows.forEach(row => {
    if (duplicatedIdentityCards.has(row.identityCard)) return;
    const existing = existingByIdentity.get(row.identityCard);
    const terminationDate = row.terminationDate?.slice(0, 10) || "";
    if (!existing) {
      prepared.push({
        row,
        identityCard: row.identityCard,
        action: terminationDate ? "new_inactive" : "new_active",
      });
      return;
    }
    const hasChanges =
      existing.fullName !== row.fullName.trim() ||
      dateKey(existing.hireDate) !== row.hireDate.slice(0, 10) ||
      existing.area !== row.area.trim() ||
      existing.position !== row.position.trim() ||
      dateKey(existing.terminationDate) !== terminationDate;
    if (existing.status === "activo" && terminationDate) {
      prepared.push({
        row,
        identityCard: row.identityCard,
        existing,
        action: "move_to_inactive",
      });
    } else if (existing.status === "activo") {
      prepared.push({
        row,
        identityCard: row.identityCard,
        existing,
        action: hasChanges ? "update_active" : "unchanged",
      });
    } else {
      prepared.push({
        row,
        identityCard: row.identityCard,
        existing,
        action: hasChanges ? "update_inactive" : "unchanged",
      });
    }
  });

  const count = (action: SyncAction) =>
    prepared.filter(item => item.action === action).length;
  return {
    errors,
    prepared,
    summary: {
      totalRows: rows.length,
      newActive: count("new_active"),
      newInactive: count("new_inactive"),
      updatedActive: count("update_active"),
      movedToInactive: count("move_to_inactive"),
      updatedInactive: count("update_inactive"),
      unchanged: count("unchanged"),
      errors: errors.length,
    },
  };
};

/**
 * Calcula el desempeño anual de cada trabajador con base en los KPI que tiene
 * registrados en Participantes. Un KPI se promedia únicamente entre los meses
 * que ya tienen resultado, para no castigar meses todavía pendientes.
 */
const getEmployeePerformance = async (
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  employeeIds: number[],
  year: number
) => {
  const performanceByEmployee = new Map<number, number>();
  if (!employeeIds.length) return performanceByEmployee;

  const employees = await db.select({
    id: payrollEmployees.id,
    currentProcessParticipantId: payrollEmployees.currentProcessParticipantId,
  })
    .from(payrollEmployees)
    .where(inArray(payrollEmployees.id, employeeIds));
  const currentPositionByEmployee = new Map(
    employees.map(employee => [employee.id, employee.currentProcessParticipantId])
  );
  const assignments = (await db
    .select()
    .from(participantWorkerAssignments)
    .where(
      inArray(participantWorkerAssignments.payrollEmployeeId, employeeIds)
    ))
    .filter(assignment => currentPositionByEmployee.get(assignment.payrollEmployeeId) === assignment.processParticipantId);
  const assignmentIds = assignments.map(assignment => assignment.id);
  if (!assignmentIds.length) return performanceByEmployee;

  const kpis = await db
    .select()
    .from(participantWorkerKpis)
    .where(
      and(
        inArray(
          participantWorkerKpis.participantWorkerAssignmentId,
          assignmentIds
        ),
        eq(participantWorkerKpis.year, year)
      )
    );
  const kpiIds = kpis.map(kpi => kpi.id);
  if (!kpiIds.length) return performanceByEmployee;

  const values = await db
    .select()
    .from(participantWorkerKpiValues)
    .where(inArray(participantWorkerKpiValues.participantWorkerKpiId, kpiIds));
  const valuesByKpi = new Map<number, number[]>();
  values.forEach(value => {
    const current = valuesByKpi.get(value.participantWorkerKpiId) || [];
    current.push(toNumber(value.actualValue));
    valuesByKpi.set(value.participantWorkerKpiId, current);
  });
  const employeeByAssignment = new Map(
    assignments.map(assignment => [assignment.id, assignment.payrollEmployeeId])
  );
  const scoresByEmployee = new Map<number, number[]>();
  kpis.forEach(kpi => {
    const target = toNumber(kpi.monthlyTarget);
    const valuesForKpi = valuesByKpi.get(kpi.id) || [];
    const score =
      target > 0 && valuesForKpi.length
        ? average(valuesForKpi.map(value => (value / target) * 100))
        : null;
    const employeeId = employeeByAssignment.get(
      kpi.participantWorkerAssignmentId
    );
    if (employeeId === undefined || score === null) return;
    const current = scoresByEmployee.get(employeeId) || [];
    current.push(score);
    scoresByEmployee.set(employeeId, current);
  });
  scoresByEmployee.forEach((scores, employeeId) => {
    const score = average(scores);
    if (score !== null)
      performanceByEmployee.set(employeeId, Number(score.toFixed(1)));
  });
  return performanceByEmployee;
};

export const payrollRouter = router({
  list: companyReadProcedure
    .input(
      z.object({
        companyId: z.number(),
        status: z.enum(["activo", "pasivo"]).default("activo"),
        performanceYear: z.number().int().min(2020).max(2100).optional(),
      })
    )
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const employees = await db
        .select()
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, input.status),
            isNull(payrollEmployees.deletedAt)
          )
        )
        .orderBy(asc(payrollEmployees.fullName));
      const performanceByEmployee =
        input.status === "activo"
          ? await getEmployeePerformance(
              db,
              employees.map(employee => employee.id),
              input.performanceYear ?? getAnnualScope()?.workspace.year ?? new Date().getFullYear()
            )
          : new Map<number, number>();
      const participantIds = Array.from(new Set(
        employees.map(employee => employee.currentProcessParticipantId).filter((id): id is number => id !== null)
      ));
      const workPositions = participantIds.length
        ? await db.select({ id: processParticipants.id, position: processParticipants.position })
          .from(processParticipants)
          .where(inArray(processParticipants.id, participantIds))
        : [];
      const workPositionByParticipant = new Map(workPositions.map(position => [position.id, position.position]));
      return employees.map(employee => ({
        ...employee,
        workPosition: employee.currentProcessParticipantId === null
          ? null
          : workPositionByParticipant.get(employee.currentProcessParticipantId) ?? null,
        performance: performanceByEmployee.get(employee.id) ?? null,
      }));
    }),

  /**
   * Consolidación estrictamente de lectura de los descriptivos creados en
   * Participantes. No usa Nómina porque el cargo contractual y el puesto
   * funcional son conceptos distintos, y porque un puesto puede no tener
   * todavía trabajadores vinculados.
   */
  jobDescriptions: companyReadProcedure
    .input(z.object({ companyId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return [];
      const recovered = recoveredCompanySelectionInTest(ctx, input.companyId)
        ?? realCompanySelection(ctx, input.companyId);

      const processRows = recovered
        ? recovered.rows.processes
            .map(({ id, name, processType }) => ({ id, name, processType }))
            .sort((left, right) => left.name.localeCompare(right.name) || left.id - right.id)
        : await db
        .select({
          id: processes.id,
          name: processes.name,
          processType: processes.processType,
        })
        .from(processes)
        .where(eq(processes.companyId, input.companyId))
        .orderBy(asc(processes.name), asc(processes.id));

      if (!processRows.length) return [];

      const processIds = processRows.map(process => process.id);
      const characterizationRows = recovered
        ? recovered.rows.processCharacterizations
            .map(({ id, processId, macroProcess }) => ({ id, processId, macroProcess }))
            .sort((left, right) => left.id - right.id)
        : await db
        .select({
          id: processCharacterizations.id,
          processId: processCharacterizations.processId,
          macroProcess: processCharacterizations.macroProcess,
        })
        .from(processCharacterizations)
        .where(inArray(processCharacterizations.processId, processIds))
        .orderBy(asc(processCharacterizations.id));

      // La mayoría de puestos usa el id de caracterización. Algunos registros
      // históricos, sin embargo, guardaron el id del proceso: se incluyen las
      // dos referencias sin modificar los datos existentes.
      const allowedReferences = Array.from(
        new Set(
          [...processIds, ...characterizationRows.map(characterization => characterization.id)]
        )
      );
      const participantRows = recovered
        ? recovered.rows.processParticipants.map(participant => ({
            id: participant.id,
            processCharacterizationId: participant.processCharacterizationId,
            position: participant.position,
            objective: participant.objective,
            responsibility: participant.responsibility,
            authority: participant.authority,
            orderIndex: participant.orderIndex,
            updatedAt: participant.updatedAt,
          }))
        : allowedReferences.length
        ? await db
            .select({
              id: processParticipants.id,
              processCharacterizationId:
                processParticipants.processCharacterizationId,
              position: processParticipants.position,
              objective: processParticipants.objective,
              responsibility: processParticipants.responsibility,
              authority: processParticipants.authority,
              orderIndex: processParticipants.orderIndex,
              updatedAt: processParticipants.updatedAt,
            })
            .from(processParticipants)
            .where(
              inArray(
                processParticipants.processCharacterizationId,
                allowedReferences
              )
            )
        : [];
      const competencyRows = recovered
        ? recovered.rows.processParticipantCompetencies
            .map(competency => ({
              id: competency.id,
              processParticipantId: competency.processParticipantId,
              name: competency.name,
              competencyType: competency.competencyType,
              competencyLevel: competency.competencyLevel,
              updatedAt: competency.updatedAt,
            }))
            .sort((left, right) => left.id - right.id)
        : participantRows.length
        ? await db
            .select({
              id: processParticipantCompetencies.id,
              processParticipantId: processParticipantCompetencies.processParticipantId,
              name: processParticipantCompetencies.name,
              competencyType: processParticipantCompetencies.competencyType,
              competencyLevel: processParticipantCompetencies.competencyLevel,
              updatedAt: processParticipantCompetencies.updatedAt,
            })
            .from(processParticipantCompetencies)
            .where(
              inArray(
                processParticipantCompetencies.processParticipantId,
                participantRows.map(participant => participant.id)
              )
            )
            .orderBy(asc(processParticipantCompetencies.id))
        : [];
      const competenciesByParticipantId = new Map<number, typeof competencyRows>();
      for (const competency of competencyRows) {
        const competencies = competenciesByParticipantId.get(competency.processParticipantId) || [];
        competencies.push(competency);
        competenciesByParticipantId.set(competency.processParticipantId, competencies);
      }

      const processByCharacterizationId = new Map(
        characterizationRows.map(characterization => [
          characterization.id,
          characterization.processId,
        ])
      );
      const processById = new Map(processRows.map(process => [process.id, process]));
      const macroProcessById = new Map<number, string | null>();
      for (const characterization of characterizationRows) {
        if (!macroProcessById.has(characterization.processId)) {
          macroProcessById.set(
            characterization.processId,
            characterization.macroProcess
          );
        }
      }
      const positionsByProcessId = new Map<
        number,
        typeof participantRows
      >();

      for (const participant of participantRows) {
        // Las vistas TEST/live usan únicamente el propietario verificado; sin ellas se conserva
        // el vínculo canónico a caracterización y el fallback histórico.
        const processId = recovered
          ? recovered.participants.find(p => p.row.id === participant.id)?.processId
          : processByCharacterizationId.get(participant.processCharacterizationId) ??
            participant.processCharacterizationId;
        if (processId === undefined || !processById.has(processId)) continue;
        const positions = positionsByProcessId.get(processId) || [];
        positions.push(participant);
        positionsByProcessId.set(processId, positions);
      }

      return processRows.map(process => ({
        id: process.id,
        name: process.name,
        processType: process.processType,
        macroProcess: macroProcessById.get(process.id) ?? null,
        positions: (positionsByProcessId.get(process.id) || [])
          .sort(
            (left, right) =>
              left.orderIndex - right.orderIndex || left.id - right.id
          )
          .map(position => ({
            id: position.id,
            position: position.position,
            objective: position.objective,
            responsibility: position.responsibility,
            authority: position.authority,
            competencies: competenciesByParticipantId.get(position.id) || [],
            updatedAt: position.updatedAt,
          })),
      }));
    }),

  create: companyPersonnelManagementProcedure.input(employeeInput).mutation(async ({ input }) => {
    const db = await getDb();
    if (!db) throw new Error("No DB");
    const identityCard = normalizeIdentityCard(input.identityCard);
    const existing = await db
      .select({ id: payrollEmployees.id, status: payrollEmployees.status })
      .from(payrollEmployees)
      .where(
        and(
          eq(payrollEmployees.companyId, input.companyId),
          eq(payrollEmployees.identityCard, identityCard)
        )
      );
    if (existing.length > 0) {
      const [employee] = await db
        .select()
        .from(payrollEmployees)
        .where(eq(payrollEmployees.id, existing[0].id));
      if (!employee) throw new Error("No se encontró el trabajador existente.");
      if (employee.status === "activo" && employee.deletedAt === null) {
        throw new Error("Ya existe un trabajador activo con esta C.I.");
      }
      if (employee.terminationDate) {
        await archiveClosedEmploymentPeriod(db, employee);
      }
      await db
        .update(payrollEmployees)
        .set({
          fullName: input.fullName.trim(),
          identityCard,
          hireDate: toDate(input.hireDate),
          area: input.area.trim(),
          position: input.position.trim(),
          status: "activo",
          terminationDate: null,
          currentProcessParticipantId: null,
          deletedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(payrollEmployees.id, employee.id));
      return { success: true, id: employee.id, reactivated: true };
    }
    const result = await db.insert(payrollEmployees).values({
      companyId: input.companyId,
      fullName: input.fullName.trim(),
      identityCard,
      hireDate: toDate(input.hireDate),
      area: input.area.trim(),
      position: input.position.trim(),
      status: "activo",
    });
    return { success: true, id: Number(result[0].insertId), reactivated: false };
  }),

  update: companyPersonnelManagementProcedure
    .input(employeeInput.extend({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const identityCard = normalizeIdentityCard(input.identityCard);
      const duplicate = await db
        .select({ id: payrollEmployees.id })
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.identityCard, identityCard)
          )
        );
      if (duplicate.some(employee => employee.id !== input.id)) {
        throw new Error("Ya existe un trabajador registrado con esta C.I.");
      }
      await db
        .update(payrollEmployees)
        .set({
          fullName: input.fullName.trim(),
          identityCard,
          hireDate: toDate(input.hireDate),
          area: input.area.trim(),
          position: input.position.trim(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(payrollEmployees.id, input.id),
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "activo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      return { success: true };
    }),

  passToInactive: companyPersonnelManagementProcedure
    .input(
      z.object({
        id: z.number(),
        companyId: z.number(),
        terminationDate: z.string().min(8),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const [employee] = await db
        .select()
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.id, input.id),
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "activo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      if (!employee) throw new Error("No se encontró el trabajador activo.");
      if (input.terminationDate.slice(0, 10) < dateKey(employee.hireDate)) {
        throw new Error("La fecha de salida no puede ser anterior a la fecha de ingreso.");
      }
      await db
        .update(payrollEmployees)
        .set({
          status: "pasivo",
          terminationDate: toDate(input.terminationDate),
          currentProcessParticipantId: null,
          updatedAt: new Date(),
        })
        .where(eq(payrollEmployees.id, employee.id));
      return { success: true };
    }),

  updateInactiveTermination: companyPersonnelManagementProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        companyId: z.number(),
        terminationDate: z.string().min(8),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const [employee] = await db
        .select()
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.id, input.id),
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "pasivo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      if (!employee) throw new Error("No se encontró el trabajador pasivo.");
      if (input.terminationDate.slice(0, 10) < dateKey(employee.hireDate)) {
        throw new Error("La fecha de salida no puede ser anterior a la fecha de ingreso.");
      }
      await db
        .update(payrollEmployees)
        .set({ terminationDate: toDate(input.terminationDate), updatedAt: new Date() })
        .where(eq(payrollEmployees.id, employee.id));
      return { success: true };
    }),

  reactivateInactive: companyPersonnelManagementProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        companyId: z.number(),
        hireDate: z.string().min(8),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const [employee] = await db
        .select()
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.id, input.id),
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "pasivo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      if (!employee) throw new Error("No se encontró el trabajador pasivo.");
      if (!employee.terminationDate) {
        throw new Error("Corrige la fecha de salida antes de reincorporar al trabajador.");
      }
      if (input.hireDate.slice(0, 10) < dateKey(employee.terminationDate)) {
        throw new Error("La nueva fecha de ingreso no puede ser anterior a la fecha de salida.");
      }
      await archiveClosedEmploymentPeriod(db, employee);
      await db
        .update(payrollEmployees)
        .set({
          hireDate: toDate(input.hireDate),
          status: "activo",
          terminationDate: null,
          currentProcessParticipantId: null,
          updatedAt: new Date(),
        })
        .where(eq(payrollEmployees.id, employee.id));
      return { success: true };
    }),

  deleteInactive: companyPersonnelManagementProcedure
    .input(z.object({ id: z.number().int().positive(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const [employee] = await db
        .select({ id: payrollEmployees.id })
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.id, input.id),
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "pasivo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      if (!employee) throw new Error("No se encontró el trabajador pasivo.");
      await db
        .update(payrollEmployees)
        .set({ deletedAt: new Date(), currentProcessParticipantId: null, updatedAt: new Date() })
        .where(eq(payrollEmployees.id, employee.id));
      return { success: true };
    }),

  deleteActive: companyPersonnelManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      await db
        .delete(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.id, input.id),
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "activo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      return { success: true };
    }),

  clearActive: companyPersonnelManagementProcedure
    .input(z.object({ companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      await db
        .delete(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.companyId, input.companyId),
            eq(payrollEmployees.status, "activo"),
            isNull(payrollEmployees.deletedAt)
          )
        );
      return { success: true };
    }),

  importBulk: companyPersonnelManagementProcedure
    .input(
      z.object({
        companyId: z.number(),
        rows: z.array(employeeInput.omit({ companyId: true })).min(1),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      let inserted = 0;
      let updated = 0;
      let skippedInactive = 0;
      for (const row of input.rows) {
        const identityCard = normalizeIdentityCard(row.identityCard);
        const existing = await db
          .select({ id: payrollEmployees.id, status: payrollEmployees.status })
          .from(payrollEmployees)
          .where(
            and(
              eq(payrollEmployees.companyId, input.companyId),
              eq(payrollEmployees.identityCard, identityCard)
            )
          );
        const data = {
          fullName: row.fullName.trim(),
          identityCard,
          hireDate: toDate(row.hireDate),
          area: row.area.trim(),
          position: row.position.trim(),
          updatedAt: new Date(),
        };
        if (existing.length === 0) {
          await db
            .insert(payrollEmployees)
            .values({ companyId: input.companyId, ...data, status: "activo" });
          inserted++;
        } else if (existing[0].status === "activo") {
          await db
            .update(payrollEmployees)
            .set(data)
            .where(eq(payrollEmployees.id, existing[0].id));
          updated++;
        } else {
          skippedInactive++;
        }
      }
      return { success: true, inserted, updated, skippedInactive };
    }),

  previewExternalSync: companyPersonnelManagementProcedure
    .input(externalSyncInput)
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const preview = await getExternalSyncPreview(
        db,
        input.companyId,
        input.rows
      );
      return {
        summary: preview.summary,
        errors: preview.errors,
        changes: preview.prepared.map(item => ({
          sourceRow: item.row.sourceRow,
          fullName: item.row.fullName,
          identityCard: item.identityCard,
          area: item.row.area,
          position: item.row.position,
          terminationDate: item.row.terminationDate?.slice(0, 10) || null,
          action: item.action,
        })),
      };
    }),

  applyExternalSync: companyPersonnelManagementProcedure
    .input(externalSyncInput)
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("No DB");
      const preview = await getExternalSyncPreview(
        db,
        input.companyId,
        input.rows
      );
      if (preview.errors.length) {
        throw new Error(
          `No se aplicó la importación: existen ${preview.errors.length} error(es) que deben corregirse.`
        );
      }
      for (const item of preview.prepared) {
        if (item.action === "unchanged") continue;
        const data = {
          fullName: item.row.fullName.trim(),
          identityCard: item.identityCard,
          hireDate: toDate(item.row.hireDate),
          area: item.row.area.trim(),
          position: item.row.position.trim(),
          updatedAt: new Date(),
        };
        const terminationDate = item.row.terminationDate?.slice(0, 10) || null;
        if (!item.existing) {
          await db.insert(payrollEmployees).values({
            companyId: input.companyId,
            ...data,
            status: terminationDate ? "pasivo" : "activo",
            terminationDate: terminationDate ? toDate(terminationDate) : null,
          });
        } else if (item.action === "move_to_inactive") {
          await db
            .update(payrollEmployees)
            .set({
              ...data,
              status: "pasivo",
              terminationDate: toDate(terminationDate!),
              updatedAt: new Date(),
            })
            .where(eq(payrollEmployees.id, item.existing.id));
        } else {
          await db
            .update(payrollEmployees)
            .set({
              ...data,
              terminationDate: terminationDate ? toDate(terminationDate) : null,
            })
            .where(eq(payrollEmployees.id, item.existing.id));
        }
      }
      return { success: true, summary: preview.summary };
    }),

  analytics: companyReadProcedure
    .input(
      z.object({
        companyId: z.number(),
        area: z.string().optional(),
        performanceYear: z.number().int().min(2020).max(2100).optional(),
      })
    )
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) {
        return {
          activeCount: 0,
          inactiveCount: 0,
          averagePerformance: null as number | null,
          areas: [] as string[],
          recentTerminations: 0,
          periodRotationRate: 0,
          months: [] as Array<{
            month: string;
            exits: number;
            averageHeadcount: number;
            rotationRate: number;
          }>,
        };
      }

      const allEmployees = await db
        .select()
        .from(payrollEmployees)
        .where(
          and(
            eq(payrollEmployees.companyId, input.companyId),
            isNull(payrollEmployees.deletedAt)
          )
        );

      const areas = Array.from(
        new Set(allEmployees.map(employee => employee.area).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b, "es"));
      const activeCount = allEmployees.filter(
        employee => employee.status === "activo"
      ).length;
      const inactiveCount = allEmployees.filter(
        employee => employee.status === "pasivo"
      ).length;
      const filteredEmployees = input.area
        ? allEmployees.filter(employee => employee.area === input.area)
        : allEmployees;
      const activeEmployeesForPerformance = filteredEmployees.filter(
        employee => employee.status === "activo"
      );
      const performanceByEmployee = await getEmployeePerformance(
        db,
        activeEmployeesForPerformance.map(employee => employee.id),
        input.performanceYear ?? getAnnualScope()?.workspace.year ?? new Date().getFullYear()
      );
      const evaluatedPerformances = activeEmployeesForPerformance
        .map(employee => performanceByEmployee.get(employee.id))
        .filter(
          (performance): performance is number => performance !== undefined
        );
      // MySQL devuelve los campos DATE como objetos Date; convertirlos con String(Date)
      // produce valores como "Wed Jul 15" que no son fechas válidas. Normalizamos ambos formatos.
      const asDate = (value: Date | string | null) => {
        if (!value) return null;
        if (value instanceof Date) {
          return new Date(
            value.getFullYear(),
            value.getMonth(),
            value.getDate(),
            12,
            0,
            0,
            0
          );
        }
        const isoDate = String(value).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
        return isoDate ? new Date(`${isoDate}T12:00:00`) : null;
      };
      const today = new Date();
      const months: Array<{
        month: string;
        exits: number;
        averageHeadcount: number;
        rotationRate: number;
      }> = [];
      const periodStart = new Date(
        today.getFullYear(),
        today.getMonth() - 11,
        1,
        12,
        0,
        0,
        0
      );
      const periodEnd = new Date(
        today.getFullYear(),
        today.getMonth() + 1,
        0,
        12,
        0,
        0,
        0
      );

      for (let offset = 11; offset >= 0; offset--) {
        const monthStart = new Date(
          today.getFullYear(),
          today.getMonth() - offset,
          1,
          12,
          0,
          0,
          0
        );
        const monthEnd = new Date(
          today.getFullYear(),
          today.getMonth() - offset + 1,
          0,
          12,
          0,
          0,
          0
        );
        // Para una tasa interpretable, el denominador es todo trabajador que estuvo
        // vinculado al menos un día del mes; una sola salida no puede superar 100 %.
        const linkedEmployees = filteredEmployees.filter(employee => {
          const hired = asDate(employee.hireDate);
          const terminated = asDate(employee.terminationDate);
          return (
            hired &&
            hired <= monthEnd &&
            (!terminated || terminated >= monthStart)
          );
        }).length;
        const exits = filteredEmployees.filter(employee => {
          const terminated = asDate(employee.terminationDate);
          return (
            terminated && terminated >= monthStart && terminated <= monthEnd
          );
        }).length;
        const rotationRate =
          linkedEmployees > 0
            ? Number(((exits / linkedEmployees) * 100).toFixed(1))
            : 0;
        months.push({
          month: new Intl.DateTimeFormat("es-EC", {
            month: "short",
            year: "numeric",
          })
            .format(monthStart)
            .replace(".", ""),
          exits,
          // Se conserva la clave por compatibilidad con la interfaz; representa personal vinculado del mes.
          averageHeadcount: linkedEmployees,
          rotationRate,
        });
      }

      const recentTerminations = months.reduce(
        (sum, month) => sum + month.exits,
        0
      );
      const employeesLinkedInPeriod = filteredEmployees.filter(employee => {
        const hired = asDate(employee.hireDate);
        const terminated = asDate(employee.terminationDate);
        return (
          hired &&
          hired <= periodEnd &&
          (!terminated || terminated >= periodStart)
        );
      }).length;
      const periodRotationRate =
        employeesLinkedInPeriod > 0
          ? Number(
              ((recentTerminations / employeesLinkedInPeriod) * 100).toFixed(1)
            )
          : 0;

      return {
        activeCount,
        inactiveCount,
        averagePerformance:
          average(evaluatedPerformances) === null
            ? null
            : Number(average(evaluatedPerformances)!.toFixed(1)),
        areas,
        recentTerminations,
        periodRotationRate,
        months,
      };
    }),
});
