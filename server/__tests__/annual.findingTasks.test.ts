import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ getDatabasePool: vi.fn(() => { throw new Error('No SQL in unit tests'); }) }));
import { BUSINESS_TABLE_NAMES, commitmentSourceTables, commitmentParentId, namespaceTable } from '../annual/manifest';
import { annualHash, newYearDataset, validateAnnualDependencies } from '../annual/migration';
import { PRESERVE_STRATEGY, type AnnualWorkspaceRecord } from '../annual/store';
import type { AnnualDataset } from '../annual/migration';
const target: AnnualWorkspaceRecord = {id:7,companyId:12,year:2027,sourceYear:2026,status:'open',storage:'namespace',strategy:{...PRESERVE_STRATEGY}};
function dataset():AnnualDataset {
  const data:AnnualDataset=new Map(BUSINESS_TABLE_NAMES.map(t=>[t,[]]));
  data.set('processes',[{id:5,companyId:12}]);
  data.set('audits',[{id:3,companyId:12}]);
  data.set('inspections',[{id:4,companyId:12}]);
  data.set('operationalFindings',[
    {id:10,companyId:12,sourceType:'audit',sourceId:3,closureTask:'Original text unchanged',completed:false},
    {id:11,companyId:12,sourceType:'inspection',sourceId:4,closureTask:'Inspection original',completed:false},
  ]);
  // Deliberate ID collision: additional task 10 and original finding 10.
  data.set('operationalFindingTasks',[
    {id:10,companyId:12,findingId:10,closureTask:'Second audit action',referenceResponsible:'Other owner',targetDate:'2026-12-12'},
    {id:11,companyId:12,findingId:11,closureTask:'Second inspection action'},
  ]);
  data.set('linkedCommitments',[
    {id:20,companyId:12,processId:5,sourceType:'audit_finding',sourceId:10,sourceSubId:10,status:'completed'},
    {id:21,companyId:12,processId:5,sourceType:'audit_finding',sourceId:10,sourceSubId:-10,status:'pending'},
    {id:22,companyId:12,processId:5,sourceType:'inspection_finding',sourceId:11,sourceSubId:-11,status:'pending'},
  ]);
  data.set('linkedCommitmentEvidence',[{id:30,linkedCommitmentId:21,fileKey:'existing.pdf'},{id:31,linkedCommitmentId:22,fileKey:'inspection.pdf'}]);
  return data;
}
describe('Annual additional finding tasks: exact identity and preservation',()=>{
  it('preserves audit tasks, references and evidence without modifying source bytes; inspections stay historical',()=>{
    const source=dataset(), before=annualHash(Array.from(source));
    const next=newYearDataset(source,target);
    validateAnnualDependencies(next);
    expect(next.get('operationalFindingTasks')).toEqual([source.get('operationalFindingTasks')![0]]);
    expect(next.get('linkedCommitments')).toEqual(source.get('linkedCommitments')!.slice(0,2));
    expect(next.get('linkedCommitmentEvidence')).toEqual([source.get('linkedCommitmentEvidence')![0]]);
    expect(next.get('inspections')).toEqual([]);
    expect(annualHash(Array.from(source))).toBe(before);
  });
  it('uses task namespace and signed internal sub-ID without changing old binding identity',()=>{
    expect(namespaceTable(7,'operationalFindingTasks')).toBe('aw_7_operationalFindingTasks');
    expect(commitmentSourceTables({sourceType:'audit_finding',sourceSubId:10})).toEqual(['operationalFindings','operationalFindings']);
    expect(commitmentSourceTables({sourceType:'audit_finding',sourceSubId:-10})).toEqual(['operationalFindings','operationalFindingTasks']);
    expect(commitmentParentId({sourceType:'audit_finding',sourceSubId:-10})).toBe(10);
    expect(commitmentParentId({sourceType:'program_action',sourceSubId:-10})).toBe(-10);
    expect(()=>validateAnnualDependencies(dataset())).not.toThrow();
  });
  it.each(['wrong finding','wrong company','missing task','wrong subtype','wrong original sub-ID'])('rejects %s rather than falling back to an unrelated original task',problem=>{
    const data=dataset();
    if(problem==='wrong finding') data.get('operationalFindingTasks')![0].findingId=11;
    if(problem==='wrong company') data.get('operationalFindingTasks')![0].companyId=99;
    if(problem==='missing task') data.get('operationalFindingTasks')!.shift();
    if(problem==='wrong subtype') data.get('linkedCommitments')![1].sourceType='inspection_finding';
    if(problem==='wrong original sub-ID') data.get('linkedCommitments')![0].sourceSubId=11;
    expect(()=>validateAnnualDependencies(data)).toThrow();
  });
  it('validates signed references for a separately approved historical annual execution',()=>{
    const data=dataset(), link=data.get('linkedCommitments')![1];
    link.sourceWorkspaceId=6;
    const ref={workspaceId:6,sourceType:'audit_finding',entity:{table:'operationalFindings',id:10},parent:{table:'operationalFindingTasks',id:10}};
    expect(()=>validateAnnualDependencies(data,new Map([[21,ref]]))).not.toThrow();
    expect(()=>validateAnnualDependencies(data,new Map([[21,{...ref,parent:{table:'operationalFindings',id:10}}]]))).toThrow();
  });
});
