import { z } from "zod";
import { companyProcedure, router } from "../_core/trpc";
import {
  acknowledgeReport,
  listOperationalReports,
  listReportAssignableProcesses,
  saveReportDraft,
  sendReport,
  updateReportAttention,
  uploadReportFile,
} from "../lib/operationalReports";
import { REPORT_MAX_FILE_BYTES } from "../lib/operationalReportRules";
const base = z.object({
  companyId: z.number().int().positive(),
  processId: z.number().int().positive(),
});
const identity = base.extend({
  id: z.number().int().positive(),
  expectedVersion: z.number().int().positive(),
});
const date = z.string().max(10);
export const operationalReportsRouter = router({
  listSent: companyProcedure
    .input(base)
    .query(({ ctx, input }) => listOperationalReports(ctx, input, "sent")),
  listReceived: companyProcedure
    .input(base)
    .query(({ ctx, input }) => listOperationalReports(ctx, input, "received")),
  listAssignableProcesses: companyProcedure
    .input(base)
    .query(({ ctx, input }) => listReportAssignableProcesses(ctx, input)),
  saveDraft: companyProcedure
    .input(
      base.extend({
        id: z.number().int().positive().optional(),
        expectedVersion: z.number().int().positive().optional(),
        clientKey: z.string().min(1).max(64),
        title: z.string().max(255),
        description: z.string().max(16000),
        location: z.string().max(255),
        priority: z.enum(["normal", "urgent"]),
        responsibleProcessId: z.number().int().positive().nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) => saveReportDraft(ctx, input)),
  send: companyProcedure
    .input(identity)
    .mutation(({ ctx, input }) => sendReport(ctx, input)),
  acknowledge: companyProcedure
    .input(identity)
    .mutation(({ ctx, input }) => acknowledgeReport(ctx, input)),
  updateAttention: companyProcedure
    .input(
      identity.extend({
        visitDate: date.optional(),
        estimatedSolutionDate: date.optional(),
        note: z.string().max(8000).optional(),
        resolved: z.boolean().optional(),
        clientEventKey: z.string().min(1).max(64).optional(),
      })
    )
    .mutation(({ ctx, input }) => updateReportAttention(ctx, input)),
  uploadFile: companyProcedure
    .input(
      base.extend({
        id: z.number().int().positive(),
        fileName: z
          .string()
          .min(1)
          .max(255)
          .refine(v => !/[\x00-\x1f/\\]/.test(v), "Nombre de archivo inválido"),
        mimeType: z.enum([
          "image/jpeg",
          "image/png",
          "image/webp",
          "application/pdf",
        ]),
        fileBase64: z
          .string()
          .min(1)
          .max(Math.ceil(REPORT_MAX_FILE_BYTES / 3) * 4),
      })
    )
    .mutation(({ ctx, input }) => uploadReportFile(ctx, input)),
});
