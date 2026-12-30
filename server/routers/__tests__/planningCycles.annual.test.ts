import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

vi.mock('../../annual/requestScope', () => ({ runInAnnualRequestScope: vi.fn(async (_options, op) => op()) }));
vi.mock('../../_core/companyPermissions', () => ({
  assertCompanyReadAccess: vi.fn(), assertProcessAccessById: vi.fn(async () => ({ id: 3, companyId: 1 })),
  assertCompanyReadFromRawInput: vi.fn(), assertCompanyManagementFromRawInput: vi.fn(),
  assertCompanyPersonnelManagementFromRawInput: vi.fn(),
}));
vi.mock('../../db', () => ({ getDb: vi.fn(), getBaseDb: vi.fn() }));
vi.mock('../../annual/store', () => ({ getWorkspaceForScope: vi.fn(), getProcessWorkspaceStatus: vi.fn(), incorporateApprovedProcess: vi.fn(), listWorkspaces: vi.fn() }));
vi.mock('../../lib/consolidatedScheduleActivities', () => ({ getConsolidatedScheduleActivities: vi.fn(async () => []) }));
vi.mock('../../annual/additionalActivities', () => ({ additionalActivitySnapshot: vi.fn() }));
import { getDb, getBaseDb } from '../../db';
import { getWorkspaceForScope, getProcessWorkspaceStatus, incorporateApprovedProcess, listWorkspaces } from '../../annual/store';
import { additionalActivitySnapshot } from '../../annual/additionalActivities';
import { exactOtgSnapshot } from '../../annual/otgActivities';
import { planningCyclesRouter } from '../planningCycles';
import { getConsolidatedScheduleActivities } from '../../lib/consolidatedScheduleActivities';
const ctx = { req: { headers: {} }, res: {}, user: { id: 7, role: 'admin' }, manager: null, processLeader: null } as any;
const source = { id: 1, companyId: 1, year: 2026, sourceYear: null, status: 'open', storage: 'base', strategy: { purpose: true, mission: true, vision: true, policy: true, values: true, strategicObjectives: true } } as any;
function fakeDb(rows: any[][]) {
  const pending = [...rows];
  const writes: any[] = [];
  const chain = (result: any = []) => {
    const q: any = {};
    for (const key of ['where', 'orderBy', 'limit', 'for']) q[key] = vi.fn(() => q);
    q.then = (resolve: any, reject: any) => Promise.resolve(typeof result === 'function' ? result() : result).then(resolve, reject);
    return q;
  };
  const db: any = {
    select: vi.fn(() => { const q = chain(() => pending.shift() || []); q.from = vi.fn(() => q); return q; }),
    insert: vi.fn((table) => ({ values: vi.fn((data) => { writes.push({ type: 'insert', table: getTableName(table), data }); return chain(); }) })),
    update: vi.fn((table) => ({ set: vi.fn((data) => {
      const write: any = { type: 'update', table: getTableName(table), data };
      writes.push(write);
      const q = chain();
      q.where = vi.fn((predicate) => { write.predicate = predicate; return q; });
      return q;
    }) })),
  };
  db.transaction = vi.fn(async (operation) => operation(db));
  return { db, writes };
}
const preparedCycle = { id: 11, sourceCycleId: 10, status: 'ready', managerApprovalStatus: 'approved' };
function scheduleActivity(overrides: any = {}) {
  return {
    id: 'objective-task-a', type: 'objective', action: 'Task A', element: 'Objective', badge: 'OTE',
    dueDate: new Date('2026-07-20T00:00:00.000Z'), completionPercentage: 25, daysRemaining: 3,
    navigation: { destination: 'objective', objectiveId: 31, taskId: 'task-a' }, ...overrides,
  } as any;
}
function priorDecision(activity: any, overrides: any = {}) {
  return {
    id: 9, targetCycleId: 11, sourceCycleId: 10, itemType: 'ote', sourceItemKey: `schedule:${activity.id}`,
    title: activity.action,
    description: `${activity.badge} · ${activity.element} · Fecha planificada: ${activity.dueDate.toLocaleDateString('es-EC')}`,
    completionPercent: '25.00', sourcePayloadJson: JSON.stringify({ source: 'consolidated_schedule', activity }),
    decision: 'migrate', decisionNote: 'Keep this choice', decidedByAccountId: 7,
    decidedAt: new Date('2026-11-01T00:00:00.000Z'), ...overrides,
  };
}
function mockRefresh(activities: any[], prior: any[]) {
  const result = fakeDb([[preparedCycle], [preparedCycle], prior]);
  const { db: scoped } = fakeDb([[{ id: 3, companyId: 1 }], [], []]);
  vi.mocked(getBaseDb).mockResolvedValue(result.db);
  vi.mocked(getDb).mockResolvedValue(scoped);
  vi.mocked(getConsolidatedScheduleActivities).mockResolvedValue(activities);
  return result;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getWorkspaceForScope).mockResolvedValue(source);
  vi.mocked(getProcessWorkspaceStatus).mockResolvedValue('incorporated');
  vi.mocked(listWorkspaces).mockResolvedValue([]);
  vi.mocked(getConsolidatedScheduleActivities).mockResolvedValue([]);
});
describe('planningCycles annual safety', () => {
  it('permits a prepared cycle with no activities to become ready', async () => {
    const { db } = fakeDb([[], [{ id: 11, sourceCycleId: 10, status: 'in_review' }], [], [], []]);
    vi.mocked(getBaseDb).mockResolvedValue(db);
    const result = await planningCyclesRouter.createCaller(ctx).overview({ companyId: 1, processId: 3, targetYear: 2027 });
    expect(result.ready).toBe(true); expect(result.pendingCount).toBe(0);
  });
  it('refuses to prepare 2028 from a process still pending in 2027 before creating drafts', async () => {
    const { db } = fakeDb([[]]);
    vi.mocked(getBaseDb).mockResolvedValue(db);
    vi.mocked(getWorkspaceForScope).mockResolvedValue({ ...source, id: 2, year: 2027, storage: 'namespace' });
    vi.mocked(getProcessWorkspaceStatus).mockResolvedValue('pending');
    await expect(planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2028 })).rejects.toThrow(/Primero debe incorporarse/);
    expect(db.insert).not.toHaveBeenCalled(); expect(getDb).not.toHaveBeenCalled();
  });
  it('reads candidates from the actual source namespace, never the selected destination', async () => {
    const { db } = fakeDb([[], [{ id: 4 }], [{ id: 10 }], [{ id: 11 }]]);
    const { db: scoped } = fakeDb([[{ id: 3, companyId: 1 }], []]);
    vi.mocked(getBaseDb).mockResolvedValue(db); vi.mocked(getDb).mockResolvedValue(scoped);
    const result = await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 });
    expect(getWorkspaceForScope).toHaveBeenCalledWith(1, 2026);
    expect(getProcessWorkspaceStatus).toHaveBeenCalledWith(1, 3);
    expect(result).toMatchObject({ created: true, itemCount: 0 });
    expect(scoped.select).toHaveBeenCalledTimes(3);
  });
  it('preserves an identical exact OTG general payload and choice while adding nested tasks', async () => {
    const row = { id: 12, accionATomar: 'General action', fechaFinalPrevista: '2026-07-20', acciones: [
      { id: 'task-a', accion: 'Task A', fechaImplementacion: '2026-07-21' },
    ] };
    const record = { id: 31, processId: 3, matrixData: JSON.stringify([row]) };
    const parent = scheduleActivity({ id: 'foda-parent', type: 'foda', action: 'General action', badge: 'OTG',
      navigation: { destination: 'foda', fodaRecordId: 31, fodaRowId: 12, fodaRowIndex: 0 } });
    const payload = JSON.stringify({ source: 'consolidated_schedule', activity: parent,
      annualOtgSource: exactOtgSnapshot(1, record, parent.navigation) });
    const prior = priorDecision(parent, { itemType: 'otg', sourcePayloadJson: payload });
    const before = structuredClone(prior);
    const { db, writes } = fakeDb([[preparedCycle], [preparedCycle], [prior]]);
    const { db: scoped } = fakeDb([[{ id: 3, companyId: 1 }], [], [record]]);
    vi.mocked(getBaseDb).mockResolvedValue(db); vi.mocked(getDb).mockResolvedValue(scoped);
    vi.mocked(getConsolidatedScheduleActivities).mockResolvedValue([parent, { ...parent,
      id: 'foda-task:31:12:task-a', action: 'Task A', dueDate: new Date('2026-07-21'),
      navigation: { ...parent.navigation, fodaActionId: 'task-a', fodaActionIndex: 0 },
    }]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ itemCount: 1, addedCount: 1, updatedCount: 0 });
    expect(writes.map(w => [w.type, w.table])).toEqual([['update', 'planningCycles'], ['insert', 'planningCycleDecisions']]);
    expect(writes[1].data[0]).toMatchObject({ sourceItemKey: 'schedule:foda-task:31:12:task-a', decision: 'pending' });
    expect(prior).toEqual(before);
  });
  it('preserves identical objective snapshots and choices when only activity.daysRemaining changes', async () => {
    const activity = scheduleActivity();
    const prior = priorDecision(activity);
    const before = structuredClone(prior);
    const { db, writes } = mockRefresh([{ ...activity, daysRemaining: -10 }], [prior]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ created: false, itemCount: 0, addedCount: 0, updatedCount: 0 });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
    expect(prior).toEqual(before);
    expect(JSON.parse(prior.sourcePayloadJson).activity.daysRemaining).toBe(3);
  });
  it('adds a new objective with full identity without changing another choice', async () => {
    const activity = scheduleActivity();
    const prior = priorDecision(activity, { decision: 'close' });
    const before = structuredClone(prior);
    const added = scheduleActivity({ id: 'objective-task-b', action: 'Task B', navigation: {
      destination: 'objective', objectiveId: 31, taskId: 'task-b', resultKeyId: 'result-a', taskIndex: 1,
    } });
    const { writes } = mockRefresh([activity, added], [prior]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ itemCount: 1, addedCount: 1, updatedCount: 0 });
    expect(writes.map(w => [w.type, w.table])).toEqual([['update', 'planningCycles'], ['insert', 'planningCycleDecisions']]);
    expect(writes[1].data).toHaveLength(1);
    expect(writes[1].data[0]).toMatchObject({ sourceItemKey: 'schedule:objective-task-b', decision: 'pending' });
    expect(JSON.parse(writes[1].data[0].sourcePayloadJson).activity.navigation).toEqual(added.navigation);
    expect(prior).toEqual(before);
  });
  it.each([
    ['type', { type: 'compliance', badge: 'Compliance', navigation: { destination: 'compliance', activityId: 31 } }, 'compliance'],
    ['planned date', { dueDate: new Date('2026-08-01T00:00:00.000Z') }, 'ote'],
    ['action description', { action: 'Changed task' }, 'ote'],
    ['element description', { element: 'Changed objective' }, 'ote'],
    ['completion', { completionPercentage: 75 }, 'ote'],
    ['other exact activity data', { opaqueDefinition: { weights: [1, 2], notes: 'changed' } }, 'ote'],
  ])('refreshes a changed %s in place and resets only that decision', async (_label, overrides, itemType) => {
    const original = scheduleActivity();
    const changed = { ...original, ...overrides };
    const untouched = scheduleActivity({ id: 'objective-task-b', action: 'Task B' });
    const prior = priorDecision(original);
    const other = priorDecision(untouched, { id: 10, decision: 'review' });
    const otherBefore = structuredClone(other);
    const { db, writes } = mockRefresh([changed, untouched], [prior, other]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ itemCount: 1, addedCount: 0, updatedCount: 1 });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(writes.map(w => [w.type, w.table])).toEqual([['update', 'planningCycles'], ['update', 'planningCycleDecisions']]);
    expect(writes[0].data).toEqual({ status: 'in_review', managerApprovalStatus: 'pending',
      managerReviewedByAccountId: null, managerReviewedAt: null, managerReviewNote: null });
    expect(writes[1].data).toMatchObject({ itemType, title: changed.action, decision: 'pending',
      decisionNote: null, decidedByAccountId: null, decidedAt: null });
    expect(writes[1].data).not.toHaveProperty('id');
    expect(writes[1].data).not.toHaveProperty('sourceItemKey');
    expect(writes[1].data).not.toHaveProperty('sourceCycleId');
    expect(new MySqlDialect().sqlToQuery(writes[1].predicate).params).toEqual([prior.id, preparedCycle.id]);
    expect(JSON.parse(writes[1].data.sourcePayloadJson).activity).toEqual(JSON.parse(JSON.stringify(changed)));
    expect(other).toEqual(otherBefore);
  });
  it('refreshes exact additional output-release data even when the schedule activity is unchanged', async () => {
    const activity = scheduleActivity({ id: 'output-period:31:41', type: 'output_release', badge: 'Output',
      navigation: { destination: 'output_release', controlId: 31, periodId: 41 } });
    const oldSnapshot = { workspaceId: 1, year: 2026, control: { id: 31, specification: 'Old' },
      period: { id: 41, controlId: 31, scheduledDate: '2026-07-20' }, evidence: [] };
    const newSnapshot = { ...oldSnapshot, control: { id: 31, specification: 'Changed' } };
    vi.mocked(additionalActivitySnapshot).mockResolvedValue(newSnapshot);
    const prior = priorDecision(activity, { itemType: 'output_release', sourcePayloadJson:
      JSON.stringify({ source: 'consolidated_schedule', activity, annualSource: oldSnapshot }) });
    const { writes } = mockRefresh([activity], [prior]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ itemCount: 1, addedCount: 0, updatedCount: 1 });
    expect(writes[1].data.decision).toBe('pending');
    expect(JSON.parse(writes[1].data.sourcePayloadJson).annualSource).toEqual(newSnapshot);
  });
  it('refreshes an exact linked commitment snapshot without writing business resources and is idempotent', async () => {
    const source2026 = { ...source, id: 1, companyId: 1, year: 2026 };
    const activity = scheduleActivity({
      id: 'linked-commitment:390', type: 'linked_commitment', action: 'Compromiso 390',
      badge: 'Compromiso', element: 'Compromiso vinculado', completionPercentage: 0,
      completed: false, navigation: { destination: 'linked_commitment', commitmentId: 390 },
    });
    const changedActivity = {
      ...activity, completionPercentage: 100, completed: true,
    };
    const oldAnnualSource = {
      workspaceId: 1, year: 2026,
      commitment: { id: 390, status: 'pending', completedAt: null },
      reference: { workspaceId: 1, year: 2026, sourceType: 'own' }, evidence: [],
    };
    const newAnnualSource = {
      workspaceId: 1, year: 2026,
      commitment: { id: 390, status: 'completed', completedAt: '2026-12-20T00:00:00.000Z' },
      reference: { workspaceId: 1, year: 2026, sourceType: 'own' }, evidence: [],
    };
    const prior = priorDecision(activity, {
      itemType: 'linked_commitment', completionPercent: '0.00',
      sourcePayloadJson: JSON.stringify({ source: 'consolidated_schedule', activity, annualSource: oldAnnualSource }),
    });
    const unchanged = priorDecision(scheduleActivity({ id: 'objective-task-b', action: 'Unchanged task' }), {
      id: 10, decision: 'close', decisionNote: 'Keep unchanged',
    });
    const unchangedBefore = structuredClone(unchanged);
    const originalSource = structuredClone(source2026);
    vi.mocked(getWorkspaceForScope).mockResolvedValue(source2026);
    vi.mocked(additionalActivitySnapshot).mockResolvedValue(newAnnualSource);
    const first = mockRefresh([changedActivity, scheduleActivity({ id: 'objective-task-b', action: 'Unchanged task' })], [prior, unchanged]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ created: false, itemCount: 1, addedCount: 0, updatedCount: 1 });
    expect(first.writes.map(w => [w.type, w.table])).toEqual([
      ['update', 'planningCycles'], ['update', 'planningCycleDecisions'],
    ]);
    expect(first.writes[0].data).toEqual({ status: 'in_review', managerApprovalStatus: 'pending',
      managerReviewedByAccountId: null, managerReviewedAt: null, managerReviewNote: null });
    expect(first.writes[1].data).toMatchObject({
      itemType: 'linked_commitment', title: 'Compromiso 390', completionPercent: '100.00', decision: 'pending',
      decisionNote: null, decidedByAccountId: null, decidedAt: null,
    });
    expect(first.writes[1].data).not.toHaveProperty('id');
    expect(prior).toMatchObject({ id: 9, sourceItemKey: 'schedule:linked-commitment:390', sourceCycleId: 10 });
    expect(new MySqlDialect().sqlToQuery(first.writes[1].predicate).params).toEqual([prior.id, preparedCycle.id]);
    expect(JSON.parse(first.writes[1].data.sourcePayloadJson).activity).toEqual(JSON.parse(JSON.stringify(changedActivity)));
    expect(JSON.parse(first.writes[1].data.sourcePayloadJson).annualSource).toEqual(newAnnualSource);
    expect(unchanged).toEqual(unchangedBefore);
    expect(source2026).toEqual(originalSource);
    expect(first.writes.every(w => ['planningCycles', 'planningCycleDecisions'].includes(w.table))).toBe(true);

    const refreshed = {
      ...prior, completionPercent: '100.00',
      sourcePayloadJson: JSON.stringify({ source: 'consolidated_schedule', activity: changedActivity, annualSource: newAnnualSource }),
    };
    const second = mockRefresh([changedActivity, scheduleActivity({ id: 'objective-task-b', action: 'Unchanged task' })], [refreshed, unchanged]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ created: false, itemCount: 0, addedCount: 0, updatedCount: 0 });
    expect(second.writes).toEqual([]);
    expect(second.db.transaction).toHaveBeenCalledTimes(1);
  });
  it.each(['candidates', 'prior decisions', 'cross-type candidates', 'cross-type prior decisions'])
    ('rejects duplicate %s before changing snapshots or approval', async (kind) => {
      const activity = scheduleActivity();
      const prior = priorDecision(activity);
      const isCandidate = kind.includes('candidates');
      const crossType = kind.startsWith('cross-type');
      const activities = isCandidate ? [activity, { ...activity, ...(crossType ? { type: 'compliance' } : {}) }] : [activity];
      const decisions = isCandidate ? [prior] : [prior, { ...prior, id: 10, ...(crossType ? { itemType: 'compliance' } : {}) }];
      const { writes } = mockRefresh(activities, decisions);
      await expect(planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
        .rejects.toThrow(/Identidad duplicada.*revisión/);
      expect(writes).toEqual([]);
    });
  it('rejects duplicate candidates before creating a new cycle or activation', async () => {
    const activity = scheduleActivity();
    const { db, writes } = fakeDb([[]]);
    const { db: scoped } = fakeDb([[{ id: 3, companyId: 1 }], [], []]);
    vi.mocked(getBaseDb).mockResolvedValue(db); vi.mocked(getDb).mockResolvedValue(scoped);
    vi.mocked(getConsolidatedScheduleActivities).mockResolvedValue([activity, activity]);
    await expect(planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .rejects.toThrow(/Identidad duplicada/);
    expect(writes).toEqual([]);
  });
  it('blocks disappeared activities explicitly without deleting or inventing decisions', async () => {
    const prior = priorDecision(scheduleActivity());
    const before = structuredClone(prior);
    const { writes } = mockRefresh([scheduleActivity({ id: 'new-task' })], [prior]);
    await expect(planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .rejects.toThrow(/ya no existen.*schedule:objective-task-a.*revisión.*No se borraron ni inventaron/);
    expect(writes).toEqual([]);
    expect(prior).toEqual(before);
  });
  it('adds exact nested OTG tasks and refreshes a changed legacy general snapshot without inheriting approval', async () => {
    const cycle={id:11,sourceCycleId:10,status:'ready',managerApprovalStatus:'approved'};
    const prior={id:9,targetCycleId:11,itemType:'otg',sourceItemKey:'schedule:foda-parent',decision:'migrate',decisionNote:'Stale choice',decidedByAccountId:7,decidedAt:new Date('2026-11-01'),sourcePayloadJson:JSON.stringify({source:'consolidated_schedule',activity:{id:'foda-parent',action:'Old general action'}})};
    const { db,writes }=fakeDb([[cycle],[cycle],[prior]]);
    const row={id:12,accionATomar:'General action',fechaFinalPrevista:'2027-01-20',acciones:[{id:'task-a',accion:'Task A',fechaImplementacion:'2027-01-21'},{id:'task-b',accion:'Task B',fechaImplementacion:'2027-01-22'}]};
    const { db:scoped }=fakeDb([[{id:3,companyId:1}],[],[{id:31,processId:3,matrixData:JSON.stringify([row])}]]);
    vi.mocked(getBaseDb).mockResolvedValue(db);vi.mocked(getDb).mockResolvedValue(scoped);
    const parent:any={id:'foda-parent',type:'foda',action:'General action',element:'Element',badge:'OTG',dueDate:new Date('2027-01-20'),navigation:{destination:'foda',fodaRecordId:31,fodaRowId:12,fodaRowIndex:0}};
    vi.mocked(getConsolidatedScheduleActivities).mockResolvedValue([parent,...row.acciones.map((a,i)=>({...parent,id:`foda-task:31:12:${a.id}`,action:a.accion,dueDate:new Date(a.fechaImplementacion),navigation:{...parent.navigation,fodaActionId:a.id,fodaActionIndex:i}}))]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({companyId:1,processId:3,targetYear:2027})).toMatchObject({created:false,itemCount:3,addedCount:2,updatedCount:1});
    expect(writes.map(w=>[w.type,w.table])).toEqual([['update','planningCycles'],['update','planningCycleDecisions'],['insert','planningCycleDecisions']]);
    expect(writes[0].data).toMatchObject({status:'in_review',managerApprovalStatus:'pending',managerReviewedAt:null});
    expect(writes[0].data).not.toHaveProperty('preparedAt');
    expect(writes[1].data).toMatchObject({decision:'pending',decisionNote:null,decidedByAccountId:null,decidedAt:null});
    expect(writes[1].data).not.toHaveProperty('id');
    const general=JSON.parse(writes[1].data.sourcePayloadJson);
    expect(general.activity).toMatchObject({id:'foda-parent',action:'General action'});
    expect(general.annualOtgSource).toMatchObject({version:1,sourceWorkspaceId:1,table:'processFODA',recordId:31,rowIndex:0,row:{id:12,acciones:[]}});
    expect(writes[2].data).toHaveLength(2);
    expect(writes[2].data.every((d:any)=>d.decision==='pending')).toBe(true);
    const snapshot=JSON.parse(writes[2].data[0].sourcePayloadJson).annualOtgSource;
    expect(snapshot).toMatchObject({version:1,sourceWorkspaceId:1,table:'processFODA',recordId:31,rowIndex:0,row:{id:12,acciones:[{id:'task-a'}]}});
    expect(snapshot.row.acciones).toHaveLength(1);
    expect(prior.decision).toBe('migrate'); // The fixture is not mutated; SQL updates the same persisted decision.
  });
  it('rejects an undated real OTG task before inserting candidates or invalidating approval', async () => {
    const cycle={id:11,sourceCycleId:10,status:'ready',managerApprovalStatus:'approved'};
    const {db,writes}=fakeDb([[cycle]]);
    const {db:scoped}=fakeDb([[{id:3,companyId:1}],[],[{id:31,matrixData:JSON.stringify([{id:12,acciones:[{id:'task-a',accion:'Undated task',fechaImplementacion:''}]}])}]]);
    vi.mocked(getBaseDb).mockResolvedValue(db);vi.mocked(getDb).mockResolvedValue(scoped);
    await expect(planningCyclesRouter.createCaller(ctx).prepareDraft({companyId:1,processId:3,targetYear:2027})).rejects.toThrow(/fecha planificada válida/);
    expect(writes).toEqual([]);
  });
  it('does not modify an already incorporated process when updating preparation', async () => {
    const cycle={id:11,status:'ready',managerApprovalStatus:'approved'};
    const {db,writes}=fakeDb([[cycle]]);vi.mocked(getBaseDb).mockResolvedValue(db);
    vi.mocked(listWorkspaces).mockResolvedValue([{...source,id:2,year:2027,storage:'namespace'}]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({companyId:1,processId:3,targetYear:2027})).toMatchObject({created:false,itemCount:0});
    expect(getDb).not.toHaveBeenCalled();expect(writes).toEqual([]);
  });
  it('does not modify a process incorporated after the preliminary check and before the transaction lock', async () => {
    const destination = { ...source, id: 2, year: 2027, storage: 'namespace' };
    const { db, writes } = fakeDb([[preparedCycle], [destination], [{ status: 'incorporated' }]]);
    const { db: scoped } = fakeDb([[{ id: 3, companyId: 1 }], [], []]);
    vi.mocked(getBaseDb).mockResolvedValue(db); vi.mocked(getDb).mockResolvedValue(scoped);
    vi.mocked(listWorkspaces).mockResolvedValue([destination]);
    vi.mocked(getProcessWorkspaceStatus).mockImplementation(async (workspaceId) => workspaceId === 2 ? 'pending' : 'incorporated');
    vi.mocked(getConsolidatedScheduleActivities).mockResolvedValue([scheduleActivity()]);
    expect(await planningCyclesRouter.createCaller(ctx).prepareDraft({ companyId: 1, processId: 3, targetYear: 2027 }))
      .toMatchObject({ created: false, itemCount: 0 });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });
  it('invalidates the reviewed approval before changing a decision in one transaction', async () => {
    const { db, writes } = fakeDb([[{ id: 9, targetCycleId: 11 }], [{ id: 11, processId: 3, companyId: 1, status: 'ready', managerApprovalStatus: 'approved' }]]);
    vi.mocked(getBaseDb).mockResolvedValue(db);
    expect(await planningCyclesRouter.createCaller(ctx).updateDecision({ companyId: 1, decisionId: 9, decision: 'close' })).toEqual({ success: true });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(writes.map(w => w.table)).toEqual(['planningCycles', 'planningCycleDecisions']);
    expect(writes[0].data).toMatchObject({ status: 'in_review', managerApprovalStatus: 'pending', managerReviewedAt: null });
  });
  it('annual activation incorporates approved processes without source closure or legacy KPI copies', async () => {
    const { db } = fakeDb([[{ id: 4, status: 'draft' }], [{ id: 11, processId: 3, status: 'ready', managerApprovalStatus: 'approved' }, { id: 12, processId: 5, status: 'in_review', managerApprovalStatus: 'pending' }]]);
    vi.mocked(getBaseDb).mockResolvedValue(db);
    vi.mocked(listWorkspaces).mockResolvedValue([{ ...source, id: 2, year: 2027, storage: 'namespace' }]);
    const result = await planningCyclesRouter.createCaller(ctx).activateCompanyCycle({ companyId: 1, targetYear: 2027 });
    expect(result).toMatchObject({ activatedCycles: 1, annualWorkspace: true });
    expect(incorporateApprovedProcess).toHaveBeenCalledWith(expect.objectContaining({ companyId: 1, processId: 3, year: 2027 }));
    expect(db.insert).not.toHaveBeenCalled(); expect(db.update).not.toHaveBeenCalled();
  });
  it('refuses legacy activation of 2027 if Gerencia has not created its workspace', async () => {
    const { db } = fakeDb([[{ id: 4, status: 'draft' }], []]);
    vi.mocked(getBaseDb).mockResolvedValue(db); vi.mocked(listWorkspaces).mockResolvedValue([source]);
    await expect(planningCyclesRouter.createCaller(ctx).activateCompanyCycle({ companyId: 1, targetYear: 2027 })).rejects.toThrow(/crear primero el espacio anual/);
    expect(db.insert).not.toHaveBeenCalled(); expect(db.update).not.toHaveBeenCalled();
  });
});
