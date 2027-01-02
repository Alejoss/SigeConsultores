import { strict as assert } from 'node:assert';
import type { PoolConnection } from 'mysql2/promise';
import { annualHash, readCompanyDataset, validateNewYearCopy, validateAnnualDependencies } from './migration';
import { annualRows, assertAnnualManager, workspaceOnConnection } from './store';
import type { AnnualActor, AnnualWorkspaceRecord } from './store';
import { getDatabasePool } from '../db';
import { withAnnualCompanyLease } from './lease';
import { withoutAnnualScope } from './runtime';
import { BUSINESS_TABLE_NAMES, namespaceTable, quoteIdentifier } from './manifest';
import * as realOwnerContext from './ownerContext';

// Internal TEST-only integration and explicit ownership metadata. No public API.
// Without an explicit verified context, all existing application guards remain unchanged.
export function assertSyntheticTestDatabase(raw = process.env.DATABASE_URL ?? '') {
  const url = new URL(raw);
  assert(url.search === '' && url.hash === '', 'No se admiten parámetros ni fragmentos que alteren la conexión');
  assert(url.protocol === 'mysql:' && url.hostname === '127.0.0.1' && url.port === '3307' && url.pathname === '/isge_annual_test', 'Sólo TEST local autorizado');
}
export function assertEffectiveTestPool(config: {host:string;port:number;database:string;socketPath?:string}) {
  assert(config.host === '127.0.0.1' && Number(config.port) === 3307 && config.database === 'isge_annual_test' && !config.socketPath, 'Destino efectivo del pool no es TEST');
}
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
  companyId: number; sourceYear: number; targetYear: number;
  actor: AnnualActor; confirmation: string; choices: OwnerChoice[];
};
type VerifiedChoice = OwnerChoice & { sourceRow: Record<string, any>; topology: Awaited<ReturnType<typeof topologyForChoice>> };
export type TypedContext = Readonly<{ companyId: number; sourceId: number; sourceYear: number; targetId: number; targetYear: number }>;
const sealed = new WeakMap<TypedContext, Map<string, VerifiedChoice>>();
const tables: readonly OwnerTable[] = ['processParticipants', 'processResources'];
const key = (table: string, id: number) => `${table}:${id}`;
const highId = (id: unknown) => assert(typeof id === 'number' && Number.isSafeInteger(id) && id >= 990000000 && id <= 2147483647, 'Sólo identificadores sintéticos TEST');
const hash = (h: unknown) => assert(typeof h === 'string' && /^[a-f0-9]{64}$/.test(h), 'Hash exacto requerido');
function validateInput(input: TypedInput) {
  assertSyntheticTestDatabase();
  highId(input.companyId);
  assert(input.sourceYear === 2026 && input.targetYear === 2027, 'Sólo origen2026/destino2027 TEST');
  assert(input.confirmation === 'REVISAR REFERENCIAS TIPADAS TEST', 'Confirmación TEST exacta requerida');
  assertAnnualManager(input.actor, input.companyId);
  assert(Array.isArray(input.choices) && input.choices.length > 0 && input.choices.length <= 20, 'Selección explícita limitada requerida');
  const keys = new Set<string>();
  for (const choice of input.choices) {
    assert(tables.includes(choice.table), 'Tabla no autorizada');
    assert(['process', 'characterization'].includes(choice.referenceKind), 'Tipo de referencia no autorizado');
    for (const id of [choice.rowId, choice.expectedReference, choice.confirmedProcessId, choice.characterizationId]) highId(id);
    hash(choice.expectedRowHash); hash(choice.expectedTopologyHash);
    const k = key(choice.table, choice.rowId);
    assert(!keys.has(k), 'Decisión duplicada de propietario'); keys.add(k);
  }
}
export async function topologyForChoice(c: PoolConnection, choice: OwnerChoice) {
  const canonical = await annualRows(c, 'SELECT c.*,p.companyId ownerCompanyId FROM processCharacterizations c INNER JOIN processes p ON p.id=c.processId WHERE c.id=? FOR SHARE', [choice.expectedReference]);
  const legacy = await annualRows(c, 'SELECT * FROM processes WHERE id=? FOR SHARE', [choice.expectedReference]);
  const selectedProcess = await annualRows(c, 'SELECT * FROM processes WHERE id=? FOR SHARE', [choice.confirmedProcessId]);
  const selectedCharacterizations = await annualRows(c, 'SELECT * FROM processCharacterizations WHERE processId=? ORDER BY id FOR SHARE', [choice.confirmedProcessId]);
  const canonicalProcess = canonical.length === 1 ? await annualRows(c, 'SELECT * FROM processes WHERE id=? FOR SHARE', [canonical[0].processId]) : [];
  return { canonical, legacy, selectedProcess, selectedCharacterizations, canonicalProcess };
}
function verified(context: TypedContext) {
  const choices = sealed.get(context);
  assert(choices, 'Contexto tipado no validado o ya expirado');
  return choices;
}
export function assertContextWorkspace(context: TypedContext, workspace: AnnualWorkspaceRecord) {
  if (realOwnerContext.isRealOwnerContext(context)) return realOwnerContext.assertContextProjection(context,workspace);
  verified(context);
  assert(workspace.companyId === context.companyId && workspace.id === context.sourceId && workspace.year === context.sourceYear && workspace.storage === 'base', 'Contexto pertenece a otro origen/empresa/año');
}
export function assertContextProjection(context: TypedContext, workspace: AnnualWorkspaceRecord) {
  if (realOwnerContext.isRealOwnerContext(context)) return realOwnerContext.assertContextProjection(context,workspace);
  verified(context);
  assert(workspace.companyId === context.companyId && (
    workspace.id === context.sourceId && workspace.year === context.sourceYear && workspace.storage === 'base' ||
    workspace.id === context.targetId && workspace.year === context.targetYear && workspace.sourceYear === context.sourceYear && workspace.storage === 'namespace'
  ), 'Contexto pertenece a otro destino/empresa/año');
}
export function hasVerifiedConflict(context: TypedContext, workspace: AnnualWorkspaceRecord, table: string, id: number, reference: number) {
  if (realOwnerContext.isRealOwnerContext(context)) return realOwnerContext.hasVerifiedConflict(context,workspace,table,id,reference);
  assertContextWorkspace(context, workspace);
  const choice = verified(context).get(key(table, id));
  return !!choice && choice.expectedReference === reference;
}
export function resolvedOwner(context: TypedContext | undefined, table: string, row: Record<string, any>): { processId: number; characterizationId: number; referenceKind: OwnerChoice['referenceKind'] } | undefined {
  if (!context) return undefined;
  if (realOwnerContext.isRealOwnerContext(context)) return realOwnerContext.resolvedOwner(context,table,row);
  const choice = verified(context).get(key(table, Number(row.id)));
  if (!choice) return undefined;
  assert(Number(row.processCharacterizationId) === choice.expectedReference && annualHash(row) === choice.expectedRowHash, 'Fila tipada cambió desde confirmación');
  return { processId: choice.confirmedProcessId, characterizationId: choice.characterizationId, referenceKind: choice.referenceKind };
}
export function assertResolvedGraph(context: TypedContext, table: string, row: Record<string, any>, data: Map<string, Record<string, any>[]>, projection = false) {
  if (realOwnerContext.isRealOwnerContext(context)) return realOwnerContext.assertResolvedGraph(context,table,row,data,projection);
  const owner = resolvedOwner(context, table, row);
  if (!owner) return false;
  const choice = verified(context).get(key(table, Number(row.id)))!;
  const checkParent = (parentTable: string, original: Record<string, any>) => {
    const expected = structuredClone(original);
    delete expected.ownerCompanyId;
    if (projection && parentTable === 'processCharacterizations') for (const field of ['objective','scope','resources','participants']) if (field in expected) expected[field] = '';
    const matches = (data.get(parentTable) || []).filter(parent => Number(parent.id) === Number(expected.id));
    assert(matches.length === 1 && annualHash(matches[0]) === annualHash(expected), 'Topología en memoria cambió o carece de un padre exacto');
  };
  for (const parent of [...choice.topology.legacy, ...choice.topology.selectedProcess, ...choice.topology.canonicalProcess]) checkParent('processes', parent);
  for (const parent of [...choice.topology.canonical, ...choice.topology.selectedCharacterizations]) checkParent('processCharacterizations', parent);
  const processes = (data.get('processes') || []).filter(p => Number(p.id) === owner.processId);
  const chars = (data.get('processCharacterizations') || []).filter(c => Number(c.processId) === owner.processId);
  assert(processes.length === 1 && Number(processes[0].companyId) === context.companyId, 'Proceso tipado ausente, duplicado o fuera de empresa');
  assert(chars.length === 1 && Number(chars[0].id) === owner.characterizationId, 'Ficha tipada ausente, duplicada o distinta');
  return true;
}
export function typedRowsForProcess(context: TypedContext, data: Map<string, Record<string, any>[]>, table: OwnerTable, processId: number) {
  if (realOwnerContext.isRealOwnerContext(context)) return realOwnerContext.typedRowsForProcess(context,data,table,processId);
  verified(context);
  return (data.get(table) || []).filter(row => {
    const explicit = resolvedOwner(context, table, row);
    if (explicit) { assertResolvedGraph(context, table, row, data); return explicit.processId === processId; }
    const ref = Number(row.processCharacterizationId);
    const chars = (data.get('processCharacterizations') || []).filter(c => Number(c.id) === ref);
    const processes = (data.get('processes') || []).filter(p => Number(p.id) === ref);
    assert(chars.length <= 1 && processes.length <= 1 && (chars.length || processes.length), 'Referencia sin padre inequívoco');
    assert(!chars.length || !processes.length || Number(chars[0].processId) === Number(processes[0].id), 'Referencia no resuelta sigue ambigua');
    return (chars.length ? Number(chars[0].processId) : Number(processes[0].id)) === processId;
  });
}
async function verifyOnConnection(c: PoolConnection, input: TypedInput, publishedRead=false): Promise<{ context: TypedContext; source: AnnualWorkspaceRecord; target: AnnualWorkspaceRecord }> {
  const source = await workspaceOnConnection(c, input.companyId, input.sourceYear, true);
  assert(source.status === 'open' && source.storage === 'base', 'Origen no es2026abierto/base');
  const [raw] = await annualRows(c, 'SELECT * FROM annualWorkspaces WHERE companyId=? AND year=? FOR UPDATE', [input.companyId, input.targetYear]);
  assert(raw && raw.status === (publishedRead?'open':'preparing') && raw.storage === 'namespace' && raw.sourceYear === input.sourceYear && raw.manifestVersion === 1 && raw.closedAt == null && raw.closedByJson == null, publishedRead?'Destino no es workspace recuperado abierto TEST':'Destino no es preparación privada compatible');
  assert(Number.isSafeInteger(Number(raw.id))&&Number(raw.id)>0&&Number(raw.id)<=2147483647,'Identidad del workspace fuera del contrato');
  const strategy = JSON.parse(raw.strategyJson);
  assert(Object.keys(strategy).length === 6 && Object.values(strategy).every(v => typeof v === 'boolean'), 'Opciones de estrategia inválidas');
  const target: AnnualWorkspaceRecord = { id: Number(raw.id), companyId: input.companyId, year: input.targetYear, sourceYear: input.sourceYear, status: 'open', storage: 'namespace', strategy };
  const prefix = `aw_${target.id}_`;
  const objects = await annualRows(c, 'SELECT TABLE_NAME name,TABLE_TYPE type,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,?)=?', [prefix.length, prefix]);
  for (const object of objects) {
    assert(BUSINESS_TABLE_NAMES.some(t => namespaceTable(target.id,t) === object.name) && object.type === 'BASE TABLE' && object.engine === 'InnoDB', 'Objeto destino no reconocido');
    if (!publishedRead) assert((await annualRows(c, `SELECT 1 found FROM ${quoteIdentifier(object.name)} LIMIT 1 FOR UPDATE`)).length === 0, 'Destino tiene información; no se sobrescribe');
  }
  if (publishedRead) {
    assert(objects.length===BUSINESS_TABLE_NAMES.length,'Workspace recuperado incompleto');
    assert((await annualRows(c,'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND LEFT(EVENT_OBJECT_TABLE,?)=?',[prefix.length,prefix])).length===0,'Workspace recuperado con triggers no previstos');
  } else for (const table of ['annualProcessStates','annualEntityLineage','annualFileRetentions']) assert((await annualRows(c, `SELECT 1 FROM ${quoteIdentifier(table)} WHERE workspaceId=? LIMIT 1 FOR UPDATE`, [target.id])).length === 0, 'Destino tiene referencias de uso');
  for (const [table, predicate, values] of [
    ['annualEntityLineage','sourceWorkspaceId=?',[target.id]],
    ['annualHistoricalResolutions','targetWorkspaceId=? OR sourceWorkspaceId=?',[target.id,target.id]],
    ['operationalReports','originWorkspaceId=?',[target.id]],
    ['annualWorkspaces','companyId=? AND sourceYear=?',[input.companyId,input.targetYear]],
  ] as const) assert((await annualRows(c, `SELECT 1 FROM ${quoteIdentifier(table)} WHERE ${predicate} LIMIT 1 FOR UPDATE`, [...values])).length === 0, 'Destino tiene procedencia o usos posteriores');
  const choices = new Map<string, VerifiedChoice>();
  for (const choice of input.choices) {
    const [row] = await annualRows(c, `SELECT * FROM ${quoteIdentifier(choice.table)} WHERE id=? FOR SHARE`, [choice.rowId]);
    assert(row && Number(row.processCharacterizationId) === choice.expectedReference, 'Registro o referencia anterior distintos');
    assert(annualHash(row) === choice.expectedRowHash, 'Hash de fila obsoleto');
    const topology = await topologyForChoice(c, choice);
    assert(annualHash(topology) === choice.expectedTopologyHash, 'Topología de propietarios cambió');
    const { canonical, legacy, selectedProcess, selectedCharacterizations, canonicalProcess } = topology;
    assert(canonical.length === 1 && legacy.length === 1 && canonicalProcess.length === 1 && Number(canonical[0].processId) !== Number(legacy[0].id), 'No reproduce conflicto explícito');
    assert(Number(canonical[0].ownerCompanyId) === input.companyId && Number(legacy[0].companyId) === input.companyId && Number(canonicalProcess[0].companyId) === input.companyId, 'Alguna interpretación pertenece a otra empresa');
    assert(selectedProcess.length === 1 && Number(selectedProcess[0].companyId) === input.companyId, 'Proceso seleccionado ajeno o ausente');
    assert(selectedCharacterizations.length === 1 && Number(selectedCharacterizations[0].id) === choice.characterizationId, 'Ficha seleccionada ausente, múltiple o incorrecta');
    const actual = choice.referenceKind === 'process' ? Number(legacy[0].id) : Number(canonical[0].processId);
    assert(actual === choice.confirmedProcessId, 'Tipo elegido no corresponde al proceso confirmado');
    choices.set(key(choice.table, choice.rowId), { ...structuredClone(choice), sourceRow: structuredClone(row), topology: structuredClone(topology) });
  }
  const context: TypedContext = Object.freeze({ companyId: input.companyId, sourceId: source.id, sourceYear: source.year, targetId: target.id, targetYear: target.year });
  sealed.set(context, choices);
  return { context, source, target };
}
async function withTypedTestReviewCore<T>(rawInput: TypedInput | PersistedTypedInput, operation: (c: PoolConnection, source: AnnualWorkspaceRecord, target: AnnualWorkspaceRecord, context: TypedContext) => Promise<T>, persisted = false): Promise<T> {
  const input = structuredClone(rawInput);
  if (persisted) validatePersistedInput(input as PersistedTypedInput); else validateInput(input as TypedInput); // Before obtaining any connection; use the private copy only.
  const pool = getDatabasePool();
  assertEffectiveTestPool((pool as any).pool.config.connectionConfig);
  return withoutAnnualScope(() => withAnnualCompanyLease(input.companyId, async c => {
    await c.beginTransaction();
    let context: TypedContext | undefined;
    let active = true;
    const pending = new Set<Promise<unknown>>();
    let queryFailure: unknown;
    try {
      const verifiedInput = persisted ? await storedInputOnConnection(c,input as PersistedTypedInput) : input as TypedInput;
      const checked = await verifyOnConnection(c, verifiedInput); context = checked.context;
      if (persisted) await readCompanyDataset(c,checked.source,context);
      const executeRead = async (sql: string, values: unknown[] = []) => {
        assert(active, 'Capacidad SQL expirada');
        assert(typeof sql === 'string' && (/^\s*SELECT\b/i.test(sql) || /^SHOW CREATE TABLE `[a-zA-Z0-9_]+`$/i.test(sql)) && !/;|\/\*|--|\bINTO\s+(?:OUTFILE|DUMPFILE)|\b(?:SLEEP|BENCHMARK|GET_LOCK|RELEASE_LOCK)\s*\(/i.test(sql), 'SQL de escritura o efecto lateral prohibido');
        assert(Array.isArray(values) && values.every(value => value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)), 'Parámetros SQL deben ser escalares seguros');
        const operation = c.execute(sql, [...values]);
        pending.add(operation);
        operation.then(() => pending.delete(operation), error => { pending.delete(operation); queryFailure = error; });
        return operation;
      };
      const readOnly = Object.create(null);
      Object.defineProperties(readOnly, {
        query: { value: executeRead, enumerable: true },
        execute: { value: executeRead, enumerable: true },
        commit: { value: () => { throw new Error('Revisión admite únicamente SELECT sin control de transacción'); } },
      });
      Object.freeze(readOnly);
      return await operation(readOnly, checked.source, checked.target, checked.context);
    } finally {
      active = false;
      if (context) sealed.delete(context);
      try { await Promise.allSettled(Array.from(pending)); }
      finally { await c.rollback(); }
      if (queryFailure) throw queryFailure;
    }
  }));
}

