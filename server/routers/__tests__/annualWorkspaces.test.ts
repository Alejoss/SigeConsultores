import { describe, expect, it, vi, beforeEach } from 'vitest';
vi.mock('../../annual/requestScope',()=>({runInAnnualRequestScope:vi.fn(async(_options,operation)=>operation())}));
// SQL identity hydration has dedicated integration coverage. Keep pure policy
// checks real here so the mocked annual store never receives a forbidden call.
vi.mock('../../_core/teamAccessPolicy', async importOriginal => {
  const actual = await importOriginal<typeof import('../../_core/teamAccessPolicy')>();
  return { ...actual, hydrateTeamAccessContext: async (ctx:any,opts:any) => {
    const leader=ctx.processLeader;
    const module=opts.path?actual.resolveTeamAccessModule(opts.path,opts.rawInput):undefined;
    const policy=leader?actual.buildTeamAccessPolicy({companyId:leader.companyId,accountId:leader.processLeaderId,ownProcessId:leader.processId,companyProcessIds:[leader.processId]}):undefined;
    const cloned={...ctx,requestMode:opts.mode,teamAccessModule:module,teamAccessPolicy:policy};
    if(module)actual.assertModuleAccess(cloned,module,opts.mode);
    return cloned;
  }};
});
vi.mock('../../annual/store',()=>({
  BASE_YEAR:2026,listWorkspaces:vi.fn(async()=>[]),getAnnualOverview:vi.fn(async()=>({trainingOrigins:{100:2026}})),
  createAnnualWorkspace:vi.fn(async(input)=>({id:5,...input})),incorporateApprovedProcess:vi.fn(async()=>({alreadyIncorporated:false})),
  closeAnnualWorkspace:vi.fn(async()=>({status:'closed'})),listHistoricalPendings:vi.fn(async()=>({sourceYear:2026,items:[]})),
}));
vi.mock('../../annual/recovery',()=>({reviewAnnualPreparation:vi.fn(async()=>({workspaceId:5,canRecover:false,blockers:['Revisión necesaria']})),recoverAnnualPreparation:vi.fn(async()=>({id:5,year:2027,status:'open'}))}));
vi.mock('../../_core/companyPermissions',()=>({
  assertCompanyReadFromRawInput:vi.fn(async(ctx,getRawInput)=> { const input=await getRawInput(); if(ctx.user?.role!=='admin' && ctx.manager?.companyId!==input.companyId && ctx.processLeader?.companyId!==input.companyId) throw Error('Empresa prohibida'); }),
  assertCompanyPersonnelManagementFromRawInput:vi.fn(async(ctx,getRawInput)=> { const input=await getRawInput(); if(ctx.user?.role!=='admin' && ctx.manager?.companyId!==input.companyId) throw Error('Solo Gerencia'); }),
  assertCompanyManagementFromRawInput:vi.fn(),
}));
import { annualWorkspacesRouter } from '../annualWorkspaces';
import { closeAnnualWorkspace, createAnnualWorkspace } from '../../annual/store';
import { reviewAnnualPreparation, recoverAnnualPreparation } from '../../annual/recovery';
import { runInAnnualScope } from '../../annual/runtime';
const strategy={purpose:true,mission:true,vision:true,values:true,policy:true,strategicObjectives:true};
const ctx=(extra:any={})=>({req:{headers:{}},res:{},user:null,manager:null,processLeader:null,...extra}) as any;
beforeEach(()=>vi.clearAllMocks());
describe('annualWorkspaces fixed API',()=> {
  it('returns baseYear and trainingOrigins with read guard',async()=> {
    const caller=annualWorkspacesRouter.createCaller(ctx({manager:{companyId:1,managerEmail:'fixture@example.invalid'}}));
    expect(await caller.list({companyId:1})).toEqual({workspaces:[],baseYear:2026});
    expect(await caller.overview({companyId:1,year:2027})).toMatchObject({trainingOrigins:{100:2026}});
  });
  it('refuses anonymous identity, foreign company and coordinator annual management',async()=> {
    await expect(annualWorkspacesRouter.createCaller(ctx()).list({companyId:1})).rejects.toThrow();
    const manager=annualWorkspacesRouter.createCaller(ctx({manager:{companyId:2,managerEmail:'fixture@example.invalid'}}));
    await expect(manager.list({companyId:1})).rejects.toThrow();
    const leader=annualWorkspacesRouter.createCaller(ctx({processLeader:{companyId:1,processId:3,processLeaderId:4}}));
    await expect(leader.create({companyId:1,year:2027,sourceYear:2026,strategy})).rejects.toThrow(/Gerencia/);
    expect(createAnnualWorkspace).not.toHaveBeenCalled();
  });
  it('requires all six booleans and exact CERRAR year confirmation',async()=> {
    const caller=annualWorkspacesRouter.createCaller(ctx({user:{id:9,role:'admin',name:'Fixture'}}));
    await expect(caller.create({companyId:1,year:2027,sourceYear:2026,strategy:{purpose:true} as any})).rejects.toThrow();
    await expect(caller.close({companyId:1,year:2026,confirmation:'CERRAR 2026 '})).rejects.toThrow(/Confirmación/);
    expect(closeAnnualWorkspace).not.toHaveBeenCalled();
    expect(await caller.close({companyId:1,year:2026,confirmation:'CERRAR 2026'})).toEqual({status:'closed'});
    expect(closeAnnualWorkspace).toHaveBeenCalledWith(expect.objectContaining({actor:{role:'admin',accountId:9,name:'Fixture'}}));
  });
  it('rejects input company different from captured annual scope',async()=> {
    const caller=annualWorkspacesRouter.createCaller(ctx({user:{id:9,role:'admin'}}));
    await runInAnnualScope({id:5,companyId:2,year:2027,sourceYear:2026,status:'open',storage:'namespace',strategy},async()=> {
      await expect(caller.overview({companyId:1,year:2027})).rejects.toThrow(/distinta/);
    });
  });
  it.each([{}, {manager:{companyId:2}}, {processLeader:{companyId:1,processId:3,processLeaderId:4}}, {user:{id:9,role:'user'}}])('forbids diagnosis and recovery without same-company managerial authority: %j',async(identity)=> {
    const caller=annualWorkspacesRouter.createCaller(ctx(identity));
    await expect(caller.reviewPreparation({companyId:1,year:2027})).rejects.toThrow();
    await expect(caller.recoverPreparation({companyId:1,year:2027,workspaceId:5,sourceYear:2026,strategy,proof:'a'.repeat(64),confirmation:'RECUPERAR 2027'})).rejects.toThrow();
    expect(reviewAnnualPreparation).not.toHaveBeenCalled(); expect(recoverAnnualPreparation).not.toHaveBeenCalled();
  });
  it('diagnoses without creating or recovering and passes current manager identity',async()=> {
    const caller=annualWorkspacesRouter.createCaller(ctx({manager:{companyId:1,managerEmail:'fixture@example.invalid'}}));
    expect(await caller.reviewPreparation({companyId:1,year:2027})).toMatchObject({canRecover:false});
    expect(reviewAnnualPreparation).toHaveBeenCalledWith({companyId:1,year:2027,actor:{role:'manager',companyId:1,name:'fixture@example.invalid'}});
    expect(createAnnualWorkspace).not.toHaveBeenCalled(); expect(recoverAnnualPreparation).not.toHaveBeenCalled();
  });
  it('requires complete recovery payload and exact confirmation, then forwards only the explicit operation',async()=> {
    const caller=annualWorkspacesRouter.createCaller(ctx({user:{id:9,role:'admin',name:'Fixture'}}));
    const input={companyId:1,year:2027,workspaceId:5,sourceYear:2026,strategy,proof:'a'.repeat(64),confirmation:'RECUPERAR 2027'};
    await expect(caller.recoverPreparation({...input,confirmation:'RECUPERAR 2027 '})).rejects.toThrow(/Confirmación/);
    await expect(caller.recoverPreparation({...input,proof:''})).rejects.toThrow();
    await expect(caller.recoverPreparation({...input,strategy:{purpose:true} as any})).rejects.toThrow();
    expect(recoverAnnualPreparation).not.toHaveBeenCalled();
    expect(await caller.recoverPreparation(input)).toEqual({id:5,year:2027,status:'open'});
    expect(recoverAnnualPreparation).toHaveBeenCalledWith({...input,actor:{role:'admin',accountId:9,name:'Fixture'}});
    expect(createAnnualWorkspace).not.toHaveBeenCalled(); expect(closeAnnualWorkspace).not.toHaveBeenCalled();
  });
  it('checks header and captured annual company for both recovery operations',async()=> {
    const caller=annualWorkspacesRouter.createCaller(ctx({user:{id:9,role:'admin'},req:{headers:{'x-isge-company-id':'2'}}}));
    await expect(caller.reviewPreparation({companyId:1,year:2027})).rejects.toThrow(/header/);
    await expect(caller.recoverPreparation({companyId:1,year:2027,workspaceId:5,sourceYear:2026,strategy,proof:'a'.repeat(64),confirmation:'RECUPERAR 2027'})).rejects.toThrow(/header/);
    expect(reviewAnnualPreparation).not.toHaveBeenCalled(); expect(recoverAnnualPreparation).not.toHaveBeenCalled();
  });
});
