import { useAnnualExitGuard } from "@/hooks/useAnnualExitGuard";
import { useAnnualWorkspace } from "@/contexts/AnnualWorkspaceContext";
import { useRef, useState } from "react";
import { ChevronDown, ChevronUp, ClipboardCheck, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AdditionalFindingTask, SaveFeedback, TaskEditor, findingDateInput, useFindingDraft, type FindingTask, type FindingLinkedSource, type TaskDraft } from "@/components/OperationalFindingTask";
import { trpc } from "@/lib/trpc";

type SourceType = "audit" | "inspection";
type Classification = "major_nc" | "minor_nc" | "observation" | "improvement_opportunity";
type Finding = {
  id: number; classification: Classification; finding: string; closureTask: string;
  referenceResponsible: string | null; targetDate: Date | string | null; completed: boolean;
};
const classificationOptions: Array<{ value: Classification; label: string; tone: string }> = [
  { value: "major_nc", label: "No conformidad mayor", tone: "border-red-200 bg-red-50 text-red-800" },
  { value: "minor_nc", label: "No conformidad menor", tone: "border-orange-200 bg-orange-50 text-orange-800" },
  { value: "observation", label: "Observación", tone: "border-amber-200 bg-amber-50 text-amber-800" },
  { value: "improvement_opportunity", label: "Oportunidad de mejora", tone: "border-blue-200 bg-blue-50 text-blue-800" },
];
const emptyTask: TaskDraft = { closureTask: "", referenceResponsible: "", targetDate: "" };
const emptyFinding = { classification: "observation" as Classification, finding: "", ...emptyTask };
function toFindingDraft(value: Finding) {
  return { classification: value.classification, finding: value.finding, closureTask: value.closureTask,
    referenceResponsible: value.referenceResponsible || "", targetDate: findingDateInput(value.targetDate) };
}

