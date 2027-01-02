import { strict as assert } from 'node:assert';
import type { PoolConnection } from 'mysql2/promise';
import { annualHash } from './migration';
import { annualRows, validateStrategy, workspaceOnConnection } from './store';
import type { AnnualActor, AnnualWorkspaceRecord } from './store';
import { BUSINESS_TABLE_NAMES, namespaceTable, quoteIdentifier } from './manifest';

export type TypedWorkspaceScope = {context:TypedContext;workspace:AnnualWorkspaceRecord};
export type TypedParticipantScope = {context:TypedContext;source:AnnualWorkspaceRecord;target:AnnualWorkspaceRecord};
export type OwnerTable = 'processParticipants' | 'processResources';
export type OwnerChoice = {
  table: OwnerTable; rowId: number; expectedReference: number;
  expectedRowHash: string; expectedTopologyHash: string;
  referenceKind: 'process' | 'characterization';
  confirmedProcessId: number; characterizationId: number;
};
export type TypedInput = {
  companyId:number; sourceYear:number; targetYear:number;
  actor:AnnualActor; confirmation:string; choices:OwnerChoice[];
};
export type TypedContext = Readonly<{companyId:number;sourceId:number;sourceYear:number;targetId:number;targetYear:number}>;
type VerifiedChoice = OwnerChoice & {sourceRow:Record<string,any>;topology:Awaited<ReturnType<typeof topologyForChoice>>};
type Seal = {choices:Map<string,VerifiedChoice>;mode:'strict'|'live';source:AnnualWorkspaceRecord;target:AnnualWorkspaceRecord};
const sealed = new WeakMap<TypedContext,Seal>();
const key = (table:string,id:number)=>`${table}:${id}`;
function verified(context:TypedContext):Seal {
  const seal=sealed.get(context);
  assert(seal,'Contexto tipado no validado o ya expirado');
  return seal;
}
/** Internal capability lifetime. No router accepts or constructs a context. */
export function expireOwnerContext(context:TypedContext):void { sealed.delete(context); }
export function isRealOwnerContext(context:TypedContext):boolean { return sealed.has(context); }
export async function topologyForChoice(c:PoolConnection,choice:OwnerChoice) {
  const canonical=await annualRows(c,'SELECT c.*,p.companyId ownerCompanyId FROM processCharacterizations c INNER JOIN processes p ON p.id=c.processId WHERE c.id=? FOR SHARE',[choice.expectedReference]);
  const legacy=await annualRows(c,'SELECT * FROM processes WHERE id=? FOR SHARE',[choice.expectedReference]);
  const selectedProcess=await annualRows(c,'SELECT * FROM processes WHERE id=? FOR SHARE',[choice.confirmedProcessId]);
  const selectedCharacterizations=await annualRows(c,'SELECT * FROM processCharacterizations WHERE processId=? ORDER BY id FOR SHARE',[choice.confirmedProcessId]);
  const canonicalProcess=canonical.length===1?await annualRows(c,'SELECT * FROM processes WHERE id=? FOR SHARE',[canonical[0].processId]):[];
  return {canonical,legacy,selectedProcess,selectedCharacterizations,canonicalProcess};
}
export function assertContextWorkspace(context:TypedContext,workspace:AnnualWorkspaceRecord) {
  const seal=verified(context);
  assert(annualHash(workspace)===annualHash(seal.source),'Contexto pertenece a otro origen/empresa/año');
}
export function assertContextProjection(context:TypedContext,workspace:AnnualWorkspaceRecord) {
  const seal=verified(context);
  assert(annualHash(workspace)===annualHash(seal.source)||annualHash(workspace)===annualHash(seal.target),'Contexto pertenece a otro destino/empresa/año');
}
export function hasVerifiedConflict(context:TypedContext,workspace:AnnualWorkspaceRecord,table:string,id:number,reference:number) {
  assertContextProjection(context,workspace);
  const choice=verified(context).choices.get(key(table,id));
  return !!choice&&choice.expectedReference===reference;
}
export function resolvedOwner(context:TypedContext|undefined,table:string,row:Record<string,any>,projection=false):{processId:number;characterizationId:number;referenceKind:OwnerChoice['referenceKind']}|undefined {
  if (!context) return undefined;
  const seal=verified(context),choice=seal.choices.get(key(table,Number(row.id)));
  if (!choice) return undefined;
  assert(Number(row.processCharacterizationId)===choice.expectedReference,'Fila tipada cambió desde confirmación');
  if (seal.mode==='strict') assert(annualHash(row)===choice.expectedRowHash,'Fila tipada cambió desde confirmación');
  return {processId:choice.confirmedProcessId,characterizationId:choice.characterizationId,referenceKind:choice.referenceKind};
}
export function assertResolvedGraph(context:TypedContext,table:string,row:Record<string,any>,data:Map<string,Record<string,any>[]>,projection=false) {
  const owner=resolvedOwner(context,table,row,projection);
  if (!owner) return false;
  const seal=verified(context),choice=seal.choices.get(key(table,Number(row.id)))!;
  const checkParent=(parentTable:string,original:Record<string,any>)=>{
    const expected=structuredClone(original);delete expected.ownerCompanyId;
    if (projection&&parentTable==='processCharacterizations') for (const field of ['objective','scope','resources','participants']) if (field in expected) expected[field]='';
    const matches=(data.get(parentTable)||[]).filter(parent=>Number(parent.id)===Number(expected.id));
    assert(matches.length===1,'Topología en memoria cambió o carece de un padre exacto');
    if (seal.mode==='live') {
      assert(parentTable==='processes'?Number(matches[0].companyId)===Number(expected.companyId):Number(matches[0].processId)===Number(expected.processId),'Padre tipado cambió de proceso o empresa');
    } else assert(annualHash(matches[0])===annualHash(expected),'Topología en memoria cambió o carece de un padre exacto');
  };
  for (const parent of [...choice.topology.legacy,...choice.topology.selectedProcess,...choice.topology.canonicalProcess]) checkParent('processes',parent);
  for (const parent of [...choice.topology.canonical,...choice.topology.selectedCharacterizations]) checkParent('processCharacterizations',parent);
  const processes=(data.get('processes')||[]).filter(p=>Number(p.id)===owner.processId);
  const chars=(data.get('processCharacterizations')||[]).filter(c=>Number(c.processId)===owner.processId);
  assert(processes.length===1&&Number(processes[0].companyId)===context.companyId,'Proceso tipado ausente, duplicado o fuera de empresa');
  assert(chars.length===1&&Number(chars[0].id)===owner.characterizationId,'Ficha tipada ausente, duplicada o distinta');
  return true;
}
export function typedRowsForProcess(context:TypedContext,data:Map<string,Record<string,any>[]>,table:OwnerTable,processId:number,projection=false) {
  verified(context);
  return (data.get(table)||[]).filter(row=>{
    const explicit=resolvedOwner(context,table,row,projection);
    if (explicit) {assertResolvedGraph(context,table,row,data,projection);return explicit.processId===processId;}
    const ref=Number(row.processCharacterizationId);
    const chars=(data.get('processCharacterizations')||[]).filter(c=>Number(c.id)===ref);
    const processes=(data.get('processes')||[]).filter(p=>Number(p.id)===ref);
    assert(chars.length<=1&&processes.length<=1&&(chars.length||processes.length),'Referencia sin padre inequívoco');
    assert(!chars.length||!processes.length||Number(chars[0].processId)===Number(processes[0].id),'Referencia no resuelta sigue ambigua');
    return (chars.length?Number(chars[0].processId):Number(processes[0].id))===processId;
  });
}
/** Trusted connection-only factory. Every mode strictly rechecks the 2026 source;
 * live relaxes ONLY editable destination fields, not identities or references. */
