import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnualWorkspaceRecord } from '../annual/store';
import type { TypedContext, TypedInput } from '../annual/ownerResolutionTest';

const mocks=vi.hoisted(()=>({pool:vi.fn(()=>{throw new Error('La prueba no debe obtener conexiones');})}));
vi.mock('../db',()=>({getDatabasePool:mocks.pool}));
import { assertSyntheticTestDatabase, assertEffectiveTestPool, resolvedOwner, withTypedTestReview, recordTypedOwnersInTest, withPersistedTypedTestReview, ensureTypedOwnershipTableInTest } from '../annual/ownerResolutionTest';
import { getTableConfig } from 'drizzle-orm/mysql-core';
import { annualOwnerResolutions } from '../../drizzle/schema';
import { BUSINESS_TABLE_NAMES, namespaceTable } from '../annual/manifest';
import { processRows, validateAnnualDependencies, validateNewYearCopy } from '../annual/migration';
import { collectAnnualParticipantDependencies } from '../annual/participantDependencies';
import { reviewTypedAnnualPreparationInTest } from '../annual/recovery';

const databaseUrl=process.env.DATABASE_URL;
const companyId=998752001;
const workspace:AnnualWorkspaceRecord={id:1,companyId,year:2026,sourceYear:null,status:'open',storage:'base',strategy:{purpose:true,mission:true,vision:true,values:true,policy:true,strategicObjectives:true}};
const target:AnnualWorkspaceRecord={...workspace,id:2,year:2027,sourceYear:2026,storage:'namespace'};
const fakeContext:TypedContext={companyId,sourceId:1,sourceYear:2026,targetId:2,targetYear:2027};
const input=():TypedInput=>({companyId,sourceYear:2026,targetYear:2027,actor:{role:'manager',companyId},confirmation:'REVISAR REFERENCIAS TIPADAS TEST',choices:[{table:'processParticipants',rowId:998752031,expectedReference:998752012,expectedRowHash:'0'.repeat(64),expectedTopologyHash:'0'.repeat(64),referenceKind:'process',confirmedProcessId:998752012,characterizationId:998752021}]});

