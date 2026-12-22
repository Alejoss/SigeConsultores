import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));

vi.mock("../db", () => ({ getDb: getDbMock }));
vi.mock("./operationalReports", () => ({ listReportsForScheduleProcess: vi.fn(async () => []) }));

import {
  criticalityMatrix,
  linkedCommitments,
  processCompliances,
  processFODA,
  processTacticalObjectives,
  stakeholders,
} from "../../drizzle/schema";
import { getConsolidatedScheduleActivities } from "./consolidatedScheduleActivities";

function mockScheduleDb(
  matrixData: unknown,
  rowsByTable = new Map<unknown, unknown[]>(),
  fodaRecordId = 401
) {
  const latestFoda = { id: fodaRecordId, matrixData };
  const db = {
    select: () => ({
      from: (table: unknown) => {
        if (table === processFODA) {
          return {
            where: () => ({
              orderBy: () => ({ limit: () => [latestFoda] }),
            }),
          };
        }
        return { where: () => rowsByTable.get(table) || [] };
      },
    }),
  };
  getDbMock.mockResolvedValue(db);
  return latestFoda;
}

const firstTaskId = "36ca2cab-dc38-42c0-a70f-3784485205c1";
const secondTaskId = "f822a202-8294-4e84-a81d-508430ca9a62";

function otgTask(overrides: Record<string, unknown> = {}) {
  return {
    id: firstTaskId,
    accion: "Ejecutar tarea OTG",
    fechaImplementacion: "2030-02-06",
    porcentajeCompletado: 0,
    ...overrides,
  };
}

function fodaRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "foda-row-1",
    elemento: "Fortaleza de prueba",
    accionATomar: "Aplicar mejora",
    fechaFinalPrevista: "2030-02-06",
    foda: "Fortaleza",
    objetivoLogrado: "NO",
    ...overrides,
  };
}

