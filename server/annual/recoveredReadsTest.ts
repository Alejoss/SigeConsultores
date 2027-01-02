import { AsyncLocalStorage } from 'node:async_hooks';
import { TRPCError } from '@trpc/server';
import type { TrpcContext } from '../_core/context';
import { assertCompanyAccess } from '../_core/sessionScope';
import { assertProcessAccess } from '../_core/companyPermissions';
import { getAnnualScope, withoutAnnualScope } from './runtime';
import type { AnnualWorkspaceRecord } from './store';
import type { PersistedTypedInput } from './ownerResolutionTest';
import type {
  processCharacterizations, processes, processParticipants, processResources,
  processParticipantCompetencies, payrollEmployees, participantWorkerAssignments,
  participantWorkerKpis, participantWorkerKpiValues,
} from '../../drizzle/schema';

type Row<T extends { $inferSelect: unknown }> = T['$inferSelect'];
type ReadRows = {
  processCharacterizations: Row<typeof processCharacterizations>[];
  processes: Row<typeof processes>[];
  processParticipants: Row<typeof processParticipants>[];
  processResources: Row<typeof processResources>[];
  processParticipantCompetencies: Row<typeof processParticipantCompetencies>[];
  payrollEmployees: Row<typeof payrollEmployees>[];
  participantWorkerAssignments: Row<typeof participantWorkerAssignments>[];
  participantWorkerKpis: Row<typeof participantWorkerKpis>[];
  participantWorkerKpiValues: Row<typeof participantWorkerKpiValues>[];
};
type Session = { input: PersistedTypedInput; active: boolean; revalidate:()=>void };
type View = { workspace: AnnualWorkspaceRecord; rows: ReadRows; owners: Array<{table:string;rowId:number;processId:number}>; active: boolean };
const sessions = new AsyncLocalStorage<Session>();
const views = new AsyncLocalStorage<View>();
const paths = new Set([
  'processCharacterization.getByProcessId', 'processParticipants.list',
  'processParticipants.payrollAreaOptions', 'processParticipants.performanceDashboard',
  'processParticipants.performanceByArea', 'processResources.list', 'processResources.listByParticipant',
  'payroll.jobDescriptions',
]);
function deny(message: string): never { throw new TRPCError({ code: 'PRECONDITION_FAILED', message }); }

/** No header, input field, environment flag or public route can create this lane.
 * The trusted TEST harness alone enters it. Every normal query reloads receipts
 * and the complete initial copy while retaining its lease and read transaction.
 */
export async function withRecoveredAnnualReadsInTest<T>(rawInput: PersistedTypedInput, operation: () => Promise<T>): Promise<T> {
  if (sessions.getStore()) deny('No se permite anidar el carril de lectura recuperada TEST');
  const input = structuredClone(rawInput);
  const { assertPersistedTestInput } = await import('./ownerResolutionTest');
  assertPersistedTestInput(input);
  const session: Session = { input, active: true, revalidate:()=>withoutAnnualScope(()=>assertPersistedTestInput(input)) };
  try { return await sessions.run(session, operation); }
  finally { session.active = false; }
}

/** Preflight BEFORE getWorkspaceForScope: no implicit base-year registration. */
export function assertRecoveredAnnualRequestSelectionInTest(options:{ctx:TrpcContext;path:string;type:string;rawInput:unknown}):void {
  const session=sessions.getStore();
  if (!session) return;
  if (!session.active) deny('Carril de lectura recuperada TEST expirado');
  if (options.type!=='query'||!paths.has(options.path)) deny('Carril recuperado TEST admite únicamente las consultas iniciales autorizadas');
  const headers=options.ctx.req?.headers;
  if (headers?.['x-isge-company-id']!==String(session.input.companyId)||headers?.['x-isge-year']!==String(session.input.targetYear)) deny('Headers fuera del workspace recuperado TEST');
  const root=options.rawInput&&typeof options.rawInput==='object'?options.rawInput as Record<string,unknown>:{};
  const body=root.json&&typeof root.json==='object'?root.json as Record<string,unknown>:root;
  if (body.companyId!==undefined&&body.companyId!==session.input.companyId||body.year!==undefined&&body.year!==session.input.targetYear) deny('Input fuera del workspace recuperado TEST');
  assertCompanyAccess(options.ctx,session.input.companyId);
}

export function hasRecoveredAnnualReadSessionInTest():boolean { return !!sessions.getStore(); }
/** A per-view guard must never be stored in the shared metadata client cache. */
export function captureRecoveredAnnualSqlGuardInTest():((workspace:AnnualWorkspaceRecord,knownRead:boolean)=>void)|undefined {
  const session=sessions.getStore();
  if (!session) return undefined;
  const view=views.getStore();
  if (!session.active||!view?.active) deny('Carril de lectura recuperada TEST expirado o sin consulta autorizada');
  return (workspace,knownRead)=>{
    if (!session.active||!view.active||sessions.getStore()!==session||views.getStore()!==view) deny('Handle SQL de lectura recuperada TEST expirado o fuera de su vista');
    session.revalidate();
    assertRecoveredAnnualSqlInTest(workspace,knownRead);
  };
}

