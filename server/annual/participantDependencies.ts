import { TRPCError } from '@trpc/server';
import type { AnnualDataset, AnnualRow } from './migration';
import { allowsHistoricalScalarReference } from './historicalScalarReferences';
import type { ValidatedHistoricalScalars } from './historicalScalarReferences';
import { assertContextWorkspace, assertContextProjection, assertResolvedGraph } from './ownerResolutionTest';
import type { TypedParticipantScope } from './ownerResolutionTest';

export type AnnualParticipantParentTable =
  | 'processParticipants'
  | 'participantWorkerAssignments'
  | 'payrollEmployees';

export type AnnualParticipantReference = {
  table: string;
  childId: number;
  column: string;
  parentTable: AnnualParticipantParentTable;
  parentId: number;
  origin: 'destination' | 'selected' | 'dependency';
};

export type AnnualParticipantExistingReference = {
  table: AnnualParticipantParentTable;
  id: number;
  /** Absence in the scoped source is not proof of a valid destination identity. */
  sourcePresent: boolean;
  references: AnnualParticipantReference[];
};

export type AnnualParticipantDependencyPlan = {
  /** Only missing participant definitions and exact parents of selected KPIs. */
  additions: AnnualDataset;
  /** SQL/lineage verification is mandatory for occupied IDs; this is not approval. */
  existingReferences: AnnualParticipantExistingReference[];
};

const fail = (message: string): never => {
  throw new TRPCError({ code: 'PRECONDITION_FAILED', message });
};
const review = 'Revisa la referencia y la preparación anual; no se fabrica, reasigna, elimina ni convierte a null, y se conservan los datos de ambos años.';
const directReferences = [
  ['processResources', 'participantId'],
  ['payrollEmployees', 'currentProcessParticipantId'],
  ['processParticipantCompetencies', 'processParticipantId'],
  ['participantWorkerAssignments', 'processParticipantId'],
] as const;
const orderReferences = (a: AnnualParticipantReference, b: AnnualParticipantReference) =>
  a.table.localeCompare(b.table) || a.childId - b.childId || a.column.localeCompare(b.column) ||
  a.parentId - b.parentId || a.origin.localeCompare(b.origin);

/**
 * Plan the smallest parent closure from SAME-COMPANY, already scoped datasets.
 * Inputs are never changed. `destination` may already contain selected rows, as
 * in incorporateProcessRows; `selected` contains only materialized approved rows.
 * Scan both, including preserved destination references from other areas: their
 * orphans also block the existing global validateAnnualDependencies validator.
 *
 * Append additions to BOTH working destination and selected, then SQL-check each
 * existingReferences entry if its ID is physically occupied (a staged selected
 * row is not necessarily in SQL yet). Verify exact source identity/lineage, not
 * row equality, and never UPDATE/IGNORE an occupied participant/assignment. Run
 * validateAnnualDependencies after these checks, before insertAnnualRow writes
 * additions and their ordinary source hashes/lineage in the same transaction.
 *
 * No source-wide sweep: competencies already selected/preserved are scanned but
 * are not automatically imported as children. Only assignments needed by selected
 * KPIs are added. No KPI, value, payroll, process, characterization or task is
 * selected here, and no existing destination definition is refreshed.
 */
