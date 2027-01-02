import { AsyncLocalStorage } from "node:async_hooks";
import { TRPCError } from "@trpc/server";
import type { TrpcContext } from "../_core/context";
import { assertCompanyAccess, assertProcessAccess } from "../_core/sessionScope";
import { getAnnualScope } from "./runtime";
import { hasRecoveredAnnualReadSessionInTest } from "./recoveredReadsTest";
import type { AnnualWorkspaceRecord } from "./store";
import type {
  processCharacterizations, processes, processParticipants, processResources,
  processParticipantCompetencies, payrollEmployees, participantWorkerAssignments,
  participantWorkerKpis, participantWorkerKpiValues,
} from "../../drizzle/schema";

type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];
export type LiveOwnerReadRows = {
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
type OwnerTable = "processParticipants" | "processResources";
type Owner = {
  table: OwnerTable; rowId: number; processId: number; characterizationId: number;
  referenceKind: "process" | "characterization"; expectedReference: number;
};
type View = { workspace: AnnualWorkspaceRecord; rows: LiveOwnerReadRows; owners: Owner[]; active: boolean };
const views = new AsyncLocalStorage<View | undefined>();
const tableNames = [
  "processCharacterizations", "processes", "processParticipants", "processResources",
  "processParticipantCompetencies", "payrollEmployees", "participantWorkerAssignments",
  "participantWorkerKpis", "participantWorkerKpiValues",
] as const;
function deny(message: string): never {
  throw new TRPCError({ code: "PRECONDITION_FAILED", message });
}
function sameWorkspace(a: AnnualWorkspaceRecord, b: AnnualWorkspaceRecord): boolean {
  return a.id === b.id && a.companyId === b.companyId && a.year === b.year &&
    a.sourceYear === b.sourceYear && a.storage === b.storage && a.status === b.status;
}

/** Called inside the resolved annual scope, before ACL/resolver execution.
 * The loader finishes its canonical lease/transaction before the operation starts:
 * normal mutations acquire their own existing write lease, never a retained read lease.
 * No TEST flag, public input or SQL guard enables this production view.
 */
export async function withRealAnnualOwnerReads<T>(workspace: AnnualWorkspaceRecord, operation: () => T): Promise<Awaited<T>> {
  // The private TEST lane already owns its reader and SQL tripwires.
  if (hasRecoveredAnnualReadSessionInTest()) return await operation();
  const scope = getAnnualScope()?.workspace;
  if (!scope || !sameWorkspace(scope, workspace)) deny("Lectura anual live sin alcance exacto.");
  if (workspace.year !== 2027 || workspace.sourceYear !== 2026 || workspace.storage !== "namespace") {
    return await views.run(undefined, operation);
  }
  const { loadRealOwnerLiveSnapshot } = await import("./ownerResolution");
  const snapshot = await loadRealOwnerLiveSnapshot(workspace);
  // No receipts: retain the original application flow, not an inferred recovery.
  if (!snapshot) return await views.run(undefined, operation);
  if (!sameWorkspace(snapshot.workspace, workspace)) deny("La identidad del workspace anual live cambió.");
  for (const table of tableNames) if (!snapshot.rows.has(table)) deny("Snapshot anual live incompleto.");
  const rows = Object.fromEntries(tableNames.map(table => [table, structuredClone(snapshot.rows.get(table)!)])) as LiveOwnerReadRows;
  const view: View = { workspace: structuredClone(snapshot.workspace), rows, owners: structuredClone(snapshot.owners), active: true };
  try { return await views.run(view, operation); }
  finally { view.active = false; }
}

/** Pure access to the request snapshot: no SQL or companyPermissions dependency. */
function currentView(): View | undefined {
  const view = views.getStore();
  if (!view) return undefined;
  const scope = getAnnualScope()?.workspace;
  if (!view.active || !scope || !sameWorkspace(scope, view.workspace)) deny("Lectura anual live expirada o fuera de su workspace.");
  return view;
}
function exactProcess(view: View, id: number) {
  const rows = view.rows.processes.filter(row => row.id === id);
  if (rows.length !== 1 || rows[0].companyId !== view.workspace.companyId) deny("Proceso anual live ausente, múltiple o ajeno.");
  return rows[0];
}
function exactCharacterization(view: View, id: number, kind: "process" | "characterization") {
  const rows = view.rows.processCharacterizations.filter(row => kind === "process" ? row.processId === id : row.id === id);
  if (rows.length !== 1) deny("Ficha anual live ausente o múltiple; no se selecciona la primera.");
  exactProcess(view, rows[0].processId);
  return rows[0];
}
function resolveRowOwner(view: View, table: OwnerTable, row: { id: number; processCharacterizationId: number }) {
  const explicit = view.owners.filter(owner => owner.table === table && owner.rowId === row.id);
  if (explicit.length > 1) deny("Propietario anual live duplicado.");
  let processId: number;
  let characterization: Row<typeof processCharacterizations>;
  if (explicit.length === 1) {
    const owner = explicit[0];
    if (row.processCharacterizationId !== owner.expectedReference) deny("Referencia de propietario anual live cambió.");
    processId = owner.processId;
    characterization = exactCharacterization(view, processId, "process");
    if (characterization.id !== owner.characterizationId ||
      owner.referenceKind === "process" && owner.expectedReference !== processId ||
      owner.referenceKind === "characterization" && owner.expectedReference !== characterization.id) {
      deny("Padres o tipo del propietario anual live no coinciden.");
    }
  } else {
    const chars = view.rows.processCharacterizations.filter(c => c.id === row.processCharacterizationId);
    const processes = view.rows.processes.filter(p => p.id === row.processCharacterizationId);
    if (chars.length > 1 || processes.length > 1 || (!chars.length && !processes.length) ||
      (chars.length && processes.length && chars[0].processId !== processes[0].id)) {
      deny("Referencia anual live sin propietario inequívoco.");
    }
    processId = chars.length ? chars[0].processId : processes[0].id;
    characterization = exactCharacterization(view, processId, "process");
    if (chars.length && chars[0].id !== characterization.id) deny("Ficha anual live no coincide con el padre exacto.");
  }
  return { process: exactProcess(view, processId), reference: row.processCharacterizationId, characterization };
}

/** Undefined only outside this lane; missing/ambiguous rows inside it fail closed. */
export function getLiveResolvedRowOwner(table: OwnerTable, rowId: number) {
  const view = currentView();
  if (!view) return undefined;
  const rows = view.rows[table].filter(row => row.id === rowId);
  if (rows.length !== 1) deny("Registro anual live ausente o múltiple.");
  return structuredClone(resolveRowOwner(view, table, rows[0]));
}
export function getLiveResolvedCharacterizationOwner(characterizationId: number) {
  const view = currentView();
  if (!view) return undefined;
  const characterization = exactCharacterization(view, characterizationId, "characterization");
  return structuredClone({ characterization, process: exactProcess(view, characterization.processId) });
}
export function getLiveProcessForAccess(processId: number) {
  const view = currentView();
  return view ? structuredClone(exactProcess(view, processId)) : undefined;
}

/** Same result shape as the private TEST helper. Characterization means exact ID.
 * The ordinary session ACL remains authoritative, including read/write grants.
 */
export function realProcessSelection(ctx: TrpcContext, id: number, kind: "process" | "characterization") {
  const view = currentView();
  if (!view) return undefined;
  assertCompanyAccess(ctx, view.workspace.companyId);
  const characterization = exactCharacterization(view, id, kind);
  const process = exactProcess(view, characterization.processId);
  assertProcessAccess(ctx, process.id);
  return structuredClone({
    characterization, process, rows: view.rows,
    participants: view.rows.processParticipants.filter(row => resolveRowOwner(view, "processParticipants", row).process.id === process.id),
    resources: view.rows.processResources.filter(row => resolveRowOwner(view, "processResources", row).process.id === process.id),
  });
}
export function realCompanySelection(ctx: TrpcContext, companyId: number) {
  const view = currentView();
  if (!view) return undefined;
  assertCompanyAccess(ctx, view.workspace.companyId);
  if (companyId !== view.workspace.companyId) deny("Empresa fuera de la lectura anual live.");
  if (ctx.user?.role !== "admin" && ctx.manager?.companyId !== companyId) {
    throw new TRPCError({ code: "FORBIDDEN", message: "La lectura gerencial anual requiere Gerencia de la empresa." });
  }
  for (const characterization of view.rows.processCharacterizations) exactCharacterization(view, characterization.processId, "process");
  for (const process of view.rows.processes) exactProcess(view, process.id);
  return structuredClone({ rows: view.rows, participants: view.rows.processParticipants.map(row => ({ row, processId: resolveRowOwner(view, "processParticipants", row).process.id })) });
}
