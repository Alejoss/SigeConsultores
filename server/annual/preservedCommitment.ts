import { TRPCError } from '@trpc/server';
import type { AnnualWorkspaceRecord } from './store';

type Row = Record<string, any>;
type Scope = Pick<AnnualWorkspaceRecord, 'id' | 'companyId' | 'year'>;
export interface PreservedCommitmentInput {
  source: Scope;
  target: Scope;
  processId: number;
  current: Row;
  preserved: Row;
  lineage: Row | undefined;
  evidence: Row[];
  evidenceLineage: Row[];
  approvedEvidence: Row[];
  hash: (value: unknown) => string;
}
const identityFields = ['id', 'companyId', 'processId', 'sourceType', 'sourceId', 'sourceSubId', 'sourceWorkspaceId', 'kind'];
const fail = (message: string): never => { throw new TRPCError({ code: 'PRECONDITION_FAILED', message }); };
function exactOrigin(lineage: Row | undefined, table: string, id: number, source: Scope, target: Scope): boolean {
  return !!lineage && Number(lineage.workspaceId) === target.id && lineage.tableName === table
    && Number(lineage.entityId) === id && Number(lineage.sourceWorkspaceId) === source.id
    && Number(lineage.sourceYear) === source.year && lineage.sourceTableName === table
    && Number(lineage.sourceEntityId) === id && lineage.reason === 'new-year';
}
/** Called only for corporate bindings after the complete CURRENT source snapshot
 * has passed preparation/approval checks. New-year corporate rows were copied
 * verbatim: their two ORIGINAL hashes must still equal the occupied destination.
 * A subsequent approved source edit is not a destination collision. Never adopt
 * an unknown/native/edited destination row or evidence as a preserved copy. */
export function validatePreservedCommitment(input: PreservedCommitmentInput): void {
  const { source, target, processId, current, preserved, lineage, evidence, evidenceLineage, approvedEvidence, hash } = input;
  const id = Number(current.id);
  const originalHash = hash(preserved);
  const identity = (row: Row) => Object.fromEntries(identityFields.map(field => [field, row[field] ?? null]));
  if (source.companyId !== target.companyId || source.year >= target.year || source.id === target.id
    || Number(current.companyId) !== target.companyId || Number(current.processId) !== processId
    || !exactOrigin(lineage, 'linkedCommitments', id, source, target)
    || hash(identity(current)) !== hash(identity(preserved))
    || lineage!.sourceHash !== originalHash || lineage!.destinationHash !== originalHash) {
    fail(`Colisión de ID anual linkedCommitments:${id}; destino no coincide con copia preservada. No se sobrescribe información de ${target.year}.`);
  }
  const ids = new Set<number>();
  for (const item of evidence) {
    const evidenceId = Number(item.id);
    const origins = evidenceLineage.filter(row => Number(row.entityId) === evidenceId);
    const itemHash = hash(item);
    if (ids.has(evidenceId) || Number(item.linkedCommitmentId) !== id || Number(item.companyId) !== target.companyId
      || origins.length !== 1 || !exactOrigin(origins[0], 'linkedCommitmentEvidence', evidenceId, source, target)
      || origins[0].sourceHash !== itemHash || origins[0].destinationHash !== itemHash) {
      fail(`Evidencia destino del compromiso ${id} cambió o no tiene procedencia exacta; no se sobrescribe una ejecución nueva.`);
    }
    ids.add(evidenceId);
  }
  // A new approved source attachment has no destination lineage yet. An old
  // preserved attachment with retained lineage but no destination row is NOT new.
  // The inventory also includes orphan lineage absent from the current source.
  for (const origin of evidenceLineage) {
    if (!ids.has(Number(origin.entityId))) {
      fail(`Evidencia preservada destino del compromiso ${id} ausente; no se reconstruye ni sobrescribe información de ${target.year}.`);
    }
  }
}
