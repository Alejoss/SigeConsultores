import { strict as assert } from 'node:assert';
import type { PoolConnection } from 'mysql2/promise';
import { annualHash, readCompanyDataset } from './migration';
import { annualRows, assertAnnualManager, normalizeAnnualActor, workspaceOnConnection } from './store';
import type { AnnualActor, AnnualWorkspaceRecord } from './store';
import { withAnnualCompanyLease } from './lease';
import { withoutAnnualScope } from './runtime';
import { namespaceTable, quoteIdentifier } from './manifest';
import { expireOwnerContext, topologyForChoice, verifyOwnerContextOnConnection } from './ownerContext';
import type { OwnerChoice, OwnerTable, TypedContext } from './ownerContext';

export type RealOwnerInput = {companyId:number;sourceYear:number;targetYear:number;actor:AnnualActor;confirmation?:string};
type ReceiptPayload = OwnerChoice & {companyId:number;sourceWorkspaceId:number;sourceYear:number;targetWorkspaceId:number;targetYear:number;schemaVersion:2;actor:AnnualActor;confirmedAtIso:string};
export type StoredOwnerReceipt = ReceiptPayload & {id:number;receiptHash:string};
type OwnerPick = Pick<OwnerChoice,'table'|'rowId'|'referenceKind'|'confirmedProcessId'|'characterizationId'>;
const tables:readonly OwnerTable[]=['processParticipants','processResources'];
const readTables=['processCharacterizations','processes','processParticipants','processResources','processParticipantCompetencies','payrollEmployees','participantWorkerAssignments','participantWorkerKpis','participantWorkerKpiValues'];
const columns=['id','companyId','sourceWorkspaceId','sourceYear','targetWorkspaceId','targetYear','tableName','rowId','expectedReference','referenceKind','confirmedProcessId','characterizationId','expectedRowHash','expectedTopologyHash','schemaVersion','actorJson','confirmedAtIso','receiptHash','createdAt'];
const identity=['companyId','sourceWorkspaceId','targetWorkspaceId','tableName','rowId'];
const positive=(n:unknown)=>assert(typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=2147483647,'Identidad de propietario inválida');
const hash=(h:unknown)=>assert(typeof h==='string'&&/^[a-f0-9]{64}$/.test(h),'Hash de propietario inválido');
const receiptHash=(payload:ReceiptPayload)=>annualHash({lane:'annual-owner-real-v2',...payload});
function validateInput(input:RealOwnerInput) {
  positive(input.companyId);assertAnnualManager(input.actor,input.companyId);
  assert(input.sourceYear===2026&&input.targetYear===2027,'Sólo propietarios del origen2026/destino2027');
}
function validateChoices(choices:OwnerPick[]|OwnerChoice[],full=false) {
  assert(Array.isArray(choices)&&choices.length>0&&choices.length<=20,'Selección explícita limitada requerida');
  const keys=new Set<string>();
  for(const choice of choices) {
    assert(tables.includes(choice.table)&&['process','characterization'].includes(choice.referenceKind),'Tipo de propietario no autorizado');
    for(const id of [choice.rowId,choice.confirmedProcessId,choice.characterizationId])positive(id);
    const key=`${choice.table}:${choice.rowId}`;assert(!keys.has(key),'Decisión duplicada');keys.add(key);
    if(full){const c=choice as OwnerChoice;positive(c.expectedReference);hash(c.expectedRowHash);hash(c.expectedTopologyHash);}
  }
}
/** Only inspections here. The deployment bootstrap owns additive DDL. */
async function ownershipTable(c:PoolConnection):Promise<boolean> {
  const objects=await annualRows(c,'SELECT TABLE_TYPE type,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',['annualOwnerResolutions']);
  if(!objects.length)return false;
  assert(objects.length===1&&objects[0].type==='BASE TABLE'&&objects[0].engine==='InnoDB','Registro técnico incompatible');
  const cols=await annualRows(c,'SELECT COLUMN_NAME name,IS_NULLABLE nullable,COLUMN_TYPE type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',['annualOwnerResolutions']);
  assert(cols.length===columns.length&&cols.every((col,i)=>col.name===columns[i]&&col.nullable==='NO'),'Columnas del registro técnico incompatibles');
  assert(cols[6].type==="enum('processParticipants','processResources')"&&cols[9].type==="enum('process','characterization')",'Enums del registro técnico incompatibles');
  const indexes=await annualRows(c,"SELECT COLUMN_NAME name,NON_UNIQUE nonUnique FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME='annual_owner_resolutions_identity_unique' ORDER BY SEQ_IN_INDEX",['annualOwnerResolutions']);
  assert(indexes.length===identity.length&&indexes.every((col,i)=>col.name===identity[i]&&Number(col.nonUnique)===0),'Identidad única del registro técnico incompatible');
  assert(!(await annualRows(c,'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE=?',['annualOwnerResolutions'])).length,'Registro técnico con triggers no previstos');
  return true;
}
function payload(row:Record<string,any>):ReceiptPayload {
  assert(Number(row.schemaVersion)===2,'Un registro TEST no autoriza operaciones reales');
  const result:ReceiptPayload={
    table:row.tableName,rowId:Number(row.rowId),expectedReference:Number(row.expectedReference),referenceKind:row.referenceKind,
    confirmedProcessId:Number(row.confirmedProcessId),characterizationId:Number(row.characterizationId),expectedRowHash:row.expectedRowHash,expectedTopologyHash:row.expectedTopologyHash,
    companyId:Number(row.companyId),sourceWorkspaceId:Number(row.sourceWorkspaceId),sourceYear:Number(row.sourceYear),targetWorkspaceId:Number(row.targetWorkspaceId),targetYear:Number(row.targetYear),schemaVersion:2,
    actor:JSON.parse(row.actorJson),confirmedAtIso:row.confirmedAtIso,
  };
  positive(Number(row.id));positive(result.sourceWorkspaceId);positive(result.targetWorkspaceId);validateInput(result);validateChoices([result],true);hash(row.receiptHash);
  assert(typeof result.confirmedAtIso==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(result.confirmedAtIso)&&Number.isFinite(Date.parse(result.confirmedAtIso)),'Fecha de confirmación inválida');
  assert(receiptHash(result)===row.receiptHash,'Registro técnico real alterado');return result;
}
function choiceOf(p:OwnerChoice):OwnerChoice {
  const {table,rowId,expectedReference,referenceKind,confirmedProcessId,characterizationId,expectedRowHash,expectedTopologyHash}=p;
  return {table,rowId,expectedReference,referenceKind,confirmedProcessId,characterizationId,expectedRowHash,expectedTopologyHash};
}
async function loadReceipts(c:PoolConnection,companyId:number,sourceYear:number,targetYear:number) {
  if(!await ownershipTable(c))return [];
  const rows=await annualRows(c,'SELECT * FROM annualOwnerResolutions WHERE companyId=? AND sourceYear=? AND targetYear=? AND schemaVersion=2 ORDER BY tableName,rowId FOR SHARE',[companyId,sourceYear,targetYear]);
  assert(rows.length<=20,'Registro técnico fuera del contrato');
  const receipts=rows.map(row=>({...payload(row),id:Number(row.id),receiptHash:row.receiptHash}));
  const keys=new Set<string>();for(const p of receipts){const key=`${p.table}:${p.rowId}`;assert(!keys.has(key),'Registro técnico duplicado');keys.add(key);}
  return receipts;
}
function assertReceiptScope(receipts:StoredOwnerReceipt[],source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord) {
  for(const p of receipts)assert(p.companyId===source.companyId&&p.companyId===target.companyId&&p.sourceWorkspaceId===source.id&&p.sourceYear===source.year&&p.targetWorkspaceId===target.id&&p.targetYear===target.year,'Registro técnico de otro workspace/empresa/año');
}
export async function previewRealOwnerDecisions(raw:RealOwnerInput&{choices:OwnerPick[]}):Promise<OwnerChoice[]> {
  const input=structuredClone(raw);validateInput(input);validateChoices(input.choices);
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=>{
    await c.beginTransaction();let context:TypedContext|undefined;
    try {
      const choices:OwnerChoice[]=[];
      for(const pick of input.choices) {
        const rows=await annualRows(c,`SELECT * FROM ${quoteIdentifier(pick.table)} WHERE id=? FOR SHARE`,[pick.rowId]);
        assert(rows.length===1,'Registro ausente o ambiguo');
        const choice:OwnerChoice={...pick,expectedReference:Number(rows[0].processCharacterizationId),expectedRowHash:annualHash(rows[0]),expectedTopologyHash:''};
        choice.expectedTopologyHash=annualHash(await topologyForChoice(c,choice));choices.push(choice);
      }
      validateChoices(choices,true);
      const checked=await verifyOwnerContextOnConnection(c,{...input,choices});context=checked.context;
      await readCompanyDataset(c,checked.source,context);return choices;
    }finally{if(context)expireOwnerContext(context);await c.rollback();}
  }));
}
export async function recordRealOwnerDecisions(raw:RealOwnerInput&{choices:OwnerChoice[]}):Promise<StoredOwnerReceipt[]> {
  const input=structuredClone(raw);validateInput(input);validateChoices(input.choices,true);
  assert(input.confirmation==='REGISTRAR PROPIETARIOS 2027','Confirmación real exacta requerida');
  input.actor=JSON.parse(JSON.stringify(normalizeAnnualActor(input.actor)));
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=>{
    await c.beginTransaction();let context:TypedContext|undefined;
    try {
      assert(await ownershipTable(c),'Registro técnico no habilitado por el despliegue');
      const checked=await verifyOwnerContextOnConnection(c,input);context=checked.context;
      await readCompanyDataset(c,checked.source,context);
      const receipts:StoredOwnerReceipt[]=[];
      for(const choice of input.choices) {
        const existing=await annualRows(c,'SELECT * FROM annualOwnerResolutions WHERE companyId=? AND sourceWorkspaceId=? AND targetWorkspaceId=? AND tableName=? AND rowId=? FOR UPDATE',[input.companyId,checked.source.id,checked.target.id,choice.table,choice.rowId]);
        assert(existing.length<=1,'Registro técnico duplicado');
        if(existing.length){
          const p=payload(existing[0]);assertReceiptScope([{...p,id:Number(existing[0].id),receiptHash:existing[0].receiptHash}],checked.source,checked.target);
          assert(annualHash(choiceOf(p))===annualHash(choice)&&annualHash(p.actor)===annualHash(input.actor),'Decisión diferente; no se sobrescribe');
          receipts.push({...p,id:Number(existing[0].id),receiptHash:existing[0].receiptHash});continue;
        }
        const p:ReceiptPayload={...choice,companyId:input.companyId,sourceWorkspaceId:checked.source.id,sourceYear:input.sourceYear,targetWorkspaceId:checked.target.id,targetYear:input.targetYear,schemaVersion:2,actor:input.actor,confirmedAtIso:new Date().toISOString()};
        const digest=receiptHash(p);
        const [result]:any=await c.execute('INSERT INTO annualOwnerResolutions(companyId,sourceWorkspaceId,sourceYear,targetWorkspaceId,targetYear,tableName,rowId,expectedReference,referenceKind,confirmedProcessId,characterizationId,expectedRowHash,expectedTopologyHash,schemaVersion,actorJson,confirmedAtIso,receiptHash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[p.companyId,p.sourceWorkspaceId,p.sourceYear,p.targetWorkspaceId,p.targetYear,p.table,p.rowId,p.expectedReference,p.referenceKind,p.confirmedProcessId,p.characterizationId,p.expectedRowHash,p.expectedTopologyHash,2,JSON.stringify(p.actor),p.confirmedAtIso,digest]);
        assert(result.affectedRows===1,'Registro técnico no confirmado');receipts.push({...p,id:Number(result.insertId),receiptHash:digest});
      }
      await c.commit();return receipts;
    }catch(error){await c.rollback();throw error;}finally{if(context)expireOwnerContext(context);}
  }));
}
/** Caller already owns the canonical lease and transaction. No TEST switches. */
export async function withRealOwnerRecoveryContextOnConnection<T>(c:PoolConnection,input:RealOwnerInput,operation:(source:AnnualWorkspaceRecord|undefined,target:AnnualWorkspaceRecord|undefined,context:TypedContext|undefined,receiptDigest:string|undefined)=>Promise<T>):Promise<T> {
  assertAnnualManager(input.actor,input.companyId);
  const receipts=await loadReceipts(c,input.companyId,input.sourceYear,input.targetYear);
  if(!receipts.length)return operation(undefined,undefined,undefined,undefined);
  validateInput(input);
  const checked=await verifyOwnerContextOnConnection(c,{...input,choices:receipts.map(choiceOf)});
  try{assertReceiptScope(receipts,checked.source,checked.target);await readCompanyDataset(c,checked.source,checked.context);
    return await operation(checked.source,checked.target,checked.context,annualHash(receipts));
  }finally{expireOwnerContext(checked.context);}
}
async function liveSnapshotOnConnection(c:PoolConnection,workspace:AnnualWorkspaceRecord,receipts:StoredOwnerReceipt[]) {
  const current=await workspaceOnConnection(c,workspace.companyId,workspace.year,true);
  assert(annualHash(current)===annualHash(workspace)&&current.storage==='namespace'&&current.year===2027&&current.sourceYear===2026,'Workspace live distinto');
  // Metadata only: do not hash/read 2026 business rows for routine 2027 reads.
  const source=await workspaceOnConnection(c,current.companyId,2026);
  assert(source.storage==='base'&&source.year===2026&&source.companyId===current.companyId,'Origen de procedencia distinto');
  assertReceiptScope(receipts,source,current);
  const rows=new Map<string,Record<string,any>[]>();
  for(const table of readTables)rows.set(table,await annualRows(c,`SELECT * FROM ${quoteIdentifier(namespaceTable(current.id,table))} ORDER BY id FOR SHARE`));
  const lineage=await annualRows(c,"SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName IN ('processParticipants','processResources') FOR SHARE",[current.id]);
  const owners:Array<{table:OwnerTable;rowId:number;processId:number;characterizationId:number;referenceKind:OwnerChoice['referenceKind'];expectedReference:number}>=[];
  for(const receipt of receipts) {
    const present=(rows.get(receipt.table)||[]).filter(row=>Number(row.id)===receipt.rowId);
    assert(present.length<=1,'Fila live duplicada');if(!present.length)continue;
    const anchors=lineage.filter(row=>row.tableName===receipt.table&&Number(row.entityId)===receipt.rowId);
    assert(anchors.length===1,'Fila live sin procedencia exacta');const anchor=anchors[0];
    assert(Number(anchor.sourceWorkspaceId)===source.id&&Number(anchor.sourceYear)===source.year&&anchor.sourceTableName===receipt.table&&Number(anchor.sourceEntityId)===receipt.rowId&&anchor.sourceHash===receipt.expectedRowHash&&anchor.reason===(receipt.table==='processParticipants'?'new-year':'approved-process'),'Procedencia de propietario distinta');
    assert(Number(present[0].processCharacterizationId)===receipt.expectedReference,'Referencia de propietario live cambió');
    const parents=(rows.get('processes')||[]).filter(row=>Number(row.id)===receipt.confirmedProcessId);
    const chars=(rows.get('processCharacterizations')||[]).filter(row=>Number(row.processId)===receipt.confirmedProcessId);
    assert(parents.length===1&&Number(parents[0].companyId)===workspace.companyId&&chars.length===1&&Number(chars[0].id)===receipt.characterizationId,'Padres live ausentes, múltiples o ajenos');
    assert(receipt.referenceKind==='process'?receipt.expectedReference===receipt.confirmedProcessId:receipt.expectedReference===receipt.characterizationId,'Tipo de propietario live distinto');
    owners.push({table:receipt.table,rowId:receipt.rowId,processId:receipt.confirmedProcessId,characterizationId:receipt.characterizationId,referenceKind:receipt.referenceKind,expectedReference:receipt.expectedReference});
  }
  // All unresolved collisions fail closed, including rows added after recovery.
  for(const table of tables)for(const row of rows.get(table)||[]) {
    if(owners.some(owner=>owner.table===table&&owner.rowId===Number(row.id)))continue;
    const ref=Number(row.processCharacterizationId),chars=(rows.get('processCharacterizations')||[]).filter(p=>Number(p.id)===ref),processes=(rows.get('processes')||[]).filter(p=>Number(p.id)===ref);
    assert(chars.length<=1&&processes.length<=1&&(chars.length||processes.length)&&(!chars.length||!processes.length||Number(chars[0].processId)===Number(processes[0].id)),'Referencia live no resuelta sigue ambigua');
    const ownerId=chars.length?Number(chars[0].processId):Number(processes[0].id);
    const parent=(rows.get('processes')||[]).filter(p=>Number(p.id)===ownerId),exact=(rows.get('processCharacterizations')||[]).filter(p=>Number(p.processId)===ownerId);
    assert(parent.length===1&&Number(parent[0].companyId)===workspace.companyId&&exact.length===1,'Padre live ajeno o no único');
  }
  return {workspace:current,rows,owners};
}
export async function loadRealOwnerLiveSnapshot(workspace:AnnualWorkspaceRecord) {
  if(workspace.year!==2027||workspace.sourceYear!==2026||workspace.storage!=='namespace')return undefined;
  return withoutAnnualScope(()=>withAnnualCompanyLease(workspace.companyId,async c=>{
    await c.beginTransaction();try{
      const receipts=await loadReceipts(c,workspace.companyId,2026,2027);
      return receipts.length?await liveSnapshotOnConnection(c,workspace,receipts):undefined;
    }finally{await c.rollback();}
  }));
}
export async function withRealOwnerIncorporationContextOnConnection<T>(c:PoolConnection,input:RealOwnerInput,operation:(context:TypedContext|undefined)=>Promise<T>):Promise<T> {
  assertAnnualManager(input.actor,input.companyId);
  const receipts=await loadReceipts(c,input.companyId,input.sourceYear,input.targetYear);
  if(!receipts.length)return operation(undefined);
  validateInput(input);const checked=await verifyOwnerContextOnConnection(c,{...input,choices:receipts.map(choiceOf)},'incorporation');
  try{assertReceiptScope(receipts,checked.source,checked.target);await readCompanyDataset(c,checked.source,checked.context);await liveSnapshotOnConnection(c,checked.target,receipts);
    return await operation(checked.context);
  }finally{expireOwnerContext(checked.context);}
}
