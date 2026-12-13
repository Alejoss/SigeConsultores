import { TRPCError } from '@trpc/server';

export type OtgRow = Record<string, any>;
export type OtgNavigation = {
  fodaRecordId: number;
  fodaRowId?: number | string;
  fodaRowIndex: number;
  fodaActionId?: number | string;
  fodaActionIndex?: number;
};
export type AnnualOtgSnapshot = {
  version: 1;
  sourceWorkspaceId: number;
  table: 'processFODA';
  recordId: number;
  rowIndex: number;
  row: OtgRow;
};
const fail = (message: string): never => {
  throw new TRPCError({ code: 'PRECONDITION_FAILED', message });
};
const validId = (id: unknown) => typeof id === 'string' ? Boolean(id.trim()) : typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/** Empty UI drafts are not tasks; never invent identities or dates for real tasks. */
export function plannedOtgActions(row: OtgRow): OtgRow[] {
  if (row.acciones == null) return [];
  if (!Array.isArray(row.acciones)) fail('La lista de tareas OTG no tiene un formato válido. Revisa la planificación del OTG.');
  const ids = new Set<string>();
  return row.acciones.filter((action: unknown) => {
    if (!action || typeof action !== 'object' || Array.isArray(action)) fail('Una tarea OTG no tiene un formato válido. Revisa la planificación del OTG.');
    const task = action as OtgRow;
    if (!validId(task.id) || ids.has(String(task.id))) fail('Una tarea OTG no tiene una identidad única. Revisa la planificación del OTG; no se modificó el año anterior.');
    ids.add(String(task.id));
    if (typeof task.accion !== 'string') fail('Una tarea OTG no tiene un texto válido. Revisa la planificación del OTG.');
    if (!task.accion.trim()) return false;
    if (typeof task.fechaImplementacion !== 'string' || !task.fechaImplementacion.trim() || !Number.isFinite(new Date(task.fechaImplementacion).getTime())) {
      fail(`La tarea OTG «${task.accion}» necesita una fecha planificada válida antes de preparar el nuevo año.`);
    }
    return true;
  });
}

export function parseOtgMatrix(value: unknown): OtgRow[] {
  let rows = value;
  if (typeof rows === 'string') {
    try { rows = JSON.parse(rows); } catch { return fail('La matriz OTG no tiene un formato válido. No se modificó el año anterior.'); }
  }
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    return fail('La matriz OTG no tiene un formato válido. No se modificó el año anterior.');
  }
  const ids = new Set<string>();
  for (const row of rows) {
    if (!validId(row.id) || ids.has(String(row.id))) fail('Una fila OTG no tiene una identidad única. Revisa la matriz OTG.');
    ids.add(String(row.id));
    plannedOtgActions(row);
  }
  return rows;
}

/** Each snapshot binds the exact row definition and only its identified task. */
export function exactOtgSnapshot(workspaceId: number, record: OtgRow, nav: OtgNavigation): AnnualOtgSnapshot {
  if (!record) return fail('No se encontró el registro OTG de la actividad. Revisa la preparación.');
  const rows = parseOtgMatrix(record.matrixData);
  const matches = rows.filter(row => String(row.id) === String(nav.fodaRowId));
  if (Number(record.id) !== nav.fodaRecordId || !validId(nav.fodaRowId) || matches.length !== 1 || rows[nav.fodaRowIndex] !== matches[0]) {
    return fail('La identidad de la fila OTG cambió desde la preparación. Actualiza la preparación y solicita nueva aprobación.');
  }
  const row = matches[0];
  const snapshotRow = { ...structuredClone(row), acciones: [] as OtgRow[] };
  if (nav.fodaActionId !== undefined) {
    const actions = plannedOtgActions(row);
    const matches = actions.filter(action => String(action.id) === String(nav.fodaActionId));
    if (!validId(nav.fodaActionId) || matches.length !== 1 || nav.fodaActionIndex === undefined || row.acciones[nav.fodaActionIndex] !== matches[0]) {
      return fail('La identidad de una tarea OTG cambió desde la preparación. Actualiza la preparación y solicita nueva aprobación.');
    }
    snapshotRow.acciones = [structuredClone(matches[0])];
  }
  return { version: 1, sourceWorkspaceId: workspaceId, table: 'processFODA', recordId: record.id, rowIndex: nav.fodaRowIndex, row: snapshotRow };
}

/** Preserve definitions, IDs, weights and planned task dates, but never old results. */
export function resetOtgExecution(row: OtgRow, task = false): OtgRow {
  const result = structuredClone(row);
  for (const key of ['porcentajeCompletado', 'porcentajeAlcanzadoOTG', 'porcentajeCumplimiento', 'porcentajeAlcanzado', 'percentageCompleted', 'completionPercentage', 'progress']) {
    if (key in result) result[key] = 0;
  }
  for (const key of ['alcanzado', 'valorPuntual', 'currentValue', 'trackingCurrentValue', 'actualValue']) {
    if (key in result) result[key] = null;
  }
  for (const key of ['monthlyValues', 'checklistValues', 'monthlyProgress', 'completedOccurrenceDates']) {
    if (key in result) result[key] = [];
  }
  for (const key of ['objetivoLogrado', 'mejoraImplementada', 'implementacionCumplio', 'realizado']) {
    if (key in result) result[key] = 'NO';
  }
  for (const key of ['observacion', 'observaciones', 'observations', 'medioVerificacion', 'evidencia', 'evidence', 'completedAt', 'measurementDate']) {
    if (key in result) result[key] = '';
  }
  if ('completed' in result) result.completed = typeof result.completed === 'boolean' ? false : 'NO';
  if (result.tolerance && typeof result.tolerance === 'object') {
    if ('currentValue' in result.tolerance) result.tolerance.currentValue = null;
    if ('monthlyValues' in result.tolerance) result.tolerance.monthlyValues = [];
  }
  if (!task) {
    // In a row this is an actual closure date, not the planned date of a task.
    if ('fechaImplementacion' in result) result.fechaImplementacion = '';
    if ('acciones' in result) result.acciones = [];
  }
  return result;
}