export type PersistedTypedInput = {
  companyId:number; sourceYear:number; targetYear:number;
  actor:AnnualActor; confirmation:string;
};
/** Internal transaction capability, not a connection or public recovery API.
 * The caller already holds the annual lease/transaction. Rebuild for EVERY phase.
 * No retained review capability authorizes writes, and the callback gets no SQL.
 */
export async function withPersistedOwnerContextOnConnectionInTest<T>(c:PoolConnection,rawInput:PersistedTypedInput,operation:(source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,context:TypedContext,receiptDigest:string)=>Promise<T>):Promise<T> {
  const input=structuredClone(rawInput);validatePersistedInput(input);
  assertEffectiveTestPool((c as any).connection?.config);
  const typed=await storedInputOnConnection(c,input);
  const checked=await verifyOnConnection(c,typed);
  try {
    await readCompanyDataset(c,checked.source,checked.context);
    const receipts=await annualRows(c,'SELECT * FROM annualOwnerResolutions WHERE companyId=? AND sourceYear=? AND targetYear=? ORDER BY tableName,rowId FOR SHARE',[input.companyId,input.sourceYear,input.targetYear]);
    return await operation(checked.source,checked.target,checked.context,annualHash(receipts));
  } finally {sealed.delete(checked.context);}
}
/** Read-only verification of the initial recovered TEST workspace. No SQL or
 * capability escapes. Edits are rejected, never adopted or silently normalized.
 */