describe("getConsolidatedScheduleActivities: navegación", () => {
  beforeEach(() => {
    getDbMock.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-02-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("conserva la identidad de origen de las cinco clases de actividad", async () => {
    const rowsByTable = new Map<unknown, unknown[]>([
      [criticalityMatrix, [{ id: 101, stakeholderId: 10, actionToTake: "Confirmar requisito", endDate: "2030-02-01", implementationStatus: false, completionPercentage: 0 }]],
      [stakeholders, [{ id: 10, name: "Cliente de prueba" }]],
      [processTacticalObjectives, [{ id: 301, planningData: JSON.stringify({ resultKeys: [{ id: "rk-1", description: "Resultado operativo", endDate: "2030-02-03", tasks: [{ id: "task-1", description: "Ejecutar tarea", date: "2030-02-02", percentageCompleted: 0 }] }] }) }]],
      [processCompliances, [{ id: 77, requirement: "Actividad recurrente", scheduleType: "once", dueDate: "2030-02-04", trackingType: "puntual", trackingStartValue: 0, trackingTargetValue: 100, trackingCurrentValue: 0 }]],
      [linkedCommitments, [{ id: 92, title: "Compromiso recibido", dueDate: "2030-02-05", status: "pending", sourceType: "meeting_agreement", kind: "action" }]],
    ]);
    mockScheduleDb(JSON.stringify([fodaRow()]), rowsByTable);

    const activities = await getConsolidatedScheduleActivities(44);
    const byDestination = new Map(activities.map(activity => [activity.navigation.destination, activity]));

    expect(activities).toHaveLength(5);
    expect(byDestination.get("stakeholder")?.navigation).toMatchObject({ criticalityId: 101 });
    expect(byDestination.get("foda")?.navigation).toEqual({ destination: "foda", fodaRecordId: 401, fodaRowId: "foda-row-1", fodaRowIndex: 0 });
    expect(byDestination.get("objective")?.navigation).toMatchObject({ objectiveId: 301, resultKeyId: "rk-1", taskId: "task-1", resultKeyIndex: 0, taskIndex: 0 });
    expect(byDestination.get("compliance")?.navigation).toMatchObject({ activityId: 77, occurrenceDate: "2030-02-04" });
    expect(byDestination.get("linked_commitment")?.navigation).toMatchObject({ commitmentId: 92 });
  });

  it("emite dos tareas con texto y fecha iguales pero UUID distintos sin alterar el padre legacy", async () => {
    const row = fodaRow({ objetivoLogrado: "SI" });
    const record = mockScheduleDb(JSON.stringify([row]));
    const [legacyParent] = await getConsolidatedScheduleActivities(44);
    const contentId = createHash("sha256")
      .update(`${row.accionATomar}-${new Date(row.fechaFinalPrevista).toISOString()}-${row.elemento}`)
      .digest("hex")
      .substring(0, 12);
    expect(legacyParent.id).toBe(`foda-${contentId}`);

    const originalAction = "  Ejecutar tarea OTG  ";
    record.matrixData = JSON.stringify([{
      ...row,
      acciones: [
        otgTask({ accion: originalAction, porcentajeCompletado: 25 }),
        otgTask({ id: secondTaskId, accion: originalAction, porcentajeCompletado: 100 }),
      ],
    }]);
    const activities = await getConsolidatedScheduleActivities(44);
    expect(activities).toHaveLength(3);
    expect(activities.find(activity => activity.id === legacyParent.id)).toEqual(legacyParent);
    expect(legacyParent).not.toHaveProperty("completionPercentage");
    expect(activities.filter(activity => activity.id.startsWith("foda-task:"))).toEqual([
      expect.objectContaining({
        id: `foda-task:401:foda-row-1:${firstTaskId}`,
        type: "foda",
        action: originalAction,
        element: row.elemento,
        dueDate: new Date("2030-02-06"),
        badge: legacyParent.badge,
        badgeColor: legacyParent.badgeColor,
        completed: "NO",
        completionField: "25%",
        completionPercentage: 25,
        navigation: { destination: "foda", fodaRecordId: 401, fodaRowId: row.id, fodaRowIndex: 0, fodaActionId: firstTaskId, fodaActionIndex: 0 },
      }),
      expect.objectContaining({
        id: `foda-task:401:foda-row-1:${secondTaskId}`,
        action: originalAction,
        dueDate: new Date("2030-02-06"),
        completed: "SI",
        completionPercentage: 100,
        navigation: { destination: "foda", fodaRecordId: 401, fodaRowId: row.id, fodaRowIndex: 0, fodaActionId: secondTaskId, fodaActionIndex: 1 },
      }),
    ]);
  });

  it.each([
    { accionATomar: "", fechaFinalPrevista: "" },
    { accionATomar: "Acción general sin fecha", fechaFinalPrevista: "" },
    { accionATomar: "", fechaFinalPrevista: "2030-02-01" },
  ])("emite tareas sin texto o fecha general del padre: %j", async overrides => {
    mockScheduleDb([fodaRow({ ...overrides, elemento: "", name: "Elemento histórico", acciones: [otgTask()] })]);
    const activities = await getConsolidatedScheduleActivities(44);
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({
      id: `foda-task:401:foda-row-1:${firstTaskId}`,
      type: "foda",
      element: "Elemento histórico",
      action: "Ejecutar tarea OTG",
      dueDate: new Date("2030-02-06"),
      navigation: { fodaRecordId: 401, fodaRowId: "foda-row-1", fodaRowIndex: 0, fodaActionId: firstTaskId, fodaActionIndex: 0 },
    });
  });

  it.each([
    { accionATomar: "Acción general", objetivoLogrado: "SI" },
    { accionATomar: "", accionDeAprovechamiento: "Aprovechar oportunidad", mejoraImplementada: "SI" },
    { accionATomar: "", description: "Descripción histórica", implementacionCumplio: "SI" },
  ])("mantiene claves, fallbacks y estado legacy del padre: %j", async overrides => {
    const row = fodaRow(overrides);
    const record = mockScheduleDb([row]);
    const [legacyParent] = await getConsolidatedScheduleActivities(44);
    expect(legacyParent.completed).toBe("SI");
    record.matrixData = [{ ...row, acciones: [otgTask()] }];
    const activities = await getConsolidatedScheduleActivities(44);
    expect(activities.find(activity => activity.id === legacyParent.id)).toEqual(legacyParent);
  });

  it("calcula cumplimiento por tarea, no por estado o porcentaje de la fila padre", async () => {
    const percentages = [0, 99.9, 100, 135, "100", undefined, "no numérico"];
    mockScheduleDb([fodaRow({
      objetivoLogrado: "SI",
      mejoraImplementada: "SI",
      implementacionCumplio: "SI",
      porcentajeCumplimiento: 100,
      acciones: percentages.map((percentage, index) => otgTask({
        id: `task-${index}`,
        porcentajeCompletado: percentage,
        objetivoLogrado: "SI",
        estado: "completed",
        alcanzado: 100,
      })),
    })]);
    const tasks = (await getConsolidatedScheduleActivities(44)).filter(activity => activity.id.startsWith("foda-task:"));
    expect(tasks.map(task => task.completed)).toEqual(["NO", "NO", "SI", "SI", "SI", "NO", "NO"]);
    expect(tasks.map(task => task.completionPercentage)).toEqual([0, 99.9, 100, 135, 100, 0, 0]);

    mockScheduleDb([fodaRow({ objetivoLogrado: "NO", acciones: [otgTask({ porcentajeCompletado: 100 })] })]);
    const activities = await getConsolidatedScheduleActivities(44);
    expect(activities.find(activity => activity.id.startsWith("foda-"))?.completed).toBe("NO");
    expect(activities.find(activity => activity.id.startsWith("foda-task:"))?.completed).toBe("SI");
  });

  it("conserva la clave al editar texto, fecha, progreso y posición de una tarea", async () => {
    const record = mockScheduleDb([fodaRow({ acciones: [otgTask(), otgTask({ id: secondTaskId })] })]);
    const initial = (await getConsolidatedScheduleActivities(44)).find(activity => activity.id === `foda-task:401:foda-row-1:${firstTaskId}`)!;
    expect(initial).toBeDefined();
    record.matrixData = [fodaRow({ acciones: [
      otgTask({ id: secondTaskId }),
      otgTask({ accion: "  Acción editada  ", fechaImplementacion: "2030-03-07", porcentajeCompletado: 100 }),
    ] })];
    const edited = (await getConsolidatedScheduleActivities(44)).find(activity => activity.id === initial.id)!;
    expect(edited).toMatchObject({
      id: initial.id,
      action: "  Acción editada  ",
      dueDate: new Date("2030-03-07"),
      completed: "SI",
      completionPercentage: 100,
      navigation: { fodaActionId: firstTaskId, fodaActionIndex: 1 },
    });
    expect(edited.daysRemaining).toBeGreaterThan(initial.daysRemaining);
  });

  it("omite tareas sin texto, fecha válida o ID sin inventar fechas ni índices de identidad", async () => {
    mockScheduleDb([fodaRow({ acciones: [
      null,
      "malformed",
      otgTask({ id: "blank-action", accion: " \n\t " }),
      otgTask({ id: "non-string-action", accion: 123 }),
      otgTask({ id: "missing-date", fechaImplementacion: undefined }),
      otgTask({ id: "null-date", fechaImplementacion: null }),
      otgTask({ id: "blank-date", fechaImplementacion: "  " }),
      otgTask({ id: "invalid-date", fechaImplementacion: "fecha inválida" }),
      otgTask({ id: "numeric-date", fechaImplementacion: 0 }),
      otgTask({ id: undefined }),
      otgTask({ id: null }),
      otgTask({ id: " " }),
      otgTask({ id: {} }),
      otgTask({ id: 17, fechaImplementacion: "2030-04-10" }),
    ] })]);
    const activities = await getConsolidatedScheduleActivities(44);
    expect(activities).toHaveLength(2);
    expect(activities.filter(activity => activity.id.startsWith("foda-task:"))).toEqual([
      expect.objectContaining({
        id: "foda-task:401:foda-row-1:17",
        dueDate: new Date("2030-04-10"),
        navigation: { destination: "foda", fodaRecordId: 401, fodaRowId: "foda-row-1", fodaRowIndex: 0, fodaActionId: 17, fodaActionIndex: 13 },
      }),
    ]);
    expect(activities.every(activity => Number.isFinite(activity.dueDate.getTime()))).toBe(true);
  });

  it("no infiere el ID de la fila ni interpreta estructuras malformadas como tareas", async () => {
    mockScheduleDb([
      null,
      fodaRow({ id: undefined, acciones: [otgTask()] }),
      fodaRow({ id: " ", acciones: [otgTask()] }),
      fodaRow({ id: 2, accionATomar: "", fechaFinalPrevista: "", acciones: { task: otgTask() } }),
      fodaRow({ id: 3, accionATomar: "", fechaFinalPrevista: "", acciones: [otgTask({ id: 0 })] }),
    ]);
    const tasks = (await getConsolidatedScheduleActivities(44)).filter(activity => activity.id.startsWith("foda-task:"));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: "foda-task:401:3:0",
      navigation: { fodaRecordId: 401, fodaRowId: 3, fodaRowIndex: 4, fodaActionId: 0, fodaActionIndex: 0 },
    });
  });

  it("omite JSON FODA malformado sin bloquear los otros orígenes", async () => {
    mockScheduleDb("{malformed", new Map([
      [linkedCommitments, [{ id: 92, title: "Compromiso recibido", dueDate: "2030-02-05", status: "pending", sourceType: "meeting_agreement", kind: "action" }]],
    ]));
    const activities = await getConsolidatedScheduleActivities(44);
    expect(activities).toHaveLength(1);
    expect(activities[0].id).toBe("linked-commitment-92");
  });
});
