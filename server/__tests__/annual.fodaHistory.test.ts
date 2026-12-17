import { describe, expect, it } from 'vitest';
import { annualHash, historicalFodaPolicyCandidates, validateAnnualDependencies, type AnnualDataset } from '../annual/migration';

const historical={id:'strength-a',fodaElementId:'stable-a',statement:'Knowledge retained',subprocess:'Accounting',policyObjectiveId:150054,policyObjective:'Historical objective',policyObjectiveDescription:'Old description',selectedObjectiveContent:'Historical objective\n\nOld description'};
const row=()=>({id:21,processId:3,strengths:JSON.stringify([historical]),matrixData:'[]'});
function dataset(foda:any=row(),objectives:any[]=[]):AnnualDataset {
  return new Map([['processes',[{id:3,companyId:1}]],['policies',[{id:8,companyId:1}]],['policyObjectives',objectives],['processFODA',[foda]]]);
}
describe('annual FODA exact historical policy links',()=> {
  it('reproduces the missing dependency, then preserves an exact historical link without changing either row',()=> {
    const original=row(),target=structuredClone(original),source=dataset(original),destination=dataset(target);
    const digest=annualHash({original,target});
    expect(()=>validateAnnualDependencies(destination)).toThrow(/policyObjectives:150054/);
    const links=historicalFodaPolicyCandidates(original,target,source,destination);
    expect(links).toHaveLength(1);
    expect(()=>validateAnnualDependencies(destination,new Map(),new Map([[21,new Set(links.map(l=>l.key))]]))).not.toThrow();
    expect(annualHash({original,target})).toBe(digest);
    expect(JSON.parse(target.strengths)).toEqual([historical]);
  });
  it('does not treat an active source objective omitted in the target as deleted',()=> {
    const original=row(),source=dataset(original,[{id:150054,policyId:8}]);
    expect(()=>historicalFodaPolicyCandidates(original,row(),source,dataset())).toThrow(/existe en el año origen/);
  });
  it('keeps exact active destination parents valid without any historical exception',()=> {
    const original=row(),data=dataset(original,[{id:150054,policyId:8}]);
    expect(historicalFodaPolicyCandidates(original,row(),data,data)).toEqual([]);
    expect(()=>validateAnnualDependencies(data)).not.toThrow();
  });
  it.each(['policyObjective','policyObjectiveDescription','selectedObjectiveContent','fodaElementId','policyObjectiveId'])('rejects a changed historical %s instead of remapping by text',field=> {
    const original=row(),changed=row(),item={...historical,[field]:field==='policyObjectiveId'?150055:'Changed'};
    changed.strengths=JSON.stringify([item]);
    expect(()=>historicalFodaPolicyCandidates(original,changed,dataset(original),dataset(changed))).toThrow(/cambió o es ambiguo/);
  });
  it('rejects duplicate historical local identity in source or target',()=> {
    const original=row(),duplicate={...row(),strengths:JSON.stringify([historical,historical])};
    expect(()=>historicalFodaPolicyCandidates(duplicate,original,dataset(duplicate),dataset(original))).toThrow(/ambiguo/);
    expect(()=>historicalFodaPolicyCandidates(original,duplicate,dataset(original),dataset(duplicate))).toThrow(/ambiguo/);
  });
  it('cannot transfer an allowed link to another FODA record or process',()=> {
    const original=row();
    for (const changed of [{...row(),id:22},{...row(),processId:4}]) {
      expect(()=>historicalFodaPolicyCandidates(original,changed,dataset(original),dataset(changed))).toThrow(/misma fila y proceso/);
    }
    const links=historicalFodaPolicyCandidates(original,row(),dataset(original),dataset());
    expect(()=>validateAnnualDependencies(dataset(),new Map(),new Map([[22,new Set(links.map(l=>l.key))]]))).toThrow(/policyObjectives/);
  });
  it('rejects ambiguous active target objective IDs',()=> {
    const original=row(),target=dataset(original,[{id:150054,policyId:8},{id:150054,policyId:8}]);
    expect(()=>historicalFodaPolicyCandidates(original,row(),dataset(original),target)).toThrow(/ambiguo/);
  });
  it('supports unchanged legacy categories with no local IDs, but not ambiguous copies',()=> {
    const {id,fodaElementId,...legacy}=historical;
    const original={...row(),strengths:JSON.stringify([legacy])};
    expect(historicalFodaPolicyCandidates(original,structuredClone(original),dataset(original),dataset(original))).toHaveLength(1);
  });
  it('preserves plain-text legacy definitions and validates structured matrix links',()=> {
    const original={...row(),strengths:'Legacy plain text',matrixData:JSON.stringify([{id:'otg-a',policyObjectiveId:150054,objetivoPolitica:'Historical objective'}])};
    expect(historicalFodaPolicyCandidates(original,structuredClone(original),dataset(original),dataset(original))).toHaveLength(1);
    expect(()=>validateAnnualDependencies(dataset(original))).toThrow(/policyObjectives/);
  });
});
