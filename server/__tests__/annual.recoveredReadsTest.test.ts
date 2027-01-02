import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';
import type { TrpcContext } from '../_core/context';
import type { AnnualWorkspaceRecord } from '../annual/store';
import type { PersistedTypedInput } from '../annual/ownerResolutionTest';

const mocks = vi.hoisted(() => ({
  validate: vi.fn(), reader: vi.fn(), getWorkspace: vi.fn(),
  getProcessStatus: vi.fn(), auth: vi.fn(),
  getPool: vi.fn(() => { throw new Error('UNIT_NO_DATABASE_POOL'); }),
  getDb: vi.fn(() => { throw new Error('UNIT_NO_DATABASE'); }),
  getConnection: vi.fn(() => { throw new Error('UNIT_NO_CONNECTION'); }),
}));
vi.mock('../annual/ownerResolutionTest', () => ({
  assertPersistedTestInput: mocks.validate,
  withRecoveredAnnualWorkspaceInTest: mocks.reader,
}));
vi.mock('../annual/store', () => ({
  getWorkspaceForScope: mocks.getWorkspace,
  getProcessWorkspaceStatus: mocks.getProcessStatus,
}));
vi.mock('../db', () => ({ getDatabasePool: mocks.getPool, getDb: mocks.getDb }));
vi.mock('../_core/resolveRequestAuth', () => ({ resolveAuthFromRequest: mocks.auth }));
// A last-resort tripwire: no imported service may create a real mysql client.
vi.mock('mysql2/promise', () => ({ createPool: mocks.getPool, createConnection: mocks.getConnection }));

import {
  assertRecoveredAnnualRequestSelectionInTest, assertRecoveredAnnualSqlInTest,
  recoveredCompanySelectionInTest, recoveredProcessSelectionInTest,
  withRecoveredAnnualReadsInTest, withRecoveredAnnualRequestInTest,
} from '../annual/recoveredReadsTest';
import { createAnnualClientProxy, getAnnualScope, runInAnnualScope, withoutAnnualScope } from '../annual/runtime';
import { runInAnnualRequestScope } from '../annual/requestScope';
import { buildTeamAccessPolicy } from '../_core/teamAccessPolicy';

