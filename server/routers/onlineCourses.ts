import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { publicProcedure, router } from "../_core/trpc";
import {
  actAsCompany,
  catalogOverview,
  certificateView,
  changeWorkerPassword,
  companyOverview,
  createCourseField,
  createCourseLesson,
  createCourseModule,
  removeCourseContent,
  evaluateLesson,
  saveReadingPosition,
  saveInteractiveProgress,
  uploadInteractiveAsset,
  listInteractiveAssets,
  interactiveActivityReport,
  exportCompanyCsv,
  loginCourse,
  logoutCourse,
  readCourseActor,
  registerWorker,
  retireWorker,
  reinstateWorker,
  resetWorkerPassword,
  searchLessons,
  setCompanyRegCode,
  setModuleAccess,
  setWorkerOverride,
  workerModule,
  workerTree,
  type CourseActor,
} from "../onlineCourses/service";

async function actorFrom(ctx: { req: Parameters<typeof readCourseActor>[0] }): Promise<CourseActor> {
  const actor = await readCourseActor(ctx.req);
  if (!actor) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Inicia sesión para continuar." });
  }
  return actor;
}

/** Company the general admin manages from the company panel. Ignored for every other role. */
const companyIdInput = z.number().int().positive().optional();

async function companyActorFrom(ctx: { req: Parameters<typeof readCourseActor>[0] }, companyId?: number): Promise<CourseActor> {
  return actAsCompany(await actorFrom(ctx), companyId);
}

const lessonFile = z.unknown();

const workerStatusInput = z.object({
  companyId: companyIdInput,
  workerId: z.number().int().positive(),
  confirmationCedula: z.string().min(1).max(32),
  confirmationName: z.string().min(1).max(100),
});