beforeEach(()=>{process.env.DATABASE_URL='mysql://127.0.0.1:3307/isge_annual_test';vi.clearAllMocks();});
afterEach(()=>{if(databaseUrl===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=databaseUrl;});

describe('internal annual owner resolution TEST barriers',()=>{
  it.each([
    'mysql://127.0.0.1:3307/isge_annual_review',
    'mysql://127.0.0.1:3306/isge_annual_test',
    'mysql://production.invalid:3307/isge_annual_test',
    'mysql://127.0.0.1:3307/isge_annual_test?host=production.invalid',
    'mysql://127.0.0.1:3307/isge_annual_test#override',
  ])('rejects every unauthorized connection before borrowing a pool: %s',url=>{
    expect(()=>assertSyntheticTestDatabase(url)).toThrow();expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('verifies the effective pool rather than only its URL',()=>{
    expect(()=>assertEffectiveTestPool({host:'127.0.0.1',port:3307,database:'isge_annual_test'})).not.toThrow();
    expect(()=>assertEffectiveTestPool({host:'127.0.0.1',port:3307,database:'isge_annual_test',socketPath:'/tmp/mysql.sock'})).toThrow();
    expect(()=>assertEffectiveTestPool({host:'production.invalid',port:3307,database:'isge_annual_test'})).toThrow();
  });
  it('rejects actual company identifiers before any connection',async()=>{
    await expect(withTypedTestReview({...input(),companyId:90001},async()=>null)).rejects.toThrow(/sintéticos/);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('does not let a process head or foreign manager create decisions',async()=>{
    for(const actor of [{role:'process_manager',companyId},{role:'manager',companyId:998752002}] as any[]){
      await expect(withTypedTestReview({...input(),actor},async()=>null)).rejects.toThrow();
    }
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('rejects copied or invented context in all pure integrated consumers',()=>{
    const row={id:998752031,processCharacterizationId:998752012};
    const data=new Map([['processParticipants',[row]]]);
    expect(()=>resolvedOwner(fakeContext,'processParticipants',row)).toThrow(/no validado/);
    expect(()=>processRows(data,'processParticipants',998752012,fakeContext)).toThrow(/no validado/);
    expect(()=>validateAnnualDependencies(data,new Map(),new Map(),undefined,{context:fakeContext,workspace})).toThrow(/no validado/);
    expect(()=>collectAnnualParticipantDependencies(data,data,data,undefined,{context:fakeContext,source:workspace,target})).toThrow(/no validado/);
  });
  it('the original new-year validator refuses forged context before SQL',async()=>{
    const connection={query:vi.fn()} as any;
    await expect(validateNewYearCopy(connection,workspace,target,undefined,new Set(),fakeContext)).rejects.toThrow(/no validado/);
    expect(connection.query).not.toHaveBeenCalled();expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('does not expose a valid typed review against REVIEW or production',async()=>{
    process.env.DATABASE_URL='mysql://127.0.0.1:3307/isge_annual_review';
    await expect(reviewTypedAnnualPreparationInTest(input())).rejects.toThrow(/TEST local/);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('requires exact confirmation and the supported year pair before connecting',async()=>{
    await expect(withTypedTestReview({...input(),confirmation:'RECUPERAR 2027'},async()=>null)).rejects.toThrow(/Confirmación/);
    await expect(withTypedTestReview({...input(),targetYear:2028},async()=>null)).rejects.toThrow(/origen2026/);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
});

describe('persisted annual owner resolution TEST barriers',()=>{
  const persisted=()=>({companyId,sourceYear:2026,targetYear:2027,actor:{role:'manager' as const,companyId},confirmation:'REVISAR DECISIONES PERSISTIDAS TEST'});
  it('rejects real identifiers in writer and loader before any pool access',async()=>{
    await expect(recordTypedOwnersInTest({...input(),companyId:90001})).rejects.toThrow(/sintéticos/);
    await expect(withPersistedTypedTestReview({...persisted(),companyId:90001},async()=>null)).rejects.toThrow(/sintéticos/);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('refuses REVIEW for explicit DDL, metadata write and persistent read',async()=>{
    process.env.DATABASE_URL='mysql://127.0.0.1:3307/isge_annual_review';
    await expect(ensureTypedOwnershipTableInTest()).rejects.toThrow(/TEST local/);
    await expect(recordTypedOwnersInTest(input())).rejects.toThrow(/TEST local/);
    await expect(withPersistedTypedTestReview(persisted(),async()=>null)).rejects.toThrow(/TEST local/);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('requires the separate persistent confirmation and supported years',async()=>{
    await expect(withPersistedTypedTestReview({...persisted(),confirmation:'REVISAR REFERENCIAS TIPADAS TEST'},async()=>null)).rejects.toThrow(/Confirmación/);
    await expect(withPersistedTypedTestReview({...persisted(),targetYear:2028},async()=>null)).rejects.toThrow(/origen2026/);
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('rejects unauthorized or foreign actors in both persistent operations',async()=>{
    for(const actor of [{role:'process_manager',companyId},{role:'manager',companyId:998752002}] as any[]){
      await expect(recordTypedOwnersInTest({...input(),actor})).rejects.toThrow();
      await expect(withPersistedTypedTestReview({...persisted(),actor},async()=>null)).rejects.toThrow();
    }
    expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('keeps canonical metadata outside annual business copies with exact unique identity',()=>{
    const config=getTableConfig(annualOwnerResolutions);
    expect(config.name).toBe('annualOwnerResolutions');
    expect(config.columns).toHaveLength(19);
    expect(config.uniqueConstraints).toHaveLength(1);
    expect(config.uniqueConstraints[0].columns.map(column=>column.name)).toEqual(['companyId','sourceWorkspaceId','targetWorkspaceId','tableName','rowId']);
    expect(config.foreignKeys).toHaveLength(0);
    expect(BUSINESS_TABLE_NAMES).not.toContain(config.name);
    expect(()=>namespaceTable(10,config.name)).toThrow();
  });
});
