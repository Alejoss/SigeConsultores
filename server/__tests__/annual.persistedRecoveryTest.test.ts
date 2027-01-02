import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersistedTypedInput, TypedContext } from '../annual/ownerResolutionTest';
import type { AnnualActor, AnnualWorkspaceRecord } from '../annual/store';

const mocks = vi.hoisted(() => {
  const getConnection = vi.fn(() => {
    throw new Error('TEST_CONNECTION_BLOCKED: no se permite obtener una conexión');
  });
  const fakePool = {
    pool: { config: { connectionConfig: {
      host: '127.0.0.1', port: 3307, database: 'isge_annual_test',
      socketPath: undefined as string | undefined,
    } } },
    getConnection,
  };
  return { fakePool, getConnection, pool: vi.fn(() => fakePool) };
});
vi.mock('../db', () => ({ getDatabasePool: mocks.pool }));

import {
  recoverAnnualPreparation,
  recoverPersistedAnnualPreparationInTest,
  reviewPersistedAnnualRecoveryInTest,
} from '../annual/recovery';
import { copyWorkspaceRows } from '../annual/migration';
import { PRESERVE_STRATEGY } from '../annual/store';

type RecoveryInput = Parameters<typeof recoverPersistedAnnualPreparationInTest>[0];
const databaseUrl = process.env.DATABASE_URL;
const companyId = 998752001;
const proofPrefix = 'TEST_OWNER_RECOVERY_V1:';
const reviewInput = (): PersistedTypedInput => ({
  companyId,
  sourceYear: 2026,
  targetYear: 2027,
  actor: { role: 'manager', companyId },
  confirmation: 'REVISAR DECISIONES PERSISTIDAS TEST',
});
const recoveryInput = (): RecoveryInput => ({
  companyId,
  year: 2027,
  sourceYear: 2026,
  actor: { role: 'manager', companyId },
  workspaceId: 2,
  strategy: { ...PRESERVE_STRATEGY },
  proof: proofPrefix + '0'.repeat(64),
  confirmation: 'RECUPERAR 2027 SOLO TEST',
});
const sourceFake: AnnualWorkspaceRecord = {
  id: 1, companyId, year: 2026, sourceYear: null,
  status: 'open', storage: 'base', strategy: { ...PRESERVE_STRATEGY },
};
const targetFake: AnnualWorkspaceRecord = {
  ...sourceFake, id: 2, year: 2027, sourceYear: 2026, storage: 'namespace',
};
const forgedContext: TypedContext = {
  companyId, sourceId: sourceFake.id, sourceYear: 2026,
  targetId: targetFake.id, targetYear: 2027,
};
const expectBeforePool = () => {
  expect(mocks.pool).not.toHaveBeenCalled();
  expect(mocks.getConnection).not.toHaveBeenCalled();
};
const expectBeforeConnection = () => {
  expect(mocks.pool).toHaveBeenCalled();
  expect(mocks.getConnection).not.toHaveBeenCalled();
};

