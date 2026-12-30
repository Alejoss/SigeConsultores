import { TRPCError } from '@trpc/server';
import type { AnnualDataset, AnnualRow } from './migration';

export const CORPORATE_FODA_TABLES = ['companyFODAs', 'companyFODASelections'] as const;
export type CorporateFodaTable = typeof CORPORATE_FODA_TABLES[number];
const MAX_ID = 2147483647;

export interface CorporateFodaIdentityReference {
  kind: 'annual-corporate-foda-identity';
  sourceWorkspaceId: number;
  targetWorkspaceId: number;
  sourceTableName: CorporateFodaTable;
  destinationTableName: CorporateFodaTable;
  sourceEntityId: number;
  destinationEntityId: number;
  companyId: number;
  processId: number;
}

export interface CorporateFodaIdentityAddition {
  table: CorporateFodaTable;
  sourceRow: AnnualRow;
  destinationRow: AnnualRow;
  reference: CorporateFodaIdentityReference;
}

export interface CorporateFodaIdentityReuse {
  table: CorporateFodaTable;
  /** Absent only for a parent retained through prior exact lineage, when the
   * current source dataset no longer contains it. Never synthesize its hash. */
  sourceRow?: AnnualRow;
  destinationRow: AnnualRow;
  reference: CorporateFodaIdentityReference;
  /** The actual verified metadata, not a replacement lineage row. */
  lineageRow: AnnualRow;
}

export interface CorporateFodaIdentityInput {
  source: AnnualDataset;
  /** Actual destination rows plus other already-selected additions. */
  destination: AnnualDataset;
  sourceWorkspaceId: number;
  targetWorkspaceId: number;
  companyId: number;
  processId: number;
  /** Both tables, scoped to the target workspace/company; include all processes. */
  lineageRows: readonly AnnualRow[];
  /** Caller obtains these under transaction locks from global SQL maxima + 1.
   * Scoped datasets cannot prove that an ID is globally free. MAX_ID + 1 is
   * accepted as an exhausted allocator; unchanged free IDs remain usable. */
  minimumNewId: Record<CorporateFodaTable, number>;
}

export interface CorporateFodaIdentityPlan {
  additions: CorporateFodaIdentityAddition[];
  maps: Record<CorporateFodaTable, Map<number, number>>;
  reused: CorporateFodaIdentityReuse[];
}

function fail(message: string): never {
  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `FODA corporativo anual: ${message}` });
}

function id(value: unknown, label: string): number {
  if (typeof value !== 'number' && typeof value !== 'string') fail(`${label}: ID inválido`);
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0 || result > MAX_ID) fail(`${label}: ID inválido`);
  return result;
}

function rowIndex(rows: readonly AnnualRow[], label: string): Map<number, AnnualRow> {
  const result = new Map<number, AnnualRow>();
  for (const row of rows) {
    const rowId = id(row.id, label);
    if (result.has(rowId)) fail(`${label}:${rowId}: entidad duplicada/ambigua`);
    result.set(rowId, row);
  }
  return result;
}

function assertScope(row: AnnualRow, input: CorporateFodaIdentityInput, label: string): void {
  if (Number(row.companyId) !== input.companyId || Number(row.processId) !== input.processId) {
    fail(`${label}: pertenece a otra empresa o proceso`);
  }
}

function sourceKey(workspaceId: number, sourceId: number): string {
  return `${workspaceId}:${sourceId}`;
}

function reference(input: CorporateFodaIdentityInput, table: CorporateFodaTable,
  sourceEntityId: number, destinationEntityId: number): CorporateFodaIdentityReference {
  return {
    kind: 'annual-corporate-foda-identity',
    sourceWorkspaceId: input.sourceWorkspaceId,
    targetWorkspaceId: input.targetWorkspaceId,
    sourceTableName: table,
    destinationTableName: table,
    sourceEntityId,
    destinationEntityId,
    companyId: input.companyId,
    processId: input.processId,
  };
}

/** A stored identity reference, when present, must agree with scalar lineage.
 * Ordinary historical lineage has referenceJson=null and is still verifiable.
 * No hashes/texts are compared: target edits must never trigger a refresh. */
function validateStoredReference(lineage: AnnualRow, target: AnnualRow, table: CorporateFodaTable): void {
  if (lineage.referenceJson === null || lineage.referenceJson === undefined) return;
  let stored: unknown = lineage.referenceJson;
  if (typeof stored === 'string') {
    try { stored = JSON.parse(stored); }
    catch { fail(`${table}:${lineage.entityId}: referencia lineage inválida`); }
  }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    fail(`${table}:${lineage.entityId}: referencia lineage inválida`);
  }
  const ref = stored as Record<string, unknown>;
  if (ref.kind !== 'annual-corporate-foda-identity' || ref.sourceTableName !== table ||
    ref.destinationTableName !== table ||
    Number(ref.sourceWorkspaceId) !== Number(lineage.sourceWorkspaceId) ||
    Number(ref.targetWorkspaceId) !== Number(lineage.workspaceId) ||
    Number(ref.sourceEntityId) !== Number(lineage.sourceEntityId) ||
    Number(ref.destinationEntityId) !== Number(lineage.entityId) ||
    Number(ref.companyId) !== Number(target.companyId) ||
    Number(ref.processId) !== Number(target.processId)) {
    fail(`${table}:${lineage.entityId}: referencia lineage ajena o contradictoria`);
  }
}