export function readRecoveredAnnualWorkspaceInTest(rawInput:PersistedTypedInput) {
  return withRecoveredAnnualWorkspaceInTest(rawInput,async snapshot=>snapshot);
}
export async function withRecoveredAnnualWorkspaceInTest<T>(rawInput:PersistedTypedInput,operation:(snapshot:{testOnly:true;workspace:AnnualWorkspaceRecord;dataset:Map<string,Record<string,any>[]>;owners:Array<{table:OwnerTable;rowId:number;processId:number;characterizationId:number;referenceKind:OwnerChoice['referenceKind']}>})=>Promise<T>):Promise<T> {
  const input=structuredClone(rawInput);assertPersistedTestInput(input);
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=>{
    await c.beginTransaction();let context:TypedContext|undefined;
    try {
      assertEffectiveTestPool((c as any).connection?.config);
      const typed=await storedInputOnConnection(c,input);
      const checked=await verifyOnConnection(c,typed,true);context=checked.context;
      const plan=await validateNewYearCopy(c,checked.source,checked.target,undefined,new Set(),context);
      const dataset=new Map<string,Record<string,any>[]>();
      for(const table of BUSINESS_TABLE_NAMES)dataset.set(table,await annualRows(c,`SELECT * FROM ${quoteIdentifier(namespaceTable(checked.target.id,table))} ORDER BY id FOR SHARE`));
      validateAnnualDependencies(dataset,plan.references,new Map(),plan.historicalScalars,{context,workspace:checked.target});
      const lineage=await annualRows(c,'SELECT * FROM annualEntityLineage WHERE workspaceId=? ORDER BY tableName,entityId FOR SHARE',[checked.target.id]);
      let count=0;
      for(const [table,rows]of Array.from(dataset))for(const row of rows){
        const origins=(plan.original.get(table)||[]).filter(original=>Number(original.id)===Number(row.id));
        const records=lineage.filter(record=>record.tableName===table&&Number(record.entityId)===Number(row.id));
        assert(origins.length===1&&records.length===1,'Fila recuperada sin procedencia exacta');
        const record=records[0];
        assert(Number(record.sourceWorkspaceId)===checked.source.id&&Number(record.sourceYear)===checked.source.year&&record.sourceTableName===table&&Number(record.sourceEntityId)===Number(row.id)&&record.reason==='new-year'&&record.sourceHash===annualHash(origins[0])&&record.destinationHash===annualHash(row),'Procedencia recuperada cambió; no se adopta la fila');
        count++;
      }
      assert(lineage.length===count,'Procedencia recuperada sin fila destino');
      for(const table of BUSINESS_TABLE_NAMES)assert(annualHash((dataset.get(table)||[]).map(row=>Number(row.id)).sort((a,b)=>a-b))===annualHash((plan.destination.get(table)||[]).map(row=>Number(row.id)).sort((a,b)=>a-b)),'Copia recuperada incompleta');
      const owners=typed.choices.filter(choice=>(dataset.get(choice.table)||[]).some(row=>Number(row.id)===choice.rowId)).map(choice=>({table:choice.table,rowId:choice.rowId,processId:choice.confirmedProcessId,characterizationId:choice.characterizationId,referenceKind:choice.referenceKind}));
      return await operation({testOnly:true as const,workspace:checked.target,dataset,owners});
    } finally {if(context)sealed.delete(context);await c.rollback();}
  }));
}
export function withTypedTestReview<T>(input:TypedInput, operation:(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,context:TypedContext)=>Promise<T>):Promise<T> {
  return withTypedTestReviewCore(input,operation);
}
export function withPersistedTypedTestReview<T>(input:PersistedTypedInput, operation:(c:PoolConnection,source:AnnualWorkspaceRecord,target:AnnualWorkspaceRecord,context:TypedContext)=>Promise<T>):Promise<T> {
  return withTypedTestReviewCore(input,operation,true);
}
const OWNER_TABLE='annualOwnerResolutions';
const OWNER_COLUMNS=['id','companyId','sourceWorkspaceId','sourceYear','targetWorkspaceId','targetYear','tableName','rowId','expectedReference','referenceKind','confirmedProcessId','characterizationId','expectedRowHash','expectedTopologyHash','schemaVersion','actorJson','confirmedAtIso','receiptHash','createdAt'];
const OWNER_UNIQUE=['companyId','sourceWorkspaceId','targetWorkspaceId','tableName','rowId'];
/** Explicit additive DDL for the NEW metadata table only. Never db:push or ALTER. */
export async function ensureTypedOwnershipTableInTest():Promise<void> {
  assertSyntheticTestDatabase();
  const pool=getDatabasePool();assertEffectiveTestPool((pool as any).pool.config.connectionConfig);
  const c=await pool.getConnection();
  try {
    await c.execute(`CREATE TABLE IF NOT EXISTS annualOwnerResolutions (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      companyId INT NOT NULL, sourceWorkspaceId INT NOT NULL, sourceYear INT NOT NULL,
      targetWorkspaceId INT NOT NULL, targetYear INT NOT NULL,
      tableName ENUM('processParticipants','processResources') NOT NULL,
      rowId INT NOT NULL, expectedReference INT NOT NULL,
      referenceKind ENUM('process','characterization') NOT NULL,
      confirmedProcessId INT NOT NULL, characterizationId INT NOT NULL,
      expectedRowHash VARCHAR(64) NOT NULL, expectedTopologyHash VARCHAR(64) NOT NULL,
      schemaVersion INT NOT NULL DEFAULT 1, actorJson TEXT NOT NULL,
      confirmedAtIso VARCHAR(24) NOT NULL, receiptHash VARCHAR(64) NOT NULL,
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY annual_owner_resolutions_identity_unique(companyId,sourceWorkspaceId,targetWorkspaceId,tableName,rowId),
      KEY annual_owner_resolutions_scope_index(companyId,sourceYear,targetYear)
    ) ENGINE=InnoDB`);
    await assertOwnershipTable(c);
  } finally { c.release(); }
}
async function assertOwnershipTable(c:PoolConnection) {
  const objects=await annualRows(c,'SELECT TABLE_TYPE type,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',[OWNER_TABLE]);
  assert(objects.length===1&&objects[0].type==='BASE TABLE'&&objects[0].engine==='InnoDB','Registro técnico ausente o estructura incompatible');
  const cols=await annualRows(c,'SELECT COLUMN_NAME name,IS_NULLABLE nullable,COLUMN_TYPE type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION',[OWNER_TABLE]);
  assert(cols.length===OWNER_COLUMNS.length&&cols.every((col,i)=>col.name===OWNER_COLUMNS[i]&&col.nullable==='NO'),'Columnas del registro técnico incompatibles; no se alteran');
  assert(cols.find(c=>c.name==='tableName')?.type==="enum('processParticipants','processResources')"&&cols.find(c=>c.name==='referenceKind')?.type==="enum('process','characterization')",'Tipos de referencia del registro incompatibles');
  const indexes=await annualRows(c,"SELECT COLUMN_NAME name,NON_UNIQUE nonUnique FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME='annual_owner_resolutions_identity_unique' ORDER BY SEQ_IN_INDEX",[OWNER_TABLE]);
  assert(indexes.length===OWNER_UNIQUE.length&&indexes.every((col,i)=>col.name===OWNER_UNIQUE[i]&&Number(col.nonUnique)===0),'Identidad única del registro técnico incompatible');
  assert((await annualRows(c,'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE=?',[OWNER_TABLE])).length===0,'Registro técnico con triggers no previstos');
}
function validatePersistedInput(input:PersistedTypedInput) {
  assertSyntheticTestDatabase();highId(input.companyId);
  assert(input.sourceYear===2026&&input.targetYear===2027,'Sólo origen2026/destino2027 TEST');
  assert(input.confirmation==='REVISAR DECISIONES PERSISTIDAS TEST','Confirmación persistida TEST exacta requerida');
  assertAnnualManager(input.actor,input.companyId);
}
export function assertPersistedTestInput(input:PersistedTypedInput):void {
  validatePersistedInput(input);
  const pool=getDatabasePool();assertEffectiveTestPool((pool as any).pool.config.connectionConfig);
}
type ReceiptPayload = OwnerChoice & {
  companyId:number;sourceWorkspaceId:number;sourceYear:number;targetWorkspaceId:number;targetYear:number;
  schemaVersion:number;actor:AnnualActor;confirmedAtIso:string;
};
export type StoredOwnerReceipt=ReceiptPayload & {id:number;receiptHash:string};
function receiptPayload(row:Record<string,any>):ReceiptPayload {
  assert(Number(row.schemaVersion)===1,'Versión del registro técnico no soportada');
  hash(row.receiptHash);hash(row.expectedRowHash);hash(row.expectedTopologyHash);
  const actor=JSON.parse(row.actorJson);
  const payload:ReceiptPayload={
    table:row.tableName,rowId:Number(row.rowId),expectedReference:Number(row.expectedReference),
    referenceKind:row.referenceKind,confirmedProcessId:Number(row.confirmedProcessId),characterizationId:Number(row.characterizationId),
    expectedRowHash:row.expectedRowHash,expectedTopologyHash:row.expectedTopologyHash,
    companyId:Number(row.companyId),sourceWorkspaceId:Number(row.sourceWorkspaceId),sourceYear:Number(row.sourceYear),
    targetWorkspaceId:Number(row.targetWorkspaceId),targetYear:Number(row.targetYear),schemaVersion:Number(row.schemaVersion),
    actor,confirmedAtIso:row.confirmedAtIso,
  };
  assert(typeof payload.confirmedAtIso==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(payload.confirmedAtIso),'Fecha de confirmación incompatible');
  assert(Number.isSafeInteger(Number(row.id))&&Number(row.id)>0,'Identidad del registro inválida');
  assertAnnualManager(actor,payload.companyId);
  assert(annualHash(payload)===row.receiptHash,'Registro técnico alterado o hash incompatible');
  return payload;
}
function receiptChoice(payload:ReceiptPayload):OwnerChoice {
  const {table,rowId,expectedReference,referenceKind,confirmedProcessId,characterizationId,expectedRowHash,expectedTopologyHash}=payload;
  return {table,rowId,expectedReference,referenceKind,confirmedProcessId,characterizationId,expectedRowHash,expectedTopologyHash};
}
async function storedInputOnConnection(c:PoolConnection,input:PersistedTypedInput):Promise<TypedInput> {
  await assertOwnershipTable(c);
  const source=await workspaceOnConnection(c,input.companyId,input.sourceYear,true);
  const targets=await annualRows(c,'SELECT id FROM annualWorkspaces WHERE companyId=? AND year=? FOR UPDATE',[input.companyId,input.targetYear]);
  assert(targets.length===1,'Destino persistido ausente o ambiguo');
  const rows=await annualRows(c,'SELECT * FROM annualOwnerResolutions WHERE companyId=? AND sourceYear=? AND targetYear=? ORDER BY tableName,rowId FOR SHARE',[input.companyId,input.sourceYear,input.targetYear]);
  assert(rows.length>0&&rows.length<=20,'No hay decisiones persistidas completas dentro del contrato');
  const choices=rows.map(row=>{
    const payload=receiptPayload(row);
    assert(payload.companyId===input.companyId&&payload.sourceWorkspaceId===source.id&&payload.sourceYear===source.year&&payload.targetWorkspaceId===Number(targets[0].id)&&payload.targetYear===input.targetYear,'Registro técnico pertenece a otro workspace/empresa/año');
    return receiptChoice(payload);
  });
  const typed:TypedInput={...input,confirmation:'REVISAR REFERENCIAS TIPADAS TEST',choices};
  validateInput(typed);return typed;
}
/** Metadata-only atomic INSERT; no source/destination business writes or UPDATE. */
export async function recordTypedOwnersInTest(rawInput:TypedInput):Promise<StoredOwnerReceipt[]> {
  const input:TypedInput=structuredClone(rawInput);validateInput(input);
  const pool=getDatabasePool();assertEffectiveTestPool((pool as any).pool.config.connectionConfig);
  return withoutAnnualScope(()=>withAnnualCompanyLease(input.companyId,async c=>{
    await c.beginTransaction();let context:TypedContext|undefined;
    try {
      await assertOwnershipTable(c);
      const checked=await verifyOnConnection(c,input);context=checked.context;
      // Global gate: every conflict must be explicitly resolved before recording.
      await readCompanyDataset(c,checked.source,context);
      const receipts:StoredOwnerReceipt[]=[];
      for (const choice of input.choices) {
        const existing=await annualRows(c,'SELECT * FROM annualOwnerResolutions WHERE companyId=? AND sourceWorkspaceId=? AND targetWorkspaceId=? AND tableName=? AND rowId=? FOR UPDATE',[input.companyId,checked.source.id,checked.target.id,choice.table,choice.rowId]);
        assert(existing.length<=1,'Decisión persistida duplicada');
        if(existing.length){
          const payload=receiptPayload(existing[0]);
          assert(annualHash(receiptChoice(payload))===annualHash(choice)&&payload.sourceYear===input.sourceYear&&payload.targetYear===input.targetYear&&annualHash(payload.actor)===annualHash(input.actor),'La decisión persistida es diferente; no se sobrescribe');
          receipts.push({...payload,id:Number(existing[0].id),receiptHash:existing[0].receiptHash});continue;
        }
        const payload:ReceiptPayload={...choice,companyId:input.companyId,sourceWorkspaceId:checked.source.id,sourceYear:input.sourceYear,targetWorkspaceId:checked.target.id,targetYear:input.targetYear,schemaVersion:1,actor:structuredClone(input.actor),confirmedAtIso:new Date().toISOString()};
        const receiptHash=annualHash(payload);
        const [result]:any=await c.execute('INSERT INTO annualOwnerResolutions(companyId,sourceWorkspaceId,sourceYear,targetWorkspaceId,targetYear,tableName,rowId,expectedReference,referenceKind,confirmedProcessId,characterizationId,expectedRowHash,expectedTopologyHash,schemaVersion,actorJson,confirmedAtIso,receiptHash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[payload.companyId,payload.sourceWorkspaceId,payload.sourceYear,payload.targetWorkspaceId,payload.targetYear,payload.table,payload.rowId,payload.expectedReference,payload.referenceKind,payload.confirmedProcessId,payload.characterizationId,payload.expectedRowHash,payload.expectedTopologyHash,1,JSON.stringify(payload.actor),payload.confirmedAtIso,receiptHash]);
        assert(result.affectedRows===1,'El registro técnico no confirmó exactamente una fila');
        receipts.push({...payload,id:Number(result.insertId),receiptHash});
      }
      await c.commit();return receipts;
    }catch(error){await c.rollback();throw error;}
    finally {if(context)sealed.delete(context);}
  }));
}
