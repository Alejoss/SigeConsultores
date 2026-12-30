import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { createPool } from 'mysql2/promise';
import { getTableConfig } from 'drizzle-orm/mysql-core';
import { annualWorkspaces, annualProcessStates, annualEntityLineage, annualFileRetentions } from '../../drizzle/schema';
import { namespaceTable, quoteIdentifier } from '../annual/manifest';
import { getDatabasePool } from '../db';
import { getWorkspaceForScope, createAnnualWorkspace, incorporateApprovedProcess, closeAnnualWorkspace, getAnnualOverview, isFileRetained, listRetainedFiles, listHistoricalPendings, PRESERVE_STRATEGY, getProcessWorkspaceStatus } from '../annual/store';
import { annualHash } from '../annual/migration';
import { runInAnnualScope } from '../annual/runtime';
import { getConsolidatedScheduleActivities } from '../lib/consolidatedScheduleActivities';
import { assertAnnualIntegrationDatabase } from './helpers/annualTestSafety';
import { exactOtgSnapshot } from '../annual/otgActivities';
import { parseStoredFodaArray } from '../../shared/fodaStoredJson';

// Refuse BEFORE connecting. Never use review/source/production, even to discover data.
assertAnnualIntegrationDatabase();
const suite = describe;
// Exclusive core source block, below the TEST's existing AUTO_INCREMENT high-water
// marks. Explicit seeds must not pull unrelated suites into our digest/cleanup.
const C=998710001, OTHER=998710002, P=998710011, P2=998710012, EMPTY=998710013, ROW=998710201;
const actor={role:'admin',accountId:998710021};
const sourceTables=['companyInfo','policies','policyObjectives','strategicObjectives','strategicObjectiveMeasurementConfigs','strategicObjectiveMeasurements','processCharacterizations','processParticipants','processParticipantCompetencies','processResources','companyFODAs','companyFODASelections','participantWorkerAssignments','participantWorkerKpis','payrollEmployees','audits','operationalFindings','operationalFindingTasks','linkedCommitments','linkedCommitmentEvidence','companyCompliances','companyTrainings','trainingBackups','managementPrograms','programActions','programActionBaselines','inspections','processTacticalObjectives','processFODA','stakeholders','criticalityMatrix','documents'];
const fixtureIds:Record<string,number[]>={accounts:[actor.accountId],companies:[C,OTHER],processes:[P,P2,EMPTY],...Object.fromEntries(sourceTables.map(t=>[t,[ROW]])),processResources:[ROW,ROW+2],linkedCommitments:[ROW,ROW+1,ROW+2],linkedCommitmentEvidence:[ROW,ROW+1]};
fixtureIds.policies=[ROW,ROW+602];
fixtureIds.policyObjectives=[ROW,ROW+600,ROW+601]; // +600 deliberately does not exist.
fixtureIds.processParticipants=[ROW,ROW+50];
fixtureIds.processParticipantCompetencies=[ROW+50];
fixtureIds.companyFODAs=[ROW+50,ROW+55];
fixtureIds.companyFODASelections=[ROW+50,ROW+55];
const historicalStrength={id:'strength-old',fodaElementId:'historical-stable',statement:'Institutional knowledge\nretained',subprocess:'Accounting',policyObjectiveId:ROW+600,policyObjective:'Deleted old objective',policyObjectiveDescription:'Historical label retained',selectedObjectiveContent:'Deleted old objective\n\nHistorical label retained'};
const createdRows=new Map<string,number[]>();
const createdWorkspaceIds:number[]=[];
let base:any,target:any;
let beforeHash='';
let pool:ReturnType<typeof createPool>;
const q=async(sql:string,args:any[]=[])=> { const [rows]=await pool.query(sql,args);return rows as any; };
async function seed(table:string,sql:string,args:any[],ids=fixtureIds[table]) {
  const result=await q(sql,args);
  createdRows.set(table,[...(createdRows.get(table)??[]),...ids]);
  return result;
}
async function sourceDigest() {
  const snapshots=[];
  // Preserve every original 2026 fixture byte, including permanent identities.
  // A broad numeric interval also includes other suites' AUTO_INCREMENT rows.
  for (const [table,ids] of Object.entries(fixtureIds)) snapshots.push([table,await q(`SELECT * FROM ${quoteIdentifier(table)} WHERE id IN (${ids.map(()=>'?').join(',')}) ORDER BY id`,ids)]);
  return annualHash(snapshots);
}
async function reserveBaseWorkspace() {
  // Base snapshot definitions remain additive. A rerun never reuses an aw_* ID.
  const rows=await q('SELECT id FROM annualWorkspaces WHERE id BETWEEN ? AND ?',[998711000,998719999]);
  const names=await q("SELECT TABLE_NAME name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'aw_99871%'");
  const used=[...rows.map((r:any)=>Number(r.id)),...names.map((r:any)=>Number(/^aw_(\d+)_/.exec(r.name)?.[1]??0)).filter((id:number)=>id>=998711000&&id<=998719999)];
  const id=Math.max(998710999,...used)+1;
  if (id>998719999) throw new Error('Exclusive core base namespace block exhausted; do not reuse');
  await q("INSERT INTO annualWorkspaces(id,companyId,year,status,storage,strategyJson) VALUES(?,?,2026,'open','base',?)",[id,C,JSON.stringify(PRESERVE_STRATEGY)]);
  createdWorkspaceIds.push(id);
  // Store allocates future workspace IDs through canonical AUTO_INCREMENT.
  // Reserve above every retained namespace, including metadata already cleaned
  // by earlier QA. Never reuse tables, and never lower the existing counter.
  const allNames=await q("SELECT TABLE_NAME name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE 'aw_%'");
  const maxNamespace=Math.max(0,...allNames.map((r:any)=>Number(/^aw_(\d+)_/.exec(r.name)?.[1]??0)));
  const [metadata]=await q('SELECT MAX(id) maxId FROM annualWorkspaces');
  // INFORMATION_SCHEMA.AUTO_INCREMENT may be cached after DELETE/INSERT; SHOW
  // CREATE reads the current definition rather than a stale statistics value.
  const [definition]=await q('SHOW CREATE TABLE annualWorkspaces');
  const current=Number(/\bAUTO_INCREMENT=(\d+)/.exec(definition['Create Table'])?.[1]??1);
  const next=Math.max(maxNamespace+1,Number(metadata.maxId??0)+1,current);
  if (!Number.isSafeInteger(next) || next>2147483647) throw new Error('Core workspace namespace range exhausted');
  await q(`ALTER TABLE annualWorkspaces AUTO_INCREMENT=${next}`);
}
async function createMetadataOnly() {
  // Generate the exact four additive definitions from Drizzle. No db:push.
  for (const t of [annualWorkspaces,annualProcessStates,annualEntityLineage,annualFileRetentions]) {
    const cfg=getTableConfig(t);
    const cols=cfg.columns.map(c=> {
      let sql=quoteIdentifier(c.name)+' '+c.getSQLType();
      if (c.notNull) sql+=' NOT NULL';
      if (c.primary) sql+=' PRIMARY KEY';
      if ('autoIncrement' in c && c.autoIncrement) sql+=' AUTO_INCREMENT';
      if (c.hasDefault) {
        if (c.name==='createdAt' || c.name==='updatedAt') sql+=' DEFAULT CURRENT_TIMESTAMP';
        else if (typeof c.default==='number') sql+=' DEFAULT '+c.default;
        else if (typeof c.default==='string') sql+=" DEFAULT '"+c.default+"'";
      }
      return sql;
    });
    for (const u of cfg.uniqueConstraints) cols.push(`CONSTRAINT ${quoteIdentifier(u.name!)} UNIQUE (${u.columns.map(c=>quoteIdentifier(c.name)).join(',')})`);
    await q(`CREATE TABLE IF NOT EXISTS ${quoteIdentifier(cfg.name)} (${cols.join(',')}) ENGINE=InnoDB`);
  }
}
suite('annual core MySQL isolation (TEST localhost:3307 only)',()=> {
  beforeAll(async()=> {
    assertAnnualIntegrationDatabase();
    pool=getDatabasePool();
    await createMetadataOnly();
    for (const [table,ids] of Object.entries({...fixtureIds,planningCycles:[ROW,ROW+100]})) {
      const existing=await q(`SELECT id FROM ${quoteIdentifier(table)} WHERE id IN (${ids.map(()=>'?').join(',')})`,ids);
      if (existing.length) throw new Error(`Core fixtures already exist in ${table}: do not overwrite`);
    }
    for (const [table,id] of [['processes',ROW+500],['processParticipants',ROW+501]] as const) if ((await q(`SELECT id FROM ${quoteIdentifier(table)} WHERE id=?`,[id])).length) throw new Error(`Missing-parent fixture ${table}:${id} already exists; do not overwrite`);
    const workspaces=await q('SELECT id FROM annualWorkspaces WHERE companyId IN (?,?)',[C,OTHER]);
    if (workspaces.length) throw new Error('Core fixture company workspaces already exist; do not overwrite');
    const decisions=await q('SELECT id FROM planningCycleDecisions WHERE targetCycleId IN (?,?)',[ROW,ROW+100]);
    if (decisions.length) throw new Error('Core fixture planning decisions already exist; do not overwrite');
    await reserveBaseWorkspace();
    await seed('accounts','INSERT INTO accounts(id,openId,name,email,status) VALUES(?,?,?,?,?)',[actor.accountId,`annual-core-fixture-${actor.accountId}`,'Annual core 998710 fixture','annual-core-998710@example.invalid','active']);
    await seed('companies',"INSERT INTO companies(id,name,ownerAccountId,status) VALUES(?,?,?,'Activa'),(?,?,?,'Activa')",[C,'Annual fixture',actor.accountId,OTHER,'Annual other fixture',actor.accountId]);
    await seed('processes',"INSERT INTO processes(id,companyId,name,processType) VALUES(?,?,?,'soporte'),(?,?,?,'soporte'),(?,?,?,'soporte')",[P,C,'Annual process',P2,OTHER,'Annual other process',EMPTY,C,'Annual empty process']);
    await seed('companyInfo','INSERT INTO companyInfo(id,companyId,proposito,mision,vision) VALUES(?,?,?,?,?)',[ROW,C,'Purpose','Mission','Vision']);
    await seed('policies',"INSERT INTO policies(id,companyId,versionNo,policyText) VALUES(?,?,?,?)",[ROW,C,'v2026','Policy'],[ROW]);
    await seed('policies',"INSERT INTO policies(id,companyId,versionNo,policyText) VALUES(?,?,?,?)",[ROW+602,OTHER,'v2026','Foreign policy'],[ROW+602]);
    await seed('policyObjectives','INSERT INTO policyObjectives(id,policyId,objective,orderIndex) VALUES(?,?,?,0)',[ROW,ROW,'Policy objective'],[ROW]);
    await seed('policyObjectives','INSERT INTO policyObjectives(id,policyId,objective,orderIndex) VALUES(?,?,?,0)',[ROW+601,ROW+602,'Foreign objective'],[ROW+601]);
    await seed('strategicObjectives','INSERT INTO strategicObjectives(id,companyId,objective,startYear,endYear,orderIndex) VALUES(?,?,?,2026,2030,0)',[ROW,C,'Exact OE']);
    await seed('strategicObjectiveMeasurementConfigs','INSERT INTO strategicObjectiveMeasurementConfigs(id,companyId,objectiveId,initialSituation,expectedResult,indicator,unit,deadline) VALUES(?,?,?,?,?,?,?,?)',[ROW,C,ROW,'Initial','Expected','Measure','unit','2026-12-01']);
    await seed('strategicObjectiveMeasurements','INSERT INTO strategicObjectiveMeasurements(id,companyId,objectiveId,measurementDate,value,observation,evidence,percent) VALUES(?,?,?,?,?,?,?,?)',[ROW,C,ROW,'2026-11-01',9,'Old observation','Old ref',90]);
    await seed('processCharacterizations','INSERT INTO processCharacterizations(id,processId,responsible,objective,payrollArea) VALUES(?,?,?,?,?)',[ROW,P,'Responsible','Characterization2026','OrgArea']);
    await seed('processParticipants','INSERT INTO processParticipants(id,processCharacterizationId,position,orderIndex) VALUES(?,?,?,0)',[ROW,ROW,'Stable position']);
    await seed('payrollEmployees','INSERT INTO payrollEmployees(id,companyId,fullName,identityCard,area,position,hireDate) VALUES(?,?,?,?,?,?,\'2026-01-01\')',[ROW,C,'Fixture person','annual-fixture-ci','OrgArea','Contract position']);
    await seed('participantWorkerAssignments','INSERT INTO participantWorkerAssignments(id,processParticipantId,payrollEmployeeId) VALUES(?,?,?)',[ROW,ROW,ROW]);
    await seed('audits','INSERT INTO audits(id,companyId,managementSystem,auditDate,closuresMajorNC) VALUES(?,?,?,?,?)',[ROW,C,'System','2026-04-01',2]);
    await seed('operationalFindings',"INSERT INTO operationalFindings(id,companyId,sourceType,sourceId,classification,finding,closureTask,completed) VALUES(?,?,'audit',?,'major_nc',?,?,1)",[ROW,C,ROW,'Historical finding','Historical closure']);
    await seed('operationalFindingTasks','INSERT INTO operationalFindingTasks(id,companyId,findingId,closureTask,referenceResponsible,targetDate) VALUES(?,?,?,?,?,?)',[ROW,C,ROW,'Second historical closure','Other responsible','2026-12-12']);
    await seed('linkedCommitments',"INSERT INTO linkedCommitments(id,companyId,processId,sourceType,sourceId,sourceSubId,kind,title,status) VALUES(?,?,?,'audit_finding',?,?,'action',?,'completed')",[ROW,C,P,ROW,ROW,'Historical audit binding'],[ROW]);
    await seed('linkedCommitments',"INSERT INTO linkedCommitments(id,companyId,processId,sourceType,sourceId,sourceSubId,kind,title,status) VALUES(?,?,?,'audit_finding',?,?,'action',?,'completed')",[ROW+1,C,P,ROW,-ROW,'Second historical audit binding'],[ROW+1]);
    await seed('linkedCommitments',"INSERT INTO linkedCommitments(id,companyId,processId,sourceType,sourceId,sourceSubId,kind,title,status) VALUES(?,?,?,'audit_finding',?,?,'action',?,'pending')",[ROW+2,C,ROW+500,ROW,ROW,'Historical reference with missing process'],[ROW+2]);
    await seed('linkedCommitmentEvidence','INSERT INTO linkedCommitmentEvidence(id,linkedCommitmentId,companyId,fileName,fileKey,fileUrl,mimeType) VALUES(?,?,?,?,?,?,\'application/pdf\')',[ROW,ROW,C,'fixture.pdf','uploads/annual-test/shared.pdf','/fixture'],[ROW]);
    await seed('linkedCommitmentEvidence','INSERT INTO linkedCommitmentEvidence(id,linkedCommitmentId,companyId,fileName,fileKey,fileUrl,mimeType) VALUES(?,?,?,?,?,?,\'application/pdf\')',[ROW+1,ROW+1,C,'second.pdf','uploads/annual-test/task.pdf','/second'],[ROW+1]);
    await seed('companyCompliances',"INSERT INTO companyCompliances(id,companyId,requirement,obligationType,completed,completedMonths,evidencePdfKey) VALUES(?,?,?,'Legal','SI','1,2',?)",[ROW,C,'All corporate compliance','uploads/annual-test/compliance.pdf']);
    await seed('companyTrainings',"INSERT INTO companyTrainings(id,companyId,name,type,modality,conductedDate,actualAttendees,completed) VALUES(?,?,?,'Mandatoria','Presencial','2026-02-01',27,'SI')",[ROW,C,'Historical corporate training']);
    await seed('trainingBackups','INSERT INTO trainingBackups(id,trainingId,companyId,fileName,fileKey,fileUrl) VALUES(?,?,?,?,?,?)',[ROW,ROW,C,'training.pdf','uploads/annual-test/training.pdf','/fixture']);
    await seed('managementPrograms','INSERT INTO managementPrograms(id,companyId,programName,managementSystem,plannedActions,completedActions,planFileKey) VALUES(?,?,?,?,?,?,?)',[ROW,C,'Preserved program','System',5,4,'uploads/annual-test/plan.pdf']);
    await seed('programActions','INSERT INTO programActions(id,programId,companyId,action,completed) VALUES(?,?,?,?,0)',[ROW,ROW,C,'Origin pending program']);
    await seed('programActionBaselines','INSERT INTO programActionBaselines(id,companyId,programId,legacyPlannedActions,legacyCompletedActions) VALUES(?,?,?,?,?)',[ROW,C,ROW,5,4]);
    await seed('inspections','INSERT INTO inspections(id,companyId,managementSystem) VALUES(?,?,?)',[ROW,C,'Historical inspection']);
    await seed('documents','INSERT INTO documents(id,processId,documentName,documentType,status,fileKey) VALUES(?,?,?,\'Varios\',\'Vigente\',?)',[ROW,P,'Mapa de Procesos - Imagen','uploads/annual-test/map.png']);
    const plan={resultKeys:[{id:'oo-a',description:'OO',tasks:[{id:'task-migrate',description:'Migrate this exact task',date:'2027-01-10',percentageCompleted:40},{id:'task-close',description:'Do not migrate task',date:'2027-01-11',percentageCompleted:100}]}]};
    await seed('processTacticalObjectives',"INSERT INTO processTacticalObjectives(id,processId,name,policyObjectiveId,strategicObjective,planningData,completed) VALUES(?,?,?,?,?,?,'SI')",[ROW,P,'OTE',ROW,'Exact OE',JSON.stringify(plan)]);
    await seed('processFODA','INSERT INTO processFODA(id,processId,strengths,matrixData) VALUES(?,?,?,?)',[ROW,P,'[]',JSON.stringify([{id:'otg-migrate',elemento:'A',accionATomar:'Migrate exact OTG',fechaFinalPrevista:'2027-01-15',objetivoLogrado:'SI',situacionInicial:'Narrative 2026 preserved',resultadoEsperado:'Expected intact',indicador:'Measure intact',puntoPartida:10,puntoLlegada:100,alcanzado:90,porcentajeAlcanzadoOTG:90,porcentajeCumplimiento:90,observacion:'Old result',acciones:[{id:'otg-task-migrate',accion:'Migrate exact OTG task',fechaImplementacion:'2027-01-17',responsable:'Fixture responsible',ponderacion:60,tipoSeguimiento:'puntual',puntoLlegadaAccion:100,valorPuntual:90,porcentajeCompletado:90,monthlyValues:[90]},{id:'otg-task-close',accion:'Do not migrate OTG task',fechaImplementacion:'2027-01-18',ponderacion:20,porcentajeCompletado:100},{id:'otg-task-review',accion:'Review OTG task',fechaImplementacion:'2027-01-19',ponderacion:20,porcentajeCompletado:0}]},{id:'otg-close',elemento:'B',accionATomar:'Close OTG',fechaFinalPrevista:'2027-01-16',objetivoLogrado:'SI'}])]);
    await seed('stakeholders',"INSERT INTO stakeholders(id,processId,name,type,isInternal,orderIndex) VALUES(?,?,?,'cliente',0,0)",[ROW,P,'Stakeholder']);
    await seed('criticalityMatrix',"INSERT INTO criticalityMatrix(id,processId,stakeholderId,incidence,risk,criticality,actionToTake,endDate,implementationStatus,completionPercentage) VALUES(?,?,?,'1','A','Low',?,'2027-01-20',1,100)",[ROW,P,ROW,'Migrate exact GPI']);
    // A selected child must not reschedule its unselected general action.
    const [fodaFixture]=await q('SELECT matrixData FROM processFODA WHERE id=?',[ROW]);
    const matrixFixture=JSON.parse(fodaFixture.matrixData);
    matrixFixture[1].acciones=[{id:'otg-child-only',accion:'Migrate child of excluded OTG',fechaImplementacion:'2027-01-21',porcentajeCompletado:100}];
    await q('UPDATE processFODA SET matrixData=? WHERE id=?',[JSON.stringify(matrixFixture),ROW]);
    await q('UPDATE processFODA SET strengths=? WHERE id=?',[JSON.stringify([historicalStrength]),ROW]);
    base=await getWorkspaceForScope(C,2026);
    beforeHash=await sourceDigest();
  },60000);
  afterAll(async()=> {
    if (!pool) return;
    // No cleanup on a failed ownership claim. Only successful inserts above,
    // and metadata for the fixture company whose prior absence was verified.
    if (!createdWorkspaceIds.length && !createdRows.size) return;
    const workspaces=await q('SELECT id FROM annualWorkspaces WHERE companyId=?',[C]);
    const workspaceIds=workspaces.map((w:any)=>Number(w.id));
    if (workspaceIds.length) {
      const placeholders=workspaceIds.map(()=>'?').join(',');
      for (const table of ['annualFileRetentions','annualEntityLineage','annualProcessStates']) await q(`DELETE FROM ${quoteIdentifier(table)} WHERE workspaceId IN (${placeholders})`,workspaceIds);
      await q(`DELETE FROM annualWorkspaces WHERE id IN (${placeholders}) AND companyId=?`,[...workspaceIds,C]);
    }
    // FK order and exact IDs only; never delete a whole high-ID interval.
    for (const table of ['planningCycleDecisions','planningCycles','strategicObjectiveMeasurements','strategicObjectiveMeasurementConfigs','companyFODASelections','companyFODAs','processResources','processParticipantCompetencies','participantWorkerKpis','participantWorkerAssignments','processParticipants','linkedCommitmentEvidence','linkedCommitments','trainingBackups','programActionBaselines','programActions','documents','criticalityMatrix','stakeholders','processFODA','processTacticalObjectives','processCharacterizations','policyObjectives','policies','strategicObjectives','companyInfo','operationalFindingTasks','operationalFindings','audits','companyCompliances','companyTrainings','managementPrograms','inspections','payrollEmployees','processes','companies','accounts']) {
      const ids=createdRows.get(table);
      if (ids?.length) await q(`DELETE FROM ${quoteIdentifier(table)} WHERE id IN (${ids.map(()=>'?').join(',')})`,ids);
    }
    // Canonical pool is shared with other TEST fixtures; this suite does not own it.
    // Namespace definitions/rows remain additive evidence, never DROP/reuse.
  },60000);
  it('GET missing year does not create it',async()=> {
    expect(await sourceDigest()).toBe(beforeHash);
    await expect(getWorkspaceForScope(C,2027)).rejects.toThrow(/no existe/);
    expect(await q('SELECT id FROM annualWorkspaces WHERE companyId=? AND year=2027',[C])).toHaveLength(0);
  });
  it('creates namespace atomically, exact preservation, excluded identity and empty execution tables',async()=> {
    target=await createAnnualWorkspace({companyId:C,year:2027,sourceYear:2026,strategy:{...PRESERVE_STRATEGY},actor});
    expect((await getWorkspaceForScope(C,2026)).storage).toBe('base');expect((await getWorkspaceForScope(C,2026)).status).toBe('open');
    const t=(name:string)=>quoteIdentifier(namespaceTable(target.id,name));
    for (const name of ['audits','operationalFindings','operationalFindingTasks','companyCompliances','companyTrainings','trainingBackups','linkedCommitments','linkedCommitmentEvidence']) expect(await q(`SELECT * FROM ${t(name)} WHERE id=?`,[ROW])).toEqual(await q(`SELECT * FROM ${quoteIdentifier(name)} WHERE id=?`,[ROW]));
    for (const name of ['linkedCommitments','linkedCommitmentEvidence']) expect(await q(`SELECT * FROM ${t(name)} WHERE id=?`,[ROW+1])).toEqual(await q(`SELECT * FROM ${quoteIdentifier(name)} WHERE id=?`,[ROW+1]));
    for (const name of ['programActions','inspections','inspectionFiles','strategicObjectiveMeasurements','participantWorkerKpiValues','processTacticalObjectives']) expect(await q(`SELECT * FROM ${t(name)}`)).toEqual([]);
    expect(await q(`SELECT id FROM ${t('processes')} WHERE companyId=?`,[OTHER])).toHaveLength(0);
    expect((await q(`SELECT plannedActions,completedActions,planFileKey FROM ${t('managementPrograms')}`))[0]).toEqual({plannedActions:0,completedActions:0,planFileKey:'uploads/annual-test/plan.pdf'});
    expect(await sourceDigest()).toBe(beforeHash);
    const [meta]=await q('SELECT AUTO_INCREMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?',[namespaceTable(target.id,'processTacticalObjectives')]);
    const [max]=await q('SELECT MAX(id) maxId FROM processTacticalObjectives');expect(Number(meta.AUTO_INCREMENT)).toBeGreaterThan(Number(max.maxId));
    expect(await q('SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_TYPE=\'FOREIGN KEY\'',[namespaceTable(target.id,'processParticipants')])).toEqual([]);
  });
  it('records real training lineage without guessing plannedDate and retains all origin/destination keys',async()=> {
    const overview=await getAnnualOverview(C,2027);
    expect(overview.trainingOrigins[ROW]).toBe(2026);expect(overview.incorporatedCount).toBe(0);
    expect(await isFileRetained('annual-test/shared.pdf')).toBe(true);
    expect(await isFileRetained('uploads/annual-test/plan.pdf')).toBe(true);
    expect((await listRetainedFiles(base.id)).some(r=>r.fileKey==='uploads/annual-test/map.png')).toBe(true);
    const pendings=await listHistoricalPendings(C,2027);expect(pendings.sourceYear).toBe(2026);expect(pendings.programActions).toHaveLength(1);
  });
  it('creation is idempotent and rejects changed options without source changes',async()=> {
    expect((await createAnnualWorkspace({companyId:C,year:2027,sourceYear:2026,strategy:{...PRESERVE_STRATEGY},actor})).id).toBe(target.id);
    await expect(createAnnualWorkspace({companyId:C,year:2027,sourceYear:2026,strategy:{...PRESERVE_STRATEGY,policy:false},actor})).rejects.toThrow(/distintas/);
    expect(await sourceDigest()).toBe(beforeHash);
  });
  it('prepares independent native 2027 FODA collisions and an exact participant created later in another pending area',async()=> {
    await seed('processParticipants','INSERT INTO processParticipants(id,processCharacterizationId,position,orderIndex) VALUES(?,?,?,0)',[ROW+50,EMPTY,'Late other-area position'],[ROW+50]);
    await seed('processParticipantCompetencies',"INSERT INTO processParticipantCompetencies(id,processParticipantId,name,competencyType,competencyLevel) VALUES(?,?,?,'tecnica','avanzado')",[ROW+50,ROW+50,'Late exact competency'],[ROW+50]);
    await seed('processResources','INSERT INTO processResources(id,processCharacterizationId,participantId,resourceType,resourceName,orderIndex) VALUES(?,?,?,?,?,0)',[ROW,ROW,ROW+50,'Human','Cross-area late resource'],[ROW]);
    await seed('processResources','INSERT INTO processResources(id,processCharacterizationId,participantId,participant,resourceType,resourceName,resourceElements,orderIndex) VALUES(?,?,?,?,?,?,?,1)',[ROW+2,ROW,ROW+501,'Old non-current position','EPP','Retained historical EPP','Element one\nElement two'],[ROW+2]);
    await seed('companyFODAs',"INSERT INTO companyFODAs(id,companyId,type,description,processId,isCustom) VALUES(?,?,'Fortaleza',?,?,0)",[ROW+50,C,'Original 2026 corporate text',P],[ROW+50]);
    await seed('companyFODASelections',"INSERT INTO companyFODASelections(id,companyId,processId,type,originalText,isSelected,companyFODAId) VALUES(?,?,?,'Fortaleza',?,1,?)",[ROW+50,C,P,'Original 2026 selected text',ROW+50],[ROW+50]);
    const corporate=quoteIdentifier(namespaceTable(target.id,'companyFODAs'));
    const selections=quoteIdentifier(namespaceTable(target.id,'companyFODASelections'));
    await q(`INSERT INTO ${corporate}(id,companyId,type,description,isCustom) VALUES(?,?,'Fortaleza',?,1)`,[ROW+50,C,'Native 2027 text must remain']);
    await q(`INSERT INTO ${selections}(id,companyId,processId,type,originalText,isSelected,companyFODAId) VALUES(?,?,?,'Fortaleza',?,1,?)`,[ROW+50,C,EMPTY,'Native 2027 selection must remain',ROW+50]);
    const raw=JSON.stringify([historicalStrength]).replace(/\\n/g,'\n');
    expect(()=>JSON.parse(raw)).toThrow();
    expect(parseStoredFodaArray(raw)).toEqual([historicalStrength]);
    await q('UPDATE processFODA SET strengths=? WHERE id=?',[raw,ROW]);
    expect(await q(`SELECT id FROM ${quoteIdentifier(namespaceTable(target.id,'processParticipants'))} WHERE id=?`,[ROW+50])).toEqual([]);
    expect(await getProcessWorkspaceStatus(target.id,EMPTY)).toBe('pending');
    await seed('participantWorkerKpis','INSERT INTO participantWorkerKpis(id,participantWorkerAssignmentId,year,name,monthlyTarget) VALUES(?,?,2026,?,100)',[ROW,ROW,'Selected exact worker KPI'],[ROW]);
    // The assignment itself retains exact source lineage, but its edited FK
    // values now legitimately refer to native destination organization rows.
    await q(`INSERT INTO ${quoteIdentifier(namespaceTable(target.id,'processParticipants'))}(id,processCharacterizationId,position,orderIndex) VALUES(?,?,?,0)`,[ROW+70,ROW,'Native 2027 participant']);
    await q(`INSERT INTO ${quoteIdentifier(namespaceTable(target.id,'payrollEmployees'))}(id,companyId,fullName,identityCard,area,position,hireDate) VALUES(?,?,?,?,?,?, '2027-01-01')`,[ROW+70,C,'Native 2027 worker','annual-native-2027','OrgArea','Native position']);
    await q(`UPDATE ${quoteIdentifier(namespaceTable(target.id,'participantWorkerAssignments'))} SET processParticipantId=?,payrollEmployeeId=? WHERE id=?`,[ROW+70,ROW+70,ROW]);
    beforeHash=await sourceDigest();
  });
  it('requires actual ready+approved cycle then selects exact OTE task, OTG row and GPI with reset',async()=> {
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/ready/);
    await seed('planningCycles',"INSERT INTO planningCycles(id,companyId,processId,cycleYear,status,managerApprovalStatus,managerReviewedAt) VALUES(?,?,?,2027,'ready','approved',CURRENT_TIMESTAMP)",[ROW,C,P],[ROW]);
    const activities=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
    const [sourceFoda]=await q('SELECT * FROM processFODA WHERE id=?',[ROW]);
    for (const [i,a] of activities.entries()) {
      if (!['objective','foda','stakeholder','compliance'].includes(a.type)) continue;
      if (a.navigation.destination==='foda' && a.navigation.fodaActionId!==undefined) continue;
      const type={objective:'ote',foda:'otg',stakeholder:'stakeholder_action',compliance:'compliance'}[a.type as 'objective'];
      const migrate=!a.action.includes('Do not') && !a.action.includes('Close');
      await seed('planningCycleDecisions','INSERT INTO planningCycleDecisions(id,targetCycleId,itemType,sourceItemKey,title,sourcePayloadJson,decision) VALUES(?,?,?,?,?,?,?)',[ROW+i,ROW,type,`schedule:${a.id}`,a.action,JSON.stringify({source:'consolidated_schedule',activity:a}),migrate?'migrate':'close'],[ROW+i]);
    }
    // The legacy general approval never contained the nested tasks. Reject it
    // with actionable instructions and leave BOTH workspaces untouched.
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/Actualizar preparación/);
    expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    expect(await sourceDigest()).toBe(beforeHash);
    for (const [i,a] of activities.entries()) {
      if (a.navigation.destination!=='foda' || a.navigation.fodaActionId===undefined) continue;
      const decision=a.action.includes('Do not')?'close':a.action.includes('Review')?'review':'migrate';
      const annualOtgSource=exactOtgSnapshot(base.id,sourceFoda,a.navigation);
      await seed('planningCycleDecisions','INSERT INTO planningCycleDecisions(id,targetCycleId,itemType,sourceItemKey,title,sourcePayloadJson,decision) VALUES(?,?,?,?,?,?,?)',[ROW+i,ROW,'otg',`schedule:${a.id}`,a.action,JSON.stringify({source:'consolidated_schedule',activity:a,annualOtgSource}),decision],[ROW+i]);
    }
    // New OO with no nested tasks reproduces the Finanzas screenshot. It must
    // be reviewed, not silently copied under an earlier approval.
    const [sourceOte]=await q('SELECT planningData,updatedAt FROM processTacticalObjectives WHERE id=?',[ROW]);
    const newOo=JSON.parse(sourceOte.planningData);
    newOo.resultKeys.push({id:'new-oo',description:'New operational objective',endDate:'2027-01-22',tasks:[]});
    await q('UPDATE processTacticalObjectives SET planningData=?,updatedAt=? WHERE id=?',[JSON.stringify(newOo),sourceOte.updatedAt,ROW]);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/New operational objective.*Actualizar preparación/);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    } finally {
      await q('UPDATE processTacticalObjectives SET planningData=?,updatedAt=? WHERE id=?',[sourceOte.planningData,sourceOte.updatedAt,ROW]);
    }
    // An existing objective belonging to another company is NOT a deleted
    // historical objective, even if its ID was already stored in this FODA.
    const [sourceHistory]=await q('SELECT strengths,updatedAt FROM processFODA WHERE id=?',[ROW]);
    await q('UPDATE processFODA SET strengths=?,updatedAt=? WHERE id=?',[JSON.stringify([{...historicalStrength,policyObjectiveId:ROW+601}]),sourceHistory.updatedAt,ROW]);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/fuera del alcance/);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
      expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processFODA'))}`)).toEqual([]);
    } finally {
      await q('UPDATE processFODA SET strengths=?,updatedAt=? WHERE id=?',[sourceHistory.strengths,sourceHistory.updatedAt,ROW]);
    }
    expect(await sourceDigest()).toBe(beforeHash);
    // Occupied local ID from a destination edit must never be ignored or overwritten.
    const oteTable=quoteIdentifier(namespaceTable(target.id,'processTacticalObjectives'));
    await q(`INSERT INTO ${oteTable}(id,processId,name) VALUES(?,?,?)`,[ROW,P,'Destination collision']);
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/Colisión/);
    expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    expect((await q(`SELECT objective FROM ${quoteIdentifier(namespaceTable(target.id,'processCharacterizations'))} WHERE id=?`,[ROW]))[0].objective).toBe('');
    expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'subprocessMaps'))}`)).toEqual([]);
    expect((await q(`SELECT name FROM ${oteTable} WHERE id=?`,[ROW]))[0].name).toBe('Destination collision');
    await q(`DELETE FROM ${oteTable} WHERE id=?`,[ROW]);
    // The source is a synthetic fixture in isolated TEST only. Changing a real
    // snapshot identity/description must force review; restoring fixture bytes
    // is test cleanup, not a migration write to any review/business source.
    const [sourceBefore]=await q('SELECT planningData,updatedAt FROM processTacticalObjectives WHERE id=?',[ROW]);
    const changed=JSON.parse(sourceBefore.planningData);changed.resultKeys[0].tasks[0].description='Changed since approval';
    await q('UPDATE processTacticalObjectives SET planningData=?,updatedAt=? WHERE id=?',[JSON.stringify(changed),sourceBefore.updatedAt,ROW]);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/snapshot aprobado/);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    } finally {
      await q('UPDATE processTacticalObjectives SET planningData=?,updatedAt=? WHERE id=?',[sourceBefore.planningData,sourceBefore.updatedAt,ROW]);
    }
    // Task weights are not in the schedule activity. An exact task snapshot
    // still detects that change even when the original timestamp is retained.
    const changedOtg=JSON.parse(sourceFoda.matrixData);changedOtg[0].acciones[0].ponderacion=99;
    await q('UPDATE processFODA SET matrixData=?,updatedAt=? WHERE id=?',[JSON.stringify(changedOtg),sourceFoda.updatedAt,ROW]);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/preparación aprobada/);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    } finally {
      await q('UPDATE processFODA SET matrixData=?,updatedAt=? WHERE id=?',[sourceFoda.matrixData,sourceFoda.updatedAt,ROW]);
    }
    // Surviving decisions keep their original creation timestamps after refresh.
    // A later markReady preparation, followed by approval, is the new epoch.
    await q('UPDATE planningCycleDecisions SET createdAt=DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 1 DAY) WHERE targetCycleId=?',[ROW]);
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/cambió desde preparación/);
    await q('UPDATE planningCycles SET preparedAt=CURRENT_TIMESTAMP,managerReviewedAt=CURRENT_TIMESTAMP WHERE id=?',[ROW]);
    const [sourceKpi]=await q('SELECT * FROM participantWorkerKpis WHERE id=?',[ROW]);
    await seed('planningCycleDecisions',"INSERT INTO planningCycleDecisions(id,targetCycleId,itemType,sourceItemKey,title,sourcePayloadJson,decision) VALUES(?,?,'participant_kpi',?,?,?,'migrate')",[ROW+80,ROW,String(ROW),'Selected exact worker KPI',JSON.stringify(sourceKpi)],[ROW+80]);
    const assignmentTable=quoteIdentifier(namespaceTable(target.id,'participantWorkerAssignments'));
    const participantTable=quoteIdentifier(namespaceTable(target.id,'processParticipants'));
    const [preservedAssignment]=await q(`SELECT * FROM ${assignmentTable} WHERE id=?`,[ROW]);
    // Missing/wrong assignment provenance still rejects the occupied identity.
    await q("UPDATE annualEntityLineage SET sourceEntityId=? WHERE workspaceId=? AND tableName='participantWorkerAssignments' AND entityId=?",[ROW+71,target.id,ROW]);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/Colisión tardía participantWorkerAssignments/);
      expect(await q(`SELECT * FROM ${assignmentTable} WHERE id=?`,[ROW])).toEqual([preservedAssignment]);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    } finally {
      await q("UPDATE annualEntityLineage SET sourceEntityId=? WHERE workspaceId=? AND tableName='participantWorkerAssignments' AND entityId=?",[ROW,target.id,ROW]);
    }
    // A late participant's occupied native ID cannot be adopted as the source.
    await q(`INSERT INTO ${participantTable}(id,processCharacterizationId,position,orderIndex) VALUES(?,?,?,0)`,[ROW+50,EMPTY,'Native colliding participant']);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/identidad de origen no coincide/);
      expect((await q(`SELECT position FROM ${participantTable} WHERE id=?`,[ROW+50]))[0].position).toBe('Native colliding participant');
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    } finally {
      await q(`DELETE FROM ${participantTable} WHERE id=?`,[ROW+50]);
    }
    // Orphan resources and corporate process references are conserved, never
    // satisfied by a foreign parent, forged lineage, or a native destination row.
    const commitmentTable=quoteIdentifier(namespaceTable(target.id,'linkedCommitments'));
    const [originalCommitment]=await q('SELECT * FROM linkedCommitments WHERE id=?',[ROW+2]);
    const [savedLineage]=await q("SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitments' AND entityId=?",[target.id,ROW+2]);
    await q("UPDATE annualEntityLineage SET referenceJson=? WHERE id=?",[JSON.stringify({keep:'Existing metadata intact'}),savedLineage.id]);
    await q("INSERT INTO processes(id,companyId,name,processType) VALUES(?,?,?,'soporte')",[ROW+500,OTHER,'Foreign missing-ID fixture']);
    try {
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/fuera del alcance/);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    } finally { await q('DELETE FROM processes WHERE id=? AND companyId=?',[ROW+500,OTHER]); }
    await q('INSERT INTO processParticipants(id,processCharacterizationId,position,orderIndex) VALUES(?,?,?,0)',[ROW+501,P2,'Foreign missing participant']);
    try { await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/fuera del alcance/); }
    finally { await q('DELETE FROM processParticipants WHERE id=? AND processCharacterizationId=?',[ROW+501,P2]); }
    await q('UPDATE annualEntityLineage SET sourceHash=? WHERE id=?',['forged',savedLineage.id]);
    try { await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/sourceHash/); }
    finally { await q('UPDATE annualEntityLineage SET sourceHash=? WHERE id=?',[savedLineage.sourceHash,savedLineage.id]); }
    await q(`INSERT INTO ${commitmentTable}(id,companyId,processId,sourceType,sourceId,sourceSubId,kind,title,status) VALUES(?,?,?,'audit_finding',?,?,'action',?,'pending')`,[ROW+3,C,ROW+500,ROW,-ROW,'Native orphan must not be adopted']);
    try { await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/lineage ausente/); }
    finally { await q(`DELETE FROM ${commitmentTable} WHERE id=? AND companyId=?`,[ROW+3,C]); }
    expect(await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW+2])).toEqual([originalCommitment]);
    expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processResources'))} WHERE id=?`,[ROW+2])).toEqual([]);
    expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    expect(await sourceDigest()).toBe(beforeHash);
    expect(await incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).toEqual({alreadyIncorporated:false});
    expect(await q(`SELECT * FROM ${assignmentTable} WHERE id=?`,[ROW])).toEqual([preservedAssignment]);
    expect((await q(`SELECT year,participantWorkerAssignmentId FROM ${quoteIdentifier(namespaceTable(target.id,'participantWorkerKpis'))} WHERE id=?`,[ROW]))[0]).toEqual({year:2027,participantWorkerAssignmentId:ROW});
    expect((await q(`SELECT position FROM ${participantTable} WHERE id=?`,[ROW+70]))[0].position).toBe('Native 2027 participant');
    expect((await q(`SELECT fullName FROM ${quoteIdentifier(namespaceTable(target.id,'payrollEmployees'))} WHERE id=?`,[ROW+70]))[0].fullName).toBe('Native 2027 worker');
    const [ote]=await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processTacticalObjectives'))}`);
    const plan=JSON.parse(ote.planningData);expect(plan.resultKeys).toHaveLength(1);expect(plan.resultKeys[0].tasks).toHaveLength(1);expect(plan.resultKeys[0].tasks[0]).toMatchObject({id:'task-migrate',percentageCompleted:0});
    const [foda]=await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processFODA'))}`);expect(JSON.parse(foda.matrixData).map((r:any)=>r.id)).toEqual(['otg-migrate','otg-close']);
    expect(foda.strengths).toBe(sourceFoda.strengths);
    expect(parseStoredFodaArray(foda.strengths)).toEqual([historicalStrength]);
    expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processParticipants'))} WHERE id=?`,[ROW+50])).toEqual(await q('SELECT * FROM processParticipants WHERE id=?',[ROW+50]));
    expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processParticipantCompetencies'))} WHERE id=?`,[ROW+50])).toEqual(await q('SELECT * FROM processParticipantCompetencies WHERE id=?',[ROW+50]));
    expect((await q(`SELECT participantId FROM ${quoteIdentifier(namespaceTable(target.id,'processResources'))} WHERE id=?`,[ROW]))[0].participantId).toBe(ROW+50);
    expect(await getProcessWorkspaceStatus(target.id,EMPTY)).toBe('pending');
    const corporate=quoteIdentifier(namespaceTable(target.id,'companyFODAs'));
    const selections=quoteIdentifier(namespaceTable(target.id,'companyFODASelections'));
    expect((await q(`SELECT description FROM ${corporate} WHERE id=?`,[ROW+50]))[0].description).toBe('Native 2027 text must remain');
    const [migratedCorporate]=await q(`SELECT * FROM ${corporate} WHERE processId=?`,[P]);
    expect(migratedCorporate.id).not.toBe(ROW+50);
    expect(migratedCorporate.description).toBe('Original 2026 corporate text');
    const [mappedSelection]=await q(`SELECT * FROM ${selections} WHERE processId=?`,[P]);
    expect(mappedSelection.id).not.toBe(ROW+50);
    expect(mappedSelection.companyFODAId).toBe(migratedCorporate.id);
    expect((await q(`SELECT originalText FROM ${selections} WHERE id=?`,[ROW+50]))[0].originalText).toBe('Native 2027 selection must remain');
    const [corporateLineage]=await q("SELECT sourceEntityId,referenceJson FROM annualEntityLineage WHERE workspaceId=? AND tableName='companyFODAs' AND entityId=?",[target.id,migratedCorporate.id]);
    expect(Number(corporateLineage.sourceEntityId)).toBe(ROW+50);
    expect(JSON.parse(corporateLineage.referenceJson)).toMatchObject({sourceEntityId:ROW+50,destinationEntityId:migratedCorporate.id});
    expect(await q(`SELECT id FROM ${quoteIdentifier(namespaceTable(target.id,'policyObjectives'))} WHERE id=?`,[ROW+600])).toEqual([]);
    const [otg,childOnlyOtg]=JSON.parse(foda.matrixData);
    expect(otg).toMatchObject({situacionInicial:'Narrative 2026 preserved',resultadoEsperado:'Expected intact',indicador:'Measure intact',puntoPartida:10,puntoLlegada:100,alcanzado:null,porcentajeAlcanzadoOTG:0,porcentajeCumplimiento:0,observacion:''});
    expect(otg.acciones).toHaveLength(1);
    expect(otg.acciones[0]).toMatchObject({id:'otg-task-migrate',accion:'Migrate exact OTG task',fechaImplementacion:'2027-01-17',responsable:'Fixture responsible',ponderacion:60,puntoLlegadaAccion:100,valorPuntual:null,porcentajeCompletado:0,monthlyValues:[]});
    expect(childOnlyOtg).toMatchObject({accionATomar:'Close OTG',fechaFinalPrevista:'',acciones:[{id:'otg-child-only',porcentajeCompletado:0}]});
    const destinationSchedule=await runInAnnualScope(target,()=>getConsolidatedScheduleActivities(P));
    expect(destinationSchedule.some(a=>a.action==='Close OTG')).toBe(false);
    expect(destinationSchedule.some(a=>a.action==='Migrate child of excluded OTG')).toBe(true);
    const [lineage]=await q("SELECT sourceDecisionIdsJson FROM annualEntityLineage WHERE workspaceId=? AND tableName='processFODA' AND entityId=?",[target.id,ROW]);
    const migratedDecisions=await q("SELECT id FROM planningCycleDecisions WHERE targetCycleId=? AND itemType='otg' AND decision='migrate' ORDER BY id",[ROW]);
    expect(JSON.parse(lineage.sourceDecisionIdsJson).sort()).toEqual(migratedDecisions.map((d:any)=>d.id).sort());
    expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'processResources'))} WHERE id=?`,[ROW+2])).toEqual(await q('SELECT * FROM processResources WHERE id=?',[ROW+2]));
    expect(await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW+2])).toEqual([originalCommitment]);
    const [historicalLineage]=await q('SELECT referenceJson FROM annualEntityLineage WHERE id=?',[savedLineage.id]);
    expect(JSON.parse(historicalLineage.referenceJson)).toMatchObject({keep:'Existing metadata intact',historicalScalarReferences:{version:1,status:'pending-reference',references:[{companyId:C,table:'linkedCommitments',childId:ROW+2,parentId:ROW+500,sourceYear:2026,targetYear:2027}]}});
    const overview=await getAnnualOverview(C,2027);
    expect(overview.historicalScalarReferences).toEqual(expect.arrayContaining([expect.objectContaining({table:'processResources',childId:ROW+2,parentId:ROW+501}),expect.objectContaining({table:'linkedCommitments',childId:ROW+2,parentId:ROW+500})]));
    expect(await q(`SELECT id FROM ${quoteIdentifier(namespaceTable(target.id,'processes'))} WHERE id=?`,[ROW+500])).toEqual([]);
    expect(await q(`SELECT id FROM ${participantTable} WHERE id=?`,[ROW+501])).toEqual([]);
    const [gpi]=await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,'criticalityMatrix'))}`);expect(gpi.implementationStatus).toBe(0);expect(gpi.completionPercentage).toBe(0);
    expect(await incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).toEqual({alreadyIncorporated:true});
    expect(await sourceDigest()).toBe(beforeHash);
  });
  it('permits empty approved structure, but rejects cross-company processes',async()=> {
    await seed('planningCycles',"INSERT INTO planningCycles(id,companyId,processId,cycleYear,status,managerApprovalStatus,managerReviewedAt) VALUES(?,?,?,2027,'ready','approved',CURRENT_TIMESTAMP)",[ROW+100,C,EMPTY],[ROW+100]);
    const corporate=quoteIdentifier(namespaceTable(target.id,'companyFODAs'));
    const selections=quoteIdentifier(namespaceTable(target.id,'companyFODASelections'));
    // Existing deselection legitimately deletes the destination FODA but retains
    // its lineage. That unrelated deletion must not block EMPTY or resurrect P.
    const [previous]=await q(`SELECT id FROM ${corporate} WHERE processId=?`,[P]);
    await q(`UPDATE ${selections} SET isSelected=0,companyFODAId=NULL WHERE processId=? AND companyFODAId=?`,[P,previous.id]);
    await q(`DELETE FROM ${corporate} WHERE id=? AND processId=? AND companyId=?`,[previous.id,P,C]);
    expect(await q("SELECT id FROM annualEntityLineage WHERE workspaceId=? AND tableName='companyFODAs' AND entityId=?",[target.id,previous.id])).toHaveLength(1);
    // Simulate prior historical lineage: scoped absence is not global absence.
    // +55 stays distinct from +51 allocated by the earlier collision fixture.
    await seed('companyFODAs',"INSERT INTO companyFODAs(id,companyId,type,description,processId,isCustom) VALUES(?,?,'Fortaleza',?,?,0)",[ROW+55,OTHER,'Foreign source must not be adopted',P2],[ROW+55]);
    await seed('companyFODASelections',"INSERT INTO companyFODASelections(id,companyId,processId,type,originalText,isSelected,companyFODAId) VALUES(?,?,?,'Fortaleza',?,1,?)",[ROW+55,C,EMPTY,'Exact historical selection',ROW+55],[ROW+55]);
    await q(`INSERT INTO ${corporate}(id,companyId,type,description,processId,isCustom) VALUES(?,?,'Fortaleza',?,?,0)`,[ROW+55,C,'Historical destination text must remain',EMPTY]);
    const [retained]=await q(`SELECT * FROM ${corporate} WHERE id=?`,[ROW+55]);
    await q("INSERT INTO annualEntityLineage(workspaceId,tableName,entityId,sourceWorkspaceId,sourceYear,sourceTableName,sourceEntityId,sourceHash,destinationHash,reason) VALUES(?,'companyFODAs',?,?,2026,'companyFODAs',?,?,?,'approved-process')",[target.id,ROW+55,base.id,ROW+55,annualHash({id:ROW+55}),annualHash(retained)]);
    const seededHash=await sourceDigest();
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:EMPTY,actor})).rejects.toThrow(/padre histórico.*existe fuera del alcance/);
    expect(await getProcessWorkspaceStatus(target.id,EMPTY)).toBe('pending');
    expect(await q(`SELECT * FROM ${selections} WHERE id=?`,[ROW+55])).toEqual([]);
    expect(await q(`SELECT * FROM ${corporate} WHERE id=?`,[ROW+55])).toEqual([retained]);
    expect(await sourceDigest()).toBe(seededHash);
    // Remove ONLY the synthetic foreign TEST fixture. A genuinely absent parent
    // with exact historical lineage may now reuse its untouched destination row.
    await q('DELETE FROM companyFODAs WHERE id=? AND companyId=?',[ROW+55,OTHER]);
    beforeHash=await sourceDigest();
    expect(await incorporateApprovedProcess({companyId:C,year:2027,processId:EMPTY,actor})).toEqual({alreadyIncorporated:false});
    expect((await q(`SELECT companyFODAId FROM ${selections} WHERE id=?`,[ROW+55]))[0].companyFODAId).toBe(ROW+55);
    expect(await q(`SELECT * FROM ${corporate} WHERE id=?`,[ROW+55])).toEqual([retained]);
    expect(await q(`SELECT id FROM ${corporate} WHERE id=?`,[previous.id])).toEqual([]);
    expect((await q(`SELECT companyFODAId FROM ${selections} WHERE processId=?`,[P]))[0].companyFODAId).toBeNull();
    expect(await sourceDigest()).toBe(beforeHash);
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P2,actor})).rejects.toThrow(/pertenece/);
    expect(await getProcessWorkspaceStatus(target.id,P)).toBe('incorporated');
  });
  it('failed preparation remains private, rolls back all rows and does not silently retry',async()=> {
    const table=quoteIdentifier(namespaceTable(target.id,'linkedCommitments'));
    await q(`INSERT INTO ${table}(id,companyId,processId,sourceType,sourceId,sourceSubId,kind,title,status) VALUES(?,?,?,'audit_finding',?,?,'action','Invalid dependency fixture','pending')`,[ROW+200,C,P,ROW+201,ROW+201]);
    await expect(createAnnualWorkspace({companyId:C,year:2028,sourceYear:2027,strategy:{...PRESERVE_STRATEGY},actor})).rejects.toThrow(/operationalFindings/);
    const [preparing]=await q('SELECT id,status FROM annualWorkspaces WHERE companyId=? AND year=2028',[C]);
    expect(preparing.status).toBe('preparing');
    expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(preparing.id,'companyInfo'))}`)).toEqual([]);
    expect(await q('SELECT id FROM annualEntityLineage WHERE workspaceId=?',[preparing.id])).toEqual([]);
    expect(await q('SELECT id FROM annualFileRetentions WHERE workspaceId=?',[preparing.id])).toEqual([]);
    await expect(getWorkspaceForScope(C,2028)).rejects.toThrow(/preparado/);
    await expect(createAnnualWorkspace({companyId:C,year:2028,sourceYear:2027,strategy:{...PRESERVE_STRATEGY},actor})).rejects.toThrow(/incompleta/);
    await q(`DELETE FROM ${table} WHERE id=?`,[ROW+200]);
    expect(await sourceDigest()).toBe(beforeHash);
  });
  it('close snapshots 2026 and modifies metadata only; destination mutations do not affect originals',async()=> {
    await q(`UPDATE ${quoteIdentifier(namespaceTable(target.id,'companyInfo'))} SET proposito='Destination only' WHERE companyId=?`,[C]);
    expect(await sourceDigest()).toBe(beforeHash);
    const closed=await closeAnnualWorkspace({companyId:C,year:2026,actor});expect(closed.status).toBe('closed');expect(closed.storage).toBe('namespace');
    expect(await sourceDigest()).toBe(beforeHash);
    expect(await q(`SELECT proposito FROM ${quoteIdentifier(namespaceTable(base.id,'companyInfo'))}`)).toEqual([{proposito:'Purpose'}]);
    expect(await q('SELECT id FROM accounts WHERE id=?',[actor.accountId])).toHaveLength(1);
  });
});