export function collectAnnualParticipantDependencies(
  source: AnnualDataset,
  destination: AnnualDataset,
  selected: AnnualDataset,
  historicalScalars?: ValidatedHistoricalScalars,
  typed?: TypedParticipantScope,
): AnnualParticipantDependencyPlan {
  if (typed) { assertContextWorkspace(typed.context,typed.source); assertContextProjection(typed.context,typed.target); }
  const additions: AnnualDataset = new Map([
    ['processParticipants', []],
    ['participantWorkerAssignments', []],
  ]);
  const existing = new Map<string, AnnualParticipantExistingReference>();
  const indexes = new Map<AnnualDataset, Map<string, Map<number, AnnualRow[]>>>();
  const rowsAt = (data: AnnualDataset, table: string, id: number): AnnualRow[] => {
    let tables = indexes.get(data);
    if (!tables) { tables = new Map(); indexes.set(data, tables); }
    let rows = tables.get(table);
    if (!rows) {
      rows = new Map();
      for (const row of data.get(table) || []) {
        const key = Number(row.id);
        rows.set(key, [...(rows.get(key) || []), row]);
      }
      tables.set(table, rows);
    }
    return rows.get(id) || [];
  };
  const label = (ref: AnnualParticipantReference) =>
    `${ref.table}:${ref.childId}, campo ${ref.column}, ${ref.parentTable}:${ref.parentId}`;
  const reject = (ref: AnnualParticipantReference, detail: string): never => fail(
    `${label(ref)}: ${detail}. ${ref.origin === 'destination' && rowsAt(selected, ref.table, ref.childId).length === 0 ? 'Es una referencia existente del año destino; la validación global puede bloquear la incorporación de cualquier área. ' : ''}${review}`,
  );
  const positiveId = (row: AnnualRow, table: string, column: string): number | null => {
    const value = row[column];
    // Match the validator's optional scalar sentinels; do not rewrite any field.
    if (value === null || value === undefined || value === 0) return null;
    const id = Number(value);
    if (!['number', 'string'].includes(typeof value) || !Number.isSafeInteger(id) || id <= 0) {
      fail(`${table}:${row.id}, campo ${column}, identificador ${String(value)}: se requiere una identidad positiva exacta. ${review}`);
    }
    return id;
  };
  const reference = (
    row: AnnualRow, table: string, column: string,
    parentTable: AnnualParticipantParentTable,
    origin: AnnualParticipantReference['origin'],
  ): AnnualParticipantReference | null => {
    const parentId = positiveId(row, table, column);
    return parentId === null ? null : { table, childId: Number(row.id), column, parentTable, parentId, origin };
  };
  const resolve = (ref: AnnualParticipantReference, mayAdd: boolean): AnnualRow => {
    const { parentTable: table, parentId: id } = ref;
    const old = rowsAt(destination, table, id), planned = rowsAt(selected, table, id);
    const original = rowsAt(source, table, id);
    if (old.length > 1 || planned.length > 1) reject(ref, 'identidad duplicada o ambigua en el destino/selección');
    if (original.length > 1) reject(ref, 'identidad duplicada o ambigua en el origen de esta empresa');
    if (old.length || planned.length) {
      const key = `${table}:${id}`;
      let entry = existing.get(key);
      if (!entry) {
        entry = { table, id, sourcePresent: original.length === 1, references: [] };
        existing.set(key, entry);
      }
      if (!entry.references.some(r => orderReferences(r, ref) === 0)) entry.references.push({ ...ref });
      // Destination wins; an occupied identity is never refreshed from selected.
      return old[0] || planned[0];
    }
    const added = (additions.get(table) || []).find(row => Number(row.id) === id);
    if (added) return added;
    if (!mayAdd) {
      reject(ref, table === 'payrollEmployees'
        ? 'falta la nómina preservada en el destino; no se amplía la nómina automáticamente'
        : 'falta una asignación de un KPI existente del destino que no fue seleccionada; no se incorpora ejecución no aprobada');
    }
    if (original.length !== 1) reject(ref, 'falta el padre exacto en el origen de esta empresa y en el destino');
    const row = structuredClone(original[0]);
    additions.get(table)!.push(row);
    return row;
  };
  const effectiveRows = (table: string, id: number): AnnualRow[] => {
    const old = rowsAt(destination, table, id), planned = rowsAt(selected, table, id);
    if (old.length > 1 || planned.length > 1) return [...old, ...planned];
    return old.length ? old : planned;
  };
  const assertParticipantOwner = (participant: AnnualRow, ref: AnnualParticipantReference) => {
    if (typed) {
      const graph:AnnualDataset=new Map(['processes','processCharacterizations'].map(table=>[table,Array.from(new Set([...(destination.get(table)||[]).map(r=>Number(r.id)),...(selected.get(table)||[]).map(r=>Number(r.id))])).flatMap(id=>effectiveRows(table,id))]));
      if (assertResolvedGraph(typed.context,'processParticipants',participant,graph,typed.target.id===typed.context.targetId)) return;
    }
    const id = Number(participant.processCharacterizationId);
    const chars = effectiveRows('processCharacterizations', id), processes = effectiveRows('processes', id);
    if (!Number.isSafeInteger(id) || id <= 0 || chars.length > 1 || processes.length > 1 ||
        (!chars.length && !processes.length) ||
        (chars.length && processes.length && Number(chars[0].processId) !== id)) {
      reject(ref, `processParticipants:${participant.id}, participante ${participant.id}, campo processCharacterizationId:${String(participant.processCharacterizationId)} sin padre destino inequívoco; revisa la caracterización preservada, no se copia su contenido editable ni se incorpora su proceso/plan`);
    }
  };
  const requireParticipant = (ref: AnnualParticipantReference) => {
    const participant = resolve(ref, true);
    assertParticipantOwner(participant, ref);
  };
  const requireAssignmentParents = (assignment: AnnualRow, origin: AnnualParticipantReference['origin']) => {
    const participantRef = reference(assignment, 'participantWorkerAssignments', 'processParticipantId', 'processParticipants', origin);
    if (participantRef) requireParticipant(participantRef);
    else fail(`participantWorkerAssignments:${assignment.id}, campo processParticipantId, participante ${String(assignment.processParticipantId)}: falta un padre obligatorio exacto. ${review}`);
    const payrollRef = reference(assignment, 'participantWorkerAssignments', 'payrollEmployeeId', 'payrollEmployees', origin);
    if (payrollRef) resolve(payrollRef, false);
  };
  const sortedRows = (data: AnnualDataset, table: string) =>
    [...(data.get(table) || [])].sort((a, b) => Number(a.id) - Number(b.id));

  // Selected KPI -> exact assignment -> participant + preserved payroll parent.
  // The entire source KPI collection (including close/review/other areas) is ignored.
  for (const kpi of sortedRows(selected, 'participantWorkerKpis')) {
    const ref = reference(kpi, 'participantWorkerKpis', 'participantWorkerAssignmentId', 'participantWorkerAssignments', 'selected');
    if (!ref) return fail(`participantWorkerKpis:${kpi.id}, campo participantWorkerAssignmentId: falta un padre obligatorio exacto. ${review}`);
    const assignment = resolve(ref, true);
    // The assignment identity still needs source lineage. Its current FK values
    // are destination facts when the preserved assignment was edited in 2027.
    const assignmentOrigin = (additions.get('participantWorkerAssignments') || []).includes(assignment)
      ? 'dependency'
      : (selected.get('participantWorkerAssignments') || []).some(row => Number(row.id) === Number(assignment.id))
        ? 'selected' : 'destination';
    requireAssignmentParents(assignment, assignmentOrigin);
  }
  for (const [data, origin] of [[destination, 'destination'], [selected, 'selected']] as const) {
    for (const [table, column] of directReferences) {
      for (const row of sortedRows(data, table)) {
        const ref = reference(row, table, column, 'processParticipants', origin);
        if (ref && table === 'processResources' && allowsHistoricalScalarReference(historicalScalars, table, row, column, 'processParticipants', row[column])) continue;
        if (ref) requireParticipant(ref);
        else if (table === 'processParticipantCompetencies' || table === 'participantWorkerAssignments') {
          fail(`${table}:${row.id}, campo ${column}, participante ${String(row[column])}: falta un padre obligatorio exacto. ${review}`);
        }
        if (table === 'participantWorkerAssignments') {
          const payrollRef = reference(row, table, 'payrollEmployeeId', 'payrollEmployees', origin);
          if (payrollRef) resolve(payrollRef, false);
        }
      }
    }
  }
  // Diagnose old global KPI orphans, but add an assignment only if selected above.
  for (const kpi of sortedRows(destination, 'participantWorkerKpis')) {
    const ref = reference(kpi, 'participantWorkerKpis', 'participantWorkerAssignmentId', 'participantWorkerAssignments', 'destination');
    if (!ref) return fail(`participantWorkerKpis:${kpi.id}, campo participantWorkerAssignmentId: falta un padre obligatorio exacto en el año destino. ${review}`);
    requireAssignmentParents(resolve(ref, false), 'destination');
  }
  for (const rows of Array.from(additions.values())) rows.sort((a, b) => Number(a.id) - Number(b.id));
  const existingReferences = Array.from(existing.values()).sort((a, b) =>
    a.table.localeCompare(b.table) || a.id - b.id,
  );
  for (const entry of existingReferences) entry.references.sort(orderReferences);
  return { additions, existingReferences };
}
