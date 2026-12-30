import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolConnection } from 'mysql2/promise';
const mocks=vi.hoisted(()=>({rows:vi.fn()}));
vi.mock('../annual/store',()=>({annualRows:mocks.rows}));
vi.mock('../annual/migration',()=>({companyOwnershipPredicate:(w:any,table:string)=>`scoped_${table}=${w.companyId}`}));
import { inspectLegacyOwnershipConflicts, MAX_OWNERSHIP_CONFLICTS } from '../annual/ownershipDiagnostic';

const source:any={id:71,companyId:91,year:2026,sourceYear:null,status:'open',storage:'base',strategy:{}};
const connection={} as PoolConnection;
const row=(overrides:Record<string,unknown>={})=>({recordId:801,referenceId:44,recordLabel:'Coordinación de prueba',canonicalCompanyId:91,legacyCompanyId:91,characterizationId:44,canonicalProcessId:12,canonicalProcessName:'Proceso de caracterización',legacyProcessId:44,legacyProcessName:'Proceso heredado',...overrides});
beforeEach(()=>{mocks.rows.mockReset();mocks.rows.mockResolvedValue([]);});
describe('annual ownership diagnostic (SELECT-only evidence)',()=>{
  it('returns both same-company interpretations without choosing an owner',async()=>{
    mocks.rows.mockResolvedValueOnce([row()]);
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    expect(result).toEqual({truncated:false,conflicts:[{table:'processParticipants',recordId:801,referenceId:44,recordLabel:'Coordinación de prueba',candidates:[{kind:'characterization',processId:12,processName:'Proceso de caracterización',characterizationId:44,inSelectedCompany:true},{kind:'legacy-process',processId:44,processName:'Proceso heredado',characterizationId:null,inSelectedCompany:true}]}]});
    expect(result.conflicts[0]).not.toHaveProperty('selectedOwner');
  });
  it.each(['canonical','legacy'])('withholds foreign %s names, IDs and the ambiguous row label/reference even if returned by a faulty adapter',async(side)=>{
    const input=side==='canonical'?row({canonicalCompanyId:92,canonicalProcessName:'SECRET FOREIGN CANONICAL',canonicalProcessId:9901,characterizationId:9902,recordLabel:'SECRET ROW'}):row({legacyCompanyId:92,legacyProcessName:'SECRET FOREIGN LEGACY',legacyProcessId:9903,recordLabel:'SECRET ROW'});
    mocks.rows.mockResolvedValueOnce([input]);
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    const conflict=result.conflicts[0];
    expect(conflict.referenceId).toBeNull(); expect(conflict.recordLabel).toBeNull();
    expect(conflict.candidates[side==='canonical'?0:1]).toMatchObject({inSelectedCompany:false,processId:null,processName:null,characterizationId:null});
    expect(conflict.candidates[side==='canonical'?1:0].inSelectedCompany).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|9901|9902|9903|CompanyId/);
  });
  it('treats unknown ownership as unconfirmed, not as a same-company record',async()=>{
    mocks.rows.mockResolvedValueOnce([row({canonicalCompanyId:null,legacyCompanyId:null})]);
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    expect(result.conflicts[0].candidates.every(c=>!c.inSelectedCompany&&c.processId===null&&c.processName===null)).toBe(true);
    expect(result.conflicts[0]).toMatchObject({recordLabel:null,referenceId:null});
  });
  it('includes resources without retrieving descriptions or participant details',async()=>{
    mocks.rows.mockResolvedValueOnce([]).mockResolvedValueOnce([row({recordLabel:'Equipo de prueba'})]);
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    expect(result.conflicts[0]).toMatchObject({table:'processResources',recordLabel:'Equipo de prueba'});
    const sql=mocks.rows.mock.calls[1][1] as string;
    expect(sql).toContain('r.resourceName');
    expect(sql).not.toMatch(/r\.description|r\.participant|resourceElements|objective|responsibility|SELECT r\.\*/);
  });
  it('returns no conflicts and no truncation for unambiguous data',async()=>{
    expect(await inspectLegacyOwnershipConflicts(connection,source)).toEqual({conflicts:[],truncated:false});
  });
  it('caps the combined report, sorts by table and record, and declares omitted conflicts',async()=>{
    mocks.rows.mockResolvedValueOnce(Array.from({length:MAX_OWNERSHIP_CONFLICTS+1},(_,i)=>row({recordId:1000-i}))).mockResolvedValueOnce([row({recordId:2})]);
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    expect(result.truncated).toBe(true); expect(result.conflicts).toHaveLength(MAX_OWNERSHIP_CONFLICTS);
    expect(result.conflicts.every(r=>r.table==='processParticipants')).toBe(true);
    expect(result.conflicts.map(r=>r.recordId)).toEqual([...result.conflicts.map(r=>r.recordId)].sort((a,b)=>a-b));
  });
  it('also marks overflow when each individual table is below the cap',async()=>{
    mocks.rows.mockResolvedValueOnce(Array.from({length:12},(_,i)=>row({recordId:i+1}))).mockResolvedValueOnce(Array.from({length:12},(_,i)=>row({recordId:i+1})));
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    expect(result.truncated).toBe(true); expect(result.conflicts).toHaveLength(MAX_OWNERSHIP_CONFLICTS);
  });
  it('keeps the blocker record first even outside the initial ID order or in the second table',async()=>{
    mocks.rows.mockResolvedValueOnce(Array.from({length:21},(_,i)=>row({recordId:i+1}))).mockResolvedValueOnce([row({recordId:900})]);
    const result=await inspectLegacyOwnershipConflicts(connection,source,{table:'processResources',recordId:900});
    expect(result.truncated).toBe(true); expect(result.conflicts).toHaveLength(MAX_OWNERSHIP_CONFLICTS);
    expect(result.conflicts[0]).toMatchObject({table:'processResources',recordId:900});
    const [,sql,args]=mocks.rows.mock.calls[1];
    expect(sql).toContain('ORDER BY (r.id=?) DESC,r.id LIMIT 21'); expect(args.at(-1)).toBe(900);
    expect(sql.match(/\?/g)?.length).toBe(args.length);
    expect(mocks.rows.mock.calls[0][1]).toContain('ORDER BY r.id LIMIT 21');
  });
  it('uses only two bounded SELECTs with the existing tenant predicate and SQL-level masking',async()=>{
    await inspectLegacyOwnershipConflicts(connection,source);
    expect(mocks.rows).toHaveBeenCalledTimes(2);
    for (const [c,sql,args] of mocks.rows.mock.calls){
      expect(c).toBe(connection); expect(sql).toMatch(/^SELECT /);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP|TRUNCATE)\b/);
      expect(sql).toContain('c.processId<>p.id'); expect(sql).toContain('ORDER BY r.id LIMIT 21');
      expect(sql).toMatch(/WHERE scoped_process(Participants|Resources)=91/);
      expect(sql).toContain('CASE WHEN cp.companyId=? AND p.companyId=? THEN r.processCharacterizationId ELSE NULL END');
      expect(sql.match(/\?/g)?.length).toBe(args.length); expect(args.every((id:number)=>id===source.companyId)).toBe(true);
    }
  });
  it('selects the source namespace rather than base data when the source is an annual snapshot',async()=>{
    await inspectLegacyOwnershipConflicts(connection,{...source,storage:'namespace',year:2027});
    for (const [,sql] of mocks.rows.mock.calls){
      expect(sql).toContain('`aw_71_processCharacterizations`'); expect(sql).toContain('`aw_71_processes`');
      expect(sql).not.toMatch(/FROM `processParticipants`|FROM `processResources`|JOIN `processes`/);
    }
  });
  it('rejects an invalid company before executing any query',async()=>{
    await expect(inspectLegacyOwnershipConflicts(connection,{...source,companyId:NaN})).rejects.toThrow('Empresa inválida');
    expect(mocks.rows).not.toHaveBeenCalled();
  });
  it('propagates read errors to the diagnostic boundary instead of claiming an empty valid report',async()=>{
    mocks.rows.mockRejectedValueOnce(new Error('Synthetic adapter failure'));
    await expect(inspectLegacyOwnershipConflicts(connection,source)).rejects.toThrow('Synthetic adapter failure');
  });
  it('normalizes missing labels and rejects invalid numeric references without manufacturing IDs',async()=>{
    mocks.rows.mockResolvedValueOnce([row({recordLabel:' ',referenceId:0,canonicalProcessId:NaN,characterizationId:null,canonicalProcessName:null})]);
    const result=await inspectLegacyOwnershipConflicts(connection,source);
    expect(result.conflicts[0]).toMatchObject({recordLabel:null,referenceId:null});
    expect(result.conflicts[0].candidates[0]).toMatchObject({processId:null,processName:null,characterizationId:null});
  });
});
