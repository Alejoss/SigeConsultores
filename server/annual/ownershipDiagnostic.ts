import { TRPCError } from '@trpc/server';
import type { PoolConnection } from 'mysql2/promise';
import { annualRows } from './store';
import type { AnnualWorkspaceRecord } from './store';
import { companyOwnershipPredicate } from './migration';
import { namespaceTable, quoteIdentifier } from './manifest';

export type AnnualOwnershipCandidate = {
  kind: 'characterization' | 'legacy-process';
  processId: number | null;
  processName: string | null;
  characterizationId: number | null;
  inSelectedCompany: boolean;
};
export type AnnualOwnershipConflict = {
  table: 'processParticipants' | 'processResources';
  recordId: number;
  referenceId: number | null;
  recordLabel: string | null;
  candidates: AnnualOwnershipCandidate[];
};
export const MAX_OWNERSHIP_CONFLICTS = 20;
const positive = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};
const label = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.slice(0, 255) : null;

/** Adds evidence, never a choice of owner. The unchanged migration guard remains
 * authoritative. Run only inside the existing authorized annual diagnostic lease
 * and transaction; no workspace registration, DDL, retention or business writes.
 * A row's label/reference is withheld while either interpretation is foreign.
 */
export async function inspectLegacyOwnershipConflicts(c: PoolConnection, source: AnnualWorkspaceRecord, focus?: Pick<AnnualOwnershipConflict, 'table' | 'recordId'>): Promise<{ conflicts: AnnualOwnershipConflict[]; truncated: boolean }> {
  if (!Number.isSafeInteger(source.companyId) || source.companyId <= 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Empresa inválida para diagnóstico de propiedad' });
  const physical = (table: string) => quoteIdentifier(source.storage === 'base' ? table : namespaceTable(source.id, table));
  const conflicts: AnnualOwnershipConflict[] = [];
  let truncated = false;
  for (const table of ['processParticipants', 'processResources'] as const) {
    const args: number[] = [];
    const own = (owner: string, field: string) => {
      args.push(source.companyId);
      return `CASE WHEN ${owner}.companyId=? THEN ${field} ELSE NULL END`;
    };
    const both = (field: string) => {
      args.push(source.companyId, source.companyId);
      return `CASE WHEN cp.companyId=? AND p.companyId=? THEN ${field} ELSE NULL END`;
    };
    // Labels are already limited by schema to 255 characters. Never return
    // objectives, responsibilities, payroll or a foreign process/company name.
    const fields = [
      'r.id recordId',
      `${both('r.processCharacterizationId')} referenceId`,
      `${both(table === 'processParticipants' ? 'r.position' : 'r.resourceName')} recordLabel`,
      'cp.companyId canonicalCompanyId', 'p.companyId legacyCompanyId',
      `${own('cp', 'c.id')} characterizationId`,
      `${own('cp', 'c.processId')} canonicalProcessId`,
      `${own('cp', 'cp.name')} canonicalProcessName`,
      `${own('p', 'p.id')} legacyProcessId`,
      `${own('p', 'p.name')} legacyProcessName`,
    ];
    // Keep the record from the authoritative blocker visible even when other
    // conflicts exceed the report cap; SQL remains bounded and tenant-scoped.
    let order = 'r.id';
    if (focus?.table === table && positive(focus.recordId)) { args.push(focus.recordId); order = '(r.id=?) DESC,r.id'; }
    const rows = await annualRows(c, `SELECT ${fields.join(',')} FROM ${physical(table)} r LEFT JOIN ${physical('processCharacterizations')} c ON c.id=r.processCharacterizationId LEFT JOIN ${physical('processes')} cp ON cp.id=c.processId LEFT JOIN ${physical('processes')} p ON p.id=r.processCharacterizationId WHERE ${companyOwnershipPredicate(source, table)} AND c.processId IS NOT NULL AND p.id IS NOT NULL AND c.processId<>p.id ORDER BY ${order} LIMIT ${MAX_OWNERSHIP_CONFLICTS + 1}`, args);
    if (rows.length > MAX_OWNERSHIP_CONFLICTS) truncated = true;
    for (const row of rows) {
      const canonicalOwn = positive(row.canonicalCompanyId) === source.companyId;
      const legacyOwn = positive(row.legacyCompanyId) === source.companyId;
      conflicts.push({
        table, recordId: Number(row.recordId),
        referenceId: canonicalOwn && legacyOwn ? positive(row.referenceId) : null,
        recordLabel: canonicalOwn && legacyOwn ? label(row.recordLabel) : null,
        candidates: [
          { kind: 'characterization', inSelectedCompany: canonicalOwn, processId: canonicalOwn ? positive(row.canonicalProcessId) : null, processName: canonicalOwn ? label(row.canonicalProcessName) : null, characterizationId: canonicalOwn ? positive(row.characterizationId) : null },
          { kind: 'legacy-process', inSelectedCompany: legacyOwn, processId: legacyOwn ? positive(row.legacyProcessId) : null, processName: legacyOwn ? label(row.legacyProcessName) : null, characterizationId: null },
        ],
      });
    }
  }
  const focused = (row: AnnualOwnershipConflict) => row.table === focus?.table && row.recordId === focus.recordId;
  conflicts.sort((a, b) => Number(focused(b)) - Number(focused(a)) || a.table.localeCompare(b.table) || a.recordId - b.recordId);
  return { conflicts: conflicts.slice(0, MAX_OWNERSHIP_CONFLICTS), truncated: truncated || conflicts.length > MAX_OWNERSHIP_CONFLICTS };
}
