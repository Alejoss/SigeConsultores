import { TRPCError } from '@trpc/server';
import type { PoolConnection, ResultSetHeader } from 'mysql2/promise';
import { BUSINESS_TABLE_NAMES, namespaceTable, quoteIdentifier } from './manifest';
import { annualHash, copyWorkspaceRows, prepareNamespace, validateNewYearCopy } from './migration';
import { annualRows, assertAnnualManager, BASE_YEAR, PRESERVE_STRATEGY, validateStrategy, workspaceOnConnection } from './store';
import type { AnnualActor, AnnualStrategy, AnnualWorkspaceRecord } from './store';
import { withAnnualCompanyLease } from './lease';
import { withoutAnnualScope } from './runtime';
import { inspectLegacyOwnershipConflicts } from './ownershipDiagnostic';
import type { AnnualOwnershipConflict } from './ownershipDiagnostic';
import { withTypedTestReview, withPersistedTypedTestReview, assertPersistedTestInput, withPersistedOwnerContextOnConnectionInTest } from './ownerResolutionTest';
import type { TypedContext, TypedInput, PersistedTypedInput } from './ownerResolutionTest';
import { withRealOwnerRecoveryContextOnConnection } from './ownerResolution';

type RecoveryScope = { companyId:number; year:number; actor:AnnualActor };
export type AnnualPreparationReview = {
  workspaceId:number; companyId:number; year:number; sourceYear:number;
  strategy:AnnualStrategy; canRecover:boolean; blockers:string[];
  presentTables:string[]; missingTables:string[]; proof:string|null;
  ownershipConflicts:AnnualOwnershipConflict[]; ownershipConflictsTruncated:boolean;
};
const conflict=(message:string):never=>{throw new TRPCError({code:'CONFLICT',message});};
function validateScope(input:RecoveryScope) {
  if (!Number.isSafeInteger(input.companyId) || input.companyId<=0 || !Number.isInteger(input.year) || input.year<=BASE_YEAR || input.year>2100) throw new TRPCError({code:'BAD_REQUEST',message:'Empresa o año de recuperación inválido'});
  assertAnnualManager(input.actor,input.companyId);
}
function pendingRecord(row:Record<string,any>,input:RecoveryScope):AnnualWorkspaceRecord {
  if (row.companyId!==input.companyId || row.year!==input.year || !Number.isSafeInteger(row.id) || row.id<=0 || row.status!=='preparing' || row.storage!=='namespace' || row.sourceYear!==input.year-1 || row.manifestVersion!==1 || row.closedAt!=null || row.closedByJson!=null) return conflict('El destino no es una preparación privada compatible; requiere revisión técnica');
  let strategy:AnnualStrategy;
  try { strategy=JSON.parse(row.strategyJson); validateStrategy(strategy); }
  catch { return conflict('Las seis opciones guardadas de la preparación no son válidas; no se sustituyen automáticamente'); }
  // This conceptual open record is internal only. Publication happens after the
  // complete copy transaction; pending destinations remain invisible to runtime.
  return {id:row.id,companyId:input.companyId,year:input.year,sourceYear:row.sourceYear,status:'open',storage:'namespace',strategy};
}
function comparableDefinition(definition:string):string {
  return definition.replace(/^CREATE TABLE `[^`]+`/,'CREATE TABLE')
    .replace(/^\s*CONSTRAINT `[^`]+` FOREIGN KEY[^\n]+\n/gm,'')
    .replace(/CONSTRAINT `[^`]+`/g,'CONSTRAINT `check`')
    .replace(/,\n\)/g,'\n)').replace(/\sAUTO_INCREMENT=\d+/g,'');
}
async function inspectOnConnection(c:PoolConnection,input:RecoveryScope,context?:TypedContext) {
  const [row]=await annualRows(c,'SELECT * FROM annualWorkspaces WHERE companyId=? AND year=? FOR UPDATE',[input.companyId,input.year]);
  if (!row) throw new TRPCError({code:'NOT_FOUND',message:'No existe una preparación interrumpida para ese año'});
  const target=pendingRecord(row,input);
  const blockers:string[]=[];
  const prefix=`aw_${target.id}_`;
  const objects=await annualRows(c,'SELECT TABLE_NAME name,TABLE_TYPE type,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,?)=? ORDER BY TABLE_NAME',[prefix.length,prefix]);
  const byName=new Map(objects.map(object=>[String(object.name),object]));
  const expected=new Set(BUSINESS_TABLE_NAMES.map(table=>namespaceTable(target.id,table)));
  const presentTables:string[]=[],missingTables:string[]=[],definitions:Array<[string,string]>=[];
  for (const object of objects) if (!expected.has(String(object.name))) blockers.push(`Objeto no reconocido en el destino: ${object.name}; no se elimina ni modifica`);
  for (const table of BUSINESS_TABLE_NAMES) {
    const name=namespaceTable(target.id,table),object=byName.get(name);
    if (!object) { missingTables.push(table); continue; }
    presentTables.push(table);
    if (object.type!=='BASE TABLE' || object.engine!=='InnoDB') { blockers.push(`Estructura no transaccional o inesperada: ${table}`); continue; }
    if ((await annualRows(c,`SELECT 1 found FROM ${quoteIdentifier(name)} LIMIT 1 FOR UPDATE`)).length) blockers.push(`El destino contiene información en ${table}; no se borra ni sobrescribe`);
    const [baseDefinition]=await annualRows(c,`SHOW CREATE TABLE ${quoteIdentifier(table)}`);
    const [targetDefinition]=await annualRows(c,`SHOW CREATE TABLE ${quoteIdentifier(name)}`);
    const original=comparableDefinition(String(baseDefinition['Create Table']));
    const actual=comparableDefinition(String(targetDefinition['Create Table']));
    definitions.push([table,actual]);
    if (original!==actual) blockers.push(`La estructura existente de ${table} no coincide con el manifiesto actual`);
  }
  const triggers=await annualRows(c,'SELECT TRIGGER_NAME name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND LEFT(EVENT_OBJECT_TABLE,?)=?',[prefix.length,prefix]);
  if (triggers.length) blockers.push('El destino tiene triggers no previstos; requiere revisión técnica');
  const checks:Array<[string,string,number[]]>= [
    ['annualProcessStates','workspaceId=?',[target.id]],
    ['annualEntityLineage','workspaceId=? OR sourceWorkspaceId=?',[target.id,target.id]],
    ['annualFileRetentions','workspaceId=?',[target.id]],
    ['annualHistoricalResolutions','targetWorkspaceId=? OR sourceWorkspaceId=?',[target.id,target.id]],
    ['operationalReports','originWorkspaceId=?',[target.id]],
    ['annualWorkspaces','companyId=? AND sourceYear=?',[input.companyId,input.year]],
  ];
  for (const [table,predicate,args] of checks) {
    if ((await annualRows(c,`SELECT 1 found FROM ${quoteIdentifier(table)} WHERE ${predicate} LIMIT 1 FOR UPDATE`,args)).length) blockers.push(`Hay metadatos o referencias de uso en ${table}; no se reinician`);
  }
  let source:AnnualWorkspaceRecord|undefined,sourceHash:string|undefined;
  let ownershipConflicts:AnnualOwnershipConflict[]=[],ownershipConflictsTruncated=false;
  if (!blockers.length) {
    try {
      source=await workspaceOnConnection(c,input.companyId,target.sourceYear!);
      const plan=await validateNewYearCopy(c,source,target,undefined,new Set(missingTables),context);
      sourceHash=annualHash(Array.from(plan.original).map(([table,rows])=>[table,[...rows].sort((a,b)=>Number(a.id)-Number(b.id))]));
    } catch(error) {
      // No raw SQL, credentials, stack or connection details in the API response.
      blockers.push(error instanceof TRPCError ? error.message : 'No se pudo verificar la copia del origen; requiere revisión técnica');
      // Only enrich the existing ownership blocker. Never bypass validation,
      // choose a parent, or produce a recovery proof when a conflict exists.
      const ownershipBlocker=error instanceof TRPCError && error.code==='PRECONDITION_FAILED' ? /^Propietario de caracterización ambiguo en (processParticipants|processResources), id (\d+); requiere resolución explícita$/.exec(error.message) : null;
      if (source && ownershipBlocker) {
        try {
          const details=await inspectLegacyOwnershipConflicts(c,source,{table:ownershipBlocker[1] as AnnualOwnershipConflict['table'],recordId:Number(ownershipBlocker[2])});
          ownershipConflicts=details.conflicts; ownershipConflictsTruncated=details.truncated;
        } catch {
          blockers.push('No se pudo ampliar el detalle de propiedad; el bloqueo se mantiene y requiere revisión técnica');
        }
      }
    }
  }
  const proof=blockers.length?null:annualHash({version:1,row,source,sourceHash,presentTables,missingTables,definitions});
  const review:AnnualPreparationReview={workspaceId:target.id,companyId:target.companyId,year:target.year,sourceYear:target.sourceYear!,strategy:target.strategy,canRecover:blockers.length===0,blockers,presentTables,missingTables,proof,ownershipConflicts,ownershipConflictsTruncated};
  return {review,target,source,sourceHash};
}
/** Authorized SELECT-only diagnostic. Never registers 2026 or creates DDL. The
 * lease and transaction keep this inspection serialized with annual operations.
 */
export async function reviewAnnualPreparation(input:RecoveryScope):Promise<AnnualPreparationReview> {
  validateScope(input);
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=> {
    await c.beginTransaction();
    try { return await withRecoveryInspection(c,input,undefined,async checked=>checked.review); }
    finally { await c.rollback(); }
  }));
}
/** Internal TEST-only review using the SAME inspection and validators as recovery.
 * The decision capability expires at rollback. Never mint a recovery proof from it.
 * No router exports this entry point; no business write or metadata persistence.
 */
export async function reviewTypedAnnualPreparationInTest(input:TypedInput):Promise<AnnualPreparationReview & {typedProjectionValidated:boolean}> {
  return withTypedTestReview(input,async (c,_source,_target,context)=> {
    const {review}=await inspectOnConnection(c,{companyId:context.companyId,year:context.targetYear,actor:{role:'manager',companyId:context.companyId}},context);
    const typedProjectionValidated=review.blockers.length===0;
    return {...review,typedProjectionValidated,canRecover:false,proof:null,blockers:[...review.blockers,'Decisiones tipadas de TEST no persistidas; la recuperación permanece bloqueada']};
  });
}
/** Rebuilds a fresh capability from the separate TEST metadata table. Neither
 * the public review nor recovery routes receive it; no recovery is executed.
 */
export async function reviewPersistedAnnualPreparationInTest(input:PersistedTypedInput):Promise<AnnualPreparationReview & {typedProjectionValidated:boolean;decisionsPersisted:true}> {
  return withPersistedTypedTestReview(input,async (c,_source,_target,context)=> {
    const {review}=await inspectOnConnection(c,{companyId:context.companyId,year:context.targetYear,actor:{role:'manager',companyId:context.companyId}},context);
    return {...review,typedProjectionValidated:review.blockers.length===0,decisionsPersisted:true,canRecover:false,proof:null,blockers:[...review.blockers,'Registro persistido validado solo en TEST; la recuperación real no está habilitada']};
  });
}
/** Separate, explicitly confirmed recovery. create/list/GET never call this.
 * No DELETE, REPLACE, IGNORE, reset, option change or unknown row adoption.
 */
type RecoveryInput=RecoveryScope & {workspaceId:number;sourceYear:number;strategy:AnnualStrategy;proof:string;confirmation:string};
type Inspected=Awaited<ReturnType<typeof inspectOnConnection>> & {receiptDigest?:string};
const TEST_PROOF_PREFIX='TEST_OWNER_RECOVERY_V1:';
async function withRecoveryInspection<T>(c:PoolConnection,input:RecoveryScope,persisted:PersistedTypedInput|undefined,operation:(checked:Inspected,context?:TypedContext)=>Promise<T>):Promise<T> {
  if (!persisted) {
    if (input.year!==2027) return operation(await inspectOnConnection(c,input));
    return withRealOwnerRecoveryContextOnConnection(c,{companyId:input.companyId,sourceYear:2026,targetYear:2027,actor:input.actor},async(_source,_target,context,receiptDigest)=>{
      const checked=await inspectOnConnection(c,input,context);
      if (!context) return operation(checked);
      const review={...checked.review,proof:checked.review.proof===null?null:annualHash({lane:'persisted-owner-recovery-real-v2',originalProof:checked.review.proof,receiptDigest,actor:input.actor})};
      return operation({...checked,review,receiptDigest},context);
    });
  }
  return withPersistedOwnerContextOnConnectionInTest(c,persisted,async(_source,_target,context,receiptDigest)=>{
    const checked=await inspectOnConnection(c,input,context);
    const review={...checked.review,proof:checked.review.proof===null?null:TEST_PROOF_PREFIX+annualHash({lane:'persisted-owner-recovery-test-v1',originalProof:checked.review.proof,receiptDigest,actor:input.actor})};
    return operation({...checked,review,receiptDigest},context);
  });
}
/** Recoverable diagnostic exclusive to synthetic TEST. Never returns a public proof. */
export async function reviewPersistedAnnualRecoveryInTest(rawInput:PersistedTypedInput):Promise<AnnualPreparationReview & {testOnly:true}> {
  const input=structuredClone(rawInput);assertPersistedTestInput(input);
  const scope:RecoveryScope={companyId:input.companyId,year:input.targetYear,actor:input.actor};validateScope(scope);
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=>{
    await c.beginTransaction();
    try {return await withRecoveryInspection(c,scope,input,async checked=>({...checked.review,testOnly:true as const}));}
    finally {await c.rollback();}
  }));
}
export async function recoverPersistedAnnualPreparationInTest(rawInput:RecoveryInput):Promise<AnnualWorkspaceRecord> {
  const input=structuredClone(rawInput);
  const persisted:PersistedTypedInput={companyId:input.companyId,sourceYear:input.sourceYear,targetYear:input.year,actor:input.actor,confirmation:'REVISAR DECISIONES PERSISTIDAS TEST'};
  assertPersistedTestInput(persisted);
  return recoverAnnualPreparationCore(input,persisted);
}
/** Public entry point deliberately has no mode/context argument. */
export async function recoverAnnualPreparation(input:RecoveryInput):Promise<AnnualWorkspaceRecord> {
  return recoverAnnualPreparationCore(input);
}
async function recoverAnnualPreparationCore(input:RecoveryInput,persisted?:PersistedTypedInput):Promise<AnnualWorkspaceRecord> {
  validateScope(input); validateStrategy(input.strategy);
  const proofPattern=persisted?/^TEST_OWNER_RECOVERY_V1:[a-f0-9]{64}$/:/^[a-f0-9]{64}$/;
  const confirmation=persisted?`RECUPERAR ${input.year} SOLO TEST`:`RECUPERAR ${input.year}`;
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId<=0 || input.workspaceId>2147483647 || input.sourceYear!==input.year-1 || !proofPattern.test(input.proof) || input.confirmation!==confirmation) throw new TRPCError({code:'BAD_REQUEST',message:`Se requiere el diagnóstico vigente y confirmación exacta ${confirmation}`});
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=> {
    await c.beginTransaction();
    let verified:Inspected;
    try {
      verified=await withRecoveryInspection(c,input,persisted,async checked=>{
        const {review,target}=checked;
        if (target.id!==input.workspaceId || target.sourceYear!==input.sourceYear || Object.keys(PRESERVE_STRATEGY).some(key=>target.strategy[key as keyof AnnualStrategy]!==input.strategy[key as keyof AnnualStrategy])) conflict('La identidad u opciones no coinciden con la preparación original');
        if (!review.canRecover) conflict(review.blockers.join('; '));
        if (review.proof!==input.proof) conflict('El origen o destino cambió desde la revisión; revisa de nuevo antes de recuperar');
        return checked;
      });
    } finally { await c.rollback(); }
    // DDL cannot be rolled back. Only the verified private, empty namespace is
    // completed; source definitions, identities and business rows are untouched.
    await prepareNamespace(c,verified.source!,verified.target,new Set(verified.review.missingTables));
    await c.beginTransaction();
    try {
      return await withRecoveryInspection(c,input,persisted,async(current,context)=>{
        if (current.target.id!==verified.target.id || annualHash(current.target)!==annualHash(verified.target) || current.sourceHash!==verified.sourceHash || annualHash(current.source)!==annualHash(verified.source) || current.receiptDigest!==verified.receiptDigest || !current.review.canRecover || current.review.missingTables.length) conflict('El origen o destino cambió o dejó de ser recuperable; no se publicó el año');
        await copyWorkspaceRows(c,current.source!,current.target,'new-year',context);
        await c.query('INSERT INTO annualProcessStates(workspaceId,processId,status) SELECT ?,id,\'pending\' FROM '+quoteIdentifier(namespaceTable(current.target.id,'processes')),[current.target.id]);
        const [published]=await c.query<ResultSetHeader>("UPDATE annualWorkspaces SET status='open' WHERE id=? AND companyId=? AND year=? AND status='preparing' AND storage='namespace'",[current.target.id,input.companyId,input.year]);
        if (published.affectedRows!==1) conflict('La publicación no confirmó exactamente una preparación; se revierte la copia');
        await c.commit();
        return current.target;
      });
    } catch(error) { await c.rollback(); throw error; }
  }));
}
