import { createHash } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { listReportsForScheduleProcess } from "./operationalReports";
import {
  calculateActivityProgress,
  dateAtNoon,
  getActivityOccurrences,
  getActivityTrackingSummary,
} from "./processActivities";
import {
  criticalityMatrix,
  linkedCommitments,
  processCompliances,
  processFODA,
  processOutputReleaseControls,
  processOutputReleasePeriods,
  processTacticalObjectives,
  subprocessMaps,
  stakeholders,
} from "../../drizzle/schema";

export interface ConsolidatedScheduleActivity {
  id: string;
  type:
    | "stakeholder"
    | "foda"
    | "objective"
    | "compliance"
    | "linked_commitment"
    | "output_release"
    | "operational_report";
  element: string;
  action: string;
  dueDate: Date;
  completed: "SI" | "NO";
  completionField: string;
  badge: string;
  badgeColor: string;
  daysRemaining: number;
  completionPercentage?: number;
  navigation:
    | {
        destination: "stakeholder";
        criticalityId: number;
      }
    | {
        destination: "foda";
        fodaRecordId: number;
        fodaRowId?: number | string;
        fodaRowIndex: number;
        fodaActionId?: number | string;
        fodaActionIndex?: number;
      }
    | {
        destination: "objective";
        objectiveId: number;
        resultKeyId?: string;
        taskId?: string;
        resultKeyIndex: number;
        taskIndex?: number;
      }
    | {
        destination: "compliance";
        activityId: number;
        occurrenceDate: string;
      }
    | {
        destination: "linked_commitment";
        commitmentId: number;
      }
    | {
        destination: "output_release";
        controlId: number;
        periodId: number;
      }
    | {
        destination: "operational_report";
        reportId: number;
      };
}

