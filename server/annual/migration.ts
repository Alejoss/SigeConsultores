import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { PoolConnection } from 'mysql2/promise';
import {
  ANNUAL_TABLE_MANIFEST, BUSINESS_TABLE_NAMES, MANIFEST_BY_TABLE,
  commitmentSourceTables, commitmentParentId, namespaceTable, quoteIdentifier,
} from './manifest';
 import { annualRows, retainFileOnConnection, workspaceOnConnection } from './store';
import type { AnnualWorkspaceRecord } from './store';
import { runInAnnualScope } from './runtime';
import { getConsolidatedScheduleActivities } from '../lib/consolidatedScheduleActivities';
import { additionalActivitySnapshot, exactCommitmentReference, resetAdditionalCommitment, resetAdditionalPeriod } from './additionalActivities';
import { exactOtgSnapshot, parseOtgMatrix, resetOtgExecution } from './otgActivities';
import { parseAnnualStoredFodaCategory } from './fodaJson';
import { collectAnnualParticipantDependencies } from './participantDependencies';
import { CORPORATE_FODA_TABLES, planCorporateFodaIdentity } from './corporateFodaIdentity';
import { validateHistoricalScalarReferences, allowsHistoricalScalarReference, historicalScalarReferencesForRow, allHistoricalScalarReferences } from './historicalScalarReferences';
import type { ValidatedHistoricalScalars } from './historicalScalarReferences';
import { validatePreservedCommitment } from './preservedCommitment';
import { assertContextWorkspace, assertContextProjection, hasVerifiedConflict, assertResolvedGraph, typedRowsForProcess } from './ownerResolutionTest';
import type { TypedContext, TypedWorkspaceScope } from './ownerResolutionTest';