function FindingCard({ companyId, sourceType, sourceId, value, onChanged, canManage }: {
  companyId: number; sourceType: SourceType; sourceId: number; value: Finding;
  onChanged: () => void | Promise<unknown>; canManage: boolean;
}) {
  const utils = trpc.useUtils();
  const linkedSourceType: FindingLinkedSource = sourceType === "audit" ? "audit_finding" : "inspection_finding";
  const tasks = trpc.operationalFindings.listTasks.useQuery({ companyId, findingId: value.id });
  const progress = trpc.linkedCommitments.listSourceProgress.useQuery({ companyId, sourceType: linkedSourceType, sourceId: value.id });
  const update = trpc.operationalFindings.update.useMutation();
  const remove = trpc.operationalFindings.delete.useMutation();
  const createTask = trpc.operationalFindings.createTask.useMutation();
  const busy = useRef(false);
  const [adding, setAdding] = useState(false);
  const [newTask, setNewTask] = useState<TaskDraft>(emptyTask);
  const newTaskDirty = useRef(false);
  const refresh = async () => {
    await Promise.all([
      utils.operationalFindings.listTasks.invalidate({ companyId, findingId: value.id }),
      utils.operationalFindings.list.invalidate({ companyId, sourceType, sourceId }),
    ]);
    await onChanged();
  };
  const autosave = useFindingDraft(toFindingDraft(value), async patch => {
    await update.mutateAsync({ id: value.id, companyId, ...patch });
    await refresh();
  }, canManage);
  useAnnualExitGuard(() => !busy.current && !newTaskDirty.current);
  const draft = autosave.draft;
  const classification = classificationOptions.find(option => option.value === draft.classification)!;
  const isInspection = sourceType === "inspection";
  const entries = tasks.data;
  const fulfilledTasks = entries?.filter(task => task.completed).length || 0;
  const allCompleted = Boolean(entries?.length && fulfilledTasks === entries.length);
  const original: FindingTask = {
    taskId: null, closureTask: draft.closureTask, referenceResponsible: draft.referenceResponsible,
    targetDate: draft.targetDate, completed: Boolean(progress.data?.total && progress.data.fulfilled === progress.data.total),
    total: progress.data?.total || 0, fulfilled: progress.data?.fulfilled || 0, processIds: progress.data?.processIds || [],
  };
  const submitTask = async () => {
    if (!canManage || busy.current || !newTask.closureTask.trim()) return;
    busy.current = true;
    try {
      if (!(await autosave.flush())) { toast.error("Reintente el guardado del hallazgo antes de añadir una tarea."); return; }
      await createTask.mutateAsync({ companyId, findingId: value.id, ...newTask });
      newTaskDirty.current = false;
      setNewTask(emptyTask);
      setAdding(false);
      await refresh();
      toast.success("Tarea adicional agregada");
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : "No se pudo añadir la tarea."); }
    finally { busy.current = false; }
  };
  const deleteFinding = async () => {
    if (!canManage || busy.current) return;
    if (!confirm("¿Eliminar este hallazgo? Si tiene procesos vinculados, también se retirará esa responsabilidad de cada proceso y sus evidencias asociadas.")) return;
    busy.current = true;
    try {
      if (!(await autosave.flush())) return;
      await remove.mutateAsync({ id: value.id, companyId });
      await utils.operationalFindings.list.invalidate({ companyId, sourceType, sourceId });
      await onChanged();
      toast.success("Hallazgo eliminado");
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : "No se pudo eliminar el hallazgo."); }
    finally { busy.current = false; }
  };
  return <article className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${isInspection ? "border-slate-200 bg-slate-50 text-slate-700" : classification.tone}`}>{isInspection ? "Hallazgo" : classification.label}</span>
      <div className="flex flex-wrap items-center gap-2">
        {tasks.error ? <span className="text-xs text-red-700">Cierre global no disponible</span> : tasks.isLoading ? <span className="text-xs text-slate-500">Cargando tareas...</span> : <>
          <span className="rounded-full bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800">Tareas cumplidas {fulfilledTasks} de {entries?.length || 0}</span>
          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${allCompleted ? "bg-teal-50 text-teal-800" : "bg-amber-50 text-amber-800"}`}>Cierre global: {allCompleted ? "Cumplido" : "Pendiente"}</span>
        </>}
        {canManage && <Button aria-label="Eliminar hallazgo" title="Eliminar hallazgo" size="sm" variant="ghost" disabled={remove.isPending || createTask.isPending} className="text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => void deleteFinding()}><Trash2 className="h-4 w-4" /></Button>}
      </div>
    </div>
    <fieldset disabled={!canManage || remove.isPending} className="min-w-0 disabled:opacity-70">
      {!isInspection && <label className="grid gap-1 text-sm font-medium text-slate-700">Clasificación
        <select value={draft.classification} onChange={event => autosave.change("classification", event.target.value as Classification)} className="h-10 rounded-md border border-slate-200 bg-white px-3 text-sm">
          {classificationOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>}
      <label className="mt-3 grid gap-1 text-sm font-medium text-slate-700">Texto del hallazgo
        <Textarea value={draft.finding} onChange={event => autosave.change("finding", event.target.value)} rows={3} placeholder="Describa el hallazgo identificado" />
      </label>
    </fieldset>
    <div className="mt-4 space-y-3">
      <TaskEditor companyId={companyId} findingId={value.id} sourceType={linkedSourceType} task={original} index={0} draft={draft} change={autosave.change} flush={autosave.flush} canManage={canManage} progressError={progress.error?.message} progressLoading={progress.isLoading} />
      <SaveFeedback status={autosave.status} error={autosave.error} retry={autosave.retry} />
      {tasks.error ? <div role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-700">No se pudieron cargar las tareas del hallazgo. {tasks.error.message}
        <Button className="ml-2" variant="outline" size="sm" onClick={() => void tasks.refetch()}>Reintentar tareas</Button>
      </div> : tasks.isLoading ? <p className="text-sm text-slate-500">Cargando tareas adicionales...</p> : entries?.filter(task => task.taskId !== null).map((task, index) =>
        <AdditionalFindingTask key={task.taskId} companyId={companyId} findingId={value.id} sourceType={linkedSourceType} task={task} index={index + 1} canManage={canManage} onChanged={refresh} flushFinding={autosave.flush} />)}
    </div>
    {canManage && (adding ? <div className="mt-3 rounded-lg border border-dashed border-blue-300 bg-blue-50/40 p-3">
      <h3 className="mb-3 text-sm font-semibold text-slate-800">Añadir tarea</h3>
      <fieldset disabled={createTask.isPending} className="min-w-0">
        <label className="grid gap-1 text-sm font-medium text-slate-700">Tarea para cerrar el hallazgo
          <Textarea value={newTask.closureTask} rows={2} onChange={event => { newTaskDirty.current = true; setNewTask(current => ({ ...current, closureTask: event.target.value })); }} />
        </label>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-medium text-slate-700">Responsable de referencia <span className="font-normal text-slate-400">(opcional)</span>
            <Input value={newTask.referenceResponsible} maxLength={255} onChange={event => { newTaskDirty.current = true; setNewTask(current => ({ ...current, referenceResponsible: event.target.value })); }} />
          </label>
          <label className="grid gap-1 text-sm font-medium text-slate-700">Fecha objetivo de cierre
            <Input type="date" value={newTask.targetDate} onChange={event => { newTaskDirty.current = true; setNewTask(current => ({ ...current, targetDate: event.target.value })); }} />
          </label>
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => { newTaskDirty.current = false; setNewTask(emptyTask); setAdding(false); }}>Cancelar</Button>
          <Button size="sm" disabled={!newTask.closureTask.trim() || createTask.isPending} onClick={() => void submitTask()}>{createTask.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Añadir tarea</Button>
        </div>
      </fieldset>
    </div> : <Button className="mt-3 h-auto min-h-9 w-full max-w-full whitespace-normal border-dashed border-blue-300 py-2 text-blue-700 hover:bg-blue-50 sm:w-auto" variant="outline" disabled={tasks.isLoading || Boolean(tasks.error) || remove.isPending} onClick={() => { if (!canManage) return; setNewTask({ ...emptyTask, targetDate: draft.targetDate }); setAdding(true); }}><Plus className="mr-1 h-4 w-4 shrink-0" /> Aumentar tareas para cerrar el hallazgo</Button>)}
  </article>;
}

export function OperationalFindingsPanel({ companyId, sourceType, sourceId, title = "Gestionar hallazgos", onSummaryChanged, canManage = true }: {
  companyId: number; sourceType: SourceType; sourceId: number; title?: string;
  onSummaryChanged: () => void | Promise<unknown>; canManage?: boolean;
}) {
  const annual = useAnnualWorkspace();
  const writable = canManage && !annual.closed && (!annual.companyId || annual.companyId === companyId);
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [newFinding, setNewFinding] = useState(emptyFinding);
  const newDirty = useRef(false);
  const creating = useRef(false);
  const { data = [], isLoading, error, refetch } = trpc.operationalFindings.list.useQuery({ companyId, sourceType, sourceId }, { enabled: expanded });
  const create = trpc.operationalFindings.create.useMutation();
  useAnnualExitGuard(() => !creating.current && !newDirty.current);
  const isInspection = sourceType === "inspection";
  const plural = data.length === 1 ? "hallazgo operativo" : "hallazgos operativos";
  const canCreate = newFinding.finding.trim().length > 0 && newFinding.closureTask.trim().length > 0;
  const entries = data as Finding[];
  const submitFinding = async () => {
    if (!writable || creating.current || !canCreate) return;
    creating.current = true;
    try {
      await create.mutateAsync({ companyId, sourceType, sourceId, ...newFinding });
      newDirty.current = false;
      setNewFinding(emptyFinding);
      setShowNew(false);
      await refetch();
      await onSummaryChanged();
      toast.success("Hallazgo agregado");
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : "No se pudo crear el hallazgo."); }
    finally { creating.current = false; }
  };
  return <div className="mt-3 min-w-0 rounded-xl border border-blue-100 bg-blue-50/40 p-2 sm:p-3" style={{ width: "min(100%, calc(100cqw - 20px))" }}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-sm font-semibold text-slate-800">{title}</p><p className="text-xs text-slate-500">{expanded ? error ? "Hallazgos no disponibles" : `${entries.length} ${plural}` : "Detalle, tareas de cierre y responsables por proceso"}</p></div>
      <Button size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal border-blue-300 py-2 text-blue-700 hover:bg-blue-100" onClick={() => { setOpened(true); setExpanded(value => !value); }}>
        <ClipboardCheck className="mr-1 h-4 w-4" />{expanded ? "Ocultar hallazgos" : title}{expanded ? <ChevronUp className="ml-1 h-4 w-4" /> : <ChevronDown className="ml-1 h-4 w-4" />}
      </Button>
    </div>
    {opened && <div className={`mt-4 space-y-3 ${expanded ? "" : "hidden"}`}>
      {error ? <div role="alert" className="rounded-lg border border-red-200 bg-white p-3 text-sm text-red-700">No se pudieron cargar los hallazgos. {error.message}<Button variant="outline" size="sm" className="ml-2" onClick={() => void refetch()}>Reintentar hallazgos</Button></div> : isLoading && !entries.length ? <div className="flex items-center gap-2 py-4 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Cargando hallazgos...</div> : entries.length === 0 ? <p className="rounded-lg border border-dashed border-blue-200 bg-white px-3 py-4 text-sm text-slate-500">Aún no hay hallazgos operativos. Los conteos históricos de la cabecera se conservarán cuando agregue el primero.</p> : entries.map(finding => <FindingCard key={finding.id} companyId={companyId} sourceType={sourceType} sourceId={sourceId} value={finding} canManage={writable} onChanged={onSummaryChanged} />)}
      {writable && (showNew ? <div className="rounded-xl border border-dashed border-blue-300 bg-white p-4">
        <p className="mb-3 text-sm font-semibold text-slate-800">Nuevo hallazgo</p>
        <fieldset disabled={create.isPending} className="min-w-0">
          <div className="grid gap-3 lg:grid-cols-2">
            {!isInspection && <label className="grid gap-1 text-sm font-medium text-slate-700">Clasificación
              <select value={newFinding.classification} onChange={event => { newDirty.current = true; setNewFinding(current => ({ ...current, classification: event.target.value as Classification })); }} className="h-10 rounded-md border border-slate-200 bg-white px-3 text-sm">{classificationOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            </label>}
            <label className={`grid gap-1 text-sm font-medium text-slate-700 ${isInspection ? "lg:col-span-2" : ""}`}>Fecha objetivo<Input type="date" value={newFinding.targetDate} onChange={event => { newDirty.current = true; setNewFinding(current => ({ ...current, targetDate: event.target.value })); }} /></label>
          </div>
          <label className="mt-3 grid gap-1 text-sm font-medium text-slate-700">Texto del hallazgo<Textarea value={newFinding.finding} onChange={event => { newDirty.current = true; setNewFinding(current => ({ ...current, finding: event.target.value })); }} rows={3} /></label>
          <label className="mt-3 grid gap-1 text-sm font-medium text-slate-700">Tarea para cierre<Textarea value={newFinding.closureTask} onChange={event => { newDirty.current = true; setNewFinding(current => ({ ...current, closureTask: event.target.value })); }} rows={2} /></label>
          <label className="mt-3 grid gap-1 text-sm font-medium text-slate-700">Responsable de referencia <span className="font-normal text-slate-400">(opcional)</span><Input value={newFinding.referenceResponsible} maxLength={255} onChange={event => { newDirty.current = true; setNewFinding(current => ({ ...current, referenceResponsible: event.target.value })); }} /></label>
          <div className="mt-4 flex justify-end gap-2"><Button variant="outline" size="sm" onClick={() => { newDirty.current = false; setNewFinding(emptyFinding); setShowNew(false); }}>Cancelar</Button><Button size="sm" disabled={!canCreate || create.isPending} onClick={() => void submitFinding()}>{create.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Crear hallazgo</Button></div>
        </fieldset>
      </div> : <Button variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal border-dashed border-blue-300 py-2 text-blue-700 hover:bg-blue-100" onClick={() => { if (writable) setShowNew(true); }}><Plus className="mr-1 h-4 w-4 shrink-0" /> Agregar hallazgo operativo</Button>)}
    </div>}
  </div>;
}
