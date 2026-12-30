import { describe, expect, it, vi } from 'vitest';
import type { AnnualDataset, AnnualRow } from '../annual/migration';
import type { AnnualWorkspaceRecord } from '../annual/store';
import { annualHash, validateAnnualDependencies } from '../annual/migration';
import { collectAnnualParticipantDependencies } from '../annual/participantDependencies';
import { allHistoricalScalarReferences, allowsHistoricalScalarReference, historicalScalarReferencesForRow, validateHistoricalScalarReferences } from '../annual/historicalScalarReferences';
import type { HistoricalScalarInput } from '../annual/historicalScalarReferences';
const source: AnnualWorkspaceRecord = { id:101,companyId:77,year:2026,sourceYear:null,status:'open',storage:'base',strategy:{purpose:true,mission:true,vision:true,values:true,policy:true,strategicObjectives:true} };
const target: AnnualWorkspaceRecord = {...source,id:102,year:2027,sourceYear:2026,storage:'namespace'};
const data=(entries:Record<string,AnnualRow[]>={}):AnnualDataset=>new Map(Object.entries(entries));
function fixture(existing=false) {
 const original=data({processes:[{id:11,companyId:77}],processCharacterizations:[{id:301,processId:11}],processResources:[{id:1,processCharacterizationId:301,participantId:900,resourceName:'EPP',resourceElements:'Línea uno\nLínea dos'}],audits:[{id:700,companyId:77}],operationalFindings:[{id:701,companyId:77,sourceType:'audit',sourceId:700}],linkedCommitments:[{id:2,companyId:77,processId:901,sourceType:'audit_finding',sourceId:701,sourceSubId:701,title:'Original íntegro',status:'pending'}]});
 const destination=structuredClone(original);
 const selected=existing?data():data({processResources:destination.get('processResources')!,linkedCommitments:destination.get('linkedCommitments')!});
 const loadLineage=vi.fn(async(table:string,id:number)=>[{id:table==='processResources'?800:801,workspaceId:102,tableName:table,entityId:id,sourceWorkspaceId:101,sourceYear:2026,sourceTableName:table,sourceEntityId:id,sourceHash:annualHash(original.get(table)!.find(r=>r.id===id)),destinationHash:annualHash(destination.get(table)!.find(r=>r.id===id)),reason:'new-year',referenceJson:JSON.stringify({keep:'existing metadata'})}]);
 const input:HistoricalScalarInput={companyId:77,source,target,sourceData:original,destination,selected,hash:annualHash,loadOrigin:vi.fn(async()=>({workspace:source,data:original})),loadLineage,parentExists:vi.fn(async()=>false)};
 return {input,original,destination,selected,resource:destination.get('processResources')![0],commitment:destination.get('linkedCommitments')![0]};
}
describe('exact historical scalar references',()=> {
 it('certifies both literal missing pairs without changing source, destination or selected data',async()=> {
  const f=fixture(),before=annualHash([f.original,f.destination,f.selected].map(d=>Array.from(d)));
  const proof=await validateHistoricalScalarReferences(f.input);
  expect(allHistoricalScalarReferences(proof)).toHaveLength(2);
  expect(allowsHistoricalScalarReference(proof,'processResources',f.resource,'participantId','processParticipants',900)).toBe(true);
  expect(allowsHistoricalScalarReference(proof,'linkedCommitments',f.commitment,'processId','processes',901)).toBe(true);
  expect(()=>validateAnnualDependencies(f.destination,new Map(),new Map(),proof)).not.toThrow();
  expect(()=>collectAnnualParticipantDependencies(f.original,f.destination,f.selected,proof)).not.toThrow();
  expect(()=>collectAnnualParticipantDependencies(f.original,f.destination,f.selected)).toThrow(/processResources:1/);
  expect(annualHash([f.original,f.destination,f.selected].map(d=>Array.from(d)))).toBe(before);
  expect(f.input.loadLineage).not.toHaveBeenCalled();
 });
 it('revalidates exact existing corporate lineage and composes readable references without trusting saved JSON',async()=> {
  const f=fixture(true),proof=await validateHistoricalScalarReferences(f.input);
  expect(f.input.loadLineage).toHaveBeenCalledTimes(2);
  expect(allHistoricalScalarReferences(proof)).toEqual(expect.arrayContaining([expect.objectContaining({table:'linkedCommitments',lineageId:801,companyId:77,sourceWorkspaceId:101,targetWorkspaceId:102,sourceYear:2026,targetYear:2027,value:901,originalHash:annualHash(f.original.get('linkedCommitments')![0])})]));
  expect(historicalScalarReferencesForRow(proof,'processResources',f.resource)).toHaveLength(1);
 });
 it.each(['processResources','linkedCommitments'])('rejects a native orphan in %s with no lineage',async(table)=> {
  const f=fixture(true);f.original.set(table,[]);f.input.loadLineage=vi.fn(async()=>[]);
  await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/lineage ausente/);
 });
 it('keeps new native destination rows valid without requiring a source counterpart',async()=> {
  const f=fixture();f.destination.set('processParticipants',[{id:900,processCharacterizationId:301}]);f.destination.set('processes',[{id:11,companyId:77},{id:901,companyId:77}]);f.original.set('processResources',[]);f.original.set('linkedCommitments',[]);
  const proof=await validateHistoricalScalarReferences(f.input);
  expect(allHistoricalScalarReferences(proof)).toEqual([]);
  expect(()=>validateAnnualDependencies(f.destination,new Map(),new Map(),proof)).not.toThrow();
  expect(f.input.loadLineage).not.toHaveBeenCalled();
 });
 it('does not forgive a scoped source participant which simply has not been copied yet',async()=> {
  const f=fixture();f.original.set('processParticipants',[{id:900,processCharacterizationId:301}]);
  const proof=await validateHistoricalScalarReferences(f.input);
  expect(allowsHistoricalScalarReference(proof,'processResources',f.resource,'participantId','processParticipants',900)).toBe(false);
  const plan=collectAnnualParticipantDependencies(f.original,f.destination,f.selected,proof);
  expect(plan.additions.get('processParticipants')).toEqual([{id:900,processCharacterizationId:301}]);
 });
 it.each([['source','processParticipants',900],['target','processParticipants',900],['source','processes',901],['target','processes',901]] as const)('rejects global physical parent in %s %s',async(where,table,id)=> {
  const f=fixture();f.input.parentExists=vi.fn(async(w,t,p)=>w.id===(where==='source'?101:102)&&t===table&&p===id);
  await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/fuera del alcance/);
 });
 it.each([
  {reason:'native'},{sourceHash:'forged'},{sourceTableName:'payrollEmployees'},{sourceEntityId:9},{sourceWorkspaceId:999},{sourceYear:2027},{sourceYear:2025},{workspaceId:103},{tableName:'processParticipants'},{entityId:9},{id:0},
 ])('rejects invalid lineage %j',async(override)=> {
  const f=fixture(true),load=f.input.loadLineage;f.input.loadLineage=vi.fn(async(t,id)=>(await load(t,id)).map(l=>({...l,...override})));
  await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/lineage|sourceHash/);
 });
 it.each(['company','workspace','year'])('rejects wrong original %s',async(kind)=> {
  const f=fixture(true);f.input.loadOrigin=vi.fn(async()=>({workspace:{...source,...(kind==='company'?{companyId:78}:kind==='workspace'?{id:999}:{year:2025})},data:f.original}));
  await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/origen|Origen|incoherente/);
 });
 it.each(['source','destination','selected'])('rejects duplicate child in %s',async(which)=> {
  const f=fixture();const d=which==='source'?f.original:which==='destination'?f.destination:f.selected;d.set('processResources',[...d.get('processResources')!,structuredClone(f.resource)]);
  await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/duplicado/);
 });
 it('rejects duplicate parent and lineage',async()=> {
  const f=fixture();f.original.set('processParticipants',[{id:900},{id:900}]);await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/padre duplicado/);
  const g=fixture(true),load=g.input.loadLineage;g.input.loadLineage=vi.fn(async(t,id)=>{const r=await load(t,id);return [...r,...r];});await expect(validateHistoricalScalarReferences(g.input)).rejects.toThrow(/lineage ausente o duplicado/);
 });
 it.each(['value','owner','foreign owner','text','invalid id'])('rejects a changed resource %s',async(kind)=> {
  const f=fixture();if(kind==='value')f.resource.participantId=902;else if(kind==='owner')f.resource.processCharacterizationId=302;else if(kind==='foreign owner')f.destination.get('processes')![0].companyId=78;else if(kind==='text')f.resource.resourceElements='changed';else f.resource.participantId='900';
  await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow();
 });
 it('does not exempt source polymorphism, payroll, KPI or assignments',async()=> {
  const f=fixture();f.commitment.sourceId=999;f.original.get('linkedCommitments')![0].sourceId=999;
  const proof=await validateHistoricalScalarReferences(f.input);
  expect(()=>validateAnnualDependencies(f.destination,new Map(),new Map(),proof)).toThrow(/operationalFindings/);
  const g=fixture();g.destination.set('payrollEmployees',[{id:8,companyId:77,currentProcessParticipantId:900}]);const p=await validateHistoricalScalarReferences(g.input);
  expect(()=>collectAnnualParticipantDependencies(g.original,g.destination,g.selected,p)).toThrow(/payrollEmployees/);
  expect(allowsHistoricalScalarReference(p,'payrollEmployees',g.destination.get('payrollEmployees')![0],'currentProcessParticipantId','processParticipants',900)).toBe(false);
 });
 it('rejects forged, deserialized, copied-row, mutated-row and wrong-pair certificates',async()=> {
  const f=fixture(),proof=await validateHistoricalScalarReferences(f.input);
  for(const invalid of [undefined,{...proof},JSON.parse(JSON.stringify(proof))])expect(allowsHistoricalScalarReference(invalid,'processResources',f.resource,'participantId','processParticipants',900)).toBe(false);
  expect(allowsHistoricalScalarReference(proof,'processResources',structuredClone(f.resource),'participantId','processParticipants',900)).toBe(false);
  expect(allowsHistoricalScalarReference(proof,'processResources',f.resource,'processId','processes',900)).toBe(false);
  f.resource.resourceElements='edited after proof';expect(historicalScalarReferencesForRow(proof,'processResources',f.resource)).toEqual([]);
  expect(()=>validateAnnualDependencies(f.destination,new Map(),new Map(),proof)).toThrow(/processParticipants/);
 });
 it('rechecks physical absence for every invocation and refuses other companies',async()=> {
  const f=fixture();await validateHistoricalScalarReferences(f.input);f.input.parentExists=vi.fn(async()=>true);await expect(validateHistoricalScalarReferences(f.input)).rejects.toThrow(/fuera del alcance/);
  const g=fixture();g.input.target={...target,companyId:78};await expect(validateHistoricalScalarReferences(g.input)).rejects.toThrow(/Empresa/);
 });
});
