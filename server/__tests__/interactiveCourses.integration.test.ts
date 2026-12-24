import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../db';
import { assertAnnualIntegrationDatabase } from './helpers/annualTestSafety';
import { createCourseLesson, workerModule, saveInteractiveProgress, saveReadingPosition, evaluateLesson, certificateView, uploadInteractiveAsset, listInteractiveAssets, interactiveActivityReport, retireWorker, reinstateWorker, removeCourseContent, type CourseActor } from '../onlineCourses/service';
import { accounts, accountRoles, companies, roles, courseFields, courseModules, courseLessons, courseWorkers, courseModuleAccess, courseInteractiveAssets, courseInteractiveProgress, courseEvaluationAttempts, courseInteractiveCertificateSnapshots, courseResults, courseModuleCertificates, courseFieldCertificates, courseModuleVisits, courseSessions } from '../../drizzle/schema';
vi.mock('../storage', () => ({ storagePut: vi.fn(async (key: string) => ({ key, url: `/mock/${key}` })), storageGet: vi.fn(async (key: string) => ({ key, url: `/fresh/${key}` })) }));

const token = randomUUID();
function file(title = 'Curso interactivo sintético') {
  return { schemaVersion: '2.0', id: 'synthetic-course', titulo: title, idioma: 'es', duracionMin: 15, objetivo: 'Al terminar, podrás decidir ante un peligro.', modulos: [{id:'stage',nombre:'Peligros'}], pantallas: [
    {id:'cards',modulo:'stage',titulo:'Reconoce',completa:'al_interactuar',componentes:[{tipo:'tarjetas_reveladas',tarjetas:[{icono:'',titulo:'Uno',detalle:'Detalle uno.',tono:'teal'},{icono:'',titulo:'Dos',detalle:'Detalle dos.',tono:'blu'}]}]},
    {id:'end',modulo:'stage',titulo:'Cierre',completa:'siempre',componentes:[{tipo:'texto',estilo:'normal',texto:'Recuerda avisar.'}]},
  ], evaluacion: {aprueba:4,preguntas: Array.from({length:5},(_,i)=>({enunciado:`Decisión ${i+1}`,opciones:['Avisar','Seguir','Esperar','Reparar'],correcta:i%4}))}, certificado:{firmas:['Responsable sintético','Representante sintético']} };
}
const passing=['0','1','2','3','0'], failThree=['0','1','2','0','1'];
describe('Interactive courses: canonical TEST backend', () => {
  let db: NonNullable<Awaited<ReturnType<typeof getDb>>>;
  let accountId=0, companyId=0, otherCompanyId=0, fieldId=0, moduleId=0, otherModuleId=0, lessonId=0, workerId=0, secondWorkerId=0, contentVersion='';
  const lessonIds:number[]=[], workerIds:number[]=[];
  let author:CourseActor, worker:Extract<CourseActor,{role:'worker'}>, secondWorker:Extract<CourseActor,{role:'worker'}>;
  beforeAll(async()=>{
    // Abort before any DB request unless dedicated TEST/CI coordinates match.
    assertAnnualIntegrationDatabase();
    db=(await getDb())!;if(!db)throw Error('DB TEST no disponible.');
    const [managerRole]=await db.select().from(roles).where(eq(roles.slug,'company_manager')).limit(1);if(!managerRole)throw Error('Falta rol canónico company_manager.');
    accountId=Number((await db.insert(accounts).values({openId:`interactive-${token}`,email:`interactive-${token}@example.test`,name:'Autor sintético',status:'active'}))[0].insertId);
    companyId=Number((await db.insert(companies).values({name:`Interactive TEST ${token}`,ownerAccountId:accountId,status:'Activa'}))[0].insertId);
    otherCompanyId=Number((await db.insert(companies).values({name:`Interactive OTHER TEST ${token}`,ownerAccountId:accountId,status:'Activa'}))[0].insertId);
    await db.insert(accountRoles).values({accountId,roleId:managerRole.id,companyId,processId:0,status:'active'});
    author={role:'company_admin',accountId,companyId,name:'Autor sintético'};
    fieldId=Number((await db.insert(courseFields).values({companyId,name:'Campo sintético',sortOrder:1}))[0].insertId);
    moduleId=Number((await db.insert(courseModules).values({fieldId,name:'Módulo sintético',sortOrder:1}))[0].insertId);
    otherModuleId=Number((await db.insert(courseModules).values({fieldId,name:'Módulo de orden',sortOrder:2}))[0].insertId);
    await db.insert(courseModuleAccess).values([{companyId,moduleId,open:true},{companyId,moduleId:otherModuleId,open:true}]);
    for(let i=0;i<2;i++) workerIds.push(Number((await db.insert(courseWorkers).values({companyId,cedula:`TEST-${token.slice(0,12)}-${i}`,name:`Personal sintético ${i}`,passwordSalt:'salt',passwordHash:'hash'}))[0].insertId));
    [workerId,secondWorkerId]=workerIds;
    const actor=(id:number,i:number):Extract<CourseActor,{role:'worker'}>=>({role:'worker',workerId:id,companyId,name:`Personal sintético ${i}`,cedula:`TEST-${token.slice(0,12)}-${i}`,jobTitle:'',workCenter:''});
    worker=actor(workerId,0);secondWorker=actor(secondWorkerId,1);
    lessonId=(await createCourseLesson(author,{moduleId,file:file()})).id;lessonIds.push(lessonId);
    const view=await workerModule(worker,moduleId);contentVersion=view.lessons[0].contentVersion;
  });
  afterAll(async()=>{
    if(!db)return;assertAnnualIntegrationDatabase();
    if(workerIds.length){
      await db.delete(courseInteractiveProgress).where(inArray(courseInteractiveProgress.workerId,workerIds));
      await db.delete(courseEvaluationAttempts).where(inArray(courseEvaluationAttempts.workerId,workerIds));
      await db.delete(courseInteractiveCertificateSnapshots).where(inArray(courseInteractiveCertificateSnapshots.workerId,workerIds));
      await db.delete(courseResults).where(inArray(courseResults.workerId,workerIds));
      await db.delete(courseModuleCertificates).where(inArray(courseModuleCertificates.workerId,workerIds));
      await db.delete(courseFieldCertificates).where(inArray(courseFieldCertificates.workerId,workerIds));
      await db.delete(courseModuleVisits).where(inArray(courseModuleVisits.workerId,workerIds));
      await db.delete(courseSessions).where(inArray(courseSessions.workerId,workerIds));
      await db.delete(courseWorkers).where(inArray(courseWorkers.id,workerIds));
    }
    const moduleIds=[moduleId,otherModuleId].filter(Boolean);
    if(moduleIds.length){await db.delete(courseInteractiveAssets).where(inArray(courseInteractiveAssets.moduleId,moduleIds));await db.delete(courseLessons).where(inArray(courseLessons.moduleId,moduleIds));await db.delete(courseModuleAccess).where(inArray(courseModuleAccess.moduleId,moduleIds));await db.delete(courseModules).where(inArray(courseModules.id,moduleIds));}
    if(fieldId)await db.delete(courseFields).where(eq(courseFields.id,fieldId));
    if(accountId)await db.delete(accountRoles).where(eq(accountRoles.accountId,accountId));
    if(companyId)await db.delete(companies).where(eq(companies.id,companyId));if(otherCompanyId)await db.delete(companies).where(eq(companies.id,otherCompanyId));
    if(accountId)await db.delete(accounts).where(eq(accounts.id,accountId));
  });
  it('keeps numeric DB id and final questions private; staff preview never persists',async()=>{
    const view=await workerModule(worker,moduleId);const lesson=view.lessons[0];
    expect(lesson.id).toBe(lessonId);expect(lesson.readingPosition).toBeNull();expect(lesson.interactiveContent?.id).toBe('synthetic-course');expect(lesson.interactiveContent?.evaluacion).toEqual({aprueba:4});expect(lesson.questions.every(q=>!('correct'in q))).toBe(true);
    await expect(saveInteractiveProgress(author,{lessonId,contentVersion})).rejects.toThrow(/vista previa/);
    const preview=await evaluateLesson(author,{lessonId,contentVersion,answers:passing});expect(preview.preview).toBe(true);
    expect(await db.select().from(courseEvaluationAttempts).where(eq(courseEvaluationAttempts.lessonId,lessonId))).toHaveLength(0);
  });
  it('rejects v1 reading bypass, invisible events, incomplete grading and stale versions',async()=>{
    await expect(saveReadingPosition(worker,{lessonId,contentVersion,pageIndex:2})).rejects.toThrow(/interactivo/);
    await expect(saveInteractiveProgress(worker,{lessonId,contentVersion,event:{screenId:'end',componentIndex:0,kind:'reveal',index:0}})).rejects.toThrow(/visible/);
    await expect(saveInteractiveProgress(worker,{lessonId,contentVersion,pageIndex:2})).rejects.toThrow();
    await expect(evaluateLesson(worker,{lessonId,contentVersion,answers:passing})).rejects.toThrow(/pantallas/);
    await expect(saveInteractiveProgress(worker,{lessonId,contentVersion:'0'.repeat(64)})).rejects.toThrow(/cambió/);
    await expect(evaluateLesson(worker,{lessonId,answers:passing})).rejects.toThrow(/cambió/);
  });
  it('enforces company, access close and ordered lessons/modules',async()=>{
    await expect(saveInteractiveProgress({...worker,companyId:otherCompanyId},{lessonId,contentVersion})).rejects.toThrow(/activa/);
    await db.update(courseModuleAccess).set({open:false}).where(and(eq(courseModuleAccess.companyId,companyId),eq(courseModuleAccess.moduleId,moduleId)));
    await expect(saveInteractiveProgress(worker,{lessonId,contentVersion})).rejects.toThrow(/cerró/);
    await db.update(courseModuleAccess).set({open:true}).where(and(eq(courseModuleAccess.companyId,companyId),eq(courseModuleAccess.moduleId,moduleId)));
    const next=await createCourseLesson(author,{moduleId,file:file('Segundo curso')});lessonIds.push(next.id);
    const view=await workerModule(worker,moduleId);const nextView=view.lessons.find(row=>row.id===next.id)!;
    await expect(saveInteractiveProgress(worker,{lessonId:next.id,contentVersion:nextView.contentVersion})).rejects.toThrow(/anterior/);
    const nextModule=await createCourseLesson(author,{moduleId:otherModuleId,file:file('Segundo módulo')});lessonIds.push(nextModule.id);
    await expect(workerModule(worker,otherModuleId)).rejects.toThrow(/anterior/);
  });
  it('serializes concurrent tabs without losing events and resumes current version',async()=>{
    await Promise.all([0,1].map(index=>saveInteractiveProgress(worker,{lessonId,contentVersion,event:{screenId:'cards',componentIndex:0,kind:'reveal',index}})));
    const result=await saveInteractiveProgress(worker,{lessonId,contentVersion,pageIndex:1});expect(result.completedScreens).toContain('cards');expect(result.activities.cards['0'].seen?.sort()).toEqual([0,1]);
    await saveInteractiveProgress(worker,{lessonId,contentVersion,pageIndex:2});
    const view=await workerModule(worker,moduleId);expect(view.resumeLessonId).toBe(lessonId);expect(view.lessons[0].interactiveProgress?.pageIndex).toBe(2);
  });
  it('requires valid option IDs, grades 3/5 fail then 4/5 pass; request retry is idempotent',async()=>{
    await expect(evaluateLesson(worker,{lessonId,contentVersion,answers:['evil',...passing.slice(1)]})).rejects.toThrow(/opciones válidas/);
    const requestId=randomUUID();const [a,b]=await Promise.all([0,1].map(()=>evaluateLesson(worker,{lessonId,contentVersion,answers:failThree,requestId})));expect(a).toEqual(b);expect(a.passed).toBe(false);
    const attempts=await db.select().from(courseEvaluationAttempts).where(eq(courseEvaluationAttempts.workerId,workerId));expect(attempts).toHaveLength(1);expect(attempts[0].attemptNumber).toBe(1);expect(attempts[0].completedScreens).toBe(2);
    await expect(evaluateLesson(worker,{lessonId,contentVersion,answers:passing,requestId})).rejects.toThrow(/otro intento/);
    const pass=await evaluateLesson(worker,{lessonId,contentVersion,answers:['0','1','2','3','1'],requestId:randomUUID()});expect(pass.passed).toBe(true);expect(pass.correct).toBe(4);
  });
  it('keeps approval immutable while logging later attempts and freezes certificate metadata',async()=>{
    const before=(await db.select().from(courseResults).where(and(eq(courseResults.workerId,workerId),eq(courseResults.lessonId,lessonId))))[0];
    const later=await evaluateLesson(worker,{lessonId,contentVersion,answers:failThree,requestId:randomUUID()});expect(later.alreadyPassed).toBe(true);expect(later.passed).toBe(true);
    const after=(await db.select().from(courseResults).where(and(eq(courseResults.workerId,workerId),eq(courseResults.lessonId,lessonId))))[0];expect(after).toEqual(before);
    const certificate=await certificateView(worker,'capacitacion',lessonId);expect(certificate.durationMin).toBe(15);expect(certificate.stages).toEqual(['Peligros']);expect(certificate.signatures).toHaveLength(2);
    const [lesson]=await db.select().from(courseLessons).where(eq(courseLessons.id,lessonId));const changed=JSON.parse(lesson.contentJson);changed.duracionMin=25;changed.titulo='Changed';
    await db.update(courseLessons).set({contentJson:JSON.stringify(changed),title:'Changed'}).where(eq(courseLessons.id,lessonId));expect((await certificateView(worker,'capacitacion',lessonId)).title).toBe(certificate.title);expect((await certificateView(worker,'capacitacion',lessonId)).durationMin).toBe(15);
    await db.update(courseLessons).set({contentJson:lesson.contentJson,title:lesson.title}).where(eq(courseLessons.id,lessonId));
  });
  it('issues an immutable mixed module certificate with v1=60 and v2 real durations',async()=>{
    const legacy=await createCourseLesson(author,{moduleId,file:{title:'Lectura v1 sintética',intro:'Contenido de lectura',preguntas:[{q:'Uno',orden:[{id:'a',text:'Sí'},{id:'b',text:'No'}],correct:'a'},{q:'Dos',orden:[{id:'a',text:'Sí'},{id:'b',text:'No'}],correct:'a'}]}});lessonIds.push(legacy.id);
    const view=await workerModule(worker,moduleId);const second=view.lessons.find(row=>row.id!==lessonId&&row.id!==legacy.id)!;
    for(const index of [0,1])await saveInteractiveProgress(worker,{lessonId:second.id,contentVersion:second.contentVersion,event:{screenId:'cards',componentIndex:0,kind:'reveal',index}});
    await saveInteractiveProgress(worker,{lessonId:second.id,contentVersion:second.contentVersion,pageIndex:1});await saveInteractiveProgress(worker,{lessonId:second.id,contentVersion:second.contentVersion,pageIndex:2});
    await evaluateLesson(worker,{lessonId:second.id,contentVersion:second.contentVersion,answers:passing,requestId:randomUUID()});
    const legacyView=view.lessons.find(row=>row.id===legacy.id)!;
    await saveReadingPosition(worker,{lessonId:legacy.id,contentVersion:legacyView.contentVersion,pageIndex:1});await evaluateLesson(worker,{lessonId:legacy.id,answers:['a','a']});
    const certificate=await certificateView(worker,'modulo',moduleId);expect(certificate.durationMin).toBe(90);expect(certificate.hours).toBe(1.5);expect(certificate.lines.map(row=>row.detail)).toEqual(['15 minutos','15 minutos','60 minutos']);
    expect((await certificateView(worker,'capacitacion',lessonId)).correct).toBe(4);expect((await certificateView(worker,'capacitacion',lessonId)).total).toBe(5);
  });
  it('preserves progress/attempts on retirement and permits reinstatement with the same identity',async()=>{
    const attemptsBefore=await db.select().from(courseEvaluationAttempts).where(eq(courseEvaluationAttempts.workerId,workerId));
    const progressBefore=await db.select().from(courseInteractiveProgress).where(eq(courseInteractiveProgress.workerId,workerId));
    await retireWorker(author,{workerId,confirmationCedula:worker.cedula,confirmationName:worker.name});
    try {
      await expect(saveInteractiveProgress(worker,{lessonId,contentVersion})).rejects.toThrow(/activa/);
      expect(await db.select().from(courseEvaluationAttempts).where(eq(courseEvaluationAttempts.workerId,workerId))).toEqual(attemptsBefore);
      expect(await db.select().from(courseInteractiveProgress).where(eq(courseInteractiveProgress.workerId,workerId))).toEqual(progressBefore);
    } finally { await reinstateWorker(author,{workerId,confirmationCedula:worker.cedula,confirmationName:worker.name}); }
    expect((await workerModule(worker,moduleId)).lessons[0].interactiveProgress?.pageIndex).toBe(2);
  });
  it('isolates module resources, validates imports and resolves fresh platform URLs',async()=>{
    const svg='<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="#ffffff"/></svg>';
    const asset=await uploadInteractiveAsset(author,{moduleId,name:'synthetic.svg',contentBase64:Buffer.from(svg).toString('base64'),contentType:'image/svg+xml'});expect(asset.url).toMatch(/^\/fresh\//);
    expect((await listInteractiveAssets(author,{moduleId})).assets.map(row=>row.name)).toEqual(expect.arrayContaining(['bodega.svg','synthetic.svg']));
    await expect(listInteractiveAssets({...author,companyId:otherCompanyId} as CourseActor,{moduleId})).rejects.toThrow();
    await expect(uploadInteractiveAsset(worker,{moduleId,name:'evil.svg',contentBase64:Buffer.from(svg).toString('base64'),contentType:'image/svg+xml'})).rejects.toThrow();
    const scene={...file(),pantallas:[{id:'scene',modulo:'stage',titulo:'Bodega',completa:'al_interactuar',componentes:[{tipo:'escena_interactiva',imagen:'asset:synthetic.svg',descripcionAccesible:'Bodega sintética.',puntos:[{id:'point',nombre:'Peligro',explicacion:'Hay peligro.',zona:{x:0,y:0,ancho:10,alto:10}}]}]}]};
    const imported=await createCourseLesson(author,{moduleId,file:scene});lessonIds.push(imported.id);
    await expect(createCourseLesson(author,{moduleId:otherModuleId,file:scene})).rejects.toThrow(/no existe/);
    expect((await workerModule(worker,moduleId)).lessons.find(row=>row.id===imported.id)?.assetUrls['synthetic.svg']).toMatch(/^\/fresh\//);
    expect((await interactiveActivityReport(author,{workerId,lessonId})).attempts).toHaveLength(3);
    await expect(interactiveActivityReport({...author,companyId:otherCompanyId} as CourseActor,{workerId})).rejects.toThrow();
  });
  it('archives instead of deleting a v2 lesson with only partial screen progress',async()=>{
    const partial=await saveInteractiveProgress(secondWorker,{lessonId,contentVersion,event:{screenId:'cards',componentIndex:0,kind:'reveal',index:0}});expect(partial.completedScreens).toHaveLength(0);
    expect((await removeCourseContent(author,{kind:'capacitacion',id:lessonId})).outcome).toBe('archived');
    expect(await db.select().from(courseInteractiveProgress).where(eq(courseInteractiveProgress.lessonId,lessonId))).toHaveLength(2);
    await expect(saveInteractiveProgress(secondWorker,{lessonId,contentVersion})).rejects.toThrow(/no encontrada/);
  });
});