export async function withRecoveredAnnualRequestInTest<T>(options: {ctx:TrpcContext;path:string;type:string}, workspace:AnnualWorkspaceRecord|undefined, operation:()=>Promise<T>):Promise<T> {
  const session = sessions.getStore();
  if (!session) return operation();
  if (!session.active) deny('Carril de lectura recuperada TEST expirado');
  if (options.type !== 'query' || !paths.has(options.path)) deny('Carril recuperado TEST admite únicamente las consultas iniciales autorizadas');
  if (!workspace || workspace.companyId !== session.input.companyId || workspace.year !== session.input.targetYear || workspace.sourceYear !== session.input.sourceYear || workspace.storage !== 'namespace' || workspace.status !== 'open') deny('Consulta fuera del workspace recuperado TEST');
  assertCompanyAccess(options.ctx, workspace.companyId);
  const { withRecoveredAnnualWorkspaceInTest } = await import('./ownerResolutionTest');
  return withRecoveredAnnualWorkspaceInTest(session.input, async snapshot => {
    if (snapshot.workspace.id !== workspace.id) deny('La identidad del workspace recuperado cambió');
    const rows = Object.fromEntries([
      'processCharacterizations','processes','processParticipants','processResources',
      'processParticipantCompetencies','payrollEmployees','participantWorkerAssignments',
      'participantWorkerKpis','participantWorkerKpiValues',
    ].map(name => [name, structuredClone(snapshot.dataset.get(name) || [])])) as ReadRows;
    const view: View = { workspace: structuredClone(snapshot.workspace), rows, owners: structuredClone(snapshot.owners), active: true };
    try { return await views.run(view, operation); }
    finally { view.active = false; }
  });
}

/** Applied by the existing SQL proxy before execution/admission. No write or
 * transaction control can escape this read-only lane, even after its callback.
 */
export function assertRecoveredAnnualSqlInTest(workspace:AnnualWorkspaceRecord, knownRead:boolean):void {
  const session = sessions.getStore();
  if (!session) return;
  const view = views.getStore();
  if (!session.active || !view?.active) deny('Carril de lectura recuperada TEST expirado o sin consulta autorizada');
  if (!knownRead) deny('SQL de escritura o control de transacción prohibido en lectura recuperada TEST');
  if (workspace.id !== view.workspace.id || workspace.companyId !== view.workspace.companyId || workspace.year !== view.workspace.year || workspace.storage !== 'namespace') deny('SQL fuera del workspace recuperado TEST');
}

function currentView(ctx:TrpcContext):View|undefined {
  if (!sessions.getStore()) return undefined;
  const session = sessions.getStore()!, view = views.getStore(), workspace = getAnnualScope()?.workspace;
  if (!session.active || !view?.active || !workspace || workspace.id !== view.workspace.id || workspace.companyId !== view.workspace.companyId || workspace.year !== view.workspace.year) deny('Lectura recuperada TEST sin alcance vigente');
  assertCompanyAccess(ctx, view.workspace.companyId);
  return view;
}
function processOwner(view:View, table:'processParticipants'|'processResources', row:{id:number;processCharacterizationId:number}):number {
  const explicit = view.owners.filter(owner => owner.table === table && owner.rowId === row.id);
  if (explicit.length > 1) deny('Propietario recuperado duplicado');
  if (explicit.length === 1) return explicit[0].processId;
  const chars = view.rows.processCharacterizations.filter(c => c.id === row.processCharacterizationId);
  const processes = view.rows.processes.filter(p => p.id === row.processCharacterizationId);
  if (chars.length > 1 || processes.length > 1 || (!chars.length && !processes.length) || (chars.length && processes.length && chars[0].processId !== processes[0].id)) deny('Referencia recuperada sin propietario inequívoco');
  return chars.length ? chars[0].processId : processes[0].id;
}

/** Characterization inputs mean an exact characterization ID in this lane.
 * Never guess a legacy process from an ambiguous numeric request parameter.
 */
export function recoveredProcessSelectionInTest(ctx:TrpcContext, id:number, kind:'process'|'characterization') {
  const view = currentView(ctx);
  if (!view) return undefined;
  const chars = view.rows.processCharacterizations.filter(c => kind === 'process' ? c.processId === id : c.id === id);
  if (chars.length !== 1) deny('Ficha recuperada ausente o múltiple; no se selecciona la primera');
  const characterization = chars[0];
  const processes = view.rows.processes.filter(p => p.id === characterization.processId && p.companyId === view.workspace.companyId);
  if (processes.length !== 1) deny('Proceso recuperado ausente o ajeno');
  assertProcessAccess(ctx, processes[0]);
  const result = {
    characterization, process: processes[0], rows: view.rows,
    participants: view.rows.processParticipants.filter(row => processOwner(view,'processParticipants',row) === processes[0].id),
    resources: view.rows.processResources.filter(row => processOwner(view,'processResources',row) === processes[0].id),
  };
  return structuredClone(result);
}

export function recoveredCompanySelectionInTest(ctx:TrpcContext, companyId:number) {
  const view = currentView(ctx);
  if (!view) return undefined;
  if (companyId !== view.workspace.companyId) deny('Empresa fuera de la lectura recuperada TEST');
  if (ctx.user?.role !== 'admin' && ctx.manager?.companyId !== companyId) throw new TRPCError({code:'FORBIDDEN',message:'La lectura gerencial recuperada TEST requiere Gerencia de la empresa'});
  return structuredClone({ rows:view.rows, participants:view.rows.processParticipants.map(row => ({row,processId:processOwner(view,'processParticipants',row)})) });
}
