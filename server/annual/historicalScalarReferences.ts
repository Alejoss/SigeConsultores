import { TRPCError } from '@trpc/server';
import type { AnnualRow, AnnualDataset } from './migration';
import type { AnnualWorkspaceRecord } from './store';

export interface HistoricalScalarReference {
  companyId: number;
  sourceWorkspaceId: number;
  sourceYear: number;
  targetWorkspaceId: number;
  targetYear: number;
  table: string;
  childId: number;
  column: string;
  parentTable: string;
  parentId: number;
  value: unknown;
  originalHash: string;
  actualHash: string;
  lineageId: number | null;
}
export interface ValidatedHistoricalScalars {
  readonly companyId: number;
  readonly source: Pick<AnnualWorkspaceRecord, 'id' | 'companyId' | 'year'>;
  readonly target: Pick<AnnualWorkspaceRecord, 'id' | 'companyId' | 'year'>;
}
export interface HistoricalScalarInput {
  companyId: number;
  source: AnnualWorkspaceRecord;
  target: AnnualWorkspaceRecord;
  sourceData: AnnualDataset;
  destination: AnnualDataset;
  selected: AnnualDataset;
  hash: (value: unknown) => string;
  loadOrigin: (companyId: number, year: number) => Promise<{ workspace: AnnualWorkspaceRecord; data: AnnualDataset }>;
  loadLineage: (table: string, id: number) => Promise<AnnualRow[]>;
  parentExists: (workspace: AnnualWorkspaceRecord, table: string, id: number) => Promise<boolean>;
}

type Pair = { table: string; column: string; parentTable: string };
const PAIRS: readonly Pair[] = [
  { table: 'processResources', column: 'participantId', parentTable: 'processParticipants' },
  { table: 'linkedCommitments', column: 'processId', parentTable: 'processes' },
];
type Certificate = { row: AnnualRow; reference: HistoricalScalarReference; rowHash: string };
type ValidationState = { hash: HistoricalScalarInput['hash']; certificates: Certificate[] };
// Invocation-local, non-serializable proof. A parent ID or saved JSON is never approval.
const states = new WeakMap<object, ValidationState>();
const fail = (message: string): never => { throw new TRPCError({ code: 'PRECONDITION_FAILED', message }); };
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const rows = (data: AnnualDataset, table: string) => data.get(table) || [];
const at = (data: AnnualDataset, table: string, id: number) => rows(data, table).filter(row => row.id === id);

function assertUnique(data: AnnualDataset, table: string, label: string): void {
  const seen = new Set<number>();
  for (const row of rows(data, table)) {
    if (!positive(row.id)) fail(`${label} ${table} contiene un ID inválido`);
    if (seen.has(row.id)) fail(`${label} ${table}:${row.id} está duplicado`);
    seen.add(row.id);
  }
}
function resourceOwner(data: AnnualDataset, row: AnnualRow, companyId: number): number {
  const ref = row.processCharacterizationId;
  if (!positive(ref)) fail(`Propiedad processResources:${row.id}: processCharacterizationId inválido`);
  const chars = at(data, 'processCharacterizations', ref), legacy = at(data, 'processes', ref);
  if (chars.length > 1 || legacy.length > 1) fail(`Propietario ambiguo en processResources:${row.id}`);
  const processId = chars.length === 1 ? chars[0].processId : legacy[0]?.id;
  if (!positive(processId) || (chars.length && legacy.length && legacy[0].id !== processId)) fail(`Caracterización/proceso ${ref} ausente o ambiguo en processResources:${row.id}`);
  const process = at(data, 'processes', processId);
  if (process.length !== 1 || process[0].companyId !== companyId || (row.companyId != null && row.companyId !== companyId)) fail(`Propietario de processResources:${row.id} no pertenece a la empresa ${companyId}`);
  return processId;
}
function assertOwner(pair: Pair, originalData: AnnualDataset, original: AnnualRow, destination: AnnualDataset, row: AnnualRow, companyId: number): void {
  if (pair.table === 'processResources') {
    if (original.processCharacterizationId !== row.processCharacterizationId || resourceOwner(originalData, original, companyId) !== resourceOwner(destination, row, companyId)) fail(`Propietario cambió en processResources:${row.id}`);
  } else if (original.companyId !== companyId || row.companyId !== companyId) fail(`Compromiso ${row.id} pertenece a otra empresa`);
}

/** Reads only. Call inside the incorporating transaction, with global SELECT ...
 * FOR SHARE callbacks. Source/target native rows are not historical candidates.
 * Every later invocation repeats all provenance and physical absence checks. */