export type AnnualRow = Record<string,any>;
export type AnnualDataset = Map<string,AnnualRow[]>;
const fail = (message:string):never => { throw new TRPCError({code:'PRECONDITION_FAILED',message}); };
const physical = (w:AnnualWorkspaceRecord,t:string)=>quoteIdentifier(w.storage==='base'?t:namespaceTable(w.id,t));
function canonical(value:any):any {
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString('base64');
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
export function annualHash(value:unknown):string { return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex'); }
export function parseAnnualJson(value:unknown,label:string):any {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return structuredClone(value);
  try { return JSON.parse(value); } catch { return fail(`JSON inválido en ${label}; no se permite migración aproximada`); }
}
/** Tenant SQL predicates are built only from this explicit manifest, never inferred by name. */
export function companyOwnershipPredicate(w:AnnualWorkspaceRecord,table:string,alias='r',seen=new Set<string>()):string {
  if (seen.has(table)) throw new Error(`Dependencia circular de propiedad ${table}`);
  const next = new Set(seen).add(table);
  const entry = MANIFEST_BY_TABLE.get(table);
  const owner = entry?.ownership;
  if (!owner || entry?.policy==='shared') throw new Error(`Tabla sin propiedad anual ${table}`);
  const col = (name:string)=>`${alias}.${quoteIdentifier(name)}`;
  const child = (parentTable:string,column:string)=>`${col(column)} IN (SELECT p.id FROM ${physical(w,parentTable)} p WHERE ${companyOwnershipPredicate(w,parentTable,'p',next)})`;
  if (owner.kind==='company') return `${col(owner.column || 'companyId')}=${w.companyId}`;
  if (owner.kind==='process') return child('processes',owner.column || 'processId');
  if (owner.kind==='parent') return child(owner.table,owner.column);
  if (owner.kind==='characterization') {
    return `(${child('processCharacterizations',owner.column)} OR ${child('processes',owner.column)})`;
  }
  if (owner.kind==='finding') return `${col('companyId')}=${w.companyId}`;
  throw new Error('Propiedad desconocida');
}
async function assertUnambiguousLegacyOwnership(c:PoolConnection,w:AnnualWorkspaceRecord,context?:TypedContext) {
  if (context) assertContextWorkspace(context,w);
  // Reference can be a characterization PK or logical process PK. If both
  // resolve to different processes, fail instead of copying another company's row.
  for (const table of ['processParticipants','processResources']) {
    const rows = await annualRows(c,`SELECT r.id,r.processCharacterizationId,c.processId canonicalProcessId,p.id legacyProcessId FROM ${physical(w,table)} r LEFT JOIN ${physical(w,'processCharacterizations')} c ON c.id=r.processCharacterizationId LEFT JOIN ${physical(w,'processes')} p ON p.id=r.processCharacterizationId WHERE ${companyOwnershipPredicate(w,table)} AND c.processId IS NOT NULL AND p.id IS NOT NULL AND c.processId<>p.id`);
    for (const row of rows) if (!context || !hasVerifiedConflict(context,w,table,Number(row.id),Number(row.processCharacterizationId))) fail(`Propietario de caracterización ambiguo en ${table}, id ${row.id}; requiere resolución explícita`);
  }
}
export async function readCompanyDataset(c:PoolConnection,w:AnnualWorkspaceRecord,context?:TypedContext):Promise<AnnualDataset> {
  await assertUnambiguousLegacyOwnership(c,w,context);
  const dataset:AnnualDataset = new Map();
  for (const table of BUSINESS_TABLE_NAMES) {
    let predicate = companyOwnershipPredicate(w,table);
    // Legacy policyId=companyId is supported only after an explicit unambiguous
    // canonical policy parent can be proven. Never silently OR a foreign policy.
    if (table==='policyObjectives' && w.storage==='base') {
      const policyOwners = await annualRows(c,'SELECT id,companyId FROM policies WHERE id=?',[w.companyId]);
      if (policyOwners.some(p=>Number(p.companyId)!==w.companyId)) {
        const [legacy] = await annualRows(c,'SELECT id FROM policyObjectives WHERE policyId=? LIMIT 1',[w.companyId]);
        if (legacy) fail('policyId coincide con empresa y política de otra empresa; propiedad ambigua');
      } else predicate = `(${predicate} OR r.policyId=${w.companyId})`;
    }
    dataset.set(table,await annualRows(c,`SELECT r.* FROM ${physical(w,table)} r WHERE ${predicate} FOR SHARE`));
  }
  if (context) for (const table of ['processParticipants','processResources']) for (const row of dataset.get(table)||[]) assertResolvedGraph(context,table,row,dataset);
  return dataset;
}
/** DDL is additive, before transaction. Failed namespaces stay private preparing. */
export async function prepareNamespace(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,onlyTables?:ReadonlySet<string>):Promise<void> {
  for (const table of BUSINESS_TABLE_NAMES) {
    if (onlyTables && !onlyTables.has(table)) continue;
    const name = quoteIdentifier(namespaceTable(target.id,table));
    // LIKE does not copy FKs. The source table schema is not modified.
    await c.query(`CREATE TABLE IF NOT EXISTS ${name} LIKE ${quoteIdentifier(table)}`);
    const [max] = await annualRows(c,`SELECT COALESCE(MAX(id),0) maxId FROM ${physical(source,table)}`);
    const next = Number(max.maxId)+1;
    if (!Number.isSafeInteger(next) || next<=0) throw new Error('Reserva AUTO_INCREMENT inválida');
    await c.query(`ALTER TABLE ${name} AUTO_INCREMENT=${next}`);
  }
}
function ids(data:AnnualDataset,table:string):Set<number> { return new Set((data.get(table)||[]).map(r=>Number(r.id))); }
function rowById(data:AnnualDataset,table:string,id:any):AnnualRow {
  const rows = (data.get(table)||[]).filter(r=>Number(r.id)===Number(id));
  if (rows.length!==1) return fail(`Dependencia ${table}:${id} ausente o ambigua en el workspace`);
  return rows[0];
}
const fodaColumns=['strengths','opportunities','weaknesses','threats','matrixData'];
type FodaPolicyLink={key:string;objectiveId:number};
/** Match the stored local identity AND every policy label, never labels alone. */
function fodaPolicyLinks(row:AnnualRow):FodaPolicyLink[] {
  const links:FodaPolicyLink[]=[];
  for (const column of fodaColumns) {
    const visit=(item:any)=> {
      if (!item || typeof item!=='object') return;
      if (item.policyObjectiveId!==undefined && item.policyObjectiveId!==null && item.policyObjectiveId!=='') {
        const objectiveId=Number(item.policyObjectiveId);
        if (!['number','string'].includes(typeof item.policyObjectiveId) || !Number.isSafeInteger(objectiveId) || objectiveId<=0) fail('El identificador del Objetivo de la Política en FODA no es válido');
        const identity=item.fodaElementId ? {fodaElementId:item.fodaElementId} : item.id!=null ? {id:String(item.id)} : {statement:item.statement??null,subprocess:item.subprocess??null};
        const key=annualHash({column,identity,objectiveId,policyObjective:item.policyObjective??'',objetivoPolitica:item.objetivoPolitica??'',policyObjectiveDescription:item.policyObjectiveDescription??'',selectedObjectiveContent:item.selectedObjectiveContent??''});
        links.push({key,objectiveId});
      }
      for (const value of Object.values(item)) if (value && typeof value==='object') visit(value);
    };
    // Compatibility is read-only and limited to stored categories. OTG matrix
    // identities and incoming JSON retain their existing strict parsing.
    visit(column==='matrixData'
      ? parseAnnualJson(row[column],`processFODA.${column}`)
      : parseAnnualStoredFodaCategory(row[column],`processFODA.${column}`));
  }
  return links;
}
/** Candidates still require a global absence check on the source workspace. */
export function historicalFodaPolicyCandidates(original:AnnualRow,destination:AnnualRow,source:AnnualDataset,target:AnnualDataset):FodaPolicyLink[] {
  if (Number(original.id)!==Number(destination.id) || Number(original.processId)!==Number(destination.processId)) fail('FODA histórico no corresponde a la misma fila y proceso');
  const previous=fodaPolicyLinks(original),current=fodaPolicyLinks(destination);
  return current.filter(link=> {
    const matches=(target.get('policyObjectives')||[]).filter(o=>Number(o.id)===link.objectiveId);
    if (matches.length===1) return false;
    if (matches.length>1) fail(`Objetivo de Política ${link.objectiveId} ambiguo en el año destino`);
    if ((source.get('policyObjectives')||[]).some(o=>Number(o.id)===link.objectiveId)) fail(`El Objetivo de Política ${link.objectiveId} existe en el año origen, pero no está disponible en el destino. Debe revisarse la Política de ese año; no se reasigna ni se elimina el FODA.`);
    if (previous.filter(old=>old.key===link.key).length!==1 || current.filter(now=>now.key===link.key).length!==1) fail(`Vínculo histórico de FODA a Objetivo de Política ${link.objectiveId} cambió o es ambiguo; no se admite una referencia nueva`);
    return true;
  });
}
async function validatedHistoricalFodaReferences(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,data:AnnualDataset,destination:AnnualDataset,selected:AnnualRow[]):Promise<Map<number,Set<string>>> {
  const result=new Map<number,Set<string>>(),sourceCache=new Map<number,AnnualDataset>([[source.id,data]]);
  for (const row of destination.get('processFODA')||[]) {
    if (fodaPolicyLinks(row).every(link=>(destination.get('policyObjectives')||[]).filter(o=>Number(o.id)===link.objectiveId).length===1)) continue;
    let origin=source,original:AnnualRow;
    if (selected.some(r=>Number(r.id)===Number(row.id))) original=rowById(data,'processFODA',row.id);
    else {
      const [lineage]=await annualRows(c,"SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='processFODA' AND entityId=?",[target.id,row.id]);
      if (!lineage || Number(lineage.sourceEntityId)!==Number(row.id) || lineage.reason!=='approved-process') fail(`FODA ${row.id} sin procedencia anual exacta`);
      origin=await workspaceOnConnection(c,target.companyId,Number(lineage.sourceYear));
      if (origin.id!==Number(lineage.sourceWorkspaceId) || origin.year>=target.year) fail('Procedencia histórica de FODA no coincide con el año origen');
      if (!sourceCache.has(origin.id)) sourceCache.set(origin.id,await readCompanyDataset(c,origin));
      original=rowById(sourceCache.get(origin.id)!,'processFODA',lineage.sourceEntityId);
    }
    const candidates=historicalFodaPolicyCandidates(original,row,sourceCache.get(origin.id)!,destination);
    const absence=new Map<number,boolean>();
    for (const link of candidates) {
      if (!absence.has(link.objectiveId)) {
        const existing=await annualRows(c,`SELECT id FROM ${physical(origin,'policyObjectives')} WHERE id=? FOR SHARE`,[link.objectiveId]);
        absence.set(link.objectiveId,existing.length===0);
      }
      if (!absence.get(link.objectiveId)) fail(`Objetivo de Política ${link.objectiveId} existe fuera del alcance de esta empresa; no se admite como vínculo histórico`);
    }
    result.set(Number(row.id),new Set(candidates.map(link=>link.key)));
  }
  return result;
}
function knownJsonReferences(row:AnnualRow,table:string,data:AnnualDataset,historicalFoda:Map<number,Set<string>>):void {
  if (table==='processFODA') {
    for (const link of fodaPolicyLinks(row)) {
      if (!historicalFoda.get(Number(row.id))?.has(link.key)) rowById(data,'policyObjectives',link.objectiveId);
    }
  }
  if (table==='stakeholderSurveys' && row.linkedActionIds) {
    const actionIds = parseAnnualJson(row.linkedActionIds,'stakeholderSurveys.linkedActionIds');
    if (!Array.isArray(actionIds)) fail('linkedActionIds no es un array de identidades');
    for (const id of actionIds) rowById(data,'criticalityMatrix',id);
  }
}
/** All scalar parents must exist in the same dataset/workspace. Snapshot mode
 * keeps malformed legacy references verbatim; annual new plans never guess. */
export function validateAnnualDependencies(data:AnnualDataset,historicalReferences:Map<number,any>=new Map(),historicalFoda:Map<number,Set<string>>=new Map(),historicalScalars?:ValidatedHistoricalScalars,typed?:TypedWorkspaceScope):void {
  if (typed) assertContextProjection(typed.context,typed.workspace);
  for (const [table,rows] of Array.from(data)) {
    const spec = MANIFEST_BY_TABLE.get(table)!;
    for (const row of rows) {
      if (typed && (spec.ownership?.kind==='company' || spec.ownership?.kind==='finding') && Number(row.companyId)!==typed.workspace.companyId) fail('Topología en memoria cambió: fila de otra empresa');
      for (const dep of spec.parents || []) if (row[dep.column] !== null && row[dep.column] !== undefined && row[dep.column] !== 0) {
        if (!allowsHistoricalScalarReference(historicalScalars,table,row,dep.column,dep.table,row[dep.column])) rowById(data,dep.table,row[dep.column]);
      }
      if (spec.ownership?.kind==='parent') rowById(data,spec.ownership.table,row[spec.ownership.column]);
      if (spec.ownership?.kind==='process') rowById(data,'processes',row[spec.ownership.column||'processId']);
      if (spec.ownership?.kind==='characterization' && !(typed && assertResolvedGraph(typed.context,table,row,data,typed.workspace.id===typed.context.targetId))) {
        const ref = Number(row[spec.ownership.column]);
        const chars=(data.get('processCharacterizations')||[]).filter(r=>Number(r.id)===ref);
        const processes=(data.get('processes')||[]).filter(r=>Number(r.id)===ref);
        if ((typed && (chars.length>1 || processes.length>1)) || (!chars.length && !processes.length) || (chars.length && processes.length && Number(chars[0].processId)!==ref)) fail(`Caracterización ambigua ${table}:${row.id}`);
      }
      if (table==='subprocessMaps') {
        for (const column of ['entrada','subprocesos','salida']) if (row[column]) {
          const payload=parseAnnualJson(row[column],`subprocessMaps.${column}`);
          if (!Array.isArray(payload)) fail(`Mapa ${column} no contiene array canónico`);
          const localIds=payload.filter((r:any)=>r?.id!==undefined).map((r:any)=>String(r.id));
          if (new Set(localIds).size!==localIds.length) fail(`IDs locales duplicados en mapa ${column}`);
        }
      }
      if (table==='policyObjectives') rowById(data,'policies',row.policyId);
      if (table==='operationalFindings' || table==='operationalFindingBaselines') rowById(data,row.sourceType==='audit'?'audits':'inspections',row.sourceId);
      if (table==='operationalFindingTasks' && Number(row.companyId)!==Number(rowById(data,'operationalFindings',row.findingId).companyId)) fail('La tarea pertenece a otra empresa que su hallazgo');
      if (table==='linkedCommitments' && row.sourceType!=='own') {
        const sourceTables = commitmentSourceTables({sourceType:row.sourceType,sourceSubId:row.sourceSubId});
        if (!sourceTables) return fail(`Fuente polimórfica no reconocida ${row.sourceType}`);
        const parentId=commitmentParentId({sourceType:row.sourceType,sourceSubId:row.sourceSubId});
        if (row.sourceWorkspaceId!=null) {
          const ref=historicalReferences.get(Number(row.id));
          if (!ref || Number(ref.workspaceId)!==Number(row.sourceWorkspaceId) || ref.sourceType!==row.sourceType || ref.entity.table!==sourceTables[0] || Number(ref.entity.id)!==Number(row.sourceId) || ref.parent.table!==sourceTables[1] || Number(ref.parent.id)!==parentId) fail(`Compromiso ${row.id} sin referencia histórica exacta validada`);
        } else {
          const entity=rowById(data,sourceTables[0],row.sourceId), parent=rowById(data,sourceTables[1],parentId);
          if (['audit_finding','inspection_finding'].includes(row.sourceType)) {
            const expected=row.sourceType==='audit_finding'?'audit':'inspection';
            if (entity.sourceType!==expected || Number(entity.companyId)!==Number(row.companyId)) fail('Hallazgo vinculado enlaza otra clase de fuente o empresa');
            if (sourceTables[1]==='operationalFindingTasks') {
              if (Number(parent.findingId)!==Number(entity.id) || Number(parent.companyId)!==Number(row.companyId)) fail('Tarea vinculada pertenece a otro hallazgo o empresa');
            } else if (Number(parent.id)!==Number(entity.id)) fail('La tarea original no coincide con el hallazgo');
          }
        }
      }
      if (table==='organizationChartNodes' && row.parentNodeId) {
        const parents=rows.filter(p=>p.chartId===row.chartId && p.nodeId===row.parentNodeId);
        if (parents.length!==1) fail(`Padre de organigrama ambiguo ${row.id}`);
      }
      if (table==='processFODA' || table==='stakeholderSurveys') knownJsonReferences(row,table,data,historicalFoda);
    }
  }
}
export function canonicalizePolicyParents(source:AnnualDataset,companyId:number):void {
  const policies = source.get('policies') || [];
  for (const objective of source.get('policyObjectives') || []) {
    const parents = policies.filter(p=>Number(p.id)===Number(objective.policyId));
    if (parents.length===1) continue;
    if (Number(objective.policyId)===companyId && policies.length===1) objective.policyId=policies[0].id;
    else fail(`policyObjectives:${objective.id} requiere política canónica inequívoca; no se elige first/latest`);
  }
}
function copy(row:AnnualRow):AnnualRow { return structuredClone(row); }
function clearFields(row:AnnualRow,fields:string[],value:any='') { for (const field of fields) if (field in row) row[field]=value; }
/** Explicit execution fields only; unknown JSON fields and logical identities stay intact. */
export function resetApprovedExecution(value:any):any {
  if (Array.isArray(value)) return value.map(resetApprovedExecution);
  if (!value || typeof value!=='object') return value;
  const result:AnnualRow = {};
  const numeric = new Set(['percentageCompleted','porcentajeAlcanzado','avanceMeta','completionPercentage','progress','actualCompletion']);
  const measurementArrays = new Set(['monthlyProgress','monthlyValues','checklistValues','puntualSumValues','ooMonthlyValues','ooChecklistValues','monthlyTrackingValues','monthlyChecklistValues','completedOccurrenceDates']);
  const completion = new Set(['objetivoLogrado','mejoraImplementada','implementacionCumplio','realizado']);
  const observation = new Set(['condicionActual','trackingCurrentValue','currentValue','actualValue','measurementDate','completedAt','evidence','evidencia','observations','observaciones']);
  for (const [key,v] of Object.entries(value)) {
    if (numeric.has(key)) result[key]=0;
    else if (measurementArrays.has(key)) result[key]=[];
    else if (completion.has(key)) result[key]='NO';
    else if (key==='completed') result[key]=typeof v==='boolean'?false:'NO';
    else if (observation.has(key)) result[key]=null;
    else result[key]=resetApprovedExecution(v);
  }
  return result;
}
const corporateBindings = new Set(['company_compliance','audit_finding','checklist_action','checklist_vigency']);
export function newYearDataset(source:AnnualDataset,target:AnnualWorkspaceRecord):AnnualDataset {
  const result:AnnualDataset = new Map(BUSINESS_TABLE_NAMES.map(t=>[t,[]]));
  for (const spec of ANNUAL_TABLE_MANIFEST) {
    if (spec.policy==='shared') continue;
    let rows=(source.get(spec.table)||[]).map(copy);
    if (spec.policy==='pending' || spec.policy==='empty') rows=[];
    if (spec.policy==='strategy') {
      const s=target.strategy;
      if (spec.table==='companyInfo') for (const row of rows) {
        if (!s.purpose) row.proposito=''; if (!s.mission) row.mision=''; if (!s.vision) row.vision='';
      }
      if ((spec.table==='companyValues' && !s.values) || (['policies','policyObjectives'].includes(spec.table) && !s.policy) || (['strategicObjectives','strategicObjectiveMeasurementConfigs'].includes(spec.table) && !s.strategicObjectives)) rows=[];
    }
    if (spec.table==='processCharacterizations') for (const row of rows) clearFields(row,['objective','scope','resources','participants']);
    if (spec.table==='managementPrograms') for (const row of rows) { row.plannedActions=0; row.completedActions=0; }
    if (spec.table==='programActionBaselines') for (const row of rows) { row.legacyPlannedActions=0; row.legacyCompletedActions=0; }
    if (['operationalFindings','operationalFindingBaselines'].includes(spec.table)) rows=rows.filter(r=>r.sourceType==='audit');
    if (spec.table==='operationalFindingTasks') {
      const retained=ids(result,'operationalFindings'); rows=rows.filter(r=>retained.has(Number(r.findingId)));
    }
    if (spec.table==='linkedCommitments') rows=rows.filter(r=>corporateBindings.has(r.sourceType));
    if (spec.table==='linkedCommitmentEvidence') {
      const retained=ids(result,'linkedCommitments'); rows=rows.filter(r=>retained.has(Number(r.linkedCommitmentId)));
    }
    if (spec.table==='documents') rows=rows.filter(r=> {
      if (r.documentName==='Mapa de Procesos - Imagen') return true;
      if (r.documentType==='Politica') return target.strategy.policy;
      const owner=rowById(source,'processes',r.processId);
      if (owner.name!=='Documentos Generales') return false; // approved process later
      // Published upload stores only the user filename and a mixed enum, not
      // a reliable section association. Preserve when all possible sections
      // are retained; otherwise fail, never guess or silently drop an attachment.
      if (r.documentType==='Varios' || r.documentType==='Programa') {
        if (!target.strategy.values || !target.strategy.strategicObjectives) fail(`Documento general ${r.id} sin sección canónica; requiere atribución explícita antes de aplicar opciones`);
        return true;
      }
      return true;
    });
    result.set(spec.table,rows);
  }
  return result;
}
export async function collectAnnualFileKeys(c:PoolConnection,rows:AnnualRow[],workspaceId:number,reason:string) {
  const visit=async(value:any,path:string):Promise<void> => {
    if (!value || typeof value!=='object') return;
    for (const [column,item] of Object.entries(value)) {
      if ((/filekey$/i.test(column) || column==='evidencePdfKey') && typeof item==='string' && item.trim()) await retainFileOnConnection(c,item,workspaceId,`${reason}:${path}${column}`);
      else if (item && typeof item==='object') await visit(item,`${path}${column}.`);
      else if (typeof item==='string' && /^(\s)*[\[{]/.test(item)) {
        let parsed:any; try { parsed=JSON.parse(item); } catch { continue; }
        await visit(parsed,`${path}${column}.`);
      }
    }
  };
  for (const row of rows) await visit(row,'');
}
async function historicalScalarsOnConnection(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,sourceData:AnnualDataset,destination:AnnualDataset,selected:AnnualDataset,missingTargetTables:ReadonlySet<string>=new Set()):Promise<ValidatedHistoricalScalars> {
  const origins=new Map<number,{workspace:AnnualWorkspaceRecord;data:AnnualDataset}>([[source.year,{workspace:source,data:sourceData}]]);
  return validateHistoricalScalarReferences({
    companyId:target.companyId,source,target,sourceData,destination,selected,hash:annualHash,
    loadOrigin:async(companyId,year)=> {
      if (!origins.has(year)) {
        const workspace=await workspaceOnConnection(c,companyId,year);
        origins.set(year,{workspace,data:await readCompanyDataset(c,workspace)});
      }
      return origins.get(year)!;
    },
    loadLineage:(table,id)=>annualRows(c,'SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=? FOR UPDATE',[target.id,table,id]),
    // Only a read-only catalogue inspection may certify a physically missing
    // destination table. Ordinary creation/incorporation never supplies this set.
    parentExists:async(workspace,table,id)=>workspace.id===target.id && missingTargetTables.has(table) ? false : (await annualRows(c,`SELECT id FROM ${physical(workspace,table)} WHERE id=? FOR SHARE`,[id])).length>0,
  });
}
function withHistoricalScalars(reference:any,historicalScalars:ValidatedHistoricalScalars|undefined,table:string,row:AnnualRow):any {
  const references=historicalScalarReferencesForRow(historicalScalars,table,row);
  if (!references.length) return reference;
  if (reference!==null && reference!==undefined && (typeof reference!=='object' || Array.isArray(reference))) fail(`Metadatos de procedencia inválidos en ${table}:${row.id}`);
  return {...reference,historicalScalarReferences:{version:1,status:'pending-reference',references}};
}
async function insertAnnualRow(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,table:string,sourceRow:AnnualRow,destinationRow:AnnualRow,reason:string,decisionIds:number[]=[],reference:unknown=null,allowPlaceholder=false):Promise<void> {
  const targetTable=physical({...target,storage:'namespace'},table);
  const [occupied] = await annualRows(c,`SELECT * FROM ${targetTable} WHERE id=? FOR UPDATE`,[destinationRow.id]);
  const [lineage] = await annualRows(c,'SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=? FOR UPDATE',[target.id,table,destinationRow.id]);
  const storedDestinationHash=async()=> {
    if (table!=='linkedCommitments') return annualHash(destinationRow);
    // The approved reset produces a YYYY-MM-DD string; MySQL returns DATE as a
    // Date. Hash the actual persisted row, not its pre-write representation.
    const [stored]=await annualRows(c,`SELECT * FROM ${targetTable} WHERE id=? FOR UPDATE`,[destinationRow.id]);
    if (!stored) fail(`Compromiso ${destinationRow.id} no persistió en el año destino`);
    return annualHash(stored);
  };
  if (occupied) {
    // Only a preparing organizational header generated by us can be promoted.
    // Destination user edits or unknown occupied IDs are always rejected.
    if (!allowPlaceholder || !lineage || lineage.reason!=='new-year' || lineage.destinationHash!==annualHash(occupied)) fail(`Colisión de ID anual ${table}:${destinationRow.id}; nunca sobrescribir/IGNORE`);
    const columns=Object.keys(destinationRow).filter(k=>k!=='id');
    await c.query(`UPDATE ${targetTable} SET ${columns.map(k=>quoteIdentifier(k)+'=?').join(',')} WHERE id=?`,[...columns.map(k=>destinationRow[k]),destinationRow.id]);
    await c.query('UPDATE annualEntityLineage SET sourceHash=?,destinationHash=?,reason=?,sourceDecisionIdsJson=?,referenceJson=? WHERE id=?',[annualHash(sourceRow),await storedDestinationHash(),reason,JSON.stringify(decisionIds),reference===null?null:JSON.stringify(reference),lineage.id]);
  } else {
    if (lineage) fail(`Lineage sin entidad destino ${table}:${destinationRow.id}`);
    const columns=Object.keys(destinationRow);
    await c.query(`INSERT INTO ${targetTable} (${columns.map(quoteIdentifier).join(',')}) VALUES (${columns.map(()=>'?').join(',')})`,columns.map(k=>destinationRow[k]));
    let sourceYear=source.year, sourceWorkspaceId=source.id;
    if (MANIFEST_BY_TABLE.get(table)?.policy==='training-history' && source.storage==='namespace') {
      const [origin]=await annualRows(c,'SELECT sourceYear,sourceWorkspaceId FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=?',[source.id,table,sourceRow.id]);
      if (origin) { sourceYear=Number(origin.sourceYear); sourceWorkspaceId=Number(origin.sourceWorkspaceId); }
    }
    await c.query('INSERT INTO annualEntityLineage(workspaceId,tableName,entityId,sourceWorkspaceId,sourceYear,sourceTableName,sourceEntityId,sourceHash,destinationHash,reason,sourceDecisionIdsJson,referenceJson) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[target.id,table,destinationRow.id,sourceWorkspaceId,sourceYear,table,sourceRow.id,annualHash(sourceRow),await storedDestinationHash(),reason,JSON.stringify(decisionIds),reference===null?null:JSON.stringify(reference)]);
  }
  await collectAnnualFileKeys(c,[destinationRow],target.id,`${table}:${destinationRow.id}`);
}
/** SELECT-only plan: the recovery diagnostic must not create tables, register
 * workspaces or write file retentions. Missing tables come from its catalogue.
 * The actual copy always repeats these same strict validators in its transaction.
 */
export async function validateNewYearCopy(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,original?:AnnualDataset,missingTargetTables:ReadonlySet<string>=new Set(),context?:TypedContext) {
  if (context) { assertContextWorkspace(context,source); assertContextProjection(context,target); }
  const sourceData=original??await readCompanyDataset(c,source,context);
  if (context) validateAnnualDependencies(sourceData,new Map(),new Map(),undefined,{context,workspace:source});
  const normalized:AnnualDataset=new Map(Array.from(sourceData).map(([t,r])=>[t,r.map(copy)]));
  canonicalizePolicyParents(normalized,source.companyId);
  const destination=newYearDataset(normalized,target);
  const references=new Map<number,any>();
  for (const row of destination.get('linkedCommitments')||[]) if (row.sourceWorkspaceId!=null) references.set(Number(row.id),await exactCommitmentReference(c,source,row));
  const historicalScalars=await historicalScalarsOnConnection(c,source,target,sourceData,destination,destination,missingTargetTables);
  validateAnnualDependencies(destination,references,new Map(),historicalScalars,context?{context,workspace:target}:undefined);
  return {original:sourceData,destination,historicalScalars,references};
}
export async function copyWorkspaceRows(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,mode:'new-year'|'snapshot',context?:TypedContext):Promise<void> {
  if (context) {
    if (mode!=='new-year') fail('Contexto tipado TEST no autoriza snapshots');
    assertContextWorkspace(context,source);assertContextProjection(context,target);
  }
  const original=await readCompanyDataset(c,source,context);
  // Retain ALL origin keys, including empty/new-year excluded tables and pending
  // program/inspection evidence. No source object gets deleted on rollover.
  for (const [table,rows] of Array.from(original)) await collectAnnualFileKeys(c,rows,source.id,`source:${table}`);
  const normalized:AnnualDataset=new Map(Array.from(original).map(([t,r])=>[t,r.map(copy)]));
  const plan=mode==='new-year'?await validateNewYearCopy(c,source,target,original,new Set(),context):undefined;
  const destination=plan?.destination??normalized;
  const historicalScalars=plan?.historicalScalars;
  for (const [table,rows] of Array.from(destination)) for (const row of rows) await insertAnnualRow(c,source,target,table,rowById(original,table,row.id),row,mode,[],withHistoricalScalars(null,historicalScalars,table,row));
  if (context) {
    const persisted:AnnualDataset=new Map();
    for (const table of BUSINESS_TABLE_NAMES) persisted.set(table,await annualRows(c,`SELECT * FROM ${physical(target,table)} FOR SHARE`));
    validateAnnualDependencies(persisted,plan!.references,new Map(),historicalScalars,{context,workspace:target});
    for (const table of ['processParticipants','processCharacterizations','processes']) if ((persisted.get(table)||[]).length!==(destination.get(table)||[]).length) fail(`Copia tipada incompleta en ${table}`);
  }
}
export function processRows(data:AnnualDataset,table:string,processId:number,context?:TypedContext):AnnualRow[] {
  const rows=data.get(table)||[];
  const spec=MANIFEST_BY_TABLE.get(table)!;
  if (spec.ownership?.kind==='process') { const column=spec.ownership.column || 'processId'; return rows.filter(r=>Number(r[column])===processId); }
  if (spec.ownership?.kind==='characterization') {
    if (context) return typedRowsForProcess(context,data,table as 'processParticipants'|'processResources',processId);
    const charIds=new Set((data.get('processCharacterizations')||[]).filter(r=>Number(r.processId)===processId).map(r=>Number(r.id)));
    return rows.filter(r=>charIds.has(Number(r.processCharacterizationId)) || Number(r.processCharacterizationId)===processId);
  }
  if (spec.ownership?.kind==='parent') {
    const parentIds=new Set(processRows(data,spec.ownership.table,processId,context).map(r=>Number(r.id)));
    return rows.filter(r=>parentIds.has(Number(r[(spec.ownership as {column:string}).column])));
  }
  return rows.filter(r=>Number(r.processId)===processId);
}
function requireExactIdentity(rows:any[],id:any,index:any,label:string):any {
  if (id===undefined || id===null || id==='') return fail(`Falta identidad exacta ${label}; índice no sustituye ID`);
  const matches=rows.filter(r=>String(r.id)===String(id));
  if (matches.length!==1 || (index!==undefined && rows[index]!==matches[0])) return fail(`Identidad ${label} ausente/ambigua o cambió desde aprobación`);
  return matches[0];
}
function comparableActivity(activity:any):any {
  const result=copy(activity); delete result.daysRemaining;
  return result;
}
/** Materializes task identities from actual approval decisions. No close/review
 * items, no whole-plan masquerading as selected actions, no source-cycle close.
 */
export async function incorporateProcessRows(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,processId:number,cycle:AnnualRow,decisions:AnnualRow[],context?:TypedContext):Promise<string> {
  const data=await readCompanyDataset(c,source,context);
  const normalized:AnnualDataset=new Map(Array.from(data).map(([t,r])=>[t,r.map(copy)]));
  canonicalizePolicyParents(normalized,source.companyId);
  const currentActivities=await runInAnnualScope(source,()=>getConsolidatedScheduleActivities(processId));
  const currentByKey=new Map(currentActivities.filter(a=>['stakeholder','foda','objective','compliance','linked_commitment','output_release'].includes(a.type)).map(a=>[`schedule:${a.id}`,a]));
  const latestFoda=processRows(data,'processFODA',processId,context).sort((a,b)=>new Date(b.updatedAt).getTime()-new Date(a.updatedAt).getTime())[0];
  if (latestFoda?.matrixData) parseOtgMatrix(latestFoda.matrixData);
  const approvedKeys=new Set(decisions.filter(d=>d.itemType!=='participant_kpi').map(d=>d.sourceItemKey));
  if (approvedKeys.size!==decisions.filter(d=>d.itemType!=='participant_kpi').length) fail('Identidades de actividad duplicadas en las decisiones aprobadas');
  for (const key of Array.from(currentByKey.keys())) if (!approvedKeys.has(key)) {
    if (key.startsWith('schedule:foda-task:')) fail('Hay tareas OTG que no estaban incluidas en la aprobación anterior. En Ver preparación, pulsa Actualizar preparación, decide las tareas nuevas, marca el proceso como listo y solicita nueva aprobación de Gerencia. Las decisiones anteriores y los datos de 2026 se conservan.');
    const activity=currentByKey.get(key)!;
    fail(`La actividad «${activity.action}» no está incluida en la preparación aprobada. En Ver preparación, pulsa Actualizar preparación, decide las actividades nuevas, marca el proceso como listo y solicita nueva aprobación de Gerencia. Las decisiones vigentes y los datos de 2026 se conservan.`);
  }
  // The published decision payload contains exact activity identity but not
  // every parent definition. Reject parent edits newer than preparation rather
  // than silently migrating changed definitions under an old approval.
  // markReady explicitly reconfirms the updated preparation. Old decision IDs
  // are retained by refresh; their creation date is not the new approval epoch.
  const preparedAt=cycle.preparedAt ? new Date(cycle.preparedAt).getTime() : decisions.length ? Math.min(...decisions.map(d=>new Date(d.createdAt).getTime())) : new Date(cycle.managerReviewedAt).getTime();
  if (!Number.isFinite(preparedAt) || preparedAt>new Date(cycle.managerReviewedAt).getTime()) fail('La fecha de preparación no corresponde a la aprobación de Gerencia; debe marcar listo y aprobar de nuevo');
  for (const table of ['processCharacterizations','subprocessMaps','processResources','procedures','processFODA','processTacticalObjectives','criticalityMatrix','participantWorkerKpis','processOutputReleaseControls']) {
    for (const row of processRows(data,table,processId,context)) {
      if (row.updatedAt && new Date(row.updatedAt).getTime()>preparedAt) fail(`Fuente ${table}:${row.id} cambió desde preparación/aprobación; debe revisar el snapshot`);
    }
  }
  const selected:AnnualDataset=new Map(BUSINESS_TABLE_NAMES.map(t=>[t,[]]));
  // Organizational headers preserved at create are promoted only after approval.
  selected.set('processCharacterizations',processRows(normalized,'processCharacterizations',processId,context).map(copy));
  for (const table of ['subprocesses','subprocessMaps','subprocessMapEntries','subprocessMapSubprocesses','subprocessMapOutputs','processResources','procedures','procedureRecords','processRiskMatrices','processStakeholderMatrixFiles','meetingTypes']) selected.set(table,processRows(normalized,table,processId,context).map(copy));
  // Stakeholders preserve their definition, not stored action/achievement arrays.
  selected.set('stakeholders',processRows(normalized,'stakeholders',processId,context).map(r=>({...copy(r),actions:null})));
  const refs = new Map<string,any>();
  const decisionIds = new Map<string,number[]>();
  const addDecision=(table:string,id:number,d:number)=> {
    const k=`${table}:${id}`; decisionIds.set(k,[...(decisionIds.get(k)||[]),d]);
  };
  const oteMap=new Map<number,AnnualRow>();
  const fodaMap=new Map<number,AnnualRow>();
  const migratedOtgGeneralActions=new Set<string>();
  const gpiIds=new Set<number>();
  const complianceDecisions=new Map<number,Array<{decision:AnnualRow;navigation:any}>>();
  const preservedCommitments=new Set<number>();
  const controls=new Map<number,AnnualRow>();
  for (const decision of decisions) {
    if (decision.decidedAt && new Date(decision.decidedAt)>new Date(cycle.managerReviewedAt)) fail(`Decisión ${decision.id} cambió después de aprobación gerencial`);
    const payload=parseAnnualJson(decision.sourcePayloadJson,`decision:${decision.id}`);
    if (!payload || typeof payload!=='object') fail(`Payload aprobado inválido ${decision.id}`);
    if (decision.itemType==='participant_kpi') {
      const sourceKpi=rowById(data,'participantWorkerKpis',payload.id);
      if (String(payload.id)!==String(decision.sourceItemKey) || annualHash(sourceKpi)!==annualHash(payload)) fail(`KPI ${decision.id} cambió desde el snapshot de aprobación`);
      if (decision.decision==='migrate') {
        if (!processRows(data,'participantWorkerKpis',processId,context).some(r=>r.id===sourceKpi.id)) fail('KPI pertenece a otro proceso');
        selected.get('participantWorkerKpis')!.push({...copy(sourceKpi),year:target.year}); addDecision('participantWorkerKpis',sourceKpi.id,decision.id);
      }
      continue;
    }
    const activity=payload.activity;
    const current=currentByKey.get(decision.sourceItemKey);
    if (payload.source!=='consolidated_schedule' || !activity?.navigation || !current || annualHash(comparableActivity(current))!==annualHash(comparableActivity(activity))) fail(`Fuente ${decision.sourceItemKey} difiere del snapshot aprobado. En Ver preparación, pulsa Actualizar preparación, revisa la actividad cambiada, marca el proceso como listo y solicita nueva aprobación de Gerencia. Las otras decisiones y los datos del año origen se conservan; no se copia un cambio no aprobado.`);
    if (decision.itemType==='otg') {
      const nav=activity.navigation;
      if (nav.destination!=='foda') fail('Tipo OTG no coincide con navegación');
      const row=rowById(data,'processFODA',nav.fodaRecordId);
      if (Number(row.processId)!==processId) fail('FODA pertenece a otro proceso');
      const snapshot=exactOtgSnapshot(source.id,row,nav);
      if ((nav.fodaActionId!==undefined || payload.annualOtgSource) && (!payload.annualOtgSource || annualHash(snapshot)!==annualHash(payload.annualOtgSource))) fail('Una tarea o definición OTG cambió respecto a la preparación aprobada. Debe revisarse y aprobarse de nuevo; no se copia información distinta ni se modifica el año anterior.');
    }
    if (['linked_commitment','output_release'].includes(decision.itemType)) {
      if (activity.type!==decision.itemType || activity.navigation.destination!==decision.itemType) fail('Tipo de decisión adicional no coincide con fuente/navegación exacta');
      const snapshot=await additionalActivitySnapshot(source,current!,c);
      if (!payload.annualSource || annualHash(snapshot)!==annualHash(payload.annualSource)) fail(`Fuente adicional ${decision.sourceItemKey} cambió desde preparación/aprobación. En Ver preparación, pulsa Actualizar preparación, revisa el snapshot cambiado, marca el proceso como listo y solicita nueva aprobación de Gerencia. No se modifica el año origen ni se hereda la aprobación anterior.`);
      if (decision.itemType==='linked_commitment') {
        const row=rowById(data,'linkedCommitments',activity.navigation.commitmentId);
        if (Number(row.processId)!==processId) fail('Compromiso pertenece a otro proceso');
        const [existing]=await annualRows(c,`SELECT * FROM ${physical(target,'linkedCommitments')} WHERE id=? FOR UPDATE`,[row.id]);
        if (existing) {
          const [lineage]=await annualRows(c,'SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=? FOR UPDATE',[target.id,'linkedCommitments',row.id]);
          if (!corporateBindings.has(row.sourceType)) fail(`Colisión de ID anual linkedCommitments:${row.id}; no es una copia corporativa preservada`);
          const evidence=await annualRows(c,`SELECT * FROM ${physical(target,'linkedCommitmentEvidence')} WHERE linkedCommitmentId=? AND companyId=? ORDER BY id FOR UPDATE`,[row.id,target.companyId]);
          const evidenceIds=Array.from(new Set([...evidence,...snapshot.evidence].map(item=>Number(item.id))));
          const evidenceLineage=evidenceIds.length ? await annualRows(c,`SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitmentEvidence' AND entityId IN (${evidenceIds.map(()=>'?').join(',')}) FOR UPDATE`,[target.id,...evidenceIds]) : [];
          // Deleted evidence can be absent from BOTH current source and target.
          // Reassigned evidence still exists by ID but is NOT an intact copy.
          const preservedEvidence=await annualRows(c,"SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitmentEvidence' AND reason='new-year' AND sourceWorkspaceId=? AND sourceYear=? FOR UPDATE",[target.id,source.id,source.year]);
          const occupiedEvidence=await annualRows(c,`SELECT * FROM ${physical(target,'linkedCommitmentEvidence')} WHERE companyId=? FOR UPDATE`,[target.companyId]);
          for (const origin of preservedEvidence) {
            const occupied=occupiedEvidence.find(item=>Number(item.id)===Number(origin.entityId));
            const knownSource=(data.get('linkedCommitmentEvidence')||[]).find(item=>Number(item.id)===Number(origin.sourceEntityId));
            const exactIdentity=origin.sourceTableName==='linkedCommitmentEvidence' && Number(origin.entityId)===Number(origin.sourceEntityId);
            if (occupied && exactIdentity && origin.sourceHash===origin.destinationHash && origin.destinationHash===annualHash(occupied)) continue;
            // Exclude another commitment only with exact immutable SOURCE proof.
            // Existence or current target membership alone proves nothing.
            if (knownSource && Number(knownSource.companyId)===source.companyId && Number(knownSource.linkedCommitmentId)!==Number(row.id) && origin.sourceTableName==='linkedCommitmentEvidence' && Number(origin.entityId)===Number(origin.sourceEntityId) && origin.sourceHash===annualHash(knownSource) && origin.destinationHash===origin.sourceHash) continue;
            if (!evidenceLineage.some(item=>Number(item.id)===Number(origin.id))) evidenceLineage.push(origin);
          }
          validatePreservedCommitment({source,target,processId,current:row,preserved:existing,lineage,evidence,evidenceLineage,approvedEvidence:snapshot.evidence,hash:annualHash});
          preservedCommitments.add(Number(row.id));
        }
        if (decision.decision==='migrate') {
          const reference=snapshot.reference;
          await collectAnnualFileKeys(c,snapshot.evidence,source.id,`approved-source:linkedCommitmentEvidence:${row.id}`);
          selected.get('linkedCommitments')!.push(resetAdditionalCommitment(row,target,reference));
          refs.set(`linkedCommitments:${row.id}`,{source:reference,sourceEvidence:snapshot.evidence.map((e:any)=>({workspaceId:source.id,table:'linkedCommitmentEvidence',id:e.id,fileKey:e.fileKey})),execution:'new-pending'});
          addDecision('linkedCommitments',row.id,decision.id);
        } else if (existing) preservedCommitments.delete(Number(row.id));
      } else {
        const control=rowById(data,'processOutputReleaseControls',activity.navigation.controlId);
        const period=rowById(data,'processOutputReleasePeriods',activity.navigation.periodId);
        if (Number(control.processId)!==processId || Number(period.processId)!==processId || Number(period.controlId)!==Number(control.id)) fail('Periodo/control pertenece a otro proceso');
        if (decision.decision==='migrate') {
          controls.set(Number(control.id),copy(control));
          selected.get('processOutputReleasePeriods')!.push(resetAdditionalPeriod(period,target.year));
          addDecision('processOutputReleaseControls',control.id,decision.id);
          addDecision('processOutputReleasePeriods',period.id,decision.id);
          refs.set(`processOutputReleasePeriods:${period.id}`,{control:{workspaceId:target.id,table:'processOutputReleaseControls',id:control.id},sourceEvidence:snapshot.evidence.map((e:any)=>({workspaceId:source.id,table:'processOutputReleaseEvidence',id:e.id,fileKey:e.fileKey})),execution:'new-pending'});
        }
      }
      continue;
    }
    if (decision.decision!=='migrate') continue;
    const nav=activity.navigation;
    if (decision.itemType==='ote') {
      if (nav.destination!=='objective') fail('Tipo de decisión OTE no coincide con navegación');
      const objective=rowById(normalized,'processTacticalObjectives',nav.objectiveId);
      if (Number(objective.processId)!==processId) fail('OTE pertenece a otro proceso');
      const plan=parseAnnualJson(objective.planningData,'OTE.planningData');
      if (!Array.isArray(plan?.resultKeys)) fail('OTE sin planificación exacta');
      const oo=requireExactIdentity(plan.resultKeys,nav.resultKeyId,nav.resultKeyIndex,'OO');
      let destination=oteMap.get(objective.id);
      if (!destination) {
        destination={...copy(objective),completed:'NO',planningData:{...resetApprovedExecution(plan),resultKeys:[]}};
        oteMap.set(objective.id,destination);
        const matches=(normalized.get('strategicObjectives')||[]).filter(o=>o.objective===objective.strategicObjective);
        const destinationOes=await annualRows(c,`SELECT id,objective FROM ${physical(target,'strategicObjectives')} WHERE companyId=?`,[target.companyId]);
        if (objective.strategicObjective && (matches.length!==1 || !destinationOes.some(o=>Number(o.id)===Number(matches[0].id)))) fail(`OE de OTE ${objective.id} no retenido o ambiguo; no fallback2026`);
        refs.set(`processTacticalObjectives:${objective.id}`,{strategicObjective:matches.length?{workspaceId:target.id,table:'strategicObjectives',id:matches[0].id}:null});
      }
      let selectedOo=destination.planningData.resultKeys.find((o:any)=>String(o.id)===String(oo.id));
      if (!selectedOo) { selectedOo={...resetApprovedExecution(oo),tasks:[]}; destination.planningData.resultKeys.push(selectedOo); }
      if (nav.taskId!==undefined) {
        const task=requireExactIdentity(oo.tasks||[],nav.taskId,nav.taskIndex,'tarea OTE');
        if (!selectedOo.tasks.some((t:any)=>String(t.id)===String(task.id))) selectedOo.tasks.push(resetApprovedExecution(task));
      } else if ((oo.tasks||[]).length) fail('Decisión de OO no autoriza implícitamente todas sus tareas');
      addDecision('processTacticalObjectives',objective.id,decision.id);
    } else if (decision.itemType==='otg') {
      if (nav.destination!=='foda') fail('Tipo OTG no coincide con navegación');
      const sourceFoda=rowById(normalized,'processFODA',nav.fodaRecordId);
      if (Number(sourceFoda.processId)!==processId) fail('FODA pertenece a otro proceso');
      const matrix=parseAnnualJson(sourceFoda.matrixData,'FODA.matrixData');
      if (!Array.isArray(matrix)) fail('OTG sin matriz exacta');
      const matrixRow=requireExactIdentity(matrix,nav.fodaRowId,nav.fodaRowIndex,'fila OTG');
      // General legacy decisions authorize the general action, not all tasks.
      // Every real nested task now has its own decision and complete snapshot.
      let destination=fodaMap.get(sourceFoda.id);
      if (!destination) { destination={...copy(sourceFoda),matrixData:[]}; fodaMap.set(sourceFoda.id,destination); }
      let selectedRow=destination.matrixData.find((r:any)=>String(r.id)===String(matrixRow.id));
      if (!selectedRow) { selectedRow=resetOtgExecution(matrixRow); selectedRow.acciones=[]; destination.matrixData.push(selectedRow); }
      if (nav.fodaActionId!==undefined) {
        const task=requireExactIdentity(matrixRow.acciones||[],nav.fodaActionId,nav.fodaActionIndex,'tarea OTG');
        if (!selectedRow.acciones.some((a:any)=>String(a.id)===String(task.id))) selectedRow.acciones.push(resetOtgExecution(task,true));
      } else migratedOtgGeneralActions.add(`${sourceFoda.id}:${matrixRow.id}`);
      addDecision('processFODA',sourceFoda.id,decision.id);
    } else if (decision.itemType==='stakeholder_action') {
      if (nav.destination!=='stakeholder') fail('Tipo GPI no coincide con navegación');
      const row=rowById(normalized,'criticalityMatrix',nav.criticalityId);
      if (Number(row.processId)!==processId) fail('GPI pertenece a otro proceso');
      if (!gpiIds.has(row.id)) {
        if (row.surveyId) fail('GPI depende de encuesta histórica no admitida: requiere referencia histórica explícita');
        selected.get('criticalityMatrix')!.push({...copy(row),implementationStatus:0,completionPercentage:0,observations:null}); gpiIds.add(row.id);
      }
      addDecision('criticalityMatrix',row.id,decision.id);
    } else if (decision.itemType==='compliance') {
      if (nav.destination!=='compliance') fail('Tipo actividad no coincide con navegación');
      const sourceActivity=rowById(normalized,'processCompliances',nav.activityId);
      if (Number(sourceActivity.processId)!==processId) fail('Actividad pertenece a otro proceso');
      const group=complianceDecisions.get(sourceActivity.id)||[]; group.push({decision,navigation:nav}); complianceDecisions.set(sourceActivity.id,group);
    } else fail(`Tipo aprobado no materializable ${decision.itemType}`);
  }
  // Controls are definitions, not execution. Preserve even if none of their
  // periods is selected; closed/review periods themselves never enter 2027.
  for (const row of processRows(data,'processOutputReleaseControls',processId,context)) controls.set(Number(row.id),copy(row));
  selected.set('processOutputReleaseControls',Array.from(controls.values()));
  for (const row of Array.from(oteMap.values())) selected.get('processTacticalObjectives')!.push({...row,planningData:JSON.stringify(row.planningData)});
  // Preserve definitions of FODA even if no action is migrated, but zero matrix
  // actions. Each selected row references its exact same local UUID/SQL identity.
  for (const row of processRows(normalized,'processFODA',processId,context)) {
    const transformed=fodaMap.get(row.id)||{...copy(row),matrixData:[]};
    const sourceMatrix=parseAnnualJson(row.matrixData,'FODA.matrixData')||[];
    for (const selectedRow of transformed.matrixData) {
      const original=requireExactIdentity(sourceMatrix,selectedRow.id,undefined,'fila OTG');
      // Keep task order from the source, not approval order (which may differ).
      const order=new Map((original.acciones||[]).map((a:any,i:number)=>[String(a.id),i]));
      selectedRow.acciones.sort((a:any,b:any)=>Number(order.get(String(a.id)))-Number(order.get(String(b.id))));
      // A task needs its OTG definition, but must not reschedule a general
      // action marked close/review. Preserve the text; omit its planned date.
      if (!migratedOtgGeneralActions.has(`${row.id}:${selectedRow.id}`)) selectedRow.fechaFinalPrevista='';
    }
    selected.get('processFODA')!.push({...transformed,matrixData:JSON.stringify(transformed.matrixData)});
  }
  for (const [id,group] of Array.from(complianceDecisions)) {
    const all=decisions.filter(d=>d.itemType==='compliance' && parseAnnualJson(d.sourcePayloadJson,'actividad').activity?.navigation?.activityId===id);
    if (group.length!==all.length || all.some(d=>d.decision!=='migrate')) fail(`Actividad recurrente ${id} tiene decisiones mixtas por ocurrencia; no se copia todo el plan disimuladamente`);
    const row=copy(rowById(normalized,'processCompliances',id));
    clearFields(row,['evidence','observations','completedMonths']);
    row.completed='NO'; row.completionPercentage=0; row.trackingCurrentValue=null;
    for (const col of ['monthlyTrackingValues','monthlyChecklistValues','completedOccurrenceDates']) if (col in row) row[col]='[]';
    if (row.status) row.status='Planificado';
    selected.get('processCompliances')!.push(row);
    for (const item of group) addDecision('processCompliances',id,item.decision.id);
  }
  // Validate against actual destination parents, not the entirety of the source.
  const destination=await readCompanyDataset(c,target,context);
  const resetPreservedCommitments=preservedCommitments;
  destination.set('linkedCommitmentEvidence',(destination.get('linkedCommitmentEvidence')||[]).filter(r=>!resetPreservedCommitments.has(Number(r.linkedCommitmentId))));
  for (const [table,rows] of Array.from(selected)) {
    const replacing=new Set(rows.map(r=>Number(r.id)));
    destination.set(table,[...(destination.get(table)||[]).filter(r=>!replacing.has(Number(r.id))),...rows]);
  }
  // New source organizational rows admitted after workspace creation are
  // inserted only by their exact stable IDs; occupied destination rows are not
  // refreshed or silently overwritten.
  for (const table of ['processParticipants','processParticipantCompetencies','participantWorkerAssignments']) {
    const existingIds=ids(destination,table);
    const sourceRows=processRows(normalized,table,processId,context);
    for (const row of sourceRows.filter(r=>existingIds.has(Number(r.id)))) {
      const [origin]=await annualRows(c,'SELECT sourceWorkspaceId,sourceEntityId FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=?',[target.id,table,row.id]);
      if (!origin || Number(origin.sourceWorkspaceId)!==source.id || Number(origin.sourceEntityId)!==Number(row.id)) fail(`Colisión tardía ${table}:${row.id}; identidad destino no procede del origen`);
    }
    const lateRows=sourceRows.filter(r=>!existingIds.has(Number(r.id))).map(copy);
    selected.set(table,lateRows);
    destination.set(table,[...(destination.get(table)||[]),...lateRows]);
  }
  // Corporate rows can be created independently in both years. Their local
  // IDs are not canonical people/process identities: preserve the occupant and
  // record an explicit source -> destination mapping instead of overwriting it.
  const minimumNewId={companyFODAs:1,companyFODASelections:1};
  for (const table of CORPORATE_FODA_TABLES) {
    const [sourceMax]=await annualRows(c,`SELECT COALESCE(MAX(id),0) maxId FROM ${physical(source,table)} FOR SHARE`);
    const [targetMax]=await annualRows(c,`SELECT COALESCE(MAX(id),0) maxId FROM ${physical(target,table)} FOR UPDATE`);
    minimumNewId[table]=Math.max(Number(sourceMax.maxId),Number(targetMax.maxId))+1;
  }
  const corporateLineage=await annualRows(c,"SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName IN ('companyFODAs','companyFODASelections') FOR UPDATE",[target.id]);
  const corporatePlan=planCorporateFodaIdentity({source:normalized,destination,sourceWorkspaceId:source.id,targetWorkspaceId:target.id,companyId:target.companyId,processId,lineageRows:corporateLineage,minimumNewId});
  for (const reuse of corporatePlan.reused.filter(row=>!row.sourceRow)) {
    // Absence in the tenant-filtered dataset is not global historical absence.
    // A still-existing foreign entity must never be accepted as a deleted parent.
    const existing=await annualRows(c,`SELECT id FROM ${physical(source,reuse.table)} WHERE id=? FOR SHARE`,[reuse.reference.sourceEntityId]);
    if (existing.length) fail(`El padre histórico ${reuse.table}:${reuse.reference.sourceEntityId} existe fuera del alcance de esta empresa o proceso en el año origen. No se incorpora una referencia ajena ni se reasigna el FODA.`);
  }
  const mappedSourceRows=new Map<string,AnnualRow>();
  for (const addition of corporatePlan.additions) {
    const {table,sourceRow,destinationRow,reference}=addition;
    selected.get(table)!.push(destinationRow);
    destination.get(table)!.push(destinationRow);
    const key=`${table}:${destinationRow.id}`;
    mappedSourceRows.set(key,rowById(data,table,sourceRow.id));
    refs.set(key,reference);
  }
  // Resolve a resource/KPI's exact late parent even if its owning area remains
  // pending. Only organizational definitions are added, never the area's plan.
  const historicalScalars=await historicalScalarsOnConnection(c,source,target,data,destination,selected);
  const participantPlan=collectAnnualParticipantDependencies(normalized,destination,selected,historicalScalars,context?{context,source,target}:undefined);
  for (const [table,rows] of Array.from(participantPlan.additions)) {
    selected.get(table)!.push(...rows);
    destination.get(table)!.push(...rows);
  }
  const lateParticipantIds=ids(participantPlan.additions,'processParticipants');
  for (const row of (normalized.get('processParticipantCompetencies')||[]).filter(r=>lateParticipantIds.has(Number(r.processParticipantId)))) {
    const existing=ids(destination,'processParticipantCompetencies');
    if (existing.has(Number(row.id))) {
      const [origin]=await annualRows(c,'SELECT sourceWorkspaceId,sourceEntityId,sourceTableName FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=? FOR UPDATE',[target.id,'processParticipantCompetencies',row.id]);
      if (!origin || Number(origin.sourceWorkspaceId)!==source.id || Number(origin.sourceEntityId)!==Number(row.id) || origin.sourceTableName!=='processParticipantCompetencies') fail(`Colisión tardía processParticipantCompetencies:${row.id}; no se sobrescriben competencias del año destino`);
    } else {
      const definition=copy(row);
      selected.get('processParticipantCompetencies')!.push(definition);
      destination.get('processParticipantCompetencies')!.push(definition);
    }
  }
  for (const entry of participantPlan.existingReferences) {
    const isSourceReference=entry.references.some(ref=>ref.origin!=='destination' || (selected.get(ref.table)||[]).some(row=>Number(row.id)===ref.childId));
    if (!isSourceReference) continue; // Native destination references stay native.
    const occupied=await annualRows(c,`SELECT id FROM ${physical(target,entry.table)} WHERE id=? FOR UPDATE`,[entry.id]);
    if (!occupied.length) continue; // Staged definitions receive lineage on INSERT.
    const origins=await annualRows(c,'SELECT sourceWorkspaceId,sourceEntityId,sourceTableName FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=? FOR UPDATE',[target.id,entry.table,entry.id]);
    if (!entry.sourcePresent || origins.length!==1 || Number(origins[0].sourceWorkspaceId)!==source.id || Number(origins[0].sourceEntityId)!==entry.id || origins[0].sourceTableName!==entry.table) {
      const ref=entry.references.find(r=>r.origin!=='destination')||entry.references[0];
      fail(`La referencia ${ref.table}:${ref.childId}, campo ${ref.column}, necesita ${entry.table}:${entry.id}, pero su identidad de origen no coincide con la del año destino. No se sobrescribe ni reasigna; requiere revisión de esa referencia.`);
    }
  }
  const existingDocuments=ids(destination,'documents');
  selected.set('documents',processRows(normalized,'documents',processId,context).filter(r=>!existingDocuments.has(Number(r.id))).map(copy));
  destination.set('documents',[...(destination.get('documents')||[]),...selected.get('documents')!]);
  const historicalReferences=new Map<number,any>();
  for (const row of destination.get('linkedCommitments')||[]) if (row.sourceWorkspaceId!=null) historicalReferences.set(Number(row.id),await exactCommitmentReference(c,target,row));
  const historicalFoda=await validatedHistoricalFodaReferences(c,source,target,data,destination,selected.get('processFODA')||[]);
  validateAnnualDependencies(destination,historicalReferences,historicalFoda,historicalScalars,context?{context,workspace:target}:undefined);
  // Existing corporate copies remain byte-for-byte unchanged. Annotate only
  // provenance after dependency validation, inside the incorporation transaction.
  const annotated=new Set<string>();
  for (const reference of allHistoricalScalarReferences(historicalScalars)) {
    const key=`${reference.table}:${reference.childId}`;
    if (annotated.has(key) || (selected.get(reference.table)||[]).some(row=>Number(row.id)===reference.childId)) continue;
    annotated.add(key);
    const row=rowById(destination,reference.table,reference.childId);
    const lineage=await annualRows(c,'SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=? FOR UPDATE',[target.id,reference.table,reference.childId]);
    if (lineage.length!==1 || Number(lineage[0].id)!==reference.lineageId) fail(`Procedencia histórica cambió en ${key}`);
    const metadata=withHistoricalScalars(parseAnnualJson(lineage[0].referenceJson,`${key}.referenceJson`),historicalScalars,reference.table,row);
    await c.query('UPDATE annualEntityLineage SET referenceJson=? WHERE id=? AND workspaceId=?',[JSON.stringify(metadata),lineage[0].id,target.id]);
  }
  // Only exact preserved destination rows are changed, inside the incorporation
  // transaction. Source evidence/keys stay retained and referenced in lineage.
  for (const id of Array.from(resetPreservedCommitments)) {
    const evidence=await annualRows(c,`SELECT id FROM ${physical(target,'linkedCommitmentEvidence')} WHERE linkedCommitmentId=? AND companyId=? FOR UPDATE`,[id,target.companyId]);
    for (const row of evidence) await c.query('DELETE FROM annualEntityLineage WHERE workspaceId=? AND tableName=? AND entityId=?',[target.id,'linkedCommitmentEvidence',row.id]);
    await c.query(`DELETE FROM ${physical(target,'linkedCommitmentEvidence')} WHERE linkedCommitmentId=? AND companyId=?`,[id,target.companyId]);
  }
  for (const [table,rows] of Array.from(selected)) for (const row of rows) {
    const sourceRow=mappedSourceRows.get(`${table}:${row.id}`)||rowById(data,table,row.id);
    await collectAnnualFileKeys(c,[sourceRow],source.id,`approved-source:${table}`);
    await insertAnnualRow(c,source,target,table,sourceRow,row,'approved-process',decisionIds.get(`${table}:${row.id}`)||[],withHistoricalScalars(refs.get(`${table}:${row.id}`)||null,historicalScalars,table,row),table==='processCharacterizations' || (table==='linkedCommitments' && preservedCommitments.has(Number(row.id))));
  }
  return annualHash({cycleId:cycle.id,managerReviewedAt:cycle.managerReviewedAt,decisions:decisions.map(d=>({id:d.id,decision:d.decision,sourcePayloadJson:d.sourcePayloadJson}))});
}