function calculateDaysRemaining(dueDate: Date): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(dueDate);
  due.setHours(0, 0, 0, 0);
  return Math.ceil((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function currentOutputLabels(raw: string | null): Map<string, string> {
  if (!raw) return new Map();
  try {
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return new Map();
    return new Map(
      rows.map((row, index) => [
        row?.sourceOutputKey?.trim() || `legacy:${row?.id ?? index + 1}`,
        row?.salidas?.trim() || row?.entregables?.trim() || "Salida crítica",
      ])
    );
  } catch {
    return new Map();
  }
}

function getBadgeInfo(
  type: ConsolidatedScheduleActivity["type"],
  fodaType?: string
) {
  switch (type) {
    case "stakeholder":
      return {
        badge: "Gestión con Partes Interesadas",
        color: "bg-blue-100 text-blue-700 border-blue-300",
      };
    case "foda":
      if (fodaType === "Fortaleza")
        return {
          badge: "Fortaleza",
          color: "bg-green-100 text-green-700 border-green-300",
        };
      if (fodaType === "Oportunidad")
        return {
          badge: "Oportunidad",
          color: "bg-orange-100 text-orange-700 border-orange-300",
        };
      if (fodaType === "Debilidad")
        return {
          badge: "Debilidad",
          color: "bg-red-100 text-red-700 border-red-300",
        };
      if (fodaType === "Amenaza")
        return {
          badge: "Amenaza",
          color: "bg-purple-100 text-purple-700 border-purple-300",
        };
      return {
        badge: "FODA",
        color: "bg-gray-100 text-gray-700 border-gray-300",
      };
    case "objective":
      return {
        badge: "OTE",
        color: "bg-yellow-100 text-yellow-700 border-yellow-300",
      };
    case "compliance":
      return {
        badge: "Actividades",
        color: "bg-pink-100 text-pink-700 border-pink-300",
      };
    case "linked_commitment":
      return {
        badge: "Compromisos vinculados",
        color: "bg-teal-100 text-teal-800 border-teal-300",
      };
    case "output_release":
      return {
        badge: "Control de salidas",
        color: "bg-indigo-100 text-indigo-800 border-indigo-300",
      };
    case "operational_report":
      return { badge: "Reporte", color: "bg-cyan-100 text-cyan-800 border-cyan-300" };
  }
}

/**
 * Fuente única de las actividades del Cronograma Consolidado.
 * Toda alerta dirigida a un Jefe de Proceso debe consumir este resultado.
 */
export async function getConsolidatedScheduleActivities(
  processId: number
): Promise<ConsolidatedScheduleActivity[]> {
  const db = await getDb();
  if (!db) return [];

  const activities: ConsolidatedScheduleActivity[] = [];

  // 1. Acciones y seguimiento de Partes Interesadas.
  const criticalityRows = await db
    .select()
    .from(criticalityMatrix)
    .where(eq(criticalityMatrix.processId, processId));
  const stakeholderRows = await db
    .select()
    .from(stakeholders)
    .where(eq(stakeholders.processId, processId));
  const stakeholderMap = new Map(
    stakeholderRows.map((s: any) => [s.id, s.name])
  );
  const uniqueStakeholders = new Map<string, any>();

  for (const entry of criticalityRows as any[]) {
    if (!entry.actionToTake?.trim() || !entry.endDate) continue;
    const normalizedAction = entry.actionToTake
      .trim()
      .toLowerCase()
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/[^a-z0-9áéíóúñü\s]/gi, "");
    const key = `${entry.stakeholderId}|${normalizedAction}`;
    const existing = uniqueStakeholders.get(key);
    if (
      !existing ||
      new Date(entry.endDate).getTime() > new Date(existing.endDate).getTime()
    ) {
      uniqueStakeholders.set(key, entry);
    }
  }

  for (const entry of Array.from(uniqueStakeholders.values())) {
    const dueDate = new Date(entry.endDate);
    const contentId = createHash("sha256")
      .update(
        `${entry.stakeholderId}-${entry.actionToTake.trim().toLowerCase().replace(/\s+/g, " ")}`
      )
      .digest("hex")
      .substring(0, 12);
    const badge = getBadgeInfo("stakeholder");
    activities.push({
      id: `stakeholder-${contentId}`,
      type: "stakeholder",
      element: stakeholderMap.get(entry.stakeholderId) || "Partes Interesadas",
      action: entry.actionToTake,
      dueDate,
      completed: entry.implementationStatus ? "SI" : "NO",
      completionField: "Implementación",
      badge: badge.badge,
      badgeColor: badge.color,
      daysRemaining: calculateDaysRemaining(dueDate),
      completionPercentage: entry.completionPercentage || 0,
      navigation: {
        destination: "stakeholder",
        criticalityId: entry.id,
      },
    });
  }

  // 2. Matriz FODA: solo la versión más reciente del proceso.
  const latestFodaRows = await db
    .select()
    .from(processFODA)
    .where(eq(processFODA.processId, processId))
    .orderBy(desc(processFODA.updatedAt))
    .limit(1);
  const latestFoda: any = latestFodaRows[0];
  if (latestFoda?.matrixData) {
    try {
      const matrixRows =
        typeof latestFoda.matrixData === "string"
          ? JSON.parse(latestFoda.matrixData)
          : latestFoda.matrixData;
      if (Array.isArray(matrixRows)) {
        for (let fodaRowIndex = 0; fodaRowIndex < matrixRows.length; fodaRowIndex++) {
          const row = matrixRows[fodaRowIndex];
          if (!row || typeof row !== "object") continue;
          const action =
            row.accionATomar ||
            row.accionDeAprovechamiento ||
            row.description ||
            "";
          const badge = getBadgeInfo("foda", row.foda || "FODA");
          // La actividad general conserva exactamente su identidad y estado legacy.
          if (action && row.fechaFinalPrevista) {
            const dueDate = new Date(row.fechaFinalPrevista);
            const completed =
              row.objetivoLogrado === "SI" ||
              row.mejoraImplementada === "SI" ||
              row.implementacionCumplio === "SI"
                ? "SI"
                : "NO";
            const contentId = createHash("sha256")
              .update(
                `${action}-${dueDate.toISOString()}-${row.elemento || row.name || ""}`
              )
              .digest("hex")
              .substring(0, 12);
            activities.push({
              id: `foda-${contentId}`,
              type: "foda",
              element: row.elemento || row.name || "",
              action,
              dueDate,
              completed,
              completionField: "Implementación",
              badge: badge.badge,
              badgeColor: badge.color,
              daysRemaining: calculateDaysRemaining(dueDate),
              navigation: {
                destination: "foda",
                fodaRecordId: latestFoda.id,
                fodaRowId: row.id,
                fodaRowIndex,
              },
            });
          }

          // Las tareas OTG no dependen del texto, fecha ni estado de la fila padre.
          // No se reconstruyen identidades ausentes ni fechas de planes incompletos.
          const hasRowId =
            (typeof row.id === "string" && row.id.trim() !== "") ||
            (typeof row.id === "number" && Number.isFinite(row.id));
          if (!hasRowId || !Array.isArray(row.acciones)) continue;
          for (let fodaActionIndex = 0; fodaActionIndex < row.acciones.length; fodaActionIndex++) {
            const task = row.acciones[fodaActionIndex];
            if (!task || typeof task !== "object") continue;
            const hasTaskId =
              (typeof task.id === "string" && task.id.trim() !== "") ||
              (typeof task.id === "number" && Number.isFinite(task.id));
            if (
              !hasTaskId ||
              typeof task.accion !== "string" ||
              !task.accion.trim() ||
              typeof task.fechaImplementacion !== "string" ||
              !task.fechaImplementacion.trim()
            ) continue;
            const dueDate = new Date(task.fechaImplementacion);
            if (Number.isNaN(dueDate.getTime())) continue;
            const savedPercentage = Number(task.porcentajeCompletado ?? 0);
            const completionPercentage = Number.isFinite(savedPercentage)
              ? savedPercentage
              : 0;
            activities.push({
              id: `foda-task:${latestFoda.id}:${row.id}:${task.id}`,
              type: "foda",
              element: row.elemento || row.name || "",
              action: task.accion,
              dueDate,
              completed: completionPercentage >= 100 ? "SI" : "NO",
              completionField: `${completionPercentage}%`,
              badge: badge.badge,
              badgeColor: badge.color,
              daysRemaining: calculateDaysRemaining(dueDate),
              completionPercentage,
              navigation: {
                destination: "foda",
                fodaRecordId: latestFoda.id,
                fodaRowId: row.id,
                fodaRowIndex,
                fodaActionId: task.id,
                fodaActionIndex,
              },
            });
          }
        }
      }
    } catch {
      // Se omite FODA con JSON malformado sin bloquear el cronograma completo.
    }
  }

  // 3. OTE: tareas de Objetivos Operativos, o el OO cuando no posee tareas.
  const objectives = await db
    .select()
    .from(processTacticalObjectives)
    .where(eq(processTacticalObjectives.processId, processId));
  for (const objective of objectives as any[]) {
    if (!objective.planningData) continue;
    try {
      const planningData =
        typeof objective.planningData === "string"
          ? JSON.parse(objective.planningData)
          : objective.planningData;
      if (!Array.isArray(planningData?.resultKeys)) continue;
      for (
        let resultKeyIndex = 0;
        resultKeyIndex < planningData.resultKeys.length;
        resultKeyIndex++
      ) {
        const resultKey = planningData.resultKeys[resultKeyIndex];
        const tasks = Array.isArray(resultKey.tasks) ? resultKey.tasks : [];
        const badge = getBadgeInfo("objective");
        if (tasks.length > 0) {
          for (let taskIndex = 0; taskIndex < tasks.length; taskIndex++) {
            const task = tasks[taskIndex];
            if (!task.description || !task.date) continue;
            const dueDate = new Date(task.date);
            const completionPercentage = task.percentageCompleted || 0;
            activities.push({
              id: `objective-task-${objective.id}-${resultKeyIndex}-${taskIndex}`,
              type: "objective",
              element: "OTE",
              action: task.description,
              dueDate,
              completed: completionPercentage === 100 ? "SI" : "NO",
              completionField: `${completionPercentage}%`,
              badge: badge.badge,
              badgeColor: badge.color,
              daysRemaining: calculateDaysRemaining(dueDate),
              completionPercentage,
              navigation: {
                destination: "objective",
                objectiveId: objective.id,
                resultKeyId: resultKey.id,
                taskId: task.id,
                resultKeyIndex,
                taskIndex,
              },
            });
          }
        } else {
          const dateValue =
            resultKey.endDate ||
            resultKey.implementationDate ||
            resultKey.startDate;
          if (!resultKey.description || !dateValue) continue;
          const dueDate = new Date(dateValue);
          const completionPercentage = resultKey.porcentajeAlcanzado || 0;
          activities.push({
            id: `objective-oo-${objective.id}-${resultKeyIndex}`,
            type: "objective",
            element: "OTE",
            action: resultKey.description,
            dueDate,
            completed: completionPercentage === 100 ? "SI" : "NO",
            completionField: `${completionPercentage}%`,
            badge: badge.badge,
            badgeColor: badge.color,
            daysRemaining: calculateDaysRemaining(dueDate),
            completionPercentage,
            navigation: {
              destination: "objective",
              objectiveId: objective.id,
              resultKeyId: resultKey.id,
              resultKeyIndex,
            },
          });
        }
      }
    } catch {
      // Se omite un OTE malformado sin bloquear el cronograma completo.
    }
  }

  // 4. Actividades del proceso (antes Cumplimientos). Cada recurrencia genera
  // una actividad concreta del cronograma sin crear una agenda paralela.
  const processComplianceRows = await db
    .select()
    .from(processCompliances)
    .where(eq(processCompliances.processId, processId));
  for (const activity of processComplianceRows as any[]) {
    if (!activity.requirement) continue;
    const occurrences = getActivityOccurrences(activity);
    const progress = calculateActivityProgress(activity);
    const trackingSummary = getActivityTrackingSummary(activity);
    const badge = getBadgeInfo("compliance");
    for (const occurrence of occurrences) {
      const dueDate = dateAtNoon(occurrence.date);
      activities.push({
        id: `activity-${activity.id}-${occurrence.date}`,
        type: "compliance",
        element: "Actividad del proceso",
        action: activity.requirement,
        dueDate,
        completed: occurrence.completed ? "SI" : "NO",
        completionField: `${trackingSummary} · ${progress}%`,
        badge: badge.badge,
        badgeColor: badge.color,
        daysRemaining: calculateDaysRemaining(dueDate),
        completionPercentage: progress,
        navigation: {
          destination: "compliance",
          activityId: activity.id,
          occurrenceDate: occurrence.date,
        },
      });
    }
  }

  // 5. Compromisos recibidos desde la empresa y planificación propia del proceso.
  // Se consultan desde la tabla transversal para que calendario, exportación y
  // alertas usen exactamente la misma agenda, sin reconstruirla en la interfaz.
  const linkedRows = await db
    .select()
    .from(linkedCommitments)
    .where(eq(linkedCommitments.processId, processId));
  for (const commitment of linkedRows) {
    if (!commitment.dueDate) continue;
    const dueDate = new Date(commitment.dueDate);
    if (Number.isNaN(dueDate.getTime())) continue;
    const badge = getBadgeInfo("linked_commitment");
    activities.push({
      id: `linked-commitment-${commitment.id}`,
      type: "linked_commitment",
      element:
        commitment.sourceType === "own"
          ? "Planificación propia"
          : "Compromiso vinculado",
      action: commitment.title,
      dueDate,
      completed: commitment.status === "completed" ? "SI" : "NO",
      completionField: commitment.kind === "vigency" ? "Vigencia" : "Estado",
      badge: badge.badge,
      badgeColor: badge.color,
      daysRemaining: calculateDaysRemaining(dueDate),
      completionPercentage: commitment.status === "completed" ? 100 : 0,
      navigation: {
        destination: "linked_commitment",
        commitmentId: commitment.id,
      },
    });
  }

  // 6. Liberación de salidas críticas. Cada período tiene una identidad única
  // y por ello aparece una sola vez en Cronograma, Gantt, ICS y alertas.
  const outputControls = await db
    .select()
    .from(processOutputReleaseControls)
    .where(eq(processOutputReleaseControls.processId, processId));
  const activeControlIds = outputControls
    .filter(control => control.isActive && !control.archivedAt)
    .map(control => control.id);
  if (activeControlIds.length > 0) {
    const subprocessMapsForProcess = await db
      .select({ salida: subprocessMaps.salida })
      .from(subprocessMaps)
      .where(eq(subprocessMaps.processId, processId));
    const subprocessMap = subprocessMapsForProcess[0];
    const outputLabels = currentOutputLabels(subprocessMap?.salida ?? null);
    const outputPeriods = await db
      .select()
      .from(processOutputReleasePeriods)
      .where(eq(processOutputReleasePeriods.processId, processId));
    const controlsById = new Map(outputControls.map(control => [control.id, control]));
    for (const period of outputPeriods) {
      if (!activeControlIds.includes(period.controlId)) continue;
      const control = controlsById.get(period.controlId);
      if (!control) continue;
      const dueDate = new Date(period.scheduledDate);
      if (Number.isNaN(dueDate.getTime())) continue;
      const badge = getBadgeInfo("output_release");
      const releaseText =
        period.status === "released"
          ? "Liberada"
          : period.status === "exception"
            ? "Con observación"
            : "Pendiente";
      activities.push({
        id: `output-release-${period.id}`,
        type: "output_release",
        element: control.sourceSubprocessName || "Salida crítica",
        action: outputLabels.get(control.sourceOutputKey) || control.outputSnapshot,
        dueDate,
        completed: period.status === "released" ? "SI" : "NO",
        completionField: releaseText,
        badge: badge.badge,
        badgeColor: badge.color,
        daysRemaining: calculateDaysRemaining(dueDate),
        completionPercentage: period.status === "released" ? 100 : 0,
        navigation: {
          destination: "output_release",
          controlId: control.id,
          periodId: period.id,
        },
      });
    }
  }

  // 7. Reportes compartidos. Visita no crea otra actividad; sin fecha de
  // solución no se inventa vencimiento. Recibido nunca equivale a cumplido.
  for (const report of await listReportsForScheduleProcess(processId)) {
    if (!report.estimatedSolutionDate) continue;
    const dueDate = new Date(`${report.estimatedSolutionDate}T12:00:00`);
    if (Number.isNaN(dueDate.getTime())) continue;
    const badge = getBadgeInfo("operational_report");
    activities.push({
      id: `operational-report:${report.id}`, type: "operational_report",
      element: `Reporte · ${report.originYear}`, action: report.title,
      dueDate, completed: report.status === "resolved" ? "SI" : "NO",
      completionField: "Resolución", badge: badge.badge, badgeColor: badge.color,
      daysRemaining: calculateDaysRemaining(dueDate),
      completionPercentage: report.status === "resolved" ? 100 : 0,
      navigation: { destination: "operational_report", reportId: report.id },
    });
  }

  const uniqueActivities = new Map<string, ConsolidatedScheduleActivity>();
  for (const activity of activities) {
    if (!uniqueActivities.has(activity.id))
      uniqueActivities.set(activity.id, activity);
  }
  return Array.from(uniqueActivities.values()).sort(
    (a, b) => a.dueDate.getTime() - b.dueDate.getTime()
  );
}
