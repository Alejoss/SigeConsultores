import { describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import {
  planCorporateFodaIdentity,
  type CorporateFodaIdentityInput,
  type CorporateFodaIdentityReference,
} from '../annual/corporateFodaIdentity';
import type { AnnualDataset, AnnualRow } from '../annual/migration';

const sourceWorkspaceId = 41;
const targetWorkspaceId = 42;
const companyId = 9;
const processId = 7;
const maxId = 2147483647;
const foda = (id: number, overrides: AnnualRow = {}): AnnualRow => ({
  id, companyId, processId, type: 'Fortaleza', description: 'Texto exacto',
  justification: 'Contexto origen', isCustom: false, editedAt: null,
  createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-11-01T00:00:00Z'),
  ...overrides,
});
const selection = (id: number, companyFODAId: number | null, overrides: AnnualRow = {}): AnnualRow => ({
  id, companyId, processId, companyFODAId, type: 'Fortaleza', originalText: 'Texto exacto',
  isSelected: companyFODAId !== null, ...overrides,
});
const data = (fodas: AnnualRow[] = [], selections: AnnualRow[] = []): AnnualDataset => new Map([
  ['companyFODAs', fodas], ['companyFODASelections', selections],
]);
const input = (overrides: Partial<CorporateFodaIdentityInput> = {}): CorporateFodaIdentityInput => ({
  source: data([foda(1)], [selection(2, 1)]), destination: data(),
  sourceWorkspaceId, targetWorkspaceId, companyId, processId, lineageRows: [],
  minimumNewId: { companyFODAs: 100, companyFODASelections: 100 }, ...overrides,
});
const lineage = (tableName: 'companyFODAs' | 'companyFODASelections', sourceEntityId: number,
  entityId: number, overrides: AnnualRow = {}): AnnualRow => ({
  id: entityId, workspaceId: targetWorkspaceId, tableName, entityId, sourceWorkspaceId,
  sourceYear: 2026, sourceTableName: tableName, sourceEntityId,
  sourceHash: 'historical-source-hash', destinationHash: 'historical-destination-hash',
  reason: 'approved-process', referenceJson: null, ...overrides,
});
function precondition(run: () => unknown, message: RegExp): void {
  try { run(); }
  catch (error) {
    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe('PRECONDITION_FAILED');
    expect((error as Error).message).toMatch(message);
    return;
  }
  throw new Error('Expected PRECONDITION_FAILED');
}

describe('annual corporate FODA exact identity planner', () => {
  it('keeps free source IDs, full rows and explicit provenance on a fresh destination', () => {
    const options = input();
    const result = planCorporateFodaIdentity(options);
    expect(result.additions).toHaveLength(2);
    expect(result.maps.companyFODAs).toEqual(new Map([[1, 1]]));
    expect(result.maps.companyFODASelections).toEqual(new Map([[2, 2]]));
    expect(result.reused).toEqual([]);
    expect(result.additions[0]).toEqual({
      table: 'companyFODAs', sourceRow: options.source.get('companyFODAs')![0],
      destinationRow: options.source.get('companyFODAs')![0],
      reference: {
        kind: 'annual-corporate-foda-identity', sourceWorkspaceId, targetWorkspaceId,
        sourceTableName: 'companyFODAs', destinationTableName: 'companyFODAs',
        sourceEntityId: 1, destinationEntityId: 1, companyId, processId,
      },
    });
    expect(result.additions[1].destinationRow.companyFODAId).toBe(1);
  });

  it('reuses same-ID rows only with exact scalar lineage and preserves destination edits', () => {
    const edited = foda(1, { description: 'Edición 2027', justification: 'No refrescar', isCustom: true });
    const editedSelection = selection(2, 1, { originalText: 'Selección editada', isSelected: false });
    const options = input({
      destination: data([edited], [editedSelection]),
      lineageRows: [lineage('companyFODAs', 1, 1), lineage('companyFODASelections', 2, 2)],
    });
    const result = planCorporateFodaIdentity(options);
    expect(result.additions).toEqual([]);
    expect(result.reused.map(row => row.destinationRow)).toEqual([edited, editedSelection]);
    expect(result.maps.companyFODAs.get(1)).toBe(1);
    expect(result.maps.companyFODASelections.get(2)).toBe(2);
    expect(options.destination.get('companyFODAs')).toEqual([edited]);
  });

  it.each([
    ['custom corporate row', { processId: null, isCustom: true }],
    ['native row in this process', { isCustom: true }],
    ['another process', { processId: 8, isCustom: false }],
  ])('remaps a collision with a %s instead of merging by matching text', (_label, overrides) => {
    const occupied = foda(30077, overrides);
    const options = input({ source: data([foda(30077)], [selection(11, 30077)]),
      destination: data([occupied]), minimumNewId: { companyFODAs: 40000, companyFODASelections: 100 } });
    const result = planCorporateFodaIdentity(options);
    expect(result.maps.companyFODAs.get(30077)).toBe(40000);
    expect(result.additions[0].sourceRow.id).toBe(30077);
    expect(result.additions[0].destinationRow.id).toBe(40000);
    expect(result.additions[0].reference).toMatchObject({ sourceEntityId: 30077, destinationEntityId: 40000 });
    expect(result.additions[1].destinationRow.companyFODAId).toBe(40000);
    expect(options.destination.get('companyFODAs')).toEqual([occupied]);
  });

  it('preserves a free source ID 30077 without reducing it to a local counter', () => {
    const result = planCorporateFodaIdentity(input({
      source: data([foda(30077)], [selection(31000, 30077)]),
      minimumNewId: { companyFODAs: 40000, companyFODASelections: 40000 },
    }));
    expect(result.maps.companyFODAs.get(30077)).toBe(30077);
    expect(result.maps.companyFODASelections.get(31000)).toBe(31000);
  });

  it('remaps selection IDs independently and rewrites only their scalar parent ID', () => {
    const occupied = foda(30077, { processId: null, isCustom: true });
    const nativeSelection = selection(55, null, { processId: 8 });
    const original = selection(55, 30077, { metadata: { id: 30077 }, originalText: '{"id":30077}' });
    const result = planCorporateFodaIdentity(input({
      source: data([foda(30077)], [original]), destination: data([occupied], [nativeSelection]),
      minimumNewId: { companyFODAs: 40000, companyFODASelections: 50000 },
    }));
    expect(result.maps.companyFODAs.get(30077)).toBe(40000);
    expect(result.maps.companyFODASelections.get(55)).toBe(50000);
    expect(result.additions[1]).toMatchObject({ table: 'companyFODASelections',
      sourceRow: original, destinationRow: { id: 50000, companyFODAId: 40000,
        metadata: { id: 30077 }, originalText: '{"id":30077}' },
      reference: { sourceEntityId: 55, destinationEntityId: 50000 } });
  });

  it('does not claim an occupied ID whose valid lineage belongs to a different source workspace', () => {
    const options = input({ destination: data([foda(1)]),
      lineageRows: [lineage('companyFODAs', 1, 1, { sourceWorkspaceId: 40 })] });
    const result = planCorporateFodaIdentity(options);
    expect(result.maps.companyFODAs.get(1)).toBe(100);
    expect(result.additions[1].destinationRow.companyFODAId).toBe(100);
    expect(result.reused).toEqual([]);
  });

  it('allocates above the minimum while excluding all source, destination and lineage IDs in each table', () => {
    const options = input({
      source: data([foda(1), foda(100), foda(101)], [selection(2, 1)]),
      destination: data([foda(1, { isCustom: true }), foda(102, { processId: 8 }), foda(200, { processId: 8 })]),
      lineageRows: [lineage('companyFODAs', 103, 200, { sourceWorkspaceId: 40 })],
    });
    const result = planCorporateFodaIdentity(options);
    expect(result.maps.companyFODAs).toEqual(new Map([[1, 104], [100, 100], [101, 101]]));
    expect(result.additions[3].destinationRow.companyFODAId).toBe(104);
  });

  it('is idempotent after remapped rows receive real lineage, even if their destination is edited', () => {
    const options = input({ destination: data([foda(1, { isCustom: true })], [selection(2, null)]) });
    const first = planCorporateFodaIdentity(options);
    const copiedFoda = { ...first.additions[0].destinationRow, description: 'Nueva edición', editedAt: new Date() };
    const copiedSelection = { ...first.additions[1].destinationRow, originalText: 'Selección destino editada' };
    const next = input({
      destination: data([options.destination.get('companyFODAs')![0], copiedFoda],
        [options.destination.get('companyFODASelections')![0], copiedSelection]),
      lineageRows: first.additions.map(addition => lineage(addition.table, Number(addition.sourceRow.id),
        Number(addition.destinationRow.id), { referenceJson: JSON.stringify(addition.reference) })),
    });
    const repeated = planCorporateFodaIdentity(next);
    expect(repeated.additions).toEqual([]);
    expect(repeated.maps).toEqual(first.maps);
    expect(repeated.reused.map(item => item.destinationRow)).toEqual([copiedFoda, copiedSelection]);
  });

  it('allows a reused selection to retain a valid edited parent instead of overwriting it', () => {
    const editedSelection = selection(200, 300, { originalText: 'Elegida nativamente en 2027' });
    const result = planCorporateFodaIdentity(input({
      destination: data([foda(100), foda(300, { isCustom: true })], [editedSelection]),
      lineageRows: [lineage('companyFODAs', 1, 100), lineage('companyFODASelections', 2, 200)],
    }));
    expect(result.additions).toEqual([]);
    expect(result.reused[1].destinationRow).toEqual(editedSelection);
    expect(result.maps.companyFODAs.get(1)).toBe(100);
  });

  it('resolves an absent current source parent only through prior exact lineage to a real scoped target', () => {
    const result = planCorporateFodaIdentity(input({
      source: data([], [selection(2, 1)]), destination: data([foda(100, { description: 'Histórico editado' })]),
      lineageRows: [lineage('companyFODAs', 1, 100)],
    }));
    expect(result.maps.companyFODAs.get(1)).toBe(100);
    expect(result.additions).toHaveLength(1);
    expect(result.additions[0].destinationRow.companyFODAId).toBe(100);
    expect(result.reused).toHaveLength(1);
    expect(result.reused[0]).toMatchObject({
      table: 'companyFODAs', destinationRow: { id: 100, description: 'Histórico editado' },
      reference: { sourceEntityId: 1, destinationEntityId: 100 },
      lineageRow: { sourceEntityId: 1, entityId: 100 },
    });
    expect(result.reused[0]).not.toHaveProperty('sourceRow');
  });

  it('does not resurrect or require an unrelated deleted FODA and reserves its historical ID', () => {
    const options = input({
      source: data([foda(1), foda(3, { processId: 8 })], [selection(2, 1), selection(4, 3, { processId: 8 })]),
      destination: data([foda(1, { processId: null, isCustom: true })], [selection(4, null, { processId: 8 })]),
      lineageRows: [lineage('companyFODAs', 3, 100), lineage('companyFODASelections', 4, 4)],
    });
    const before = structuredClone(options);
    const result = planCorporateFodaIdentity(options);
    expect(result.maps.companyFODAs).toEqual(new Map([[1, 101]]));
    expect(result.additions.map(row => row.sourceRow.id)).toEqual([1, 2]);
    expect(result.reused).toEqual([]);
    expect(options).toEqual(before);
  });

  it.each([
    ['duplicate source tuple', [lineage('companyFODAs', 1, 100), lineage('companyFODAs', 1, 101)]],
    ['duplicate destination', [lineage('companyFODAs', 1, 100), lineage('companyFODAs', 2, 100)]],
    ['foreign table', [lineage('companyFODAs', 1, 100, { sourceTableName: 'processFODA' })]],
    ['foreign workspace', [lineage('companyFODAs', 1, 100, { workspaceId: 43 })]],
  ])('rejects ambiguous provenance: %s', (_label, lineageRows) => {
    precondition(() => planCorporateFodaIdentity(input({
      destination: data([foda(100), foda(101)]), lineageRows,
    })), /lineage|ambigua|procedencia/);
  });

  it.each([
    ['parent', [lineage('companyFODAs', 1, 100)]],
    ['selection', [lineage('companyFODASelections', 2, 200)]],
    ['occupied source ID with dangling unrelated lineage', [lineage('companyFODAs', 10, 1, { sourceWorkspaceId: 40 })]],
  ])('rejects a missing mapped entity: %s', (_label, lineageRows) => {
    precondition(() => planCorporateFodaIdentity(input({ lineageRows })), /lineage sin entidad destino/);
  });

  it.each([{ companyId: 10 }, { processId: 8 }])('rejects an exact mapping to a target outside scope %j', overrides => {
    precondition(() => planCorporateFodaIdentity(input({
      destination: data([foda(100, overrides)]), lineageRows: [lineage('companyFODAs', 1, 100)],
    })), /otra empresa|otro.*proceso/);
  });

  it.each([{ companyId: 10 }, { processId: 8 }, { processId: null, isCustom: true }])(
    'rejects a source selection parent outside the company/process %j', overrides => {
      precondition(() => planCorporateFodaIdentity(input({
        source: data([foda(1, overrides)], [selection(2, 1)]),
        destination: data([foda(100)]), lineageRows: [lineage('companyFODAs', 1, 100)],
      })), /otra empresa o proceso/);
    });

  it('never treats a same-ID or same-text native destination parent as proof of a missing source parent', () => {
    precondition(() => planCorporateFodaIdentity(input({
      source: data([], [selection(2, 1)]), destination: data([foda(1)]),
    })), /sin procedencia exacta.*no se asocia/);
  });

  it.each([{ companyId: 10 }, { processId: 8 }])('rejects an edited reused selection parent outside scope %j', overrides => {
    precondition(() => planCorporateFodaIdentity(input({
      destination: data([foda(100), foda(300, overrides)], [selection(200, 300)]),
      lineageRows: [lineage('companyFODAs', 1, 100), lineage('companyFODASelections', 2, 200)],
    })), /otra empresa o proceso/);
  });

  it('rejects a reused selection whose actual edited parent no longer exists', () => {
    precondition(() => planCorporateFodaIdentity(input({
      destination: data([foda(100)], [selection(200, 300)]),
      lineageRows: [lineage('companyFODAs', 1, 100), lineage('companyFODASelections', 2, 200)],
    })), /companyFODAs ausente/);
  });

  it('keeps unselected/null-parent selections without inventing a FODA relationship', () => {
    const result = planCorporateFodaIdentity(input({ source: data([], [selection(2, null)]) }));
    expect(result.maps.companyFODAs.size).toBe(0);
    expect(result.additions[0].destinationRow.companyFODAId).toBeNull();
    expect(result.additions[0].destinationRow.isSelected).toBe(false);
  });

  it('reports a historical parent reuse once when multiple selections refer to it', () => {
    const result = planCorporateFodaIdentity(input({
      source: data([], [selection(2, 1), selection(3, 1)]), destination: data([foda(100)]),
      lineageRows: [lineage('companyFODAs', 1, 100)],
    }));
    expect(result.reused).toHaveLength(1);
    expect(result.additions.map(item => item.destinationRow.companyFODAId)).toEqual([100, 100]);
  });

  it('uses source IDs in stable numeric order regardless of input row order', () => {
    const first = input({ source: data([foda(2), foda(1)], [selection(4, 2), selection(3, 1)]),
      destination: data([foda(1), foda(2)], [selection(3, null), selection(4, null)]) });
    const second = { ...first, source: data([foda(1), foda(2)], [selection(3, 1), selection(4, 2)]) };
    expect(planCorporateFodaIdentity(first)).toEqual(planCorporateFodaIdentity(second));
  });

  it('fails for a source selection in the requested process but a different company', () => {
    precondition(() => planCorporateFodaIdentity(input({
      source: data([foda(1)], [selection(2, 1, { companyId: 10 })]),
    })), /otra empresa o proceso/);
  });

  it('validates a prior-lineage-only parent against its actual destination process', () => {
    precondition(() => planCorporateFodaIdentity(input({
      source: data([], [selection(2, 1)]), destination: data([foda(100, { processId: 8 })]),
      lineageRows: [lineage('companyFODAs', 1, 100)],
    })), /otra empresa o proceso/);
  });

  it.each(['broken JSON', 'different source ID', 'different destination ID', 'foreign reference kind'])(
    'rejects contradictory stored provenance: %s', label => {
      const ref: CorporateFodaIdentityReference = {
        kind: 'annual-corporate-foda-identity', sourceWorkspaceId, targetWorkspaceId,
        sourceTableName: 'companyFODAs', destinationTableName: 'companyFODAs',
        sourceEntityId: 1, destinationEntityId: 100, companyId, processId,
      };
      const referenceJson = label === 'broken JSON' ? '{bad' : JSON.stringify({ ...ref,
        ...(label === 'different source ID' ? { sourceEntityId: 2 } : {}),
        ...(label === 'different destination ID' ? { destinationEntityId: 101 } : {}),
        ...(label === 'foreign reference kind' ? { kind: 'unrelated-mapping' } : {}),
      });
      precondition(() => planCorporateFodaIdentity(input({ destination: data([foda(100)]),
        lineageRows: [lineage('companyFODAs', 1, 100, { referenceJson })] })), /referencia lineage/);
    });

  it('ignores other processes and all business tables except the two corporate FODA tables', () => {
    const options = input({ source: data([foda(1), foda(3, { processId: 8 })],
      [selection(2, 1), selection(4, 3, { processId: 8 })]) });
    options.source.set('processes', [{ id: 7, companyId }]);
    options.source.set('payrollEmployees', [{ id: 1, companyId, notes: '{"id":1}' }]);
    options.source.set('processFODA', [{ id: 1, processId, matrixData: '{bad-json' }]);
    const result = planCorporateFodaIdentity(options);
    expect(result.additions.map(row => row.table)).toEqual(['companyFODAs', 'companyFODASelections']);
    expect([...result.maps.companyFODAs]).toEqual([[1, 1]]);
  });

  it('does not mutate datasets, rows, nested data, dates or lineage, and returns detached rows', () => {
    const options = input({
      source: data([foda(1, { details: { opaqueId: 1 } })], [selection(2, 1)]),
      destination: data([foda(1, { processId: null, isCustom: true }), foda(300, { processId: 8 })]),
      lineageRows: [lineage('companyFODAs', 400, 300, { sourceWorkspaceId: 40 })],
    });
    const before = structuredClone(options);
    const sourceRows = options.source.get('companyFODAs');
    const targetRows = options.destination.get('companyFODAs');
    const result = planCorporateFodaIdentity(options);
    expect(options).toEqual(before);
    expect(options.source.get('companyFODAs')).toBe(sourceRows);
    expect(options.destination.get('companyFODAs')).toBe(targetRows);
    result.additions[0].sourceRow.details.opaqueId = 777;
    result.additions[0].destinationRow.details.opaqueId = 888;
    result.additions[0].destinationRow.createdAt.setUTCFullYear(2035);
    expect(options).toEqual(before);
  });

  it('rejects duplicate source/destination IDs instead of picking first/latest', () => {
    precondition(() => planCorporateFodaIdentity(input({ source: data([foda(1), foda(1)]) })), /duplicada\/ambigua/);
    precondition(() => planCorporateFodaIdentity(input({ destination: data([foda(1), foda(1)]) })), /duplicada\/ambigua/);
  });

  it('uses the last valid signed INT ID when free, without wrapping or changing source IDs', () => {
    const result = planCorporateFodaIdentity(input({ source: data([foda(1)]),
      destination: data([foda(1, { isCustom: true })]),
      minimumNewId: { companyFODAs: maxId, companyFODASelections: maxId + 1 } }));
    expect(result.maps.companyFODAs.get(1)).toBe(maxId);
  });

  it.each(['occupied maximum', 'minimum exceeds maximum', 'second collision exhausts allocation'])(
    'fails safely at INT 2147483647 exhaustion: %s', label => {
      const sources = label === 'second collision exhausts allocation' ? [foda(1), foda(2)] : [foda(1)];
      const occupied = label === 'occupied maximum' ? [foda(1), foda(maxId)] :
        label === 'second collision exhausts allocation' ? [foda(1), foda(2)] : [foda(1)];
      precondition(() => planCorporateFodaIdentity(input({ source: data(sources), destination: data(occupied),
        minimumNewId: { companyFODAs: label === 'minimum exceeds maximum' ? maxId + 1 : maxId,
          companyFODASelections: maxId + 1 } })), /IDs INT agotados.*2147483647/);
    });

  it('permits free unchanged IDs even when global allocation is exhausted', () => {
    const result = planCorporateFodaIdentity(input({
      minimumNewId: { companyFODAs: maxId + 1, companyFODASelections: maxId + 1 },
    }));
    expect(result.maps.companyFODAs.get(1)).toBe(1);
    expect(result.maps.companyFODASelections.get(2)).toBe(2);
  });

  it('fails safely when selection allocation, independently, is exhausted', () => {
    precondition(() => planCorporateFodaIdentity(input({ destination: data([], [selection(2, null)]),
      minimumNewId: { companyFODAs: 100, companyFODASelections: maxId + 1 } })), /companyFODASelections: IDs INT agotados/);
  });
});