beforeEach(() => {
  process.env.DATABASE_URL = 'mysql://127.0.0.1:3307/isge_annual_test';
  vi.clearAllMocks();
  Object.assign(mocks.fakePool.pool.config.connectionConfig, {
    host: '127.0.0.1', port: 3307, database: 'isge_annual_test', socketPath: undefined,
  });
});
afterEach(() => {
  if (databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = databaseUrl;
});

describe('persisted annual recovery TEST input barriers', () => {
  it.each([
    ['REVIEW', 'mysql://127.0.0.1:3307/isge_annual_review', /TEST local/],
    ['production host', 'mysql://production.invalid:3307/isge_annual_test', /TEST local/],
    ['production port', 'mysql://127.0.0.1:3306/isge_annual_test', /TEST local/],
    ['connection parameters', 'mysql://127.0.0.1:3307/isge_annual_test?host=production.invalid', /parámetros/],
    ['connection fragment', 'mysql://127.0.0.1:3307/isge_annual_test#override', /fragmentos/],
  ] as const)('rejects %s in review and recovery before pool access', async (_label, url, message) => {
    process.env.DATABASE_URL = url;
    await expect(reviewPersistedAnnualRecoveryInTest(reviewInput())).rejects.toThrow(message);
    await expect(recoverPersistedAnnualPreparationInTest(recoveryInput())).rejects.toThrow(message);
    expectBeforePool();
  });

  it('rejects company 90001 in both persisted entry points before pool access', async () => {
    await expect(reviewPersistedAnnualRecoveryInTest({ ...reviewInput(), companyId: 90001 })).rejects.toThrow(/sintéticos/);
    await expect(recoverPersistedAnnualPreparationInTest({ ...recoveryInput(), companyId: 90001 })).rejects.toThrow(/sintéticos/);
    expectBeforePool();
  });

  it.each([
    ['foreign manager', { role: 'manager', companyId: 998752002 }],
    ['process leader', { role: 'process_manager', companyId }],
  ] satisfies Array<[string, AnnualActor]>)('rejects a %s in both persisted entry points before pool access', async (_label, actor) => {
    await expect(reviewPersistedAnnualRecoveryInTest({ ...reviewInput(), actor })).rejects.toThrow(/Solo Gerencia/);
    await expect(recoverPersistedAnnualPreparationInTest({ ...recoveryInput(), actor })).rejects.toThrow(/Solo Gerencia/);
    expectBeforePool();
  });

  it.each([
    [2025, 2027], [2026, 2028], [2027, 2028],
  ])('rejects unsupported source %i and target %i before pool access', async (sourceYear, targetYear) => {
    await expect(reviewPersistedAnnualRecoveryInTest({ ...reviewInput(), sourceYear, targetYear })).rejects.toThrow(/origen2026\/destino2027/);
    await expect(recoverPersistedAnnualPreparationInTest({ ...recoveryInput(), sourceYear, year: targetYear })).rejects.toThrow(/origen2026\/destino2027/);
    expectBeforePool();
  });

  it.each(['REVISAR REFERENCIAS TIPADAS TEST', 'RECUPERAR 2027 SOLO TEST', '', undefined])(
    'requires the exact persisted review confirmation, rejecting %s before pool access', async confirmation => {
      const input = { ...reviewInput(), confirmation } as PersistedTypedInput;
      await expect(reviewPersistedAnnualRecoveryInTest(input)).rejects.toThrow(/Confirmación persistida TEST exacta/);
      expectBeforePool();
    },
  );

  it.each(['RECUPERAR 2027', 'RECUPERAR 2027 SOLO TEST ', '', undefined])(
    'requires the exact TEST recovery confirmation, rejecting %s before borrowing a connection', async confirmation => {
      const input = { ...recoveryInput(), confirmation } as RecoveryInput;
      await expect(recoverPersistedAnnualPreparationInTest(input)).rejects.toThrow(/confirmación exacta RECUPERAR 2027 SOLO TEST/);
      // The persisted lane validates the effective pool before the recovery contract.
      expectBeforeConnection();
    },
  );

  it.each([
    ['untagged public hash', '0'.repeat(64)],
    ['short hash', proofPrefix + '0'.repeat(63)],
    ['long hash', proofPrefix + '0'.repeat(65)],
    ['non-hex hash', proofPrefix + 'g'.repeat(64)],
    ['uppercase hash', proofPrefix + 'A'.repeat(64)],
    ['prefix only', proofPrefix],
    ['empty proof', ''],
    ['missing proof', undefined],
  ])('rejects %s before borrowing a connection', async (_label, proof) => {
    const input = { ...recoveryInput(), proof } as RecoveryInput;
    await expect(recoverPersistedAnnualPreparationInTest(input)).rejects.toThrow(/diagnóstico vigente y confirmación exacta/);
    expectBeforeConnection();
  });
});

describe('persisted annual recovery TEST effective-pool barriers', () => {
  it.each([
    ['REVIEW database', { database: 'isge_annual_review' }],
    ['production host', { host: 'production.invalid' }],
    ['production port', { port: 3306 }],
    ['socket override', { socketPath: '/tmp/mysql.sock' }],
  ])('rejects %s despite the safe URL before getConnection', async (_label, config) => {
    Object.assign(mocks.fakePool.pool.config.connectionConfig, config);
    await expect(reviewPersistedAnnualRecoveryInTest(reviewInput())).rejects.toThrow(/Destino efectivo del pool no es TEST/);
    await expect(recoverPersistedAnnualPreparationInTest(recoveryInput())).rejects.toThrow(/Destino efectivo del pool no es TEST/);
    expectBeforeConnection();
  });

  it('admits the exact review input only as far as the connection-blocking spy', async () => {
    await expect(reviewPersistedAnnualRecoveryInTest(reviewInput())).rejects.toThrow(/TEST_CONNECTION_BLOCKED/);
    expect(mocks.pool).toHaveBeenCalled();
    expect(mocks.getConnection).toHaveBeenCalledTimes(1);
  });

  it('admits the exact TEST recovery input only as far as the connection-blocking spy', async () => {
    await expect(recoverPersistedAnnualPreparationInTest(recoveryInput())).rejects.toThrow(/TEST_CONNECTION_BLOCKED/);
    expect(mocks.pool).toHaveBeenCalled();
    expect(mocks.getConnection).toHaveBeenCalledTimes(1);
  });
});

describe('public recovery and copy cannot adopt the TEST capability', () => {
  it.each(['RECUPERAR 2027', 'RECUPERAR 2027 SOLO TEST'])(
    'rejects a tagged TEST proof in public recovery with confirmation %s before pool access', async confirmation => {
      await expect(recoverAnnualPreparation({ ...recoveryInput(), confirmation })).rejects.toThrow(/diagnóstico vigente y confirmación exacta RECUPERAR 2027/);
      expectBeforePool();
    },
  );

  it('rejects a forged context in new-year copy before SQL', async () => {
    const c = { query: vi.fn() } as unknown as Parameters<typeof copyWorkspaceRows>[0];
    await expect(copyWorkspaceRows(c, sourceFake, targetFake, 'new-year', forgedContext)).rejects.toThrow(/Contexto tipado no validado/);
    expect(c.query).not.toHaveBeenCalled();
    expectBeforePool();
  });

  it('rejects a typed context in snapshot copy before SQL', async () => {
    const c = { query: vi.fn() } as unknown as Parameters<typeof copyWorkspaceRows>[0];
    await expect(copyWorkspaceRows(c, sourceFake, targetFake, 'snapshot', forgedContext)).rejects.toThrow(/Contexto tipado TEST no autoriza snapshots/);
    expect(c.query).not.toHaveBeenCalled();
    expectBeforePool();
  });
});