export async function validateHistoricalScalarReferences(input: HistoricalScalarInput): Promise<ValidatedHistoricalScalars> {
  const { source, target, companyId } = input;
  if (!positive(companyId) || !positive(source.id) || !positive(target.id) || source.id === target.id || source.companyId !== companyId || target.companyId !== companyId || !Number.isInteger(source.year) || !Number.isInteger(target.year) || source.year < 2026 || target.year <= source.year) fail('Empresa/workspaces/años históricos inválidos o ajenos');
  const validation: ValidatedHistoricalScalars = Object.freeze({ companyId, source: Object.freeze({ id: source.id, companyId, year: source.year }), target: Object.freeze({ id: target.id, companyId, year: target.year }) });
  const state: ValidationState = { hash: input.hash, certificates: [] };
  for (const pair of PAIRS) {
    for (const [data, label] of [[input.sourceData, 'Origen'], [input.destination, 'Destino'], [input.selected, 'Seleccionado']] as const) assertUnique(data, pair.table, label);
    for (const row of rows(input.destination, pair.table)) {
      const value = row[pair.column];
      if (value == null || value === 0) continue;
      const label = `${pair.table}:${row.id}, campo ${pair.column}, ${pair.parentTable}:${String(value)}, años ${source.year}→${target.year}`;
      if (!positive(value)) fail(`${label}: se requiere un entero positivo exacto`);
      const sourceParent = at(input.sourceData, pair.parentTable, value), targetParent = at(input.destination, pair.parentTable, value);
      if (sourceParent.length > 1 || targetParent.length > 1) fail(`${label}: padre duplicado en origen/destino`);
      // Existing valid identities keep the ordinary validators/parent closure.
      if (sourceParent.length || targetParent.length) continue;

      const selected = at(input.selected, pair.table, row.id);
      let origin = source, originData = input.sourceData, lineageId: number | null = null;
      if (!selected.length) {
        const lineage = await input.loadLineage(pair.table, row.id);
        if (lineage.length !== 1) fail(`${label}: lineage ausente o duplicado; no se adopta un registro nativo`);
        const item = lineage[0];
        if (!positive(item.id) || item.workspaceId !== target.id || item.tableName !== pair.table || item.entityId !== row.id || !['new-year', 'approved-process'].includes(item.reason) || item.sourceTableName !== pair.table || item.sourceEntityId !== row.id || !positive(item.sourceWorkspaceId) || !Number.isInteger(item.sourceYear) || item.sourceYear < 2026 || item.sourceYear >= target.year) fail(`${label}: lineage no identifica exactamente la empresa/fila/workspace/año de origen`);
        const loaded = await input.loadOrigin(companyId, item.sourceYear);
        origin = loaded.workspace; originData = loaded.data; lineageId = item.id;
        if (origin.companyId !== companyId || origin.id !== item.sourceWorkspaceId || origin.year !== item.sourceYear || origin.year >= target.year) fail(`${label}: origen del lineage ajeno o incoherente`);
        const originals = at(originData, pair.table, row.id);
        if (originals.length !== 1 || item.sourceHash !== input.hash(originals[0])) fail(`${label}: fila original ausente/ambigua o sourceHash distinto`);
      }
      const originals = at(originData, pair.table, row.id);
      if (originals.length !== 1) fail(`${label}: falta la fila hija original exacta`);
      const original = originals[0];
      if (original[pair.column] !== value || (selected.length && input.hash(selected[0]) !== input.hash(row))) fail(`${label}: valor FK cambiado o selección distinta; no se remapea`);
      assertOwner(pair, originData, original, input.destination, row, companyId);
      // Resources are copied literally, not reset execution or reconstructed definitions.
      if (pair.table === 'processResources' && selected.length && input.hash(original) !== input.hash(row)) fail(`${label}: el recurso seleccionado no conserva íntegra la fila original`);
      const originalParents = at(originData, pair.parentTable, value);
      if (originalParents.length) fail(`${label}: padre existente en el origen histórico; no se admite como ausente`);
      if (await input.parentExists(origin, pair.parentTable, value) || await input.parentExists(target, pair.parentTable, value)) fail(`${label}: padre existe fuera del alcance en origen/destino; no se adopta información ajena`);
      const reference: HistoricalScalarReference = { companyId, sourceWorkspaceId: origin.id, sourceYear: origin.year, targetWorkspaceId: target.id, targetYear: target.year, table: pair.table, childId: row.id, column: pair.column, parentTable: pair.parentTable, parentId: value, value: original[pair.column], originalHash: input.hash(original), actualHash: input.hash(row), lineageId };
      state.certificates.push({ row, reference, rowHash: input.hash(row) });
    }
  }
  states.set(validation, state);
  return validation;
}
function certificates(validation: ValidatedHistoricalScalars | undefined, table?: string, row?: AnnualRow): Certificate[] {
  const state = validation && states.get(validation);
  if (!state) return [];
  return state.certificates.filter(c => (!table || c.reference.table === table) && (!row || c.row === row) && state.hash(c.row) === c.rowHash);
}
export function allowsHistoricalScalarReference(validation: ValidatedHistoricalScalars | undefined, table: string, row: AnnualRow, column: string, parentTable: string, parentId: unknown): boolean {
  return certificates(validation, table, row).some(c => c.reference.column === column && c.reference.parentTable === parentTable && c.reference.parentId === parentId);
}
export function historicalScalarReferencesForRow(validation: ValidatedHistoricalScalars | undefined, table: string, row: AnnualRow): HistoricalScalarReference[] {
  return certificates(validation, table, row).map(c => ({ ...c.reference }));
}
export function allHistoricalScalarReferences(validation: ValidatedHistoricalScalars | undefined): HistoricalScalarReference[] {
  return certificates(validation).map(c => ({ ...c.reference }));
}
