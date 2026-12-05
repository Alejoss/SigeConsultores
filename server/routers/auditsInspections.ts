import { z } from "zod";
import { router, companyReadProcedure, companyProcedure, companyManagementProcedure  } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import { getDb } from "../db";
import { eq, and, asc, inArray } from "drizzle-orm";
import {
  managementSystems,
  managementSystemFiles,
  audits,
  auditFiles,
  inspections,
  inspectionFiles,
  operationalFindingTasks,
  operationalFindingBaselines,
  operationalFindings,
} from "../../drizzle/schema";
import { storagePut, storageGet, storageDelete } from "../storage";
import { randomUUID } from "crypto";
import { deleteFindingEvidenceFiles, deleteOperationalFindingLinks } from "../lib/operationalFindings";

// ─── SISTEMA DE GESTIÓN ───────────────────────────────────────────────────────

export const auditsInspectionsRouter = router({

  // ── Management Systems ──────────────────────────────────────────────────────

  /** Listar todos los sistemas de gestión de una empresa */
  listManagementSystems: companyReadProcedure
    .input(z.object({ companyId: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      return db
        .select()
        .from(managementSystems)
        .where(eq(managementSystems.companyId, input.companyId))
        .orderBy(asc(managementSystems.orderIndex));
    }),

  /** Crear un nuevo sistema de gestión */
  createManagementSystem: companyManagementProcedure
    .input(z.object({
      companyId: z.number(),
      systemName: z.string().default(""),
      certification: z.string().default(""),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const existing = await db
        .select({ id: managementSystems.id })
        .from(managementSystems)
        .where(eq(managementSystems.companyId, input.companyId));
      await db.insert(managementSystems).values({
        companyId: input.companyId,
        systemName: input.systemName,
        certification: input.certification,
        orderIndex: existing.length,
      });
      const inserted = await db
        .select()
        .from(managementSystems)
        .where(eq(managementSystems.companyId, input.companyId))
        .orderBy(asc(managementSystems.orderIndex));
      return inserted[inserted.length - 1];
    }),

  /** Actualizar un sistema de gestión (autosave) */
  updateManagementSystem: companyManagementProcedure
    .input(z.object({
      id: z.number(),
      companyId: z.number(),
      systemName: z.string().optional(),
      certification: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      await db
        .update(managementSystems)
        .set({
          ...(input.systemName !== undefined && { systemName: input.systemName }),
          ...(input.certification !== undefined && { certification: input.certification }),
        })
        .where(and(
          eq(managementSystems.id, input.id),
          eq(managementSystems.companyId, input.companyId)
        ));
      return { success: true };
    }),

  /** Eliminar un sistema de gestión */
  deleteManagementSystem: companyManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      // Eliminar archivos asociados
      const files = await db
        .select()
        .from(managementSystemFiles)
        .where(eq(managementSystemFiles.managementSystemId, input.id));
      for (const file of files) {
        try { await storageDelete(file.fileKey); } catch { /* ignorar */ }
      }
      await db.delete(managementSystemFiles).where(eq(managementSystemFiles.managementSystemId, input.id));
      await db.delete(managementSystems).where(and(
        eq(managementSystems.id, input.id),
        eq(managementSystems.companyId, input.companyId)
      ));
      return { success: true };
    }),

  /** Subir archivo (certificación o checklist) a un sistema de gestión */
  uploadManagementSystemFile: companyManagementProcedure
    .input(z.object({
      managementSystemId: z.number(),
      companyId: z.number(),
      fileType: z.enum(["certification", "checklist"]),
      fileName: z.string(),
      fileData: z.array(z.number()),
      mimeType: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const validTypes = [
        "application/pdf",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ];
      if (!validTypes.includes(input.mimeType)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Solo se permiten archivos PDF o Excel" });
      }
      const fileBuffer = Buffer.from(input.fileData);
      const requestedFileKey = `audits/${input.companyId}/management/${randomUUID()}-${input.fileName}`;
      const { url, key: fileKey } = await storagePut(requestedFileKey, fileBuffer, input.mimeType);
      await db.insert(managementSystemFiles).values({
        managementSystemId: input.managementSystemId,
        companyId: input.companyId,
        fileType: input.fileType,
        fileName: input.fileName,
        fileUrl: url,
        fileKey,
      });
      return { success: true, url };
    }),

  /** Listar archivos de un sistema de gestión con URLs frescas */
  listManagementSystemFiles: companyReadProcedure
    .input(z.object({
      managementSystemId: z.number(),
      companyId: z.number(),
      fileType: z.enum(["certification", "checklist"]),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const files = await db
        .select()
        .from(managementSystemFiles)
        .where(and(
          eq(managementSystemFiles.managementSystemId, input.managementSystemId),
          eq(managementSystemFiles.companyId, input.companyId),
          eq(managementSystemFiles.fileType, input.fileType)
        ));
      return Promise.all(files.map(async (f) => {
        try {
          const { url } = await storageGet(f.fileKey);
          return { ...f, fileUrl: url };
        } catch { return f; }
      }));
    }),

  /** Eliminar archivo de sistema de gestión */
  deleteManagementSystemFile: companyManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const [file] = await db.select().from(managementSystemFiles).where(eq(managementSystemFiles.id, input.id));
      if (!file) throw new TRPCError({ code: "NOT_FOUND", message: "Archivo no encontrado" });
      try { await storageDelete(file.fileKey); } catch { /* ignorar */ }
      await db.delete(managementSystemFiles).where(eq(managementSystemFiles.id, input.id));
      return { success: true };
    }),

  // ── Audits ──────────────────────────────────────────────────────────────────

  /** Listar auditorías de una empresa */
  listAudits: companyReadProcedure
    .input(z.object({ companyId: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select()
        .from(audits)
        .where(eq(audits.companyId, input.companyId))
        .orderBy(asc(audits.orderIndex));
      const details = await db
        .select({ sourceId: operationalFindings.sourceId, classification: operationalFindings.classification, completed: operationalFindings.completed })
        .from(operationalFindings)
        .where(and(eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, "audit")));
      const totals = new Map<number, Record<string, number>>();
      for (const detail of details) {
        const total = totals.get(detail.sourceId) || { findingsMajorNC: 0, findingsMinorNC: 0, findingsObservations: 0, findingsOM: 0, closuresMajorNC: 0, closuresMinorNC: 0, closuresObservations: 0, closuresOM: 0 };
        const suffix = detail.classification === "major_nc" ? "MajorNC" : detail.classification === "minor_nc" ? "MinorNC" : detail.classification === "observation" ? "Observations" : "OM";
        total[`findings${suffix}`] += 1;
        if (detail.completed) total[`closures${suffix}`] += 1;
        totals.set(detail.sourceId, total);
      }
      return rows.map(row => ({
        ...row,
        ...(totals.get(row.id) || { findingsMajorNC: 0, findingsMinorNC: 0, findingsObservations: 0, findingsOM: 0, closuresMajorNC: 0, closuresMinorNC: 0, closuresObservations: 0, closuresOM: 0 }),
      }));
    }),

  /** Crear nueva auditoría */
  createAudit: companyManagementProcedure
    .input(z.object({ companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const existing = await db
        .select({ id: audits.id })
        .from(audits)
        .where(eq(audits.companyId, input.companyId));
      await db.insert(audits).values({
        companyId: input.companyId,
        managementSystem: "",
        auditDate: "",
        auditType: "Interna",
        findingsObservations: 0,
        findingsMajorNC: 0,
        findingsMinorNC: 0,
        findingsOM: 0,
        closuresObservations: 0,
        closuresMajorNC: 0,
        closuresMinorNC: 0,
        closuresOM: 0,
        orderIndex: existing.length,
      });
      const all = await db
        .select()
        .from(audits)
        .where(eq(audits.companyId, input.companyId))
        .orderBy(asc(audits.orderIndex));
      return all[all.length - 1];
    }),

  /** Actualizar auditoría (autosave) */
  updateAudit: companyManagementProcedure
    .input(z.object({
      id: z.number(),
      companyId: z.number(),
      managementSystem: z.string().optional(),
      auditDate: z.string().optional(),
      auditType: z.enum(["Interna", "Externa"]).optional(),
    }).strict())
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const { id, companyId, ...fields } = input;
      const updateData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined) updateData[k] = v;
      }
      await db.update(audits).set(updateData).where(and(
        eq(audits.id, id),
        eq(audits.companyId, companyId)
      ));
      return { success: true };
    }),

  /** Eliminar auditoría */
  deleteAudit: companyManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const [source] = await db.select({ id: audits.id }).from(audits)
        .where(and(eq(audits.id, input.id), eq(audits.companyId, input.companyId))).limit(1);
      if (!source) throw new TRPCError({ code: "NOT_FOUND", message: "El origen no existe en esta empresa." });
      const evidenceKeys = await db.transaction(async tx => {
        const findings = await tx.select({ id: operationalFindings.id, sourceType: operationalFindings.sourceType }).from(operationalFindings).where(and(
          eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, "audit"), eq(operationalFindings.sourceId, input.id)
        ));
        const keys: string[] = [];
        for (const finding of findings) keys.push(...await deleteOperationalFindingLinks(tx, input.companyId, finding));
        if (findings.length) {
          await tx.delete(operationalFindingTasks).where(and(eq(operationalFindingTasks.companyId, input.companyId), inArray(operationalFindingTasks.findingId, findings.map(finding => finding.id))));
          await tx.delete(operationalFindings).where(and(eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, "audit"), eq(operationalFindings.sourceId, input.id)));
        }
        return keys;
      });
      await deleteFindingEvidenceFiles(evidenceKeys);
      const files = await db.select().from(auditFiles).where(and(eq(auditFiles.auditId, input.id), eq(auditFiles.companyId, input.companyId)));
      for (const file of files) {
        try { await storageDelete(file.fileKey); } catch { /* ignorar */ }
      }
      await db.delete(auditFiles).where(and(eq(auditFiles.auditId, input.id), eq(auditFiles.companyId, input.companyId)));
      await db.delete(operationalFindingBaselines).where(and(
        eq(operationalFindingBaselines.companyId, input.companyId),
        eq(operationalFindingBaselines.sourceType, "audit"),
        eq(operationalFindingBaselines.sourceId, input.id)
      ));
      await db.delete(audits).where(and(eq(audits.id, input.id), eq(audits.companyId, input.companyId)));
      return { success: true };
    }),

  /** Subir archivo de hallazgos de una auditoría */
  uploadAuditFile: companyManagementProcedure
    .input(z.object({
      auditId: z.number(),
      companyId: z.number(),
      fileName: z.string(),
      fileData: z.array(z.number()),
      mimeType: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const validTypes = [
        "application/pdf",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ];
      if (!validTypes.includes(input.mimeType)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Solo se permiten archivos PDF o Excel" });
      }
      const fileBuffer = Buffer.from(input.fileData);
      const requestedFileKey = `audits/${input.companyId}/audit-files/${randomUUID()}-${input.fileName}`;
      const { url, key: fileKey } = await storagePut(requestedFileKey, fileBuffer, input.mimeType);
      await db.insert(auditFiles).values({
        auditId: input.auditId,
        companyId: input.companyId,
        fileName: input.fileName,
        fileUrl: url,
        fileKey,
      });
      return { success: true, url };
    }),

  /** Listar archivos de hallazgos de una auditoría */
  listAuditFiles: companyReadProcedure
    .input(z.object({ auditId: z.number(), companyId: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const files = await db
        .select()
        .from(auditFiles)
        .where(and(eq(auditFiles.auditId, input.auditId), eq(auditFiles.companyId, input.companyId)));
      return Promise.all(files.map(async (f) => {
        try {
          const { url } = await storageGet(f.fileKey);
          return { ...f, fileUrl: url };
        } catch { return f; }
      }));
    }),

  /** Eliminar archivo de hallazgos de auditoría */
  deleteAuditFile: companyManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const [file] = await db.select().from(auditFiles).where(eq(auditFiles.id, input.id));
      if (!file) throw new TRPCError({ code: "NOT_FOUND", message: "Archivo no encontrado" });
      try { await storageDelete(file.fileKey); } catch { /* ignorar */ }
      await db.delete(auditFiles).where(eq(auditFiles.id, input.id));
      return { success: true };
    }),

  // ── Inspections ─────────────────────────────────────────────────────────────

  /** Listar inspecciones de una empresa */
  listInspections: companyReadProcedure
    .input(z.object({ companyId: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const rows = await db
        .select()
        .from(inspections)
        .where(eq(inspections.companyId, input.companyId))
        .orderBy(asc(inspections.orderIndex));
      const details = await db
        .select({ sourceId: operationalFindings.sourceId, completed: operationalFindings.completed })
        .from(operationalFindings)
        .where(and(eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, "inspection")));
      const totals = new Map<number, { findings: number; closures: number }>();
      for (const detail of details) {
        const total = totals.get(detail.sourceId) || { findings: 0, closures: 0 };
        total.findings += 1;
        if (detail.completed) total.closures += 1;
        totals.set(detail.sourceId, total);
      }
      return rows.map(row => ({ ...row, ...(totals.get(row.id) || { findings: 0, closures: 0 }) }));
    }),

  /** Crear nueva inspección */
  createInspection: companyManagementProcedure
    .input(z.object({ companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const existing = await db
        .select({ id: inspections.id })
        .from(inspections)
        .where(eq(inspections.companyId, input.companyId));
      await db.insert(inspections).values({
        companyId: input.companyId,
        managementSystem: "",
        inspectionDate: "",
        area: "",
        findings: 0,
        closures: 0,
        orderIndex: existing.length,
      });
      const all = await db
        .select()
        .from(inspections)
        .where(eq(inspections.companyId, input.companyId))
        .orderBy(asc(inspections.orderIndex));
      return all[all.length - 1];
    }),

  /** Actualizar inspección (autosave) */
  updateInspection: companyManagementProcedure
    .input(z.object({
      id: z.number(),
      companyId: z.number(),
      managementSystem: z.string().optional(),
      inspectionDate: z.string().optional(),
      area: z.string().optional(),
    }).strict())
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const { id, companyId, ...fields } = input;
      const updateData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined) updateData[k] = v;
      }
      await db.update(inspections).set(updateData).where(and(
        eq(inspections.id, id),
        eq(inspections.companyId, companyId)
      ));
      return { success: true };
    }),

  /** Eliminar inspección */
  deleteInspection: companyManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const [source] = await db.select({ id: inspections.id }).from(inspections)
        .where(and(eq(inspections.id, input.id), eq(inspections.companyId, input.companyId))).limit(1);
      if (!source) throw new TRPCError({ code: "NOT_FOUND", message: "El origen no existe en esta empresa." });
      const evidenceKeys = await db.transaction(async tx => {
        const findings = await tx.select({ id: operationalFindings.id, sourceType: operationalFindings.sourceType }).from(operationalFindings).where(and(
          eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, "inspection"), eq(operationalFindings.sourceId, input.id)
        ));
        const keys: string[] = [];
        for (const finding of findings) keys.push(...await deleteOperationalFindingLinks(tx, input.companyId, finding));
        if (findings.length) {
          await tx.delete(operationalFindingTasks).where(and(eq(operationalFindingTasks.companyId, input.companyId), inArray(operationalFindingTasks.findingId, findings.map(finding => finding.id))));
          await tx.delete(operationalFindings).where(and(eq(operationalFindings.companyId, input.companyId), eq(operationalFindings.sourceType, "inspection"), eq(operationalFindings.sourceId, input.id)));
        }
        return keys;
      });
      await deleteFindingEvidenceFiles(evidenceKeys);
      const files = await db.select().from(inspectionFiles).where(and(eq(inspectionFiles.inspectionId, input.id), eq(inspectionFiles.companyId, input.companyId)));
      for (const file of files) {
        try { await storageDelete(file.fileKey); } catch { /* ignorar */ }
      }
      await db.delete(inspectionFiles).where(and(eq(inspectionFiles.inspectionId, input.id), eq(inspectionFiles.companyId, input.companyId)));
      await db.delete(operationalFindingBaselines).where(and(
        eq(operationalFindingBaselines.companyId, input.companyId),
        eq(operationalFindingBaselines.sourceType, "inspection"),
        eq(operationalFindingBaselines.sourceId, input.id)
      ));
      await db.delete(inspections).where(and(eq(inspections.id, input.id), eq(inspections.companyId, input.companyId)));
      return { success: true };
    }),

  /** Subir archivo de hallazgos de una inspección */
  uploadInspectionFile: companyManagementProcedure
    .input(z.object({
      inspectionId: z.number(),
      companyId: z.number(),
      fileName: z.string(),
      fileData: z.array(z.number()),
      mimeType: z.string(),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const validTypes = [
        "application/pdf",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ];
      if (!validTypes.includes(input.mimeType)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Solo se permiten archivos PDF o Excel" });
      }
      const fileBuffer = Buffer.from(input.fileData);
      const requestedFileKey = `audits/${input.companyId}/inspection-files/${randomUUID()}-${input.fileName}`;
      const { url, key: fileKey } = await storagePut(requestedFileKey, fileBuffer, input.mimeType);
      await db.insert(inspectionFiles).values({
        inspectionId: input.inspectionId,
        companyId: input.companyId,
        fileName: input.fileName,
        fileUrl: url,
        fileKey,
      });
      return { success: true, url };
    }),

  /** Listar archivos de hallazgos de una inspección */
  listInspectionFiles: companyReadProcedure
    .input(z.object({ inspectionId: z.number(), companyId: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const files = await db
        .select()
        .from(inspectionFiles)
        .where(and(eq(inspectionFiles.inspectionId, input.inspectionId), eq(inspectionFiles.companyId, input.companyId)));
      return Promise.all(files.map(async (f) => {
        try {
          const { url } = await storageGet(f.fileKey);
          return { ...f, fileUrl: url };
        } catch { return f; }
      }));
    }),

  /** Eliminar archivo de hallazgos de inspección */
  deleteInspectionFile: companyManagementProcedure
    .input(z.object({ id: z.number(), companyId: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "DB no disponible" });
      const [file] = await db.select().from(inspectionFiles).where(eq(inspectionFiles.id, input.id));
      if (!file) throw new TRPCError({ code: "NOT_FOUND", message: "Archivo no encontrado" });
      try { await storageDelete(file.fileKey); } catch { /* ignorar */ }
      await db.delete(inspectionFiles).where(eq(inspectionFiles.id, input.id));
      return { success: true };
    }),
});
