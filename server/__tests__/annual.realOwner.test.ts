import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({pool:vi.fn(()=>{throw new Error('No debe conectar');})}));
vi.mock('../db',()=>({getDatabasePool:mocks.pool}));
import { previewRealOwnerDecisions, recordRealOwnerDecisions } from '../annual/ownerResolution';
import { isRealOwnerContext, resolvedOwner } from '../annual/ownerContext';
const pick={table:'processParticipants' as const,rowId:12,referenceKind:'process' as const,confirmedProcessId:8,characterizationId:9};
const scope={companyId:4,sourceYear:2026,targetYear:2027,actor:{role:'manager',companyId:4}};
const choice={...pick,expectedReference:8,expectedRowHash:'0'.repeat(64),expectedTopologyHash:'0'.repeat(64)};
beforeEach(()=>vi.clearAllMocks());
describe('real annual owner authorization barriers',()=>{
  it.each([{role:'manager',companyId:5},{role:'processLeader',companyId:4}])('rejects unauthorized actor before any connection: %j',async actor=>{
    await expect(previewRealOwnerDecisions({...scope,actor,choices:[pick]})).rejects.toThrow(/Gerencia/);expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('does not let the TEST confirmation authorize real registration',async()=>{
    await expect(recordRealOwnerDecisions({...scope,confirmation:'REVISAR REFERENCIAS TIPADAS TEST',choices:[choice]})).rejects.toThrow(/Confirmación real/);expect(mocks.pool).not.toHaveBeenCalled();
  });
  it.each([[],[pick,pick]])('rejects empty or repeated choices before connecting: %j',async choices=>{
    await expect(previewRealOwnerDecisions({...scope,choices})).rejects.toThrow();expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('rejects invalid hashes before registration',async()=>{
    await expect(recordRealOwnerDecisions({...scope,confirmation:'REGISTRAR PROPIETARIOS 2027',choices:[{...choice,expectedRowHash:'bad'}]})).rejects.toThrow(/Hash/);expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('rejects other years before connecting',async()=>{
    await expect(previewRealOwnerDecisions({...scope,targetYear:2028,choices:[pick]})).rejects.toThrow(/2026/);expect(mocks.pool).not.toHaveBeenCalled();
  });
  it('cannot forge a real capability from public identifiers',()=>{
    const fake={companyId:4,sourceId:1,sourceYear:2026,targetId:2,targetYear:2027};expect(isRealOwnerContext(fake)).toBe(false);
    expect(()=>resolvedOwner(fake,'processParticipants',{id:12,processCharacterizationId:8})).toThrow(/no validado/);
  });
});
