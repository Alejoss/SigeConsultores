import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validatePreservedCommitment } from './preservedCommitment';
import type { PreservedCommitmentInput } from './preservedCommitment';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fixture(): PreservedCommitmentInput {
  const source = { id: 11, companyId: 44, year: 2026 }, target = { id: 12, companyId: 44, year: 2027 };
  const preserved = { id: 90, companyId: 44, processId: 22, sourceType: 'audit_finding', sourceId: 33, sourceSubId: -33, sourceWorkspaceId: null, kind: 'action', title: 'Exact original description', status: 'pending', completedAt: null, notes: 'Original notes', dueDate: '2026-11-27' };
  const evidence = [{ id: 100, linkedCommitmentId: 90, companyId: 44, fileKey: 'old.pdf', fileName: 'Old attachment' }];
  const origin = (table: string, row: Record<string, any>) => ({ workspaceId: 12, tableName: table, entityId: row.id, sourceWorkspaceId: 11, sourceYear: 2026, sourceTableName: table, sourceEntityId: row.id, sourceHash: hash(row), destinationHash: hash(row), reason: 'new-year' });
  return { source, target, processId: 22, current: { ...preserved, status: 'completed', completedAt: '2026-12-30', notes: 'Approved newer source notes' }, preserved, lineage: origin('linkedCommitments', preserved), evidence, evidenceLineage: evidence.map(row => origin('linkedCommitmentEvidence', row)), approvedEvidence: [...evidence, { id: 101, linkedCommitmentId: 90, companyId: 44, fileKey: 'new.pdf', fileName: 'Approved newer source attachment' }], hash };
}
describe('preserved corporate commitment reconciliation', () => {
  it('accepts a newer approved source while the original destination copy is intact', () => {
    const input = fixture(), before = structuredClone({ ...input, hash: undefined });
    expect(input.lineage!.sourceHash).not.toBe(hash(input.current)); // Old guard rejected this approved source update.
    expect(() => validatePreservedCommitment(input)).not.toThrow();
    expect(input.current).toEqual(before.current);
    expect(input.preserved).toEqual(before.preserved);
    expect(input.evidence).toEqual(before.evidence);
    expect(input.lineage).toEqual(before.lineage);
  });
  it('accepts an unchanged source and its preserved original evidence', () => {
    const input = fixture(); input.current = { ...input.preserved }; input.approvedEvidence = structuredClone(input.evidence);
    expect(() => validatePreservedCommitment(input)).not.toThrow();
  });
  it('accepts the first approved source attachment when no old destination attachment existed', () => {
    const input = fixture(); input.evidence = []; input.evidenceLineage = [];
    expect(() => validatePreservedCommitment(input)).not.toThrow();
  });
  for (const field of ['notes', 'status', 'title', 'dueDate', 'completedAt']) it(`rejects an edited destination ${field}`, () => {
    const input = fixture(); input.preserved[field] = 'Native destination edit';
    expect(() => validatePreservedCommitment(input)).toThrow(/Colisión/);
  });
  for (const field of ['id', 'companyId', 'processId', 'sourceType', 'sourceId', 'sourceSubId', 'sourceWorkspaceId', 'kind']) it(`rejects a changed stable source identity ${field}`, () => {
    const input = fixture(); input.current[field] = typeof input.current[field] === 'number' ? 777 : 'different';
    expect(() => validatePreservedCommitment(input)).toThrow(/Colisión/);
  });
  for (const field of ['workspaceId', 'tableName', 'entityId', 'sourceWorkspaceId', 'sourceYear', 'sourceTableName', 'sourceEntityId', 'reason', 'sourceHash', 'destinationHash']) it(`rejects wrong commitment lineage ${field}`, () => {
    const input = fixture(); input.lineage![field] = typeof input.lineage![field] === 'number' ? 777 : 'invalid';
    expect(() => validatePreservedCommitment(input)).toThrow(/Colisión/);
  });
  it('rejects an occupied destination with no provenance', () => {
    const input = fixture(); input.lineage = undefined;
    expect(() => validatePreservedCommitment(input)).toThrow(/Colisión/);
  });
  it('rejects substituting the NEW source hash for the original preserved hash', () => {
    const input = fixture(); input.lineage!.sourceHash = hash(input.current);
    expect(() => validatePreservedCommitment(input)).toThrow(/Colisión/);
  });
  it('rejects another tenant/year/process even if all stored hashes are present', () => {
    for (const change of [ { target: { id: 12, companyId: 99, year: 2027 } }, { target: { id: 12, companyId: 44, year: 2026 } }, { processId: 777 } ]) {
      expect(() => validatePreservedCommitment({ ...fixture(), ...change })).toThrow(/Colisión/);
    }
  });
  it('rejects a changed destination evidence row', () => {
    const input = fixture(); input.evidence[0].fileKey = 'native-2027.pdf';
    expect(() => validatePreservedCommitment(input)).toThrow(/Evidencia destino/);
  });
  it('rejects a new destination evidence row with no provenance', () => {
    const input = fixture(); input.evidence.push({ id: 999, linkedCommitmentId: 90, companyId: 44, fileKey: 'native-2027.pdf' });
    expect(() => validatePreservedCommitment(input)).toThrow(/Evidencia destino/);
  });
  it('rejects a missing preserved destination attachment rather than restoring a deleted row', () => {
    const input = fixture(); input.evidence = [];
    expect(() => validatePreservedCommitment(input)).toThrow(/Evidencia preservada destino/);
  });
  it('rejects retained orphan lineage even when the evidence was deleted in both years', () => {
    const input = fixture(); input.evidence = []; input.approvedEvidence = [];
    expect(() => validatePreservedCommitment(input)).toThrow(/Evidencia preservada destino/);
  });
  it('rejects duplicate evidence identities', () => {
    const input = fixture(); input.evidence.push({ ...input.evidence[0] });
    expect(() => validatePreservedCommitment(input)).toThrow(/Evidencia destino/);
  });
  for (const field of ['workspaceId', 'tableName', 'entityId', 'sourceWorkspaceId', 'sourceYear', 'sourceTableName', 'sourceEntityId', 'reason', 'sourceHash', 'destinationHash']) it(`rejects wrong evidence lineage ${field}`, () => {
    const input = fixture(); input.evidenceLineage[0][field] = typeof input.evidenceLineage[0][field] === 'number' ? 777 : 'invalid';
    expect(() => validatePreservedCommitment(input)).toThrow(/Evidencia destino/);
  });
});