export async function verifyOwnerContextOnConnection(c:PoolConnection,input:Pick<TypedInput,'companyId'|'sourceYear'|'targetYear'|'choices'>,phase:'preparing'|'published'|'incorporation'='preparing') {
  assert(input.sourceYear===2026&&input.targetYear===2027,'Sólo origen2026/destino2027');
  const source=await workspaceOnConnection(c,input.companyId,input.sourceYear,true);
  assert(source.companyId===input.companyId&&source.year===2026&&source.sourceYear===null&&source.status==='open'&&source.storage==='base','Origen no es2026abierto/base');
  const targets=await annualRows(c,'SELECT * FROM annualWorkspaces WHERE companyId=? AND year=? FOR UPDATE',[input.companyId,input.targetYear]);
  const raw=targets[0],published=phase!=='preparing';
  assert(targets.length===1&&Number(raw.companyId)===input.companyId&&Number(raw.year)===input.targetYear&&raw.status===(published?'open':'preparing')&&raw.storage==='namespace'&&Number(raw.sourceYear)===input.sourceYear&&Number(raw.manifestVersion)===1&&raw.closedAt==null&&raw.closedByJson==null,'Destino no es preparación privada compatible o workspace recuperado abierto');
  assert(Number.isSafeInteger(Number(raw.id))&&Number(raw.id)>0&&Number(raw.id)<=2147483647,'Identidad del workspace fuera del contrato');
  const strategy=JSON.parse(raw.strategyJson);validateStrategy(strategy);
  const target:AnnualWorkspaceRecord={id:Number(raw.id),companyId:input.companyId,year:input.targetYear,sourceYear:input.sourceYear,status:'open',storage:'namespace',strategy};
  const prefix=`aw_${target.id}_`;
  const objects=await annualRows(c,'SELECT TABLE_NAME name,TABLE_TYPE type,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,?)=?',[prefix.length,prefix]);
  for (const object of objects) {
    assert(BUSINESS_TABLE_NAMES.some(t=>namespaceTable(target.id,t)===object.name)&&object.type==='BASE TABLE'&&object.engine==='InnoDB','Objeto destino no reconocido');
    if (!published) assert((await annualRows(c,`SELECT 1 found FROM ${quoteIdentifier(object.name)} LIMIT 1 FOR UPDATE`)).length===0,'Destino tiene información; no se sobrescribe');
  }
  if (published) assert(objects.length===BUSINESS_TABLE_NAMES.length,'Workspace recuperado incompleto');
  assert((await annualRows(c,'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND LEFT(EVENT_OBJECT_TABLE,?)=?',[prefix.length,prefix])).length===0,'Workspace recuperado con triggers no previstos');
  if (!published) {
    for (const table of ['annualProcessStates','annualEntityLineage','annualFileRetentions']) assert((await annualRows(c,`SELECT 1 FROM ${quoteIdentifier(table)} WHERE workspaceId=? LIMIT 1 FOR UPDATE`,[target.id])).length===0,'Destino tiene referencias de uso');
    for (const [table,predicate,values] of [
      ['annualEntityLineage','sourceWorkspaceId=?',[target.id]],
      ['annualHistoricalResolutions','targetWorkspaceId=? OR sourceWorkspaceId=?',[target.id,target.id]],
      ['operationalReports','originWorkspaceId=?',[target.id]],
      ['annualWorkspaces','companyId=? AND sourceYear=?',[input.companyId,input.targetYear]],
    ] as const) assert((await annualRows(c,`SELECT 1 FROM ${quoteIdentifier(table)} WHERE ${predicate} LIMIT 1 FOR UPDATE`,[...values])).length===0,'Destino tiene procedencia o usos posteriores');
  }
  const choices=new Map<string,VerifiedChoice>();
  for (const choice of input.choices) {
    const rows=await annualRows(c,`SELECT * FROM ${quoteIdentifier(choice.table)} WHERE id=? FOR SHARE`,[choice.rowId]),row=rows[0];
    assert(rows.length===1&&Number(row.processCharacterizationId)===choice.expectedReference,'Registro o referencia anterior distintos');
    assert(annualHash(row)===choice.expectedRowHash,'Hash de fila obsoleto');
    const topology=await topologyForChoice(c,choice);
    assert(annualHash(topology)===choice.expectedTopologyHash,'Topología de propietarios cambió');
    const {canonical,legacy,selectedProcess,selectedCharacterizations,canonicalProcess}=topology;
    assert(canonical.length===1&&legacy.length===1&&canonicalProcess.length===1&&Number(canonical[0].processId)!==Number(legacy[0].id),'No reproduce conflicto explícito');
    assert(Number(canonical[0].ownerCompanyId)===input.companyId&&Number(legacy[0].companyId)===input.companyId&&Number(canonicalProcess[0].companyId)===input.companyId,'Alguna interpretación pertenece a otra empresa');
    assert(selectedProcess.length===1&&Number(selectedProcess[0].companyId)===input.companyId,'Proceso seleccionado ajeno o ausente');
    assert(selectedCharacterizations.length===1&&Number(selectedCharacterizations[0].id)===choice.characterizationId,'Ficha seleccionada ausente, múltiple o incorrecta');
    const actual=choice.referenceKind==='process'?Number(legacy[0].id):Number(canonical[0].processId);
    assert(actual===choice.confirmedProcessId,'Tipo elegido no corresponde al proceso confirmado');
    assert(!choices.has(key(choice.table,choice.rowId)),'Decisión duplicada de propietario');
    choices.set(key(choice.table,choice.rowId),{...structuredClone(choice),sourceRow:structuredClone(row),topology:structuredClone(topology)});
  }
  const context:TypedContext=Object.freeze({companyId:input.companyId,sourceId:source.id,sourceYear:source.year,targetId:target.id,targetYear:target.year});
  sealed.set(context,{choices,mode:phase==='incorporation'?'live':'strict',source:structuredClone(source),target:structuredClone(target)});
  return {context,source,target};
}
