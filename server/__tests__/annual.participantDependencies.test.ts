import { describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import type { AnnualDataset, AnnualRow } from '../annual/migration';
import { collectAnnualParticipantDependencies } from '../annual/participantDependencies';

const dataset = (rows: Record<string, AnnualRow[]> = {}): AnnualDataset => new Map(Object.entries(rows));
const organization = (): AnnualDataset => dataset({
  processes: [{ id: 10, companyId: 9001 }, { id: 20, companyId: 9001 }],
  processCharacterizations: [
    { id: 110, processId: 10, objective: '', scope: '' },
    { id: 120, processId: 20, objective: '', scope: '' },
  ],
});
const participant = (id = 41, processCharacterizationId = 120): AnnualRow => ({
  id, processCharacterizationId, name: 'Definición exacta', metadata: { nested: ['preserve'] },
});
const apply = (data: AnnualDataset, additions: AnnualDataset): AnnualDataset => {
  const result = structuredClone(data);
  for (const [table, rows] of additions) result.set(table, [...(result.get(table) || []), ...structuredClone(rows)]);
  return result;
};
const errorOf = (operation: () => unknown): TRPCError => {
  try { operation(); } catch (error) {
    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe('PRECONDITION_FAILED');
    return error as TRPCError;
  }
  throw new Error('Expected PRECONDITION_FAILED');
};

describe('annual exact participant dependencies (pure, no DB)', () => {
  it('adds only the exact late cross-process participant referenced by an approved resource', () => {
    const late = participant();
    const source = dataset({
      processParticipants: [late, participant(42)],
      processParticipantCompetencies: [{ id: 51, processParticipantId: 41 }],
      participantWorkerAssignments: [{ id: 61, processParticipantId: 41, payrollEmployeeId: 71 }],
      participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61, year: 2026 }],
      participantWorkerKpiValues: [{ id: 91, participantWorkerKpiId: 81, actualValue: 100 }],
      processCharacterizations: [{ id: 120, processId: 20, objective: 'Editable de otra área' }],
      processFODA: [{ id: 101, processId: 20, matrixData: '[{"acciones":[{"id":"other-task"}]}]' }],
    });
    const destination = organization();
    const selected = dataset({ processResources: [{ id: 31, processCharacterizationId: 110, participantId: '41' }] });
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect(plan.additions.get('processParticipants')).toEqual([late]);
    expect(plan.additions.get('participantWorkerAssignments')).toEqual([]);
    expect([...plan.additions.keys()]).toEqual(['processParticipants', 'participantWorkerAssignments']);
    expect(plan.existingReferences).toEqual([]);
    expect(destination.get('processCharacterizations')?.[1].objective).toBe('');
    expect(selected.get('participantWorkerKpis')).toBeUndefined();
  });

  it.each([
    ['processResources', 'participantId'],
    ['payrollEmployees', 'currentProcessParticipantId'],
    ['processParticipantCompetencies', 'processParticipantId'],
    ['participantWorkerAssignments', 'processParticipantId'],
  ])('repairs an existing %s reference without requiring that its area is selected', (table, column) => {
    const source = dataset({ processParticipants: [participant()] });
    const destination = organization();
    const child = { id: 31, [column]: 41 };
    destination.set(table, [child]);
    const plan = collectAnnualParticipantDependencies(source, destination, dataset());
    expect(plan.additions.get('processParticipants')).toEqual([participant()]);
    expect(destination.get(table)).toEqual([child]);
  });

  it('closes selected KPI -> assignment -> participant without copying other KPIs, values or assignments', () => {
    const assignment = { id: 61, processParticipantId: 41, payrollEmployeeId: 71, workerName: 'Exacto' };
    const source = dataset({
      processParticipants: [participant(), participant(42)],
      participantWorkerAssignments: [assignment, { id: 62, processParticipantId: 42, payrollEmployeeId: 72 }],
      participantWorkerKpis: [
        { id: 81, participantWorkerAssignmentId: 61, year: 2026 },
        { id: 82, participantWorkerAssignmentId: 61, year: 2026 },
        { id: 83, participantWorkerAssignmentId: 62, year: 2026 },
      ],
      participantWorkerKpiValues: [{ id: 91, participantWorkerKpiId: 81, actualValue: 100 }],
    });
    const destination = organization();
    destination.set('payrollEmployees', [{ id: 71, companyId: 9001, currentProcessParticipantId: null }]);
    source.set('payrollEmployees', [{ id: 71, companyId: 9001, workerName: 'Nombre anterior' }]);
    const selected = dataset({ participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61, year: 2027 }] });
    const before = structuredClone(selected);
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect(plan.additions.get('participantWorkerAssignments')).toEqual([assignment]);
    expect(plan.additions.get('processParticipants')).toEqual([participant()]);
    expect(plan.additions.has('participantWorkerKpis')).toBe(false);
    expect(plan.additions.has('participantWorkerKpiValues')).toBe(false);
    expect(plan.additions.has('payrollEmployees')).toBe(false);
    expect(plan.existingReferences).toEqual([{
      table: 'payrollEmployees', id: 71, sourcePresent: true,
      references: [{ table: 'participantWorkerAssignments', childId: 61, column: 'payrollEmployeeId', parentTable: 'payrollEmployees', parentId: 71, origin: 'dependency' }],
    }]);
    expect(selected).toEqual(before);
  });

  it('uses an occupied destination assignment, not a changed source assignment, and requests lineage checks', () => {
    const destination = organization();
    destination.set('processParticipants', [participant()]);
    destination.set('participantWorkerAssignments', [{ id: 61, processParticipantId: 41, payrollEmployeeId: 71, workerName: 'Preservado' }]);
    destination.set('payrollEmployees', [{ id: 71, companyId: 9001 }]);
    const source = dataset({
      processParticipants: [participant()],
      participantWorkerAssignments: [{ id: 61, processParticipantId: 42, payrollEmployeeId: 72, workerName: 'Cambió' }],
      payrollEmployees: [{ id: 71, companyId: 9001 }],
    });
    const selected = dataset({ participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61 }] });
    const before = structuredClone(destination);
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect([...plan.additions.values()].flat()).toEqual([]);
    expect(plan.existingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'participantWorkerAssignments', id: 61, sourcePresent: true }),
      expect.objectContaining({ table: 'processParticipants', id: 41, sourcePresent: true }),
      expect.objectContaining({ table: 'payrollEmployees', id: 71, sourcePresent: true }),
    ]));
    expect(destination).toEqual(before);
  });

  it('keeps native destination parents of an edited preserved assignment while requiring the assignment source identity', () => {
    const source = dataset({
      processParticipants: [participant(41)],
      participantWorkerAssignments: [{ id: 61, processParticipantId: 41, payrollEmployeeId: 71 }],
      payrollEmployees: [{ id: 71, companyId: 9001 }],
    });
    const destination = organization();
    destination.set('processParticipants', [participant(42)]);
    destination.set('participantWorkerAssignments', [{ id: 61, processParticipantId: 42, payrollEmployeeId: 72 }]);
    destination.set('payrollEmployees', [{ id: 72, companyId: 9001 }]);
    const selected = dataset({ participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61 }] });
    const before = structuredClone(destination);
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect([...plan.additions.values()].flat()).toEqual([]);
    const assignment = plan.existingReferences.find(ref => ref.table === 'participantWorkerAssignments');
    expect(assignment).toMatchObject({ id: 61, sourcePresent: true });
    expect(assignment?.references.some(ref => ref.origin === 'selected')).toBe(true);
    for (const parent of plan.existingReferences.filter(ref => ref.table !== 'participantWorkerAssignments')) {
      expect(parent.sourcePresent).toBe(false);
      expect(parent.references.every(ref => ref.origin === 'destination')).toBe(true);
    }
    expect(destination).toEqual(before);
  });

  it('does not overwrite an edited preserved participant or select it for reinsertion', () => {
    const source = dataset({ processParticipants: [participant()] });
    const destination = organization();
    const preserved = { ...participant(), name: 'Edición válida en destino' };
    destination.set('processParticipants', [preserved]);
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect(plan.additions.get('processParticipants')).toEqual([]);
    expect(destination.get('processParticipants')).toEqual([preserved]);
    expect(plan.existingReferences).toEqual([{
      table: 'processParticipants', id: 41, sourcePresent: true,
      references: [{ table: 'processResources', childId: 31, column: 'participantId', parentTable: 'processParticipants', parentId: 41, origin: 'selected' }],
    }]);
  });

  it('returns occupied source-absent identities for SQL/lineage verification, never assumes a collision is safe', () => {
    const destination = organization();
    destination.set('processParticipants', [participant()]);
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    const plan = collectAnnualParticipantDependencies(dataset(), destination, selected);
    expect(plan.additions.get('processParticipants')).toEqual([]);
    expect(plan.existingReferences[0]).toMatchObject({ table: 'processParticipants', id: 41, sourcePresent: false });
  });

  it('does not add the same staged dependency twice when destination already includes selected', () => {
    const source = dataset({ processParticipants: [participant()] });
    const destination = organization();
    const selected = dataset({
      processParticipants: [participant()],
      processResources: [{ id: 31, participantId: 41 }],
    });
    destination.set('processParticipants', structuredClone(selected.get('processParticipants')!));
    destination.set('processResources', structuredClone(selected.get('processResources')!));
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect(plan.additions.get('processParticipants')).toEqual([]);
    expect(plan.existingReferences).toHaveLength(1);
    expect(plan.existingReferences[0].references).toHaveLength(2);
  });

  it('reports the exact missing participant and child reference without fabricating or nulling it', () => {
    const source = dataset();
    const destination = organization();
    const selected = dataset({ processResources: [{ id: 31, participantId: 999 }] });
    const before = structuredClone(selected);
    const error = errorOf(() => collectAnnualParticipantDependencies(source, destination, selected));
    expect(error.message).toContain('processResources:31');
    expect(error.message).toContain('campo participantId');
    expect(error.message).toContain('processParticipants:999');
    expect(error.message).toContain('Revisa');
    expect(error.message).toContain('se conservan los datos de ambos años');
    expect(selected).toEqual(before);
  });

  it('makes clear an unselected global destination orphan can block every area', () => {
    const destination = organization();
    destination.set('payrollEmployees', [{ id: 71, companyId: 9001, currentProcessParticipantId: 999 }]);
    const error = errorOf(() => collectAnnualParticipantDependencies(dataset(), destination, dataset()));
    expect(error.message).toContain('payrollEmployees:71');
    expect(error.message).toContain('currentProcessParticipantId');
    expect(error.message).toContain('processParticipants:999');
    expect(error.message).toContain('validación global puede bloquear la incorporación de cualquier área');
  });

  it('does not silently copy an assignment for a global destination KPI that was not selected', () => {
    const source = dataset({
      participantWorkerAssignments: [{ id: 61, processParticipantId: 41, payrollEmployeeId: null }],
      processParticipants: [participant()],
    });
    const destination = organization();
    destination.set('participantWorkerKpis', [{ id: 81, participantWorkerAssignmentId: 61 }]);
    const error = errorOf(() => collectAnnualParticipantDependencies(source, destination, dataset()));
    expect(error.message).toContain('participantWorkerKpis:81');
    expect(error.message).toContain('participantWorkerAssignments:61');
    expect(error.message).toContain('no se incorpora ejecución no aprobada');
  });

  it('fails with the exact KPI/assignment reference when its selected parent is absent from source', () => {
    const selected = dataset({ participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61 }] });
    const error = errorOf(() => collectAnnualParticipantDependencies(dataset(), organization(), selected));
    expect(error.message).toContain('participantWorkerKpis:81');
    expect(error.message).toContain('campo participantWorkerAssignmentId');
    expect(error.message).toContain('participantWorkerAssignments:61');
  });

  it('refuses to extend payroll even if the exact employee is available in source', () => {
    const source = dataset({
      processParticipants: [participant()],
      participantWorkerAssignments: [{ id: 61, processParticipantId: 41, payrollEmployeeId: 71 }],
      payrollEmployees: [{ id: 71, companyId: 9001 }],
    });
    const selected = dataset({ participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61 }] });
    const error = errorOf(() => collectAnnualParticipantDependencies(source, organization(), selected));
    expect(error.message).toContain('participantWorkerAssignments:61');
    expect(error.message).toContain('campo payrollEmployeeId');
    expect(error.message).toContain('payrollEmployees:71');
    expect(error.message).toContain('no se amplía la nómina automáticamente');
  });

  it('refuses to copy a cross-area editable characterization when its preserved parent is missing', () => {
    const source = dataset({
      processParticipants: [participant(41, 777)],
      processCharacterizations: [{ id: 777, processId: 20, objective: 'Editable' }],
    });
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    const error = errorOf(() => collectAnnualParticipantDependencies(source, organization(), selected));
    expect(error.message).toContain('processParticipants:41');
    expect(error.message).toContain('processCharacterizationId:777');
    expect(error.message).toContain('no se copia su contenido editable');
  });

  it('accepts an unambiguous legacy participant owner by logical process ID', () => {
    const source = dataset({ processParticipants: [participant(41, 20)] });
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    expect(collectAnnualParticipantDependencies(source, organization(), selected).additions.get('processParticipants')).toEqual([participant(41, 20)]);
  });

  it('rejects ambiguous legacy characterization/process ownership rather than choosing a parent', () => {
    const destination = organization();
    destination.set('processCharacterizations', [{ id: 20, processId: 10 }]);
    const source = dataset({ processParticipants: [participant(41, 20)] });
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    expect(errorOf(() => collectAnnualParticipantDependencies(source, destination, selected)).message).toContain('sin padre destino inequívoco');
  });

  it.each(['source', 'destination', 'selected'] as const)('rejects duplicate participant IDs in %s, never first/latest', (where) => {
    const source = dataset({ processParticipants: [participant()] });
    const destination = organization();
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    ({ source, destination, selected })[where].set('processParticipants', [participant(), participant()]);
    const error = errorOf(() => collectAnnualParticipantDependencies(source, destination, selected));
    expect(error.message).toContain('processParticipants:41');
    expect(error.message).toContain('duplicada o ambigua');
  });

  it('rejects duplicate exact assignment IDs required by a selected KPI', () => {
    const assignment = { id: 61, processParticipantId: 41 };
    const source = dataset({ participantWorkerAssignments: [assignment, { ...assignment }] });
    const selected = dataset({ participantWorkerKpis: [{ id: 81, participantWorkerAssignmentId: 61 }] });
    const error = errorOf(() => collectAnnualParticipantDependencies(source, organization(), selected));
    expect(error.message).toContain('participantWorkerAssignments:61');
    expect(error.message).toContain('duplicada o ambigua');
  });

  it('ignores only optional null/undefined/numeric-zero references without changing their values', () => {
    const destination = organization();
    const selected = dataset({
      processResources: [{ id: 31, participantId: null }, { id: 32 }, { id: 33, participantId: 0 }],
      payrollEmployees: [{ id: 71, currentProcessParticipantId: null }, { id: 72, currentProcessParticipantId: 0 }],
    });
    const before = structuredClone(selected);
    const plan = collectAnnualParticipantDependencies(dataset(), destination, selected);
    expect([...plan.additions.values()].flat()).toEqual([]);
    expect(plan.existingReferences).toEqual([]);
    expect(selected).toEqual(before);
  });

  it.each(['0', '', -1, 1.5, Number.NaN, true])('rejects a non-positive or malformed participant identity %s', (participantId) => {
    const selected = dataset({ processResources: [{ id: 31, participantId }] });
    const error = errorOf(() => collectAnnualParticipantDependencies(dataset(), organization(), selected));
    expect(error.message).toContain('processResources:31');
    expect(error.message).toContain('campo participantId');
    expect(error.message).toContain('identidad positiva exacta');
  });

  it.each(['processParticipantCompetencies', 'participantWorkerAssignments'])('does not mistake a required %s parent for an optional reference', (table) => {
    const selected = dataset({ [table]: [{ id: 51, processParticipantId: null }] });
    const error = errorOf(() => collectAnnualParticipantDependencies(dataset(), organization(), selected));
    expect(error.message).toContain(`${table}:51`);
    expect(error.message).toContain('campo processParticipantId');
    expect(error.message).toContain('padre obligatorio exacto');
  });

  it('is deterministic, deduplicates additions, and reaches an idempotent fixed point after append', () => {
    const source = dataset({ processParticipants: [participant(43), participant(41), participant(42)] });
    const destination = organization();
    const selected = dataset({
      processResources: [{ id: 33, participantId: 43 }, { id: 31, participantId: 41 }, { id: 32, participantId: 41 }],
      processParticipantCompetencies: [{ id: 51, processParticipantId: 42 }],
    });
    const first = collectAnnualParticipantDependencies(source, destination, selected);
    expect(first.additions.get('processParticipants')?.map(row => row.id)).toEqual([41, 42, 43]);
    expect(collectAnnualParticipantDependencies(source, destination, selected)).toEqual(first);
    const reordered = dataset(Object.fromEntries([...selected].reverse().map(([table, rows]) => [table, [...rows].reverse()])));
    expect(collectAnnualParticipantDependencies(source, destination, reordered)).toEqual(first);
    const again = collectAnnualParticipantDependencies(source, apply(destination, first.additions), apply(selected, first.additions));
    expect([...again.additions.values()].flat()).toEqual([]);
    expect(again.existingReferences.filter(row => row.table === 'processParticipants')).toHaveLength(3);
  });

  it('leaves source, destination and selected byte-for-byte unchanged and deep-clones additions', () => {
    const late = { ...participant(), createdAt: new Date('2026-12-29T12:00:00Z') };
    const source = dataset({ processParticipants: [late] });
    const destination = organization();
    const selected = dataset({ processResources: [{ id: 31, participantId: 41 }] });
    const before = structuredClone({ source, destination, selected });
    const serialized = JSON.stringify([...source]);
    const plan = collectAnnualParticipantDependencies(source, destination, selected);
    expect({ source, destination, selected }).toEqual(before);
    expect(JSON.stringify([...source])).toBe(serialized);
    plan.additions.get('processParticipants')![0].metadata.nested.push('consumer edit');
    plan.additions.get('processParticipants')![0].createdAt.setUTCFullYear(2027);
    expect(source.get('processParticipants')![0].metadata.nested).toEqual(['preserve']);
    expect(source.get('processParticipants')![0].createdAt.getUTCFullYear()).toBe(2026);
    expect(JSON.stringify([...source])).toBe(serialized);
  });
});