/** Plan only INSERT additions and exact reuses for corporate FODA identities.
 * Never overwrites/merges destination rows, touches another business table,
 * manufactures lineage, or mutates a supplied dataset/row. The caller inserts
 * each addition with its explicit sourceRow (NOT a lookup by destination ID).
 */
export function planCorporateFodaIdentity(input: CorporateFodaIdentityInput): CorporateFodaIdentityPlan {
  id(input.sourceWorkspaceId, 'workspace origen');
  id(input.targetWorkspaceId, 'workspace destino');
  id(input.companyId, 'empresa');
  id(input.processId, 'proceso');
  if (input.sourceWorkspaceId === input.targetWorkspaceId) fail('origen y destino deben ser workspaces distintos');

  const source = {} as Record<CorporateFodaTable, Map<number, AnnualRow>>;
  const destination = {} as Record<CorporateFodaTable, Map<number, AnnualRow>>;
  const lineageBySource = {} as Record<CorporateFodaTable, Map<string, AnnualRow>>;
  const lineageByDestination = {} as Record<CorporateFodaTable, Map<number, AnnualRow>>;
  const reserved = {} as Record<CorporateFodaTable, Set<number>>;
  const next = {} as Record<CorporateFodaTable, number>;
  const plan: CorporateFodaIdentityPlan = {
    additions: [],
    maps: { companyFODAs: new Map(), companyFODASelections: new Map() },
    reused: [],
  };

  for (const table of CORPORATE_FODA_TABLES) {
    source[table] = rowIndex(input.source.get(table) || [], `origen ${table}`);
    destination[table] = rowIndex(input.destination.get(table) || [], `destino ${table}`);
    lineageBySource[table] = new Map();
    lineageByDestination[table] = new Map();
    reserved[table] = new Set([...Array.from(source[table].keys()), ...Array.from(destination[table].keys())]);
    const minimum = input.minimumNewId[table];
    if (!Number.isSafeInteger(minimum) || minimum <= 0 || minimum > MAX_ID + 1) {
      fail(`${table}: mínimo de reserva de IDs inválido`);
    }
    next[table] = minimum;
  }

  const requiredSource = {
    companyFODAs: new Set(processSourceRows('companyFODAs').map(row => Number(row.id))),
    companyFODASelections: new Set(processSourceRows('companyFODASelections').map(row => Number(row.id))),
  };
  const requiredDestination = {
    companyFODAs: new Set(requiredSource.companyFODAs),
    companyFODASelections: new Set(requiredSource.companyFODASelections),
  };
  for (const row of processSourceRows('companyFODASelections')) {
    if (row.companyFODAId != null) requiredSource.companyFODAs.add(Number(row.companyFODAId));
  }
  for (const row of Array.from(destination.companyFODASelections.values())) {
    if (row.companyFODAId != null) requiredDestination.companyFODAs.add(Number(row.companyFODAId));
  }
  // Validate every used/occupied identity before allocation. Normal deletion in
  // another area may leave historical lineage, but must not block this process
  // when neither the incorporation nor any current selection uses that entity.
  for (const lineage of input.lineageRows) {
    const table = lineage.tableName as CorporateFodaTable;
    if (!CORPORATE_FODA_TABLES.includes(table) || Number(lineage.workspaceId) !== input.targetWorkspaceId ||
      lineage.sourceTableName !== table) {
      fail('lineage de otra tabla/workspace o procedencia confusa');
    }
    const destinationId = id(lineage.entityId, `lineage ${table}`);
    const sourceId = id(lineage.sourceEntityId, `lineage origen ${table}`);
    const sourceWorkspaceId = id(lineage.sourceWorkspaceId, 'lineage workspace origen');
    const key = sourceKey(sourceWorkspaceId, sourceId);
    if (lineageByDestination[table].has(destinationId) || lineageBySource[table].has(key)) {
      fail(`${table}:${sourceId}: procedencia lineage múltiple/ambigua`);
    }
    const target = destination[table].get(destinationId);
    if (!target && ((sourceWorkspaceId === input.sourceWorkspaceId && requiredSource[table].has(sourceId)) ||
      requiredDestination[table].has(destinationId))) {
      fail(`${table}:${destinationId}: lineage sin entidad destino; no se repara automáticamente`);
    }
    if (target) {
      if (Number(target.companyId) !== input.companyId) fail(`${table}:${destinationId}: lineage de otra empresa`);
      validateStoredReference(lineage, target, table);
    }
    lineageByDestination[table].set(destinationId, lineage);
    lineageBySource[table].set(key, lineage);
    reserved[table].add(destinationId);
    reserved[table].add(sourceId);
  }

  function allocate(table: CorporateFodaTable): number {
    while (next[table] <= MAX_ID && reserved[table].has(next[table])) next[table]++;
    if (next[table] > MAX_ID) fail(`${table}: IDs INT agotados (máximo ${MAX_ID}); no se puede remapear con seguridad`);
    const allocated = next[table]++;
    reserved[table].add(allocated);
    return allocated;
  }

  function actualParent(parentId: unknown, label: string): AnnualRow {
    const parent = destination.companyFODAs.get(id(parentId, label));
    if (!parent) fail(`${label}: dependencia companyFODAs ausente en el destino`);
    assertScope(parent, input, label);
    return parent;
  }

  function validateActualSelection(row: AnnualRow): void {
    if (row.companyFODAId !== null && row.companyFODAId !== undefined) {
      actualParent(row.companyFODAId, `selección destino ${row.id}, padre`);
    }
  }

  function reuse(table: CorporateFodaTable, sourceId: number, original: AnnualRow): AnnualRow | undefined {
    const lineage = lineageBySource[table].get(sourceKey(input.sourceWorkspaceId, sourceId));
    if (!lineage) return undefined;
    const targetId = Number(lineage.entityId);
    const target = destination[table].get(targetId)!;
    assertScope(target, input, `${table}:${targetId}, entidad mapeada`);
    if (table === 'companyFODASelections') validateActualSelection(target);
    plan.maps[table].set(sourceId, targetId);
    plan.reused.push({
      table,
      sourceRow: structuredClone(original),
      destinationRow: structuredClone(target),
      reference: reference(input, table, sourceId, targetId),
      lineageRow: structuredClone(lineage),
    });
    return target;
  }

  function add(table: CorporateFodaTable, original: AnnualRow, transformed: AnnualRow): void {
    const sourceId = Number(original.id);
    const targetId = destination[table].has(sourceId) || lineageByDestination[table].has(sourceId)
      ? allocate(table) : sourceId;
    const target = { ...structuredClone(transformed), id: targetId };
    const ref = reference(input, table, sourceId, targetId);
    plan.maps[table].set(sourceId, targetId);
    destination[table].set(targetId, target);
    reserved[table].add(targetId);
    plan.additions.push({ table, sourceRow: structuredClone(original), destinationRow: target, reference: ref });
  }

  function processSourceRows(table: CorporateFodaTable): AnnualRow[] {
    return Array.from(source[table].values())
      .filter(row => Number(row.processId) === input.processId)
      .sort((a, b) => Number(a.id) - Number(b.id));
  }

  for (const original of processSourceRows('companyFODAs')) {
    assertScope(original, input, `companyFODAs origen ${original.id}`);
    if (!reuse('companyFODAs', Number(original.id), original)) add('companyFODAs', original, original);
  }

  function mappedParent(parentId: unknown, label: string): number {
    const sourceId = id(parentId, label);
    const sourceParent = source.companyFODAs.get(sourceId);
    if (sourceParent) assertScope(sourceParent, input, `${label}, padre origen`);
    let targetId = plan.maps.companyFODAs.get(sourceId);
    if (targetId === undefined) {
      // A parent absent from the current source is usable only if its exact
      // historical lineage still proves an actual same-company/process entity.
      const lineage = lineageBySource.companyFODAs.get(sourceKey(input.sourceWorkspaceId, sourceId));
      if (!lineage) fail(`${label}: padre origen ausente y sin procedencia exacta; no se asocia por ID/texto destino`);
      targetId = Number(lineage.entityId);
      const target = actualParent(targetId, label);
      plan.maps.companyFODAs.set(sourceId, targetId);
      plan.reused.push({
        table: 'companyFODAs',
        destinationRow: structuredClone(target),
        reference: reference(input, 'companyFODAs', sourceId, targetId),
        lineageRow: structuredClone(lineage),
      });
    }
    actualParent(targetId, label);
    return targetId;
  }

  for (const original of processSourceRows('companyFODASelections')) {
    assertScope(original, input, `companyFODASelections origen ${original.id}`);
    const transformed = structuredClone(original);
    if (original.companyFODAId !== null && original.companyFODAId !== undefined) {
      transformed.companyFODAId = mappedParent(original.companyFODAId, `selección origen ${original.id}, padre`);
    }
    if (!reuse('companyFODASelections', Number(original.id), original)) {
      add('companyFODASelections', original, transformed);
    }
  }
  return plan;
}