export const onlineCoursesRouter = router({
  whoami: publicProcedure.query(async ({ ctx }) => {
    const actor = await readCourseActor(ctx.req);
    if (!actor) return null;
    if (actor.role === "worker") return { role: actor.role, name: actor.name, cedula: actor.cedula };
    return { role: actor.role, name: actor.name };
  }),

  login: publicProcedure
    .input(z.object({ identificacion: z.string().min(1), password: z.string(), codigo: z.string().optional() }))
    .mutation(({ ctx, input }) => loginCourse(ctx.req, ctx.res, input)),

  register: publicProcedure
    .input(
      z.object({
        cedula: z.string(),
        nombre: z.string(),
        password: z.string(),
        codigo: z.string(),
        cargo: z.string().optional(),
        centro: z.string().optional(),
      })
    )
    .mutation(({ ctx, input }) => registerWorker(ctx.req, ctx.res, input)),

  logout: publicProcedure.mutation(({ ctx }) => logoutCourse(ctx.req, ctx.res)),

  changePassword: publicProcedure
    .input(z.object({ actual: z.string(), nueva: z.string() }))
    .mutation(async ({ ctx, input }) => changeWorkerPassword(await actorFrom(ctx), input)),

  tree: publicProcedure.query(async ({ ctx }) => workerTree(await actorFrom(ctx))),

  search: publicProcedure
    .input(z.object({ q: z.string() }))
    .query(async ({ ctx, input }) => searchLessons(await actorFrom(ctx), input.q)),

  module: publicProcedure
    .input(z.object({ moduleId: z.number().int() }))
    .query(async ({ ctx, input }) => workerModule(await actorFrom(ctx), input.moduleId)),

  saveReadingPosition: publicProcedure
    .input(z.object({ lessonId: z.number().int().positive(), contentVersion: z.string().regex(/^[a-f0-9]{64}$/), pageIndex: z.number().int().min(0).max(100000) }))
    .mutation(async ({ ctx, input }) => saveReadingPosition(await actorFrom(ctx), input)),

  saveInteractiveProgress: publicProcedure
    .input(z.object({
      lessonId: z.number().int().positive(), contentVersion: z.string().regex(/^[a-f0-9]{64}$/), pageIndex: z.number().int().min(0).max(100).optional(),
      event: z.object({ screenId: z.string().min(1).max(120), componentIndex: z.number().int().min(0).max(11), kind: z.enum(["reveal", "answer", "sequence", "activate", "point", "chart", "hint"]), index: z.number().int().min(0).max(100).optional(), questionIndex: z.number().int().min(0).max(4).optional(), pointId: z.string().min(1).max(120).optional() }).strict().optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => saveInteractiveProgress(await actorFrom(ctx), input)),

  uploadInteractiveAsset: publicProcedure
    .input(z.object({ companyId: companyIdInput, moduleId: z.number().int().positive(), name: z.string().min(1).max(100), contentBase64: z.string().min(1).max(204800), contentType: z.enum(["image/svg+xml", "image/png"]) }).strict())
    .mutation(async ({ ctx, input: { companyId, ...input } }) => uploadInteractiveAsset(await companyActorFrom(ctx, companyId), input)),

  listInteractiveAssets: publicProcedure
    .input(z.object({ companyId: companyIdInput, moduleId: z.number().int().positive() }).strict())
    .query(async ({ ctx, input: { companyId, ...input } }) => listInteractiveAssets(await companyActorFrom(ctx, companyId), input)),

  interactiveActivityReport: publicProcedure
    .input(z.object({ companyId: companyIdInput, workerId: z.number().int().positive().optional(), lessonId: z.number().int().positive().optional() }).strict().optional())
    .query(async ({ ctx, input }) => interactiveActivityReport(await companyActorFrom(ctx, input?.companyId), input || {})),

  evaluate: publicProcedure
    .input(z.object({ lessonId: z.number().int().positive(), answers: z.array(z.string().max(100)).max(100), contentVersion: z.string().regex(/^[a-f0-9]{64}$/).optional(), requestId: z.string().uuid().optional() }).strict())
    .mutation(async ({ ctx, input }) => evaluateLesson(await actorFrom(ctx), input)),

  certificate: publicProcedure
    .input(z.object({ kind: z.enum(["capacitacion", "modulo", "campo"]), id: z.number().int() }))
    .query(async ({ ctx, input }) => certificateView(await actorFrom(ctx), input.kind, input.id)),

  companyOverview: publicProcedure
    .input(z.object({ companyId: companyIdInput }).optional())
    .query(async ({ ctx, input }) => companyOverview(await companyActorFrom(ctx, input?.companyId))),

  setModuleAccess: publicProcedure
    .input(
      z.object({
        companyId: companyIdInput,
        moduleId: z.number().int(),
        open: z.boolean(),
        opensAt: z.string().nullable().optional(),
        closesAt: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input: { companyId, ...input } }) => setModuleAccess(await companyActorFrom(ctx, companyId), input)),

  setOverride: publicProcedure
    .input(
      z.object({
        companyId: companyIdInput,
        workerId: z.number().int(),
        moduleId: z.number().int(),
        value: z.enum(["abrir", "cerrar", "auto"]),
      })
    )
    .mutation(async ({ ctx, input: { companyId, ...input } }) => setWorkerOverride(await companyActorFrom(ctx, companyId), input)),

  setRegCode: publicProcedure
    .input(z.object({ companyId: companyIdInput, codigo: z.string() }))
    .mutation(async ({ ctx, input }) => setCompanyRegCode(await companyActorFrom(ctx, input.companyId), input.codigo)),

  resetWorkerPassword: publicProcedure
    .input(z.object({ companyId: companyIdInput, workerId: z.number().int(), password: z.string() }))
    .mutation(async ({ ctx, input: { companyId, ...input } }) => resetWorkerPassword(await companyActorFrom(ctx, companyId), input)),

  retireWorker: publicProcedure
    .input(workerStatusInput)
    .mutation(async ({ ctx, input: { companyId, ...input } }) => retireWorker(await companyActorFrom(ctx, companyId), input)),

  reinstateWorker: publicProcedure
    .input(workerStatusInput)
    .mutation(async ({ ctx, input: { companyId, ...input } }) => reinstateWorker(await companyActorFrom(ctx, companyId), input)),

  exportCsv: publicProcedure
    .input(z.object({ companyId: companyIdInput }).optional())
    .query(async ({ ctx, input }) => exportCompanyCsv(await companyActorFrom(ctx, input?.companyId))),

  createField: publicProcedure
    .input(z.object({ companyId: companyIdInput, name: z.string() }))
    .mutation(async ({ ctx, input }) => createCourseField(await companyActorFrom(ctx, input.companyId), input.name)),

  createModule: publicProcedure
    .input(z.object({ companyId: companyIdInput, fieldId: z.number().int(), name: z.string() }))
    .mutation(async ({ ctx, input: { companyId, ...input } }) => createCourseModule(await companyActorFrom(ctx, companyId), input)),

  createLesson: publicProcedure
    .input(z.object({ companyId: companyIdInput, moduleId: z.number().int(), file: lessonFile }))
    .mutation(async ({ ctx, input: { companyId, ...input } }) => createCourseLesson(await companyActorFrom(ctx, companyId), input)),

  removeContent: publicProcedure
    .input(z.object({ companyId: companyIdInput, kind: z.enum(["campo", "modulo", "capacitacion"]), id: z.number().int().positive() }))
    .mutation(async ({ ctx, input: { companyId, kind, id } }) => removeCourseContent(await companyActorFrom(ctx, companyId), { kind, id })),

  catalogOverview: publicProcedure.query(async ({ ctx }) => {
    const actor = await actorFrom(ctx);
    if (actor.role !== "platform_admin") {
      throw new TRPCError({ code: "FORBIDDEN", message: "Solo el administrador general." });
    }
    return catalogOverview(actor);
  }),
});
