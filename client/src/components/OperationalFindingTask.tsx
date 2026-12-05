import { useEffect, useRef, useState } from "react";
import { Link2, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ProcessLinkDialog } from "@/components/ProcessLinkDialog";
import { SourceEvidenceButton } from "@/components/SourceEvidenceButton";
import { useStrategicAutosave } from "@/hooks/useStrategicAutosave";
import { useAnnualExitGuard } from "@/hooks/useAnnualExitGuard";
import { trpc } from "@/lib/trpc";

export type FindingTask = {
  taskId: number | null;
  closureTask: string;
  referenceResponsible: string | null;
  targetDate: Date | string | null;
  completed: boolean;
  total: number;
  fulfilled: number;
  processIds: number[];
};
export type TaskDraft = { closureTask: string; referenceResponsible: string; targetDate: string };
export type FindingLinkedSource = "audit_finding" | "inspection_finding";
export function findingDateInput(value: Date | string | null) {
  return !value ? "" : typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

/** Keep edited fields protected until the server acknowledges their exact values.
 * Serial writes and annual navigation share the same queue (never a second mutation).
 */
export function useFindingDraft<T extends Record<string, unknown>>(
  remote: T,
  save: (patch: Partial<T>) => Promise<unknown>,
  canManage: boolean,
) {
  const [draft, setDraft] = useState(remote);
  const local = useRef(remote);
  const dirty = useRef(new Set<keyof T>());
  const acknowledged = useRef<Partial<T>>({});
  const patch = useRef<Partial<T>>({});
  const permitted = useRef(canManage);
  permitted.current = canManage;
  const valid = (next: Partial<T>) =>
    !("closureTask" in next && !String(next.closureTask).trim()) &&
    !("finding" in next && !String(next.finding).trim()) &&
    !("referenceResponsible" in next && String(next.referenceResponsible ?? "").length > 255) &&
    !("targetDate" in next && next.targetDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(next.targetDate)));
  const autosave = useStrategicAutosave(async (next: Partial<T>) => {
    if (!permitted.current) throw new Error("No se permite guardar en modo de solo consulta o año cerrado.");
    if (!valid(next)) throw new Error("Conservamos el borrador. Complete el texto obligatorio y revise responsable y fecha.");
    await save(next);
    acknowledged.current = { ...acknowledged.current, ...next };
  }, 500);
  const remoteKey = JSON.stringify(remote);
  useEffect(() => {
    const next = { ...remote };
    for (const field of Array.from(dirty.current)) {
      if (Object.is(remote[field], local.current[field]) && Object.is(acknowledged.current[field], local.current[field])) {
        dirty.current.delete(field);
        delete patch.current[field];
      } else Object.assign(next, { [field]: local.current[field] });
    }
    local.current = next;
    setDraft(next);
  }, [remoteKey, autosave.status]);
  const change = <K extends keyof T>(field: K, value: T[K]) => {
    if (!canManage) return;
    local.current = { ...local.current, [field]: value };
    setDraft(local.current);
    dirty.current.add(field);
    patch.current = { ...patch.current, [field]: value };
    autosave.schedule({ ...patch.current });
  };
  return { draft, change, ...autosave };
}