const companyId = 998753001;
const foreignCompanyId = 998753002;
const financeId = 998753011;
const commercialId = 998753012;
const directionId = 998753013;
const financeCharId = 998753021;
// Deliberately collides with the finance PROCESS, not its characterization.
const commercialCharId = financeId;
const directionCharId = 998753023;
const financeParticipantId = 998753031;
const commercialParticipantId = 998753032;
const directionParticipantId = 998753033;
const canonicalFinanceParticipantId = 998753034;
const financeResourceId = 998753041;
const commercialResourceId = 998753042;
const directionResourceId = 998753043;
const leaderAccountId = 998753051;
const testUrl = 'mysql://127.0.0.1:3307/isge_annual_test';
const originalUrl = process.env.DATABASE_URL;
const paths = [
  'processCharacterization.getByProcessId', 'processParticipants.list',
  'processParticipants.payrollAreaOptions', 'processParticipants.performanceDashboard',
  'processParticipants.performanceByArea', 'processResources.list',
  'processResources.listByParticipant', 'payroll.jobDescriptions',
];
const workspace = (overrides: Partial<AnnualWorkspaceRecord> = {}): AnnualWorkspaceRecord => ({
  id: 998753101, companyId, year: 2027, sourceYear: 2026, status: 'open', storage: 'namespace',
  strategy: { purpose: true, mission: true, vision: true, values: true, policy: true, strategicObjectives: true },
  ...overrides,
});
const input = (): PersistedTypedInput => ({
  companyId, sourceYear: 2026, targetYear: 2027,
  actor: { role: 'manager', companyId }, confirmation: 'REVISAR DECISIONES PERSISTIDAS TEST',
});
function context(role: 'manager' | 'leader' | 'admin' | 'user' | 'anonymous' = 'manager', selectedCompany = companyId): TrpcContext {
  return {
    req: { headers: { 'x-isge-company-id': String(selectedCompany), 'x-isge-year': '2027' } } as TrpcContext['req'],
    res: {} as TrpcContext['res'],
    manager: role === 'manager' ? { companyId: selectedCompany, companyName: 'Synthetic TEST', managerEmail: 'manager@example.test' } : null,
    processLeader: role === 'leader' ? {
      companyId: selectedCompany, companyName: 'Synthetic TEST', processId: financeId,
      processLeaderId: leaderAccountId, leaderName: 'Synthetic leader', leaderEmail: 'leader@example.test',
    } : null,
    user: role === 'admin' || role === 'user' ? { id: 998753061, role: role === 'admin' ? 'admin' : 'user', openId: 'synthetic-test' } as TrpcContext['user'] : null,
  };
}
type Snapshot = {
  testOnly: true; workspace: AnnualWorkspaceRecord;
  dataset: Map<string, Record<string, any>[]>;
  owners: Array<{ table: 'processParticipants' | 'processResources'; rowId: number; processId: number; characterizationId: number; referenceKind: 'process' | 'characterization' }>;
};
function snapshot(w = workspace()): Snapshot {
  const dataset = new Map<string, Record<string, any>[]>([
    ['processes', [
      { id: financeId, companyId: w.companyId, name: 'Finance' },
      { id: commercialId, companyId: w.companyId, name: 'Commercial' },
      { id: directionId, companyId: w.companyId, name: 'Direction' },
    ]],
    ['processCharacterizations', [
      { id: financeCharId, processId: financeId, objective: '', scope: '', resources: '', participants: '' },
      { id: commercialCharId, processId: commercialId, objective: '', scope: '', resources: '', participants: '' },
      { id: directionCharId, processId: directionId, objective: '', scope: '', resources: '', participants: '' },
    ]],
    ['processParticipants', [
      { id: financeParticipantId, processCharacterizationId: financeId, name: 'Recovered finance post' },
      { id: commercialParticipantId, processCharacterizationId: financeId, name: 'Recovered commercial post' },
      { id: directionParticipantId, processCharacterizationId: directionCharId, name: 'Direction post' },
      { id: canonicalFinanceParticipantId, processCharacterizationId: financeCharId, name: 'Canonical finance post' },
    ]],
    ['processResources', [
      { id: financeResourceId, processCharacterizationId: financeId, resourceName: 'Finance resource' },
      { id: commercialResourceId, processCharacterizationId: financeId, resourceName: 'Commercial resource' },
      { id: directionResourceId, processCharacterizationId: directionCharId, resourceName: 'Direction resource' },
    ]],
    ['processParticipantCompetencies', [{ id: 998753071, processParticipantId: financeParticipantId, competency: 'Synthetic competency' }]],
    ['payrollEmployees', [{ id: 998753081, companyId: w.companyId, fullName: 'Synthetic employee', currentProcessParticipantId: financeParticipantId }]],
    ['participantWorkerAssignments', [{ id: 998753091, processParticipantId: financeParticipantId, payrollEmployeeId: 998753081 }]],
    ['participantWorkerKpis', [{ id: 998753092, processParticipantId: financeParticipantId, name: 'Synthetic KPI' }]],
    ['participantWorkerKpiValues', [{ id: 998753093, participantWorkerKpiId: 998753092, value: '7' }]],
  ]);
  return { testOnly: true, workspace: w, dataset, owners: [
    { table: 'processParticipants', rowId: financeParticipantId, processId: financeId, characterizationId: financeCharId, referenceKind: 'process' },
    { table: 'processParticipants', rowId: commercialParticipantId, processId: commercialId, characterizationId: commercialCharId, referenceKind: 'characterization' },
    { table: 'processResources', rowId: financeResourceId, processId: financeId, characterizationId: financeCharId, referenceKind: 'process' },
    { table: 'processResources', rowId: commercialResourceId, processId: commercialId, characterizationId: commercialCharId, referenceKind: 'characterization' },
  ] };
}
let persisted: Snapshot;
let delivered: Snapshot[];
let activeFrames: number;
let releasedFrames: number;
async function readFake<T>(raw: PersistedTypedInput, operation: (fresh: Snapshot) => Promise<T>, source = persisted): Promise<T> {
  mocks.validate(raw);
  const fresh = structuredClone(source);
  delivered.push(fresh);
  activeFrames++;
  try { return await operation(fresh); }
  finally { activeFrames--; releasedFrames++; }
}
function request<T>(operation: () => Promise<T>, ctx = context(), w = workspace(), path = paths[0]) {
  return withRecoveredAnnualRequestInTest({ ctx, path, type: 'query' }, w, () => runInAnnualScope(w, operation));
}
function scoped<T>(operation: () => Promise<T>, ctx = context(), w = workspace()) {
  return withRecoveredAnnualReadsInTest(input(), () => request(operation, ctx, w));
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function driver() {
  return { query: vi.fn(async (..._args: unknown[]) => [[], []]), execute: vi.fn(async (..._args: unknown[]) => [[], []]),
    beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn() };
}
const precondition = { code: 'PRECONDITION_FAILED' };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.DATABASE_URL = testUrl;
  persisted = snapshot(); delivered = []; activeFrames = 0; releasedFrames = 0;
  // Mock the trusted persisted receipt reader, not authentication or the real ACL.
  mocks.validate.mockImplementation((raw: PersistedTypedInput) => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    assert(url.protocol === 'mysql:' && url.hostname === '127.0.0.1' && url.port === '3307' && url.pathname === '/isge_annual_test' && !url.search && !url.hash, 'Sólo TEST local sin overrides');
    assert(Number.isSafeInteger(raw.companyId) && raw.companyId >= 990000000 && raw.companyId <= 2147483647, 'Sólo identificadores sintéticos TEST');
    assert(raw.sourceYear === 2026 && raw.targetYear === 2027, 'Sólo origen2026/destino2027 TEST');
    assert(raw.confirmation === 'REVISAR DECISIONES PERSISTIDAS TEST', 'Confirmación persistida TEST exacta');
    if (raw.actor.role !== 'admin' && !(raw.actor.role === 'manager' && raw.actor.companyId === raw.companyId)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Solo Gerencia de la empresa o Administrador' });
    }
  });
  mocks.reader.mockImplementation(readFake);
  mocks.getWorkspace.mockImplementation(async (selectedCompany: number, year: number) => workspace({ companyId: selectedCompany, year }));
});
afterEach(() => {
  if (originalUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalUrl;
  expect(activeFrames).toBe(0);
  expect(mocks.getPool).not.toHaveBeenCalled();
  expect(mocks.getDb).not.toHaveBeenCalled();
  expect(mocks.getConnection).not.toHaveBeenCalled();
});

describe('recovered annual reads TEST: default lane and trusted entry', () => {
  it('returns undefined without private ALS, including forged context flags and matching annual headers', async () => {
    const ctx = Object.assign(context(), { recoveredAnnualReads: true, annualWorkspace: workspace(), testOnly: true });
    await runInAnnualScope(workspace(), async () => {
      expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')).toBeUndefined();
      expect(recoveredCompanySelectionInTest(ctx, companyId)).toBeUndefined();
      expect(() => assertRecoveredAnnualSqlInTest(workspace(), false)).not.toThrow();
      expect(() => assertRecoveredAnnualRequestSelectionInTest({ ctx, path: 'processResources.create', type: 'mutation', rawInput: {} })).not.toThrow();
    });
    expect(mocks.reader).not.toHaveBeenCalled(); expect(mocks.validate).not.toHaveBeenCalled();
  });

  it('preserves the normal request callback when no recovered session exists', async () => {
    const operation = vi.fn(async () => 'normal path');
    await expect(withRecoveredAnnualRequestInTest({ ctx: context(), path: 'processResources.create', type: 'mutation' }, undefined, operation)).resolves.toBe('normal path');
    expect(operation).toHaveBeenCalledOnce(); expect(mocks.reader).not.toHaveBeenCalled();
  });

  it('validates synthetic identity, exact years, confirmation, actor and scoped URL before opening a read frame', async () => {
    const operation = vi.fn(async () => null);
    for (const invalid of [
      { ...input(), companyId: 90001 }, { ...input(), targetYear: 2028 },
      { ...input(), confirmation: 'RECUPERAR 2027' },
      { ...input(), actor: { role: 'process_manager', companyId } },
      { ...input(), actor: { role: 'manager', companyId: foreignCompanyId } },
    ]) await expect(withRecoveredAnnualReadsInTest(invalid, operation)).rejects.toThrow();
    for (const url of [
      'mysql://127.0.0.1:3307/isge_annual_review', 'mysql://production.invalid:3307/isge_annual_test',
      'mysql://127.0.0.1:3306/isge_annual_test', testUrl + '?host=production.invalid', testUrl + '#override',
    ]) {
      process.env.DATABASE_URL = url;
      await expect(withRecoveredAnnualReadsInTest(input(), operation)).rejects.toThrow(/TEST local/);
    }
    expect(operation).not.toHaveBeenCalled(); expect(mocks.reader).not.toHaveBeenCalled();
  });

  it('rejects nested trusted sessions without replacing the live outer selection', async () => {
    await scoped(async () => {
      await expect(withRecoveredAnnualReadsInTest(input(), async () => null)).rejects.toMatchObject(precondition);
      expect(recoveredProcessSelectionInTest(context(), financeId, 'process')?.process.id).toBe(financeId);
    });
    expect(mocks.reader).toHaveBeenCalledOnce();
  });

  it('clones input and nested actor before validation and ignores caller mutation during the session', async () => {
    const raw = input();
    await withRecoveredAnnualReadsInTest(raw, async () => {
      raw.companyId = foreignCompanyId; raw.targetYear = 2028; raw.actor.companyId = foreignCompanyId; raw.confirmation = 'mutated';
      await request(async () => {
        expect(recoveredProcessSelectionInTest(context(), financeId, 'process')?.process.companyId).toBe(companyId);
      });
    });
    const validated = mocks.validate.mock.calls[0][0];
    expect(validated).toEqual(input()); expect(validated).not.toBe(raw); expect(validated.actor).not.toBe(raw.actor);
    expect(mocks.reader.mock.calls[0][0]).toEqual(input());
  });
});

describe('exact recovered selection and unchanged company/process ACL', () => {
  it('lets Gerencia read finance despite its process id colliding with the commercial characterization', async () => {
    await scoped(async () => {
      expect(activeFrames).toBe(1);
      const selected = recoveredProcessSelectionInTest(context(), financeId, 'process')!;
      expect(selected.process).toMatchObject({ id: financeId, name: 'Finance', companyId });
      expect(selected.characterization.id).toBe(financeCharId);
      expect(selected.participants.map(row => row.id)).toEqual([financeParticipantId, canonicalFinanceParticipantId]);
      expect(selected.resources.map(row => row.id)).toEqual([financeResourceId]);
    });
    expect(releasedFrames).toBe(1);
  });

  it('treats characterization selectors as exact ids, never as the colliding legacy process', async () => {
    await scoped(async () => {
      const selected = recoveredProcessSelectionInTest(context(), commercialCharId, 'characterization')!;
      expect(selected.process.id).toBe(commercialId);
      expect(selected.characterization.id).toBe(commercialCharId);
      expect(selected.participants.map(row => row.id)).toEqual([commercialParticipantId]);
      expect(selected.resources.map(row => row.id)).toEqual([commercialResourceId]);
      expect(recoveredProcessSelectionInTest(context(), financeCharId, 'characterization')?.process.id).toBe(financeId);
    });
  });

  it('excludes commercial and direction rows even when they share a raw reference with finance', async () => {
    await scoped(async () => {
      const selected = recoveredProcessSelectionInTest(context(), financeId, 'process')!;
      expect(selected.participants.map(row => row.id)).not.toContain(commercialParticipantId);
      expect(selected.participants.map(row => row.id)).not.toContain(directionParticipantId);
      expect(selected.resources.map(row => row.id)).not.toContain(commercialResourceId);
      expect(selected.resources.map(row => row.id)).not.toContain(directionResourceId);
      expect(recoveredProcessSelectionInTest(context(), directionCharId, 'characterization')?.participants.map(row => row.id)).toEqual([directionParticipantId]);
    });
  });

  it('fails closed for a missing exact characterization rather than retrying it as a process id', async () => {
    await scoped(async () => {
      expect(() => recoveredProcessSelectionInTest(context(), commercialId, 'characterization')).toThrow(/ausente o múltiple/);
      expect(recoveredProcessSelectionInTest(context(), commercialId, 'process')?.process.id).toBe(commercialId);
    });
  });

  it('refuses absent and duplicate characterization rows instead of selecting the first', async () => {
    const original = structuredClone(persisted);
    for (const rows of [[], [...original.dataset.get('processCharacterizations')!, original.dataset.get('processCharacterizations')![0]]]) {
      persisted = structuredClone(original); persisted.dataset.set('processCharacterizations', rows);
      await expect(scoped(async () => recoveredProcessSelectionInTest(context(), financeId, 'process'))).rejects.toMatchObject(precondition);
    }
  });

  it('requires one exact process in the selected company, rejecting missing, duplicate and foreign parents', async () => {
    const original = structuredClone(persisted);
    for (const mode of ['missing', 'duplicate', 'foreign']) {
      persisted = structuredClone(original);
      const rows = persisted.dataset.get('processes')!;
      if (mode === 'missing') persisted.dataset.set('processes', rows.filter(row => row.id !== financeId));
      else if (mode === 'duplicate') rows.push({ ...rows[0] });
      else rows[0].companyId = foreignCompanyId;
      await expect(scoped(async () => recoveredProcessSelectionInTest(context(), financeId, 'process'))).rejects.toThrow(/Proceso recuperado ausente o ajeno/);
    }
  });

  it('does not guess ownership when an ambiguous participant or resource lacks its persisted decision', async () => {
    const original = structuredClone(persisted);
    for (const table of ['processParticipants', 'processResources']) {
      persisted = structuredClone(original); persisted.owners = persisted.owners.filter(owner => owner.table !== table);
      await expect(scoped(async () => recoveredProcessSelectionInTest(context(), financeId, 'process'))).rejects.toThrow(/sin propietario inequívoco/);
    }
  });

  it('rejects duplicated persisted owner decisions rather than choosing either entry', async () => {
    persisted.owners.push({ ...persisted.owners[0], processId: commercialId });
    await expect(scoped(async () => recoveredProcessSelectionInTest(context(), financeId, 'process'))).rejects.toThrow(/Propietario recuperado duplicado/);
  });

  it('unblocks an own-process leader but still forbids commercial and direction selectors', async () => {
    const ctx = context('leader');
    await scoped(async () => {
      expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')?.process.id).toBe(financeId);
      for (const id of [commercialId, directionId]) expect(() => recoveredProcessSelectionInTest(ctx, id, 'process')).toThrow(/acceso a este proceso/);
      expect(() => recoveredProcessSelectionInTest(ctx, commercialCharId, 'characterization')).toThrow(/acceso a este proceso/);
    }, ctx);
  });

  it('honors only a verified extra read grant without granting another process or a write mode', async () => {
    const ctx = context('leader'); ctx.processLeader!.processId = commercialId;
    ctx.teamAccessPolicy = buildTeamAccessPolicy({
      companyId, accountId: leaderAccountId, ownProcessId: commercialId,
      companyProcessIds: [financeId, commercialId, directionId],
      processGrants: [{ companyId, accountId: leaderAccountId, processId: financeId, accessLevel: 'read' }],
    });
    ctx.requestMode = 'read';
    await scoped(async () => {
      expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')?.process.id).toBe(financeId);
      expect(() => recoveredProcessSelectionInTest(ctx, directionId, 'process')).toThrow(/permiso requerido/);
      expect(() => recoveredProcessSelectionInTest({ ...ctx, requestMode: 'write' }, financeId, 'process')).toThrow(/permiso requerido/);
      const wrongPolicy = { ...ctx, teamAccessPolicy: { ...ctx.teamAccessPolicy!, accountId: 998753052 } };
      expect(() => recoveredProcessSelectionInTest(wrongPolicy, financeId, 'process')).toThrow(/permiso requerido/);
    }, ctx);
  });

  it('provides company aggregates only to its manager or admin and preserves explicit participant owners', async () => {
    await scoped(async () => {
      for (const ctx of [context(), context('admin')]) {
        const selected = recoveredCompanySelectionInTest(ctx, companyId)!;
        expect(selected.participants.map(item => [item.row.id, item.processId])).toEqual([
          [financeParticipantId, financeId], [commercialParticipantId, commercialId],
          [directionParticipantId, directionId], [canonicalFinanceParticipantId, financeId],
        ]);
        expect(selected.rows.payrollEmployees[0].id).toBe(998753081);
      }
      const leader = context('leader');
      leader.teamAccessPolicy = buildTeamAccessPolicy({ companyId, accountId: leaderAccountId, ownProcessId: financeId,
        companyProcessIds: [financeId, commercialId, directionId], coordinator: true });
      expect(() => recoveredCompanySelectionInTest(leader, companyId)).toThrow(/requiere Gerencia/);
    });
  });

  it('does not expand company access for a foreign manager, foreign leader, normal platform user or anonymous actor', async () => {
    await scoped(async () => {
      expect(() => recoveredCompanySelectionInTest(context(), foreignCompanyId)).toThrow(/Empresa fuera/);
      for (const ctx of [context('manager', foreignCompanyId), context('leader', foreignCompanyId), context('user'), context('anonymous')]) {
        expect(() => recoveredProcessSelectionInTest(ctx, financeId, 'process')).toThrow();
        expect(() => recoveredCompanySelectionInTest(ctx, companyId)).toThrow();
      }
    });
    for (const ctx of [context('manager', foreignCompanyId), context('leader', foreignCompanyId), context('user'), context('anonymous')]) {
      await expect(withRecoveredAnnualReadsInTest(input(), () => request(async () => null, ctx))).rejects.toThrow();
    }
    expect(mocks.reader).toHaveBeenCalledOnce();
  });
});

describe('request preflight, lifetime, isolation and read-only SQL', () => {
  it('allows exactly the eight initial query paths with a fresh reader for each real request scope', async () => {
    const ctx = context();
    await withRecoveredAnnualReadsInTest(input(), async () => {
      for (const path of paths) {
        await runInAnnualRequestScope({ ctx, path, type: 'query', rawInput: { companyId, year: 2027 } }, async () => {
          expect(getAnnualScope()?.workspace.id).toBe(workspace().id);
          expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')?.process.id).toBe(financeId);
        });
      }
    });
    expect(mocks.reader).toHaveBeenCalledTimes(8); expect(mocks.getWorkspace).toHaveBeenCalledTimes(8);
    expect(releasedFrames).toBe(8);
  });

  it('rejects headers, body company/year, mutation/subscription and nonallowlisted paths before workspace lookup', async () => {
    await withRecoveredAnnualReadsInTest(input(), async () => {
      const ctx = context();
      const valid = { ctx, path: paths[0], type: 'query', rawInput: { json: { companyId, year: 2027 } } };
      expect(() => assertRecoveredAnnualRequestSelectionInTest(valid)).not.toThrow();
      const missingHeaders = context(); missingHeaders.req.headers = {};
      const foreignHeaders = context(); foreignHeaders.req.headers['x-isge-company-id'] = String(foreignCompanyId);
      const wrongYear = context(); wrongYear.req.headers['x-isge-year'] = '2026';
      const duplicateHeader = context(); duplicateHeader.req.headers['x-isge-year'] = ['2027', '2027'];
      const operation = vi.fn(async () => 'must not fall back');
      for (const options of [
        { ...valid, ctx: missingHeaders }, { ...valid, ctx: foreignHeaders }, { ...valid, ctx: wrongYear }, { ...valid, ctx: duplicateHeader },
        { ...valid, rawInput: { companyId: foreignCompanyId } }, { ...valid, rawInput: { json: { companyId, year: 2026 } } },
        { ...valid, rawInput: { companyId: String(companyId) } }, { ...valid, type: 'mutation' }, { ...valid, type: 'subscription' },
        { ...valid, path: 'processResources.create' }, { ...valid, path: 'annualWorkspaces.list' },
      ]) await expect(runInAnnualRequestScope(options, operation)).rejects.toMatchObject(precondition);
      expect(operation).not.toHaveBeenCalled(); expect(mocks.getWorkspace).not.toHaveBeenCalled(); expect(mocks.reader).not.toHaveBeenCalled();
    });
  });

  it('requires an active request view, not merely the trusted session and an annual frame', async () => {
    await withRecoveredAnnualReadsInTest(input(), async () => {
      await runInAnnualScope(workspace(), async () => {
        expect(() => recoveredProcessSelectionInTest(context(), financeId, 'process')).toThrow(/sin alcance vigente/);
        expect(() => recoveredCompanySelectionInTest(context(), companyId)).toThrow(/sin alcance vigente/);
        expect(() => assertRecoveredAnnualSqlInTest(workspace(), true)).toThrow(/sin consulta autorizada/);
      });
    });
    expect(mocks.reader).not.toHaveBeenCalled();
  });

  it('requires the matching annual scope and rejects an absent frame or wrong workspace/company/year', async () => {
    await withRecoveredAnnualReadsInTest(input(), () => withRecoveredAnnualRequestInTest({ ctx: context(), path: paths[0], type: 'query' }, workspace(), async () => {
      expect(() => recoveredProcessSelectionInTest(context(), financeId, 'process')).toThrow(/sin alcance vigente/);
      for (const changed of [{ id: 998753102 }, { companyId: foreignCompanyId }, { year: 2028 }]) {
        await runInAnnualScope(workspace(changed), async () => {
          expect(() => recoveredProcessSelectionInTest(context(), financeId, 'process')).toThrow(/sin alcance vigente/);
        });
      }
      await runInAnnualScope(workspace(), async () => {
        expect(() => withoutAnnualScope(() => recoveredCompanySelectionInTest(context(), companyId))).toThrow(/sin alcance vigente/);
      });
    }));
  });

  it('expires detached async descendants after either the request or trusted session callback ends', async () => {
    const requestDone = deferred(), sessionDone = deferred();
    let lateView!: Promise<void>, lateSession!: Promise<void>;
    await withRecoveredAnnualReadsInTest(input(), async () => {
      await request(async () => {
        lateView = (async () => {
          await requestDone.promise;
          expect(() => recoveredProcessSelectionInTest(context(), financeId, 'process')).toThrow(/sin alcance vigente/);
          expect(() => assertRecoveredAnnualSqlInTest(workspace(), true)).toThrow(/expirado/);
        })();
      });
      requestDone.resolve(); await lateView;
      lateSession = (async () => {
        await sessionDone.promise;
        expect(() => assertRecoveredAnnualRequestSelectionInTest({ ctx: context(), path: paths[0], type: 'query', rawInput: {} })).toThrow(/expirado/);
        await expect(request(async () => null)).rejects.toThrow(/expirado/);
      })();
    });
    sessionDone.resolve(); await lateSession;
    expect(mocks.reader).toHaveBeenCalledOnce();
  });

  it('clones each snapshot and each selection so mutations cannot persist or corrupt the live view', async () => {
    const original = structuredClone(persisted);
    await scoped(async () => {
      const first = recoveredProcessSelectionInTest(context(), financeId, 'process')!;
      first.process.name = 'mutated'; first.characterization.processId = directionId;
      first.participants[0].name = 'mutated'; first.resources.length = 0;
      first.rows.payrollEmployees[0].fullName = 'mutated';
      delivered[0].dataset.get('processes')![0].name = 'snapshot mutated';
      delivered[0].owners[0].processId = directionId;
      delivered[0].workspace.id = 998753102;
      const second = recoveredProcessSelectionInTest(context(), financeId, 'process')!;
      expect(second.process.name).toBe('Finance'); expect(second.resources.map(row => row.id)).toEqual([financeResourceId]);
      expect(second.participants[0].name).toBe('Recovered finance post');
      expect(second.rows.payrollEmployees[0].fullName).toBe('Synthetic employee');
      const company = recoveredCompanySelectionInTest(context(), companyId)!;
      company.participants[0].processId = directionId; company.rows.processParticipants.length = 0;
      expect(recoveredCompanySelectionInTest(context(), companyId)?.participants[0].processId).toBe(financeId);
    });
    expect(persisted).toEqual(original);
    await scoped(async () => expect(recoveredProcessSelectionInTest(context(), financeId, 'process')?.process.name).toBe('Finance'));
    expect(mocks.reader).toHaveBeenCalledTimes(2);
  });

  it('rejects SQL writes and all transaction-control forms before the fake driver, but admits namespace-bound SELECT', async () => {
    const fake = driver();
    await scoped(async () => {
      const proxy = createAnnualClientProxy(fake, workspace());
      for (const sql of [
        'INSERT INTO processes(id) VALUES (?)', 'UPDATE processes SET name=?', 'DELETE FROM processes', 'TRUNCATE TABLE processes',
        'BEGIN', 'START TRANSACTION', 'SET TRANSACTION READ ONLY', 'COMMIT', 'ROLLBACK', 'SAVEPOINT synthetic', 'RELEASE SAVEPOINT synthetic',
        'SELECT id FROM processes; UPDATE processes SET name=?',
      ]) expect(() => proxy.query(sql, [financeId])).toThrow(/escritura o control de transacción/);
      for (const method of ['beginTransaction', 'commit', 'rollback'] as const) expect(() => proxy[method]()).toThrow(/control de transacción/);
      expect(() => proxy.execute('UPDATE processes SET name=?', ['mutated'])).toThrow(/escritura/);
      expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
      await proxy.query('SELECT id FROM processes WHERE id=?', [financeId]);
      expect(fake.query).toHaveBeenCalledWith(`SELECT id FROM \`aw_${workspace().id}_processes\` AS \`processes\` WHERE id=?`, [financeId]);
    });
    expect(fake.beginTransaction).not.toHaveBeenCalled(); expect(fake.commit).not.toHaveBeenCalled(); expect(fake.rollback).not.toHaveBeenCalled();
  });

  it('rejects a retained recovered SQL proxy outside every scope after its session ends', async () => {
    const fake = driver();
    let retained!: ReturnType<typeof driver>;
    await scoped(async () => {
      retained = createAnnualClientProxy(fake, workspace());
    });
    expect(releasedFrames).toBe(1);
    expect(getAnnualScope()).toBeUndefined();
    expect(recoveredCompanySelectionInTest(context(), companyId)).toBeUndefined();
    expect(() => retained.query('SELECT id FROM processes')).toThrow(/expirad[oa] o fuera de su vista/);
    expect(() => retained.query('UPDATE processes SET name=?', ['mutated'])).toThrow(/expirad[oa] o fuera de su vista/);
    expect(() => retained.execute('SELECT id FROM processes')).toThrow(/expirad[oa] o fuera de su vista/);
    expect(() => retained.execute('UPDATE processes SET name=?', ['mutated'])).toThrow(/expirad[oa] o fuera de su vista/);
    expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
  });

  it('rejects a normal SQL proxy inside TEST without contaminating its later default use', async () => {
    const fake = driver(), proxy = createAnnualClientProxy(fake, workspace());
    await scoped(async () => {
      expect(() => proxy.query('SELECT id FROM processes WHERE id=?', [financeId])).toThrow(/Handle SQL no vinculado/);
      expect(() => proxy.query('UPDATE processes SET name=?', ['mutated'])).toThrow(/Handle SQL no vinculado/);
      expect(() => proxy.execute('SELECT id FROM processes WHERE id=?', [financeId])).toThrow(/Handle SQL no vinculado/);
      expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
    });
    expect(getAnnualScope()).toBeUndefined();
    await proxy.query('SELECT id FROM processes WHERE id=?', [financeId]);
    await proxy.execute('SELECT id FROM processes WHERE id=?', [financeId]);
    const rewritten = `SELECT id FROM \`aw_${workspace().id}_processes\` AS \`processes\` WHERE id=?`;
    expect(fake.query).toHaveBeenCalledOnce(); expect(fake.query).toHaveBeenCalledWith(rewritten, [financeId]);
    expect(fake.execute).toHaveBeenCalledOnce(); expect(fake.execute).toHaveBeenCalledWith(rewritten, [financeId]);
  });

  it('rechecks recovered SQL lifetime after deferred input validation without an annual scope draining it', async () => {
    const fake = driver(), validation = deferred(), validateInput = vi.fn(() => validation.promise);
    let rejection!: Promise<unknown>;
    await withRecoveredAnnualReadsInTest(input(), () => withRecoveredAnnualRequestInTest(
      { ctx: context(), path: paths[0], type: 'query' }, workspace(), async () => {
        expect(getAnnualScope()).toBeUndefined();
        const proxy = createAnnualClientProxy(fake, workspace(), validateInput);
        // Observe immediately, but do not await SQL: both private lifetimes must end first.
        rejection = proxy.query('SELECT id FROM processes');
        void rejection.catch(() => {});
        expect(validateInput).toHaveBeenCalledOnce();
        expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
      },
    ));
    expect(releasedFrames).toBe(1);
    expect(getAnnualScope()).toBeUndefined();
    expect(recoveredCompanySelectionInTest(context(), companyId)).toBeUndefined();
    validation.resolve();
    await expect(rejection).rejects.toMatchObject({ ...precondition, message: expect.stringMatching(/expirad[oa]/) });
    expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
  });

  it('revalidates the TEST URL after deferred input validation while the recovered view is still live', async () => {
    const fake = driver(), validation = deferred(), validateInput = vi.fn(() => validation.promise);
    await scoped(async () => {
      const proxy = createAnnualClientProxy(fake, workspace(), validateInput);
      const rejection = proxy.query('SELECT id FROM processes');
      void rejection.catch(() => {});
      const previousUrl = process.env.DATABASE_URL;
      try {
        expect(validateInput).toHaveBeenCalledOnce();
        process.env.DATABASE_URL = 'mysql://127.0.0.1:3307/isge_annual_review';
        expect(() => assertRecoveredAnnualSqlInTest(workspace(), true)).not.toThrow();
        expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
        validation.resolve();
        await expect(rejection).rejects.toMatchObject({ message: expect.stringMatching(/TEST local/) });
        expect(recoveredProcessSelectionInTest(context(), financeId, 'process')?.process.id).toBe(financeId);
      } finally {
        if (previousUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previousUrl;
        validation.resolve();
      }
      expect(fake.query).not.toHaveBeenCalled(); expect(fake.execute).not.toHaveBeenCalled();
    });
    expect(process.env.DATABASE_URL).toBe(testUrl);
  });

  it('rejects SQL bound to another workspace/company/year/storage before it can reach a fake driver', async () => {
    await scoped(async () => {
      expect(() => assertRecoveredAnnualSqlInTest(workspace(), true)).not.toThrow();
      for (const changed of [{ id: 998753102 }, { companyId: foreignCompanyId }, { year: 2028 }, { storage: 'base' as const }]) {
        const wrong = workspace(changed), fake = driver();
        expect(() => assertRecoveredAnnualSqlInTest(wrong, true)).toThrow(/SQL fuera/);
        expect(() => createAnnualClientProxy(fake, wrong).query('SELECT id FROM processes')).toThrow(/SQL fuera/);
        expect(fake.query).not.toHaveBeenCalled();
      }
    });
  });

  it('rejects wrong request workspace/year/source/status/storage and changed snapshot identity without fallback', async () => {
    await withRecoveredAnnualReadsInTest(input(), async () => {
      const operation = vi.fn(async () => 'fallback');
      for (const w of [undefined, workspace({ companyId: foreignCompanyId }), workspace({ year: 2028 }),
        workspace({ sourceYear: 2025 }), workspace({ storage: 'base' }), workspace({ status: 'closed' })]) {
        await expect(withRecoveredAnnualRequestInTest({ ctx: context(), path: paths[0], type: 'query' }, w, operation)).rejects.toMatchObject(precondition);
      }
      expect(mocks.reader).not.toHaveBeenCalled();
      await expect(request(operation, context(), workspace({ id: 998753102 }))).rejects.toThrow(/identidad del workspace recuperado cambió/);
      expect(operation).not.toHaveBeenCalled();
    });
    expect(releasedFrames).toBe(1);
  });

  it('propagates receipt, workspace-load and resolver failures verbatim, releasing frames and never falling back', async () => {
    const receiptError = new Error('RECOVERED_RECEIPT_HASH_CHANGED');
    mocks.reader.mockRejectedValueOnce(receiptError);
    const operation = vi.fn(async () => 'fallback');
    await expect(scoped(operation)).rejects.toBe(receiptError); expect(operation).not.toHaveBeenCalled();
    const workspaceError = new Error('RECOVERED_WORKSPACE_MISSING');
    mocks.getWorkspace.mockRejectedValueOnce(workspaceError);
    await expect(withRecoveredAnnualReadsInTest(input(), () => runInAnnualRequestScope({ ctx: context(), path: paths[0], type: 'query', rawInput: {} }, operation))).rejects.toBe(workspaceError);
    expect(operation).not.toHaveBeenCalled(); expect(mocks.reader).toHaveBeenCalledOnce();
    const resolverError = new Error('RECOVERED_RESOLVER_FAILURE');
    await expect(scoped(async () => { throw resolverError; })).rejects.toBe(resolverError);
    expect(releasedFrames).toBe(1);
    expect(recoveredProcessSelectionInTest(context(), financeId, 'process')).toBeUndefined();
  });

  it('reloads a fresh persisted snapshot for every query, including consecutive queries in one session', async () => {
    const ctx = context();
    await withRecoveredAnnualReadsInTest(input(), async () => {
      await request(async () => {
        expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')?.process.name).toBe('Finance');
      }, ctx);
      persisted.dataset.get('processes')![0].name = 'Fresh verified finance';
      await request(async () => {
        expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')?.process.name).toBe('Fresh verified finance');
      }, ctx);
    });
    expect(mocks.reader).toHaveBeenCalledTimes(2); expect(releasedFrames).toBe(2);
    expect(delivered[0]).not.toBe(delivered[1]);
  });

  it('isolates concurrent private sessions/views/scopes even when requests share the same context object', async () => {
    const ctx = context(), before = structuredClone(ctx), firstEntered = deferred(), bothEntered = deferred();
    const firstWorkspace = workspace(), secondWorkspace = workspace({ id: 998753102 });
    const secondSnapshot = snapshot(secondWorkspace); secondSnapshot.dataset.get('processes')![0].name = 'Second isolated finance';
    mocks.reader.mockImplementationOnce((raw, callback) => readFake(raw, callback, snapshot(firstWorkspace)))
      .mockImplementationOnce((raw, callback) => readFake(raw, callback, secondSnapshot));
    let entered = 0;
    const run = (w: AnnualWorkspaceRecord, expected: string) => withRecoveredAnnualReadsInTest(input(), () => request(async () => {
      if (entered === 0) firstEntered.resolve();
      if (++entered === 2) bothEntered.resolve();
      await bothEntered.promise;
      expect(getAnnualScope()?.workspace.id).toBe(w.id);
      expect(recoveredProcessSelectionInTest(ctx, financeId, 'process')?.process.name).toBe(expected);
      expect(() => assertRecoveredAnnualSqlInTest(w, true)).not.toThrow();
      expect(() => assertRecoveredAnnualSqlInTest(w.id === firstWorkspace.id ? secondWorkspace : firstWorkspace, true)).toThrow(/SQL fuera/);
      await Promise.resolve();
      expect(getAnnualScope()?.workspace.id).toBe(w.id);
    }, ctx, w)).catch(error => { firstEntered.resolve(); bothEntered.resolve(); throw error; });
    // Vitest 2's lazy mock resolver is not reentrant. Admit the first frame
    // before starting the second; both real ALS callbacks then overlap.
    const first = run(firstWorkspace, 'Finance');
    await firstEntered.promise;
    const results = await Promise.allSettled([first, run(secondWorkspace, 'Second isolated finance')]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    expect(entered).toBe(2); expect(releasedFrames).toBe(2); expect(ctx).toEqual(before);
    expect(getAnnualScope()).toBeUndefined(); expect(recoveredCompanySelectionInTest(ctx, companyId)).toBeUndefined();
  });
});
