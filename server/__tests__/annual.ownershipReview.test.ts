import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';
const mocks=vi.hoisted(()=>({rows:vi.fn(),validate:vi.fn(),details:vi.fn(),source:vi.fn(),begin:vi.fn(),rollback:vi.fn(),lease:vi.fn(),copy:vi.fn(),ddl:vi.fn(),manager:vi.fn()}));
vi.mock('../annual/migration',()=>({annualHash:()=> 'a'.repeat(64),copyWorkspaceRows:mocks.copy,prepareNamespace:mocks.ddl,validateNewYearCopy:mocks.validate}));
vi.mock('../annual/ownershipDiagnostic',()=>({inspectLegacyOwnershipConflicts:mocks.details}));
vi.mock('../annual/store',()=>({annualRows:mocks.rows,workspaceOnConnection:mocks.source,assertAnnualManager:mocks.manager,BASE_YEAR:2026,PRESERVE_STRATEGY:{purpose:true,mission:true,vision:true,values:true,policy:true,strategicObjectives:true},validateStrategy:()=>{}}));
vi.mock('../annual/lease',()=>({withAnnualCompanyLease:mocks.lease}));
vi.mock('../annual/runtime',()=>({withoutAnnualScope:(f:()=>unknown)=>f()}));
import { reviewAnnualPreparation, recoverAnnualPreparation } from '../annual/recovery';
const strategy={purpose:true,mission:true,vision:true,values:true,policy:true,strategicObjectives:true};
const scope={companyId:91,year:2027,actor:{role:'manager',companyId:91}};
const row={id:71,companyId:91,year:2027,sourceYear:2026,status:'preparing',storage:'namespace',manifestVersion:1,closedAt:null,closedByJson:null,strategyJson:JSON.stringify(strategy)};
const conflictMessage='Propietario de caracterización ambiguo en processParticipants, id 801; requiere resolución explícita';
const source={id:70,companyId:91,year:2026,status:'open',storage:'base',sourceYear:null,strategy};
const details={conflicts:[{table:'processParticipants',recordId:801,referenceId:44,recordLabel:'Puesto sintético',candidates:[]}],truncated:false};
beforeEach(()=>{
  vi.clearAllMocks();
  mocks.rows.mockImplementation(async(_c:unknown,sql:string)=>sql.startsWith('SELECT * FROM annualWorkspaces')?[row]:[]);
  mocks.lease.mockImplementation(async(_id:number,f:(c:any)=>unknown)=>f({beginTransaction:mocks.begin,rollback:mocks.rollback}));
  mocks.source.mockResolvedValue(source); mocks.validate.mockResolvedValue({original:new Map()}); mocks.details.mockResolvedValue(details);
  mocks.manager.mockImplementation((actor:any,companyId:number)=>{if(actor.role!=='admin'&&(actor.role!=='manager'||actor.companyId!==companyId))throw new TRPCError({code:'FORBIDDEN',message:'Solo Gerencia'});});
});
describe('ownership evidence in annual preparation review',()=>{
  it('enriches the exact original blocker but leaves proof null and recovery disabled',async()=>{
    mocks.validate.mockRejectedValue(new TRPCError({code:'PRECONDITION_FAILED',message:conflictMessage}));
    const review=await reviewAnnualPreparation(scope);
    expect(review).toMatchObject({canRecover:false,proof:null,blockers:[conflictMessage],ownershipConflicts:details.conflicts,ownershipConflictsTruncated:false,strategy});
    expect(mocks.details).toHaveBeenCalledWith(expect.anything(),source,{table:'processParticipants',recordId:801});
    expect(mocks.rollback).toHaveBeenCalledTimes(1); expect(mocks.copy).not.toHaveBeenCalled(); expect(mocks.ddl).not.toHaveBeenCalled();
  });
  it('returns empty added fields for a successful review without performing extra ownership queries',async()=>{
    const review=await reviewAnnualPreparation(scope);
    expect(review).toMatchObject({canRecover:true,proof:'a'.repeat(64),ownershipConflicts:[],ownershipConflictsTruncated:false});
    expect(mocks.details).not.toHaveBeenCalled(); expect(mocks.rollback).toHaveBeenCalledTimes(1);
  });
  it('keeps unrelated validation blockers and never substitutes an ownership explanation',async()=>{
    mocks.validate.mockRejectedValue(new TRPCError({code:'PRECONDITION_FAILED',message:'Dependencia faltante en operationalFindings'}));
    const review=await reviewAnnualPreparation(scope);
    expect(review).toMatchObject({canRecover:false,proof:null,blockers:['Dependencia faltante en operationalFindings'],ownershipConflicts:[]});
    expect(mocks.details).not.toHaveBeenCalled();
  });
  it('keeps the original blocker when detail reading fails and never exposes internal query information',async()=>{
    mocks.validate.mockRejectedValue(new TRPCError({code:'PRECONDITION_FAILED',message:conflictMessage}));
    mocks.details.mockRejectedValue(new Error('SELECT private_name FROM secret_host token=SECRET'));
    const review=await reviewAnnualPreparation(scope);
    expect(review.canRecover).toBe(false); expect(review.proof).toBeNull(); expect(review.blockers[0]).toBe(conflictMessage);
    expect(review.blockers[1]).toMatch(/No se pudo ampliar.*bloqueo se mantiene/);
    expect(JSON.stringify(review)).not.toMatch(/SELECT|private_name|secret_host|token=|SECRET/);
    expect(mocks.rollback).toHaveBeenCalledTimes(1);
  });
  it('rejects explicit recovery while the ownership guard is present before any copy or DDL',async()=>{
    mocks.validate.mockRejectedValue(new TRPCError({code:'PRECONDITION_FAILED',message:conflictMessage}));
    await expect(recoverAnnualPreparation({...scope,workspaceId:71,sourceYear:2026,strategy,proof:'a'.repeat(64),confirmation:'RECUPERAR 2027'})).rejects.toThrow(conflictMessage);
    expect(mocks.copy).not.toHaveBeenCalled(); expect(mocks.ddl).not.toHaveBeenCalled(); expect(mocks.rollback).toHaveBeenCalledTimes(1);
  });
  it.each([{role:'processLeader',companyId:91},{role:'manager',companyId:92}])('checks current permissions before accessing any diagnostic data for %j',async(actor)=>{
    await expect(reviewAnnualPreparation({...scope,actor})).rejects.toThrow('Solo Gerencia');
    expect(mocks.rows).not.toHaveBeenCalled(); expect(mocks.details).not.toHaveBeenCalled(); expect(mocks.lease).not.toHaveBeenCalled();
  });
  it('propagates truncation without turning partial evidence into a recovery proof',async()=>{
    mocks.validate.mockRejectedValue(new TRPCError({code:'PRECONDITION_FAILED',message:conflictMessage}));
    mocks.details.mockResolvedValue({...details,truncated:true});
    expect(await reviewAnnualPreparation(scope)).toMatchObject({canRecover:false,proof:null,ownershipConflictsTruncated:true});
  });
});