export function TaskEditor({
  companyId, findingId, sourceType, task, index, draft, change, flush, canManage,
  progressError, progressLoading = false, onDelete, deleting = false,
}: {
  companyId: number;
  findingId: number;
  sourceType: FindingLinkedSource;
  task: FindingTask;
  index: number;
  draft: TaskDraft;
  change: <K extends keyof TaskDraft>(field: K, value: TaskDraft[K]) => void;
  flush: () => Promise<boolean>;
  canManage: boolean;
  progressError?: string;
  progressLoading?: boolean;
  onDelete?: () => Promise<unknown>;
  deleting?: boolean;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const utils = trpc.useUtils();
  const hasLinks = task.total > 0;
  const openLinks = async () => {
    if (!canManage || openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    try {
      if (!(await flush())) { toast.error("El guardado sigue pendiente o falló. Conservamos tus cambios; reintenta antes de vincular."); return; }
      setLinkOpen(true);
    } finally { openingRef.current = false; setOpening(false); }
  };
  const deleteTask = async () => {
    if (!canManage || !onDelete || deleting || openingRef.current) return;
    if (!confirm("¿Eliminar esta tarea adicional? También se retirará esa responsabilidad de cada proceso vinculado y sus evidencias asociadas. El hallazgo y su tarea original se conservarán.")) return;
    if (await flush()) await onDelete();
  };
  return <section aria-label={`Tarea ${index + 1}`} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50/50 p-2 sm:p-3">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-slate-800">Tarea {index + 1}{task.taskId === null ? " · Original" : ""}</h3>
      {onDelete && <Button aria-label={`Eliminar tarea ${index + 1}`} title={`Eliminar tarea ${index + 1}`} variant="ghost" size="sm" disabled={!canManage || deleting || opening} className="text-red-600 hover:bg-red-50" onClick={() => void deleteTask()}><Trash2 className="h-4 w-4" /></Button>}
    </div>
    <fieldset disabled={!canManage || deleting} className="min-w-0 disabled:opacity-70">
      <label className="grid gap-1 text-sm font-medium text-slate-700">Tarea para cerrar el hallazgo
        <Textarea value={draft.closureTask} onChange={event => change("closureTask", event.target.value)} rows={2} placeholder="Defina la acción correctiva o de mejora" />
      </label>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm font-medium text-slate-700">Responsable de referencia <span className="font-normal text-slate-400">(opcional)</span>
          <Input value={draft.referenceResponsible} onChange={event => change("referenceResponsible", event.target.value)} placeholder="Nombre o cargo" maxLength={255} />
        </label>
        <label className="grid gap-1 text-sm font-medium text-slate-700">Fecha objetivo de cierre
          <Input type="date" value={draft.targetDate} onChange={event => change("targetDate", event.target.value)} />
        </label>
      </div>
    </fieldset>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <span className={`rounded-md border px-3 py-2 text-sm font-medium ${hasLinks ? "border-teal-200 bg-teal-50 text-teal-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
        {progressError ? "Progreso no disponible" : progressLoading ? "Cargando progreso..." : hasLinks ? `Procesos: ${task.fulfilled} de ${task.total} cumplidos` : "Pendiente de vincular"}
      </span>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!canManage || opening || deleting || progressLoading || Boolean(progressError)} className="border-teal-300 text-teal-800 hover:bg-teal-50" onClick={() => void openLinks()}>
          {opening ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Link2 className="mr-1 h-4 w-4" />} Vincular
        </Button>
        {hasLinks && <SourceEvidenceButton companyId={companyId} sourceType={sourceType} sourceId={findingId} taskId={task.taskId ?? undefined} compact />}
      </div>
    </div>
    {progressError && <p role="alert" className="mt-2 text-xs text-red-700">No se pudo cargar el progreso. {progressError}</p>}
    <p className={`mt-2 text-xs ${hasLinks ? "text-teal-800" : "text-amber-800"}`}>
      {hasLinks ? "El cierre se confirma desde el proceso responsable vinculado y actualiza automáticamente el indicador." : "Para cerrar este hallazgo, seleccione Vincular y asígnelo al proceso responsable."}
    </p>
    {linkOpen && <ProcessLinkDialog companyId={companyId} sourceType={sourceType} sourceId={findingId} taskId={task.taskId ?? undefined} title={draft.closureTask || "Cierre de hallazgo"} canManage={canManage} onClose={() => setLinkOpen(false)} onLinked={async () => { await utils.linkedCommitments.listByProcess.invalidate({ companyId }); }} />}
  </section>;
}

export function SaveFeedback({ status, error, retry }: { status: string; error: string | null; retry: () => void }) {
  return error ? <div role="alert" className="mt-2 text-sm text-red-700">{error} <Button size="sm" variant="outline" onClick={retry}>Reintentar guardado</Button></div> : <p role="status" className="mt-2 text-xs text-slate-500">{status === "saving" ? "Guardando..." : status === "pending" ? "Cambios pendientes..." : status === "saved" ? "Cambios guardados" : ""}</p>;
}

export function AdditionalFindingTask({ companyId, findingId, sourceType, task, index, canManage, onChanged, flushFinding }: {
  companyId: number; findingId: number; sourceType: FindingLinkedSource; task: FindingTask; index: number; canManage: boolean;
  onChanged: () => Promise<unknown>; flushFinding: () => Promise<boolean>;
}) {
  const update = trpc.operationalFindings.updateTask.useMutation();
  const remove = trpc.operationalFindings.deleteTask.useMutation();
  const autosave = useFindingDraft({ closureTask: task.closureTask, referenceResponsible: task.referenceResponsible || "", targetDate: findingDateInput(task.targetDate) }, async patch => {
    await update.mutateAsync({ companyId, findingId, taskId: task.taskId!, ...patch });
    await onChanged();
  }, canManage);
  const deletion = useRef(false);
  useAnnualExitGuard(() => !deletion.current);
  return <div>
    <TaskEditor companyId={companyId} findingId={findingId} sourceType={sourceType} task={task} index={index} canManage={canManage}
      draft={autosave.draft} change={autosave.change} flush={async () => (await flushFinding()) && (await autosave.flush())} deleting={remove.isPending}
      onDelete={async () => {
        if (!canManage || deletion.current) return;
        deletion.current = true;
        try { await remove.mutateAsync({ companyId, findingId, taskId: task.taskId! }); await onChanged(); toast.success("Tarea adicional eliminada"); }
        catch (cause) { toast.error(cause instanceof Error ? cause.message : "No se pudo eliminar la tarea."); }
        finally { deletion.current = false; }
      }} />
    <SaveFeedback status={autosave.status} error={autosave.error} retry={autosave.retry} />
  </div>;
}
