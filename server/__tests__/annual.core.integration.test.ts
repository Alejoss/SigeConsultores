import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { createPool } from 'mysql2/promise';
import { getTableConfig } from 'drizzle-orm/mysql-core';
import { annualWorkspaces, annualProcessStates, annualEntityLineage, annualFileRetentions } from '../../drizzle/schema';
import { namespaceTable, quoteIdentifier } from '../annual/manifest';
import { getDatabasePool } from '../db';
import { getWorkspaceForScope, createAnnualWorkspace, incorporateApprovedProcess, closeAnnualWorkspace, getAnnualOverview, isFileRetained, listRetainedFiles, listHistoricalPendings, PRESERVE_STRATEGY, getProcessWorkspaceStatus } from '../annual/store';
import { annualHash } from '../annual/migration';
import * as migration from '../annual/migration';
import { reviewAnnualPreparation, recoverAnnualPreparation } from '../annual/recovery';
import { runInAnnualScope } from '../annual/runtime';
import { getConsolidatedScheduleActivities } from '../lib/consolidatedScheduleActivities';
import { assertAnnualIntegrationDatabase } from './helpers/annualTestSafety';
import { exactOtgSnapshot } from '../annual/otgActivities';
import { parseStoredFodaArray } from '../../shared/fodaStoredJson';
import { additionalActivitySnapshot } from '../annual/additionalActivities';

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
fixtureIds.linkedCommitmentEvidence=[ROW,ROW+1,ROW+40];
fixtureIds.policyObjectives=[ROW,ROW+600,ROW+601]; // +600 deliberately does not exist.
fixtureIds.processParticipants=[ROW,ROW+50];
fixtureIds.processParticipantCompetencies=[ROW+50];
fixtureIds.companyFODAs=[ROW+50,ROW+55];
fixtureIds.companyFODASelections=[ROW+50,ROW+55];
const historicalStrength={id:'strength-old',fodaElementId:'historical-stable',statement:'Institutional knowledge\nretained',subprocess:'Accounting',policyObjectiveId:ROW+600,policyObjective:'Deleted old objective',policyObjectiveDescription:'Historical label retained',selectedObjectiveContent:'Deleted old objective\n\nHistorical label retained'};
const createdRows=new Map<string,number[]>();
const createdWorkspaceIds:number[]=[];
let base:any,target:any;
let initialSourceCommitment:any,preservedOldCommitment:any,preservedOldEvidence:any;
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
    await seed('linkedCommitments',"INSERT INTO linkedCommitments(id,companyId,processId,sourceType,sourceId,sourceSubId,kind,title,status) VALUES(?,?,?,'audit_finding',?,?,'action',?,'pending')",[ROW,C,P,ROW,ROW,'Historical audit binding'],[ROW]);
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
  it('keeps the original corporate copy while synthetic 2026 completion and new evidence are reviewed later',async()=> {
    const commitments=quoteIdentifier(namespaceTable(target.id,'linkedCommitments'));
    const evidence=quoteIdentifier(namespaceTable(target.id,'linkedCommitmentEvidence'));
    [initialSourceCommitment]=await q('SELECT * FROM linkedCommitments WHERE id=?',[ROW]);
    [preservedOldCommitment]=await q(`SELECT * FROM ${commitments} WHERE id=?`,[ROW]);
    [preservedOldEvidence]=await q(`SELECT * FROM ${evidence} WHERE id=?`,[ROW]);
    expect(preservedOldCommitment).toEqual(initialSourceCommitment);
    expect(preservedOldCommitment).toMatchObject({status:'pending',dueDate:null,notes:null,completedAt:null});
    const [lineage]=await q("SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitments' AND entityId=?",[target.id,ROW]);
    expect(lineage).toMatchObject({workspaceId:target.id,tableName:'linkedCommitments',entityId:ROW,sourceWorkspaceId:base.id,sourceYear:2026,sourceTableName:'linkedCommitments',sourceEntityId:ROW,reason:'new-year',sourceHash:annualHash(initialSourceCommitment),destinationHash:annualHash(preservedOldCommitment)});
    expect(lineage.sourceHash).toBe(lineage.destinationHash);
    // Only this owned synthetic TEST source changes; no incorporation is done here.
    await q("UPDATE linkedCommitments SET dueDate='2026-11-27',status='pending' WHERE id=? AND companyId=?",[ROW,C]);
    const pending=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
    expect(pending.find(a=>a.navigation.destination==='linked_commitment' && a.navigation.commitmentId===ROW)).toMatchObject({completed:'NO',completionPercentage:0});
    await q("UPDATE linkedCommitments SET status='completed',completedAt='2026-11-27 12:00:00',notes='Reviewed synthetic source completion',description='Reviewed definition after annual creation' WHERE id=? AND companyId=?",[ROW,C]);
    expect(await q('SELECT id FROM linkedCommitmentEvidence WHERE id=?',[ROW+40])).toEqual([]);
    await seed('linkedCommitmentEvidence','INSERT INTO linkedCommitmentEvidence(id,linkedCommitmentId,companyId,fileName,fileKey,fileUrl,mimeType) VALUES(?,?,?,?,?,?,\'application/pdf\')',[ROW+40,ROW,C,'reviewed-new.pdf','uploads/annual-test/reviewed-new.pdf','/reviewed-new'],[ROW+40]);
    await q('UPDATE linkedCommitmentEvidence SET fileName=?,fileSizeBytes=? WHERE id=? AND companyId=?',['reviewed-original.pdf',240,ROW,C]);
    const completed=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
    const activity=completed.find(a=>a.navigation.destination==='linked_commitment' && a.navigation.commitmentId===ROW)!;
    expect(activity).toMatchObject({completed:'SI',completionPercentage:100});
    const snapshot=await additionalActivitySnapshot(base,activity);
    expect(snapshot.commitment).toMatchObject({id:ROW,status:'completed',notes:'Reviewed synthetic source completion'});
    expect(snapshot.evidence.map((e:any)=>e.id)).toEqual([ROW,ROW+40]);
    expect(await q(`SELECT * FROM ${commitments} WHERE id=?`,[ROW])).toEqual([preservedOldCommitment]);
    expect(await q(`SELECT * FROM ${evidence} WHERE linkedCommitmentId=? ORDER BY id`,[ROW])).toEqual([preservedOldEvidence]);
    expect(await q('SELECT * FROM annualEntityLineage WHERE id=?',[lineage.id])).toEqual([lineage]);
    expect(annualHash(snapshot.commitment)).not.toBe(lineage.sourceHash);
    expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    beforeHash=await sourceDigest();
  });
  it('requires actual ready+approved cycle then selects exact OTE task, OTG row and GPI with reset',async()=> {
    await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(/ready/);
    await seed('planningCycles',"INSERT INTO planningCycles(id,companyId,processId,cycleYear,status,managerApprovalStatus,managerReviewedAt) VALUES(?,?,?,2027,'ready','approved',CURRENT_TIMESTAMP)",[ROW,C,P],[ROW]);
    const activities=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
    const [sourceFoda]=await q('SELECT * FROM processFODA WHERE id=?',[ROW]);
    for (const [i,a] of activities.entries()) {
      if (!['objective','foda','stakeholder','compliance','linked_commitment'].includes(a.type)) continue;
      if (a.navigation.destination==='foda' && a.navigation.fodaActionId!==undefined) continue;
      const type={objective:'ote',foda:'otg',stakeholder:'stakeholder_action',compliance:'compliance',linked_commitment:'linked_commitment'}[a.type as 'objective'];
      const migrate=!a.action.includes('Do not') && !a.action.includes('Close');
      const payload={source:'consolidated_schedule',activity:a,...(a.type==='linked_commitment'?{annualSource:await additionalActivitySnapshot(base,a)}:{})};
      await seed('planningCycleDecisions','INSERT INTO planningCycleDecisions(id,targetCycleId,itemType,sourceItemKey,title,sourcePayloadJson,decision) VALUES(?,?,?,?,?,?,?)',[ROW+i,ROW,type,`schedule:${a.id}`,a.action,JSON.stringify(payload),migrate?'migrate':'close'],[ROW+i]);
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
    // A fresh ready+approved preparation now describes the changed 2026 source,
    // not the corporate row/evidence originally preserved when 2027 was created.
    const evidenceTable=quoteIdentifier(namespaceTable(target.id,'linkedCommitmentEvidence'));
    const [approvedSourceCommitment]=await q('SELECT * FROM linkedCommitments WHERE id=?',[ROW]);
    const [approvedSourceEvidence]=await q('SELECT * FROM linkedCommitmentEvidence WHERE id=?',[ROW]);
    const [commitmentDecision]=await q("SELECT * FROM planningCycleDecisions WHERE targetCycleId=? AND itemType='linked_commitment' AND sourceItemKey=?",[ROW,`schedule:linked-commitment-${ROW}`]);
    const approvedAdditional=JSON.parse(commitmentDecision.sourcePayloadJson).annualSource;
    expect(annualHash(approvedAdditional.commitment)).toBe(annualHash(approvedSourceCommitment));
    expect(approvedAdditional.evidence.map((e:any)=>e.id)).toEqual([ROW,ROW+40]);
    const [currentCycle]=await q('SELECT * FROM planningCycles WHERE id=?',[ROW]);
    expect(currentCycle).toMatchObject({status:'ready',managerApprovalStatus:'approved'});
    expect(currentCycle.preparedAt).not.toBeNull();
    expect(new Date(currentCycle.preparedAt).getTime()).toBeLessThanOrEqual(new Date(currentCycle.managerReviewedAt).getTime());
    const [commitmentLineage]=await q("SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitments' AND entityId=?",[target.id,ROW]);
    const [evidenceLineage]=await q("SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitmentEvidence' AND entityId=?",[target.id,ROW]);
    expect(commitmentLineage.sourceHash).toBe(annualHash(initialSourceCommitment));
    expect(commitmentLineage.destinationHash).toBe(annualHash(preservedOldCommitment));
    expect(evidenceLineage).toMatchObject({workspaceId:target.id,tableName:'linkedCommitmentEvidence',entityId:ROW,sourceWorkspaceId:base.id,sourceYear:2026,sourceTableName:'linkedCommitmentEvidence',sourceEntityId:ROW,reason:'new-year',sourceHash:annualHash(preservedOldEvidence),destinationHash:annualHash(preservedOldEvidence)});
    // Full exact rows (including timestamps) are restored in finally. These are
    // owned TEST fixtures only, never a repair of review/production business data.
    async function restoreExactFixture(table:string,row:any) {
      const columns=Object.keys(row);
      if ((await q(`SELECT id FROM ${quoteIdentifier(table)} WHERE id=?`,[row.id])).length) {
        const mutable=columns.filter(k=>k!=='id');
        await q(`UPDATE ${quoteIdentifier(table)} SET ${mutable.map(k=>quoteIdentifier(k)+'=?').join(',')} WHERE id=?`,[...mutable.map(k=>row[k]),row.id]);
      } else {
        await q(`INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(',')}) VALUES (${columns.map(()=>'?').join(',')})`,columns.map(k=>row[k]));
      }
    }
    async function destinationRollbackDigest() {
      const snapshots=[];
      for (const table of [...sourceTables,'subprocesses','subprocessMaps','processOutputReleaseControls','processOutputReleasePeriods']) snapshots.push([table,await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(target.id,table))} ORDER BY id`)]);
      for (const table of ['annualEntityLineage','annualFileRetentions','annualProcessStates']) snapshots.push([table,await q(`SELECT * FROM ${quoteIdentifier(table)} WHERE workspaceId IN (?,?) ORDER BY id`,[base.id,target.id])]);
      return annualHash(snapshots);
    }
    async function rejectWithoutWrites(message:RegExp,sourceHash=beforeHash) {
      const destinationHash=await destinationRollbackDigest();
      await expect(incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).rejects.toThrow(message);
      expect(await destinationRollbackDigest()).toBe(destinationHash);
      expect(await sourceDigest()).toBe(sourceHash);
      expect(await getProcessWorkspaceStatus(target.id,P)).toBe('pending');
    }
    const intactDestinationHash=await destinationRollbackDigest();
    // A source-only definition/evidence edit not visible in the schedule still
    // invalidates the complete additional snapshot, even with its old timestamp.
    await q('UPDATE linkedCommitments SET notes=?,updatedAt=? WHERE id=?',['Unapproved later source notes',approvedSourceCommitment.updatedAt,ROW]);
    try { await rejectWithoutWrites(/Fuente adicional.*preparación\/aprobación/,await sourceDigest()); }
    finally { await restoreExactFixture('linkedCommitments',approvedSourceCommitment); }
    await q('UPDATE linkedCommitmentEvidence SET fileSizeBytes=? WHERE id=?',[241,ROW]);
    try { await rejectWithoutWrites(/Fuente adicional.*preparación\/aprobación/,await sourceDigest()); }
    finally { await restoreExactFixture('linkedCommitmentEvidence',approvedSourceEvidence); }
    // Neither new approvals nor source changes grant permission to overwrite a
    // destination execution. Compare every byte to its original preserved hash.
    for (const mutation of [{notes:'Unapproved destination notes'},{status:'completed'},{dueDate:'2027-12-01'}]) {
      const columns=Object.keys(mutation);
      await q(`UPDATE ${commitmentTable} SET ${columns.map(k=>quoteIdentifier(k)+'=?').join(',')},updatedAt=? WHERE id=?`,[...Object.values(mutation),preservedOldCommitment.updatedAt,ROW]);
      try { await rejectWithoutWrites(/Colisión|preservad|procedencia|lineage/i); }
      finally { await restoreExactFixture(namespaceTable(target.id,'linkedCommitments'),preservedOldCommitment); }
      expect(await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW])).toEqual([preservedOldCommitment]);
    }
    // Stable identity must agree even after an exact fresh snapshot is approved.
    // These alternative references are valid within the same synthetic source.
    for (const mutation of [{kind:'vigency'},{sourceType:'company_compliance'}]) {
      const columns=Object.keys(mutation);
      await q(`UPDATE linkedCommitments SET ${columns.map(k=>quoteIdentifier(k)+'=?').join(',')},updatedAt=? WHERE id=?`,[...Object.values(mutation),approvedSourceCommitment.updatedAt,ROW]);
      try {
        const refreshedActivities=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
        const refreshed=refreshedActivities.find(a=>a.navigation.destination==='linked_commitment' && a.navigation.commitmentId===ROW)!;
        const annualSource=await additionalActivitySnapshot(base,refreshed);
        await q('UPDATE planningCycleDecisions SET sourcePayloadJson=? WHERE id=?',[JSON.stringify({source:'consolidated_schedule',activity:refreshed,annualSource}),commitmentDecision.id]);
        await rejectWithoutWrites(/Colisión|identidad|preservad|procedencia|lineage/i,await sourceDigest());
      } finally {
        await restoreExactFixture('linkedCommitments',approvedSourceCommitment);
        await restoreExactFixture('planningCycleDecisions',commitmentDecision);
      }
    }
    // Even internally matching hashes do not make a different corporate identity
    // eligible. Avoid the second commitment's unique sourceSubId=-ROW binding.
    for (const mutation of [{companyId:OTHER},{processId:EMPTY},{sourceType:'company_compliance'},{sourceId:ROW+1},{sourceSubId:ROW+2},{sourceWorkspaceId:base.id},{kind:'vigency'}]) {
      const columns=Object.keys(mutation);
      await q(`UPDATE ${commitmentTable} SET ${columns.map(k=>quoteIdentifier(k)+'=?').join(',')},updatedAt=? WHERE id=?`,[...Object.values(mutation),preservedOldCommitment.updatedAt,ROW]);
      try {
        const [altered]=await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW]);
        await q('UPDATE annualEntityLineage SET sourceHash=?,destinationHash=? WHERE id=?',[annualHash(altered),annualHash(altered),commitmentLineage.id]);
        await rejectWithoutWrites(/Colisión|identidad|preservad|procedencia|lineage/i);
      } finally {
        await restoreExactFixture(namespaceTable(target.id,'linkedCommitments'),preservedOldCommitment);
        await restoreExactFixture('annualEntityLineage',commitmentLineage);
      }
    }
    const [originalFinding]=await q('SELECT * FROM operationalFindings WHERE id=?',[ROW]);
    await q('UPDATE operationalFindings SET companyId=? WHERE id=?',[OTHER,ROW]);
    try { await rejectWithoutWrites(/fuera del alcance|otra empresa|ausente|dependencia/i,await sourceDigest()); }
    finally { await restoreExactFixture('operationalFindings',originalFinding); }
    const badLineageMetadata=[{workspaceId:base.id},{tableName:'annualFixtureWrongTable'},{entityId:ROW+90},{sourceWorkspaceId:target.id},{sourceYear:2025},{sourceTableName:'annualFixtureWrongSource'},{sourceEntityId:ROW+1},{reason:'approved-process'},{sourceHash:'forged-source'},{destinationHash:'forged-destination'}];
    for (const saved of [commitmentLineage,evidenceLineage]) {
      for (const mutation of badLineageMetadata) {
        const columns=Object.keys(mutation);
        await q(`UPDATE annualEntityLineage SET ${columns.map(k=>quoteIdentifier(k)+'=?').join(',')} WHERE id=?`,[...Object.values(mutation),saved.id]);
        try { await rejectWithoutWrites(/Colisión|identidad|preservad|procedencia|lineage|evidencia/i); }
        finally { await restoreExactFixture('annualEntityLineage',saved); }
        expect(await q('SELECT * FROM annualEntityLineage WHERE id=?',[saved.id])).toEqual([saved]);
      }
      await q('DELETE FROM annualEntityLineage WHERE id=?',[saved.id]);
      try { await rejectWithoutWrites(/Colisión|preservad|procedencia|lineage|evidencia/i); }
      finally { await restoreExactFixture('annualEntityLineage',saved); }
    }
    for (const mutation of [{fileName:'Unapproved destination evidence.pdf'},{fileKey:'uploads/annual-test/unapproved-destination.pdf'}]) {
      const columns=Object.keys(mutation);
      await q(`UPDATE ${evidenceTable} SET ${columns.map(k=>quoteIdentifier(k)+'=?').join(',')} WHERE id=?`,[...Object.values(mutation),ROW]);
      try { await rejectWithoutWrites(/evidencia|procedencia/i); }
      finally { await restoreExactFixture(namespaceTable(target.id,'linkedCommitmentEvidence'),preservedOldEvidence); }
    }
    // A deleted attachment absent from BOTH approved source and destination must
    // still be detected through retained lineage, never silently reconstructed.
    await q('DELETE FROM linkedCommitmentEvidence WHERE id=? AND linkedCommitmentId=? AND companyId=?',[ROW,ROW,C]);
    await q(`DELETE FROM ${evidenceTable} WHERE id=? AND linkedCommitmentId=? AND companyId=?`,[ROW,ROW,C]);
    try {
      const refreshedActivities=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
      const refreshed=refreshedActivities.find(a=>a.navigation.destination==='linked_commitment' && a.navigation.commitmentId===ROW)!;
      const annualSource=await additionalActivitySnapshot(base,refreshed);
      await q('UPDATE planningCycleDecisions SET sourcePayloadJson=? WHERE id=?',[JSON.stringify({source:'consolidated_schedule',activity:refreshed,annualSource}),commitmentDecision.id]);
      await rejectWithoutWrites(/Evidencia preservada destino.*ausente/i,await sourceDigest());
    } finally {
      await restoreExactFixture('linkedCommitmentEvidence',approvedSourceEvidence);
      await restoreExactFixture(namespaceTable(target.id,'linkedCommitmentEvidence'),preservedOldEvidence);
      await restoreExactFixture('planningCycleDecisions',commitmentDecision);
    }
    // An evidence row still present by ID but reassigned to another commitment
    // is not an intact copy, even after its source row was deleted and approved.
    await q('DELETE FROM linkedCommitmentEvidence WHERE id=? AND linkedCommitmentId=? AND companyId=?',[ROW,ROW,C]);
    await q(`UPDATE ${evidenceTable} SET linkedCommitmentId=? WHERE id=? AND companyId=?`,[ROW+1,ROW,C]);
    try {
      const refreshedActivities=await runInAnnualScope(base,()=>getConsolidatedScheduleActivities(P));
      const refreshed=refreshedActivities.find(a=>a.navigation.destination==='linked_commitment' && a.navigation.commitmentId===ROW)!;
      const annualSource=await additionalActivitySnapshot(base,refreshed);
      await q('UPDATE planningCycleDecisions SET sourcePayloadJson=? WHERE id=?',[JSON.stringify({source:'consolidated_schedule',activity:refreshed,annualSource}),commitmentDecision.id]);
      await rejectWithoutWrites(/Evidencia preservada destino.*ausente/i,await sourceDigest());
      expect((await q(`SELECT linkedCommitmentId FROM ${evidenceTable} WHERE id=?`,[ROW]))[0].linkedCommitmentId).toBe(ROW+1);
    } finally {
      await restoreExactFixture('linkedCommitmentEvidence',approvedSourceEvidence);
      await restoreExactFixture(namespaceTable(target.id,'linkedCommitmentEvidence'),preservedOldEvidence);
      await restoreExactFixture('planningCycleDecisions',commitmentDecision);
    }
    // A new destination-only attachment has no preserved lineage and cannot be
    // deleted as if it were source evidence. Claim and clean its exact ID only.
    expect(await q(`SELECT id FROM ${evidenceTable} WHERE id=?`,[ROW+41])).toEqual([]);
    expect(await q("SELECT id FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitmentEvidence' AND entityId=?",[target.id,ROW+41])).toEqual([]);
    await q(`INSERT INTO ${evidenceTable}(id,linkedCommitmentId,companyId,fileName,fileKey,fileUrl,mimeType) VALUES(?,?,?,?,?,?, 'application/pdf')`,[ROW+41,ROW,C,'destination-only.pdf','uploads/annual-test/destination-only.pdf','/destination-only']);
    try { await rejectWithoutWrites(/evidencia|procedencia|lineage/i); }
    finally { await q(`DELETE FROM ${evidenceTable} WHERE id=? AND linkedCommitmentId=? AND companyId=?`,[ROW+41,ROW,C]); }
    expect(await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW])).toEqual([preservedOldCommitment]);
    expect(await q(`SELECT * FROM ${evidenceTable} WHERE linkedCommitmentId=? ORDER BY id`,[ROW])).toEqual([preservedOldEvidence]);
    expect(await destinationRollbackDigest()).toBe(intactDestinationHash);
    expect(await sourceDigest()).toBe(beforeHash);
    expect(await incorporateApprovedProcess({companyId:C,year:2027,processId:P,actor})).toEqual({alreadyIncorporated:false});
    const [incorporatedCommitment]=await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW]);
    expect(incorporatedCommitment).toMatchObject({id:ROW,companyId:C,processId:P,sourceType:'audit_finding',sourceId:ROW,sourceSubId:ROW,kind:'action',sourceWorkspaceId:base.id,status:'pending',notes:null,completedAt:null,description:approvedSourceCommitment.description});
    const destinationDueDate=incorporatedCommitment.dueDate instanceof Date?incorporatedCommitment.dueDate.toISOString().slice(0,10):String(incorporatedCommitment.dueDate).slice(0,10);
    expect(destinationDueDate).toBe('2027-11-27');
    expect(await q(`SELECT * FROM ${evidenceTable} WHERE linkedCommitmentId=?`,[ROW])).toEqual([]);
    expect(await q("SELECT id FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitmentEvidence' AND entityId IN (?,?)",[target.id,ROW,ROW+40])).toEqual([]);
    expect(await q(`SELECT * FROM ${commitmentTable} WHERE id=?`,[ROW+1])).toEqual(await q('SELECT * FROM linkedCommitments WHERE id=?',[ROW+1]));
    expect(await q(`SELECT * FROM ${evidenceTable} WHERE id=?`,[ROW+1])).toEqual(await q('SELECT * FROM linkedCommitmentEvidence WHERE id=?',[ROW+1]));
    const [incorporatedLineage]=await q("SELECT * FROM annualEntityLineage WHERE workspaceId=? AND tableName='linkedCommitments' AND entityId=?",[target.id,ROW]);
    expect(incorporatedLineage).toMatchObject({sourceWorkspaceId:base.id,sourceYear:2026,sourceTableName:'linkedCommitments',sourceEntityId:ROW,sourceHash:annualHash(approvedSourceCommitment),destinationHash:annualHash(incorporatedCommitment),reason:'approved-process'});
    expect(JSON.parse(incorporatedLineage.sourceDecisionIdsJson)).toContain(commitmentDecision.id);
    expect(JSON.parse(incorporatedLineage.referenceJson)).toMatchObject({execution:'new-pending',source:{workspaceId:base.id,year:2026},sourceEvidence:[{workspaceId:base.id,table:'linkedCommitmentEvidence',id:ROW,fileKey:'uploads/annual-test/shared.pdf'},{workspaceId:base.id,table:'linkedCommitmentEvidence',id:ROW+40,fileKey:'uploads/annual-test/reviewed-new.pdf'}]});
    for (const key of ['uploads/annual-test/shared.pdf','uploads/annual-test/reviewed-new.pdf']) {
      expect(await isFileRetained(key)).toBe(true);
      expect((await listRetainedFiles(base.id)).some(r=>r.fileKey===key)).toBe(true);
    }
    expect(await q('SELECT * FROM linkedCommitments WHERE id=?',[ROW])).toEqual([approvedSourceCommitment]);
    expect(await sourceDigest()).toBe(beforeHash);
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
  },120000);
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
    const metadataBefore=annualHash(await q('SELECT * FROM annualWorkspaces WHERE companyId=? ORDER BY id',[C]));
    const retentionBefore=annualHash(await q('SELECT * FROM annualFileRetentions WHERE workspaceId IN (?,?) ORDER BY id',[target.id,preparing.id]));
    const diagnostic=await reviewAnnualPreparation({companyId:C,year:2028,actor});
    expect(diagnostic.canRecover).toBe(false); expect(diagnostic.proof).toBeNull(); expect(diagnostic.blockers.join(';')).toMatch(/operationalFindings/);
    expect(annualHash(await q('SELECT * FROM annualWorkspaces WHERE companyId=? ORDER BY id',[C]))).toBe(metadataBefore);
    expect(annualHash(await q('SELECT * FROM annualFileRetentions WHERE workspaceId IN (?,?) ORDER BY id',[target.id,preparing.id]))).toBe(retentionBefore);
    await q(`DELETE FROM ${table} WHERE id=?`,[ROW+200]);
    expect(await sourceDigest()).toBe(beforeHash);
  });
  it('reviews an empty failed namespace without DML, and refuses unknown data or metadata without cleaning it',async()=> {
    const input={companyId:C,year:2028,actor};
    const review=await reviewAnnualPreparation(input);
    expect(review.canRecover,review.blockers.join(';')).toBe(true); expect(review.proof).toMatch(/^[a-f0-9]{64}$/); expect(review.missingTables).toEqual([]);
    const payload={...input,workspaceId:review.workspaceId,sourceYear:2027,strategy:review.strategy,proof:review.proof!,confirmation:'RECUPERAR 2028'};
    await expect(recoverAnnualPreparation({...payload,confirmation:'RECUPERAR 2028 '})).rejects.toThrow(/confirmación/);
    await expect(recoverAnnualPreparation({...payload,workspaceId:review.workspaceId+1})).rejects.toThrow(/identidad/);
    await expect(recoverAnnualPreparation({...payload,strategy:{...review.strategy,mission:false}})).rejects.toThrow(/opciones/);
    await expect(reviewAnnualPreparation({...input,actor:{role:'manager',companyId:OTHER}})).rejects.toThrow(/Gerencia/);
    await expect(recoverAnnualPreparation({...payload,actor:{role:'processLeader',companyId:C}})).rejects.toThrow(/Gerencia/);
    const destination=quoteIdentifier(namespaceTable(review.workspaceId,'companyInfo'));
    // A foreign row is still contamination: recovery must not hide it through
    // tenant filtering, nor delete it to make the workspace appear recoverable.
    await q(`INSERT INTO ${destination}(id,companyId,proposito,mision,vision) VALUES(?,?,?,?,?)`,[ROW+250,OTHER,'Unknown destination text','Must remain','No cleanup']);
    const [unknown]=await q(`SELECT * FROM ${destination} WHERE id=?`,[ROW+250]);
    try {
      const blocked=await reviewAnnualPreparation(input); expect(blocked.canRecover).toBe(false); expect(blocked.blockers.join(';')).toMatch(/companyInfo/);
      await expect(recoverAnnualPreparation(payload)).rejects.toThrow(/contiene información/);
      expect(await q(`SELECT * FROM ${destination} WHERE id=?`,[ROW+250])).toEqual([unknown]);
    } finally { await q(`DELETE FROM ${destination} WHERE id=? AND companyId=?`,[ROW+250,OTHER]); }
    await q('INSERT INTO annualProcessStates(workspaceId,processId,status) VALUES(?,?,\'pending\')',[review.workspaceId,P]);
    // mysql2 returns the header directly through q; only this synthetic insert
    // is removed after proving the recovery leaves it untouched.
    try {
      const blocked=await reviewAnnualPreparation(input); expect(blocked.blockers.join(';')).toMatch(/annualProcessStates/);
      await expect(recoverAnnualPreparation(payload)).rejects.toThrow(/metadatos/);
      expect(await q('SELECT id FROM annualProcessStates WHERE workspaceId=?',[review.workspaceId])).toHaveLength(1);
    } finally { await q('DELETE FROM annualProcessStates WHERE workspaceId=? AND processId=?',[review.workspaceId,P]); }
    expect(await sourceDigest()).toBe(beforeHash);
  },120000);
  it('rejects outgoing retentions and incoming lineage or historical resolutions without deleting them',async()=> {
    const input={companyId:C,year:2028,actor};
    const review=await reviewAnnualPreparation(input);
    const payload={...input,workspaceId:review.workspaceId,sourceYear:2027,strategy:review.strategy,proof:review.proof!,confirmation:'RECUPERAR 2028'};
    const cases:Array<[string,string,any[]]>= [
      ['annualFileRetentions','INSERT INTO annualFileRetentions(workspaceId,fileKey,keyHash,reason) VALUES(?,?,?,?)',[review.workspaceId,'uploads/annual-test/must-remain.pdf','b'.repeat(64),'Unknown prior destination retention']],
      ['annualEntityLineage',"INSERT INTO annualEntityLineage(workspaceId,tableName,entityId,sourceWorkspaceId,sourceYear,sourceTableName,sourceEntityId,sourceHash,destinationHash,reason) VALUES(?,'companyInfo',?,?,2028,'companyInfo',?,?,?,'new-year')",[target.id,ROW+290,review.workspaceId,ROW+290,'b'.repeat(64),'c'.repeat(64)]],
      ['annualHistoricalResolutions',"INSERT INTO annualHistoricalResolutions(companyId,targetWorkspaceId,recordedYear,sourceWorkspaceId,sourceTable,sourceId,status,notes,actor) VALUES(?,?,2028,?,'linkedCommitments',?,'pending','Prior use must remain','{}')",[C,target.id,review.workspaceId,ROW+290]],
    ];
    for (const [table,sql,args] of cases) {
      const inserted=await q(sql,args);
      try {
        const [original]=await q(`SELECT * FROM ${quoteIdentifier(table)} WHERE id=?`,[inserted.insertId]);
        const blocked=await reviewAnnualPreparation(input); expect(blocked.blockers.join(';')).toContain(table);
        await expect(recoverAnnualPreparation(payload)).rejects.toThrow(/metadatos/);
        expect(await q(`SELECT * FROM ${quoteIdentifier(table)} WHERE id=?`,[inserted.insertId])).toEqual([original]);
      } finally { await q(`DELETE FROM ${quoteIdentifier(table)} WHERE id=?`,[inserted.insertId]); }
    }
    expect(await sourceDigest()).toBe(beforeHash);
  },120000);
  it('rejects stale source proof, rolls back an interruption after full copy, and serializes two explicit recoveries',async()=> {
    const input={companyId:C,year:2028,actor};
    const review=await reviewAnnualPreparation(input);
    const payload={...input,workspaceId:review.workspaceId,sourceYear:2027,strategy:review.strategy,proof:review.proof!,confirmation:'RECUPERAR 2028'};
    const sourceInfo=quoteIdentifier(namespaceTable(target.id,'companyInfo'));
    const [original]=await q(`SELECT * FROM ${sourceInfo} WHERE companyId=?`,[C]);
    await q(`UPDATE ${sourceInfo} SET proposito='Changed after diagnostic' WHERE id=?`,[original.id]);
    try { await expect(recoverAnnualPreparation(payload)).rejects.toThrow(/cambió desde la revisión/); }
    finally { await q(`UPDATE ${sourceInfo} SET proposito=?,updatedAt=? WHERE id=?`,[original.proposito,original.updatedAt,original.id]); }
    const fresh=await reviewAnnualPreparation(input);
    const current={...payload,proof:fresh.proof!};
    const sourceMetadataBefore=annualHash(await q('SELECT * FROM annualFileRetentions WHERE workspaceId IN (?,?) ORDER BY id',[base.id,target.id]));
    const copy=migration.copyWorkspaceRows;
    const interrupted=vi.spyOn(migration,'copyWorkspaceRows').mockImplementationOnce(async(...args)=>{await copy(...args);throw new Error('Synthetic interruption after full copy');});
    try { await expect(recoverAnnualPreparation(current)).rejects.toThrow(/Synthetic interruption/); }
    finally { interrupted.mockRestore(); }
    for (const table of ['companyInfo','processes','linkedCommitments']) expect(await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(review.workspaceId,table))}`)).toEqual([]);
    for (const table of ['annualProcessStates','annualEntityLineage','annualFileRetentions']) expect(await q(`SELECT id FROM ${quoteIdentifier(table)} WHERE workspaceId=?`,[review.workspaceId])).toEqual([]);
    expect(annualHash(await q('SELECT * FROM annualFileRetentions WHERE workspaceId IN (?,?) ORDER BY id',[base.id,target.id]))).toBe(sourceMetadataBefore);
    expect((await q('SELECT status FROM annualWorkspaces WHERE id=?',[review.workspaceId]))[0].status).toBe('preparing');
    const again=await reviewAnnualPreparation(input);
    const outcomes=await Promise.allSettled([recoverAnnualPreparation({...current,proof:again.proof!}),recoverAnnualPreparation({...current,proof:again.proof!})]);
    expect(outcomes.filter(outcome=>outcome.status==='fulfilled')).toHaveLength(1); expect(outcomes.filter(outcome=>outcome.status==='rejected')).toHaveLength(1);
    const recovered=await getWorkspaceForScope(C,2028); expect(recovered.id).toBe(review.workspaceId); expect(recovered.status).toBe('open');
    expect(await q('SELECT status FROM annualProcessStates WHERE workspaceId=?',[review.workspaceId])).toEqual([{status:'pending'},{status:'pending'}]);
    await expect(recoverAnnualPreparation({...current,proof:again.proof!})).rejects.toThrow(/preparación privada/);
    expect((await createAnnualWorkspace({companyId:C,year:2028,sourceYear:2027,strategy:review.strategy,actor})).id).toBe(review.workspaceId);
    expect(await sourceDigest()).toBe(beforeHash);
  },120000);
  it('explains ambiguous ownership in TEST without choosing a parent, leaking foreign data or writing source/destination rows',async()=> {
    const source=await getWorkspaceForScope(C,2028);
    const processes=quoteIdentifier(namespaceTable(source.id,'processes'));
    const chars=quoteIdentifier(namespaceTable(source.id,'processCharacterizations'));
    const participants=quoteIdentifier(namespaceTable(source.id,'processParticipants'));
    const resources=quoteIdentifier(namespaceTable(source.id,'processResources'));
    const ref=ROW+910,foreignRef=ROW+911,foreignProcess=ROW+912;
    const participant=ROW+913,foreignParticipant=ROW+914,resource=ROW+915;
    for (const [table,ids] of [[processes,[ref,foreignRef,foreignProcess]],[chars,[ref,foreignRef]],[participants,[participant,foreignParticipant]],[resources,[resource]]] as const) {
      expect(await q(`SELECT id FROM ${table} WHERE id IN (${ids.map(()=>'?').join(',')})`,[...ids])).toEqual([]);
    }
    expect(await q('SELECT id FROM annualWorkspaces WHERE companyId=? AND year=2029',[C])).toEqual([]);
    const created=await q("INSERT INTO annualWorkspaces(companyId,year,sourceYear,status,storage,strategyJson) VALUES(?,2029,2028,'preparing','namespace',?)",[C,JSON.stringify(PRESERVE_STRATEGY)]);
    const input={companyId:C,year:2029,actor};
    const prefix=`aw_${created.insertId}_`;
    async function diagnosticDigest() {
      const snapshots=[];
      for (const table of ['processes','processCharacterizations','processParticipants','processResources']) snapshots.push([table,await q(`SELECT * FROM ${quoteIdentifier(namespaceTable(source.id,table))} ORDER BY id`)]);
      snapshots.push(['base2026',await sourceDigest()]);
      for (const table of ['annualWorkspaces','annualProcessStates','annualEntityLineage','annualFileRetentions','annualHistoricalResolutions']) snapshots.push([table,await q(`SELECT * FROM ${quoteIdentifier(table)} ORDER BY id`)]);
      snapshots.push(['approvals',await q('SELECT * FROM planningCycles WHERE companyId=? ORDER BY id',[C])]);
      snapshots.push(['objects',await q('SELECT TABLE_NAME,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,?)=? ORDER BY TABLE_NAME',[prefix.length,prefix])]);
      return annualHash(snapshots);
    }
    try {
      await q(`INSERT INTO ${processes}(id,companyId,name,processType) VALUES(?,?,?,'soporte'),(?,?,?,'soporte'),(?,?,?,'soporte')`,[ref,C,'Synthetic legacy interpretation',foreignRef,C,'Synthetic own legacy interpretation',foreignProcess,OTHER,'FOREIGN SECRET PROCESS']);
      await q(`INSERT INTO ${chars}(id,processId,responsible,objective) VALUES(?,?,?,?),(?,?,?,?)`,[ref,P,'Synthetic responsible','Synthetic characterization',foreignRef,foreignProcess,'FOREIGN SECRET RESPONSIBLE','FOREIGN SECRET OBJECTIVE']);
      await q(`INSERT INTO ${participants}(id,processCharacterizationId,position,orderIndex) VALUES(?,?,?,0),(?,?,?,0)`,[participant,ref,'Synthetic maintenance position',foreignParticipant,foreignRef,'FOREIGN SECRET POSITION']);
      await q(`INSERT INTO ${resources}(id,processCharacterizationId,resourceType,resourceName,orderIndex) VALUES(?,?,'Equipo',?,0)`,[resource,ref,'Synthetic diagnostic equipment']);
      const before=await diagnosticDigest();
      const review=await reviewAnnualPreparation(input);
      expect(review.canRecover).toBe(false); expect(review.proof).toBeNull(); expect(review.blockers.join(';')).toMatch(/Propietario de caracterización ambiguo/);
      expect(review.ownershipConflictsTruncated).toBe(false);
      expect(review.ownershipConflicts).toHaveLength(3);
      const own=review.ownershipConflicts.find(r=>r.table==='processParticipants'&&r.recordId===participant)!;
      expect(own).toMatchObject({referenceId:ref,recordLabel:'Synthetic maintenance position',candidates:[{kind:'characterization',inSelectedCompany:true,processId:P,processName:'Annual process',characterizationId:ref},{kind:'legacy-process',inSelectedCompany:true,processId:ref,processName:'Synthetic legacy interpretation',characterizationId:null}]});
      const foreign=review.ownershipConflicts.find(r=>r.recordId===foreignParticipant)!;
      expect(foreign).toMatchObject({referenceId:null,recordLabel:null,candidates:[{kind:'characterization',inSelectedCompany:false,processId:null,processName:null,characterizationId:null},{kind:'legacy-process',inSelectedCompany:true,processId:foreignRef,processName:'Synthetic own legacy interpretation'}]});
      expect(JSON.stringify(review)).not.toMatch(/FOREIGN SECRET/);
      expect(review.ownershipConflicts.find(r=>r.table==='processResources')).toMatchObject({recordId:resource,recordLabel:'Synthetic diagnostic equipment'});
      expect(await diagnosticDigest()).toBe(before);
      await expect(recoverAnnualPreparation({...input,workspaceId:created.insertId,sourceYear:2028,strategy:review.strategy,proof:'a'.repeat(64),confirmation:'RECUPERAR 2029'})).rejects.toThrow(/Propietario de caracterización ambiguo/);
      expect(await diagnosticDigest()).toBe(before);
      expect(await q('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,?)=?',[prefix.length,prefix])).toEqual([]);
      expect((await q('SELECT status FROM annualWorkspaces WHERE id=?',[created.insertId]))[0].status).toBe('preparing');
    } finally {
      // Exact synthetic namespace IDs only. Never delete/repair a client row or
      // a whole namespace; the existing fixture source 2026 stays byte-identical.
      await q(`DELETE FROM ${resources} WHERE id=? AND processCharacterizationId=?`,[resource,ref]);
      await q(`DELETE FROM ${participants} WHERE id IN (?,?) AND processCharacterizationId IN (?,?)`,[participant,foreignParticipant,ref,foreignRef]);
      await q(`DELETE FROM ${chars} WHERE id IN (?,?) AND processId IN (?,?)`,[ref,foreignRef,P,foreignProcess]);
      await q(`DELETE FROM ${processes} WHERE id IN (?,?,?) AND companyId IN (?,?)`,[ref,foreignRef,foreignProcess,C,OTHER]);
      await q("DELETE FROM annualWorkspaces WHERE id=? AND companyId=? AND year=2029 AND status='preparing'",[created.insertId,C]);
    }
    expect(await sourceDigest()).toBe(beforeHash);
  },120000);
  it('diagnoses missing DDL without creating tables, then completes only the original namespace and keeps approvals unchanged',async()=> {
    const cyclesBefore=annualHash(await q('SELECT * FROM planningCycles WHERE companyId=? ORDER BY id',[C]));
    const created=await q("INSERT INTO annualWorkspaces(companyId,year,sourceYear,status,storage,strategyJson) VALUES(?,2029,2028,'preparing','namespace',?)",[C,JSON.stringify(PRESERVE_STRATEGY)]);
    const input={companyId:C,year:2029,actor};
    const review=await reviewAnnualPreparation(input);
    expect(review.canRecover,review.blockers.join(';')).toBe(true); expect(review.workspaceId).toBe(created.insertId); expect(review.presentTables).toEqual([]); expect(review.missingTables.length).toBeGreaterThan(50);
    const prefix=`aw_${review.workspaceId}_`;
    expect(await q('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,?)=?',[prefix.length,prefix])).toEqual([]);
    const recovered=await recoverAnnualPreparation({...input,workspaceId:review.workspaceId,sourceYear:2028,strategy:review.strategy,proof:review.proof!,confirmation:'RECUPERAR 2029'});
    expect(recovered.id).toBe(review.workspaceId); expect(recovered.status).toBe('open');
    expect((await getAnnualOverview(C,2029)).incorporatedCount).toBe(0);
    expect(annualHash(await q('SELECT * FROM planningCycles WHERE companyId=? ORDER BY id',[C]))).toBe(cyclesBefore);
    expect(await sourceDigest()).toBe(beforeHash);
  },120000);
  it('does not repair unknown objects or incompatible destination structures automatically',async()=> {
    const created=await q("INSERT INTO annualWorkspaces(companyId,year,sourceYear,status,storage,strategyJson) VALUES(?,2030,2029,'preparing','namespace',?)",[C,JSON.stringify(PRESERVE_STRATEGY)]);
    const input={companyId:C,year:2030,actor};
    const valid=await reviewAnnualPreparation(input);
    expect(valid.canRecover).toBe(true);
    const unknown=quoteIdentifier(`aw_${created.insertId}_unknownFixture`);
    await q(`CREATE TABLE ${unknown}(id INT PRIMARY KEY, originalText TEXT) ENGINE=InnoDB`);
    await q(`INSERT INTO ${unknown}(id,originalText) VALUES(1,'Unknown text remains untouched')`);
    await q(`CREATE TABLE ${quoteIdentifier(namespaceTable(created.insertId,'companyInfo'))}(id INT PRIMARY KEY) ENGINE=InnoDB`);
    const review=await reviewAnnualPreparation(input); expect(review.canRecover).toBe(false); expect(review.blockers.join(';')).toMatch(/no reconocido/); expect(review.blockers.join(';')).toMatch(/estructura existente/);
    await expect(recoverAnnualPreparation({...input,workspaceId:created.insertId,sourceYear:2029,strategy:valid.strategy,proof:valid.proof!,confirmation:'RECUPERAR 2030'})).rejects.toThrow(/no reconocido/);
    expect(await q(`SELECT * FROM ${unknown}`)).toEqual([{id:1,originalText:'Unknown text remains untouched'}]);
    expect((await q('SELECT status FROM annualWorkspaces WHERE id=?',[created.insertId]))[0].status).toBe('preparing');
    // Synthetic namespace evidence remains additive: no DROP and no reuse.
    expect(await sourceDigest()).toBe(beforeHash);
  },120000);
  it('close snapshots 2026 and modifies metadata only; destination mutations do not affect originals',async()=> {
    await q(`UPDATE ${quoteIdentifier(namespaceTable(target.id,'companyInfo'))} SET proposito='Destination only' WHERE companyId=?`,[C]);
    expect(await sourceDigest()).toBe(beforeHash);
    const closed=await closeAnnualWorkspace({companyId:C,year:2026,actor});expect(closed.status).toBe('closed');expect(closed.storage).toBe('namespace');
    expect(await sourceDigest()).toBe(beforeHash);
    expect(await q(`SELECT proposito FROM ${quoteIdentifier(namespaceTable(base.id,'companyInfo'))}`)).toEqual([{proposito:'Purpose'}]);
    expect(await q('SELECT id FROM accounts WHERE id=?',[actor.accountId])).toHaveLength(1);
  });
});
