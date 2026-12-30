import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAnnualWorkspace } from "@/contexts/AnnualWorkspaceContext";
import { useAnnualExitGuard } from "@/hooks/useAnnualExitGuard";
import { useManagerAuth } from "@/_core/hooks/useManagerAuth";
import { useAuth } from "@/_core/hooks/useAuth";
import { type AnnualStrategy } from "@/lib/annualWorkspace";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { AnnualHistoricalPendingPanel } from "@/components/AnnualHistoricalPendingPanel";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

const choices: Array<[keyof AnnualStrategy, string]> = [["purpose", "Propósito"], ["mission", "Misión"], ["vision", "Visión"], ["values", "Valores"], ["policy", "Política"], ["strategicObjectives", "Objetivos estratégicos"]];
const initial: AnnualStrategy = { purpose: true, mission: true, vision: true, values: true, policy: true, strategicObjectives: true };
export default function AnnualWorkspaces() {
  const { companyId, year } = useAnnualWorkspace();
  const [, navigate] = useLocation();
  const { isManagerLogin, isLoading: managerLoading } = useManagerAuth();
  const { user, loading } = useAuth();
  const canManage = !managerLoading && !loading && (isManagerLogin || user?.role === "admin");
  const [sourceYear, setSourceYear] = useState(year);
  const [newYear, setNewYear] = useState(Math.max(2027, year + 1));
  const [strategy, setStrategy] = useState<AnnualStrategy>(initial);
  const [detailYear, setDetailYear] = useState(year);
  const [confirmation, setConfirmation] = useState("");
  const [showClose, setShowClose] = useState(false);
  // Configuration choices are not business drafts. Creation only occurs after explicit submission.
  useAnnualExitGuard(() => true);
  const list = trpc.annualWorkspaces.list.useQuery({ companyId: companyId || 0 }, { enabled: Boolean(companyId), retry: false });
  const overview = trpc.annualWorkspaces.overview.useQuery({ companyId: companyId || 0, year: detailYear }, { enabled: Boolean(companyId), retry: false });
  // Cached query data is never an authorization to recover. Only an explicit refetch is reviewed.
  const review = trpc.annualWorkspaces.reviewPreparation.useQuery({ companyId: companyId || 0, year: newYear }, { enabled: false, retry: false, refetchOnWindowFocus: false });
  const [reviewedPreparation, setReviewedPreparation] = useState<NonNullable<typeof review.data> | null>(null);
  const [recoveryConfirmation, setRecoveryConfirmation] = useState("");
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const reviewVersion = useRef(0);
  const latestScope = useRef({ companyId, newYear, canManage });
  latestScope.current = { companyId, newYear, canManage };
  const utils = trpc.useUtils();
  const create = trpc.annualWorkspaces.create.useMutation();
  const recover = trpc.annualWorkspaces.recoverPreparation.useMutation();
  const incorporate = trpc.annualWorkspaces.incorporateProcess.useMutation();
  const close = trpc.annualWorkspaces.close.useMutation();
  const busy = create.isPending || recover.isPending || incorporate.isPending || close.isPending || review.isFetching || reviewing;
  const availableWorkspaces = list.data?.workspaces.filter(workspace => workspace.status === "open" || workspace.status === "closed");
  const preparation = reviewedPreparation?.companyId === companyId && reviewedPreparation.year === newYear ? reviewedPreparation : null;
  const canRecover = Boolean(preparation?.canRecover && preparation.blockers.length === 0 && preparation.proof);
  function clearReview() {
    reviewVersion.current += 1;
    setReviewedPreparation(null);
    setRecoveryConfirmation("");
    setReviewError(null);
    setReviewing(false);
  }
  useEffect(() => { clearReview(); }, [companyId, newYear, canManage]);
  const refresh = async () => { await utils.annualWorkspaces.invalidate(); };
  async function reviewPreparation() {
    if (!companyId || !canManage || busy || !Number.isInteger(newYear) || newYear < 2027 || newYear > 2100) return;
    clearReview();
    const version = reviewVersion.current;
    const requested = { companyId, year: newYear };
    const isCurrent = () => version === reviewVersion.current && latestScope.current.companyId === requested.companyId && latestScope.current.newYear === requested.year && latestScope.current.canManage;
    setReviewing(true);
    try {
      const result = await review.refetch();
      if (!isCurrent()) return;
      if (result.error) throw result.error;
      if (!result.data || result.data.companyId !== requested.companyId || result.data.year !== requested.year) {
        setReviewError("La revisión no corresponde a la empresa y al año solicitados. Revisa la preparación nuevamente.");
        return;
      }
      setReviewedPreparation(result.data);
    } catch (error) {
      if (isCurrent()) setReviewError(error instanceof Error ? error.message : "No se pudo revisar la preparación interrumpida. No se recuperó el año.");
    } finally {
      if (isCurrent()) setReviewing(false);
    }
  }
  async function recoverPreparation() {
    if (!companyId || !canManage || busy || !preparation || !canRecover || !preparation.proof || recoveryConfirmation !== `RECUPERAR ${newYear}`) return;
    const requested = preparation;
    const proof = preparation.proof;
    try {
      await recover.mutateAsync({ companyId: requested.companyId, year: requested.year, workspaceId: requested.workspaceId, sourceYear: requested.sourceYear, strategy: requested.strategy, proof, confirmation: recoveryConfirmation });
      clearReview();
      await refresh();
      if (latestScope.current.companyId === requested.companyId) setDetailYear(requested.year);
      toast.success(`Año ${requested.year} recuperado. Se conserva ${requested.sourceYear}; no se cerraron años ni se incorporaron procesos.`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo recuperar la preparación. No se borraron datos ni se incorporaron procesos."); }
  }
  async function createYear() {
    if (!companyId || !canManage || busy) return;
    try { await create.mutateAsync({ companyId, year: newYear, sourceYear, strategy }); clearReview(); await refresh(); setDetailYear(newYear); toast.success(`Año ${newYear} creado. El año ${sourceYear} permanece abierto si no estaba cerrado.`); }
    catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo crear el año. No se cambió la selección."); }
  }
  async function incorporateProcess(processId: number) {
    if (!companyId || !canManage || busy) return;
    try { await incorporate.mutateAsync({ companyId, year: detailYear, processId }); await refresh(); toast.success("Proceso incorporado. Los otros procesos mantienen su estado."); }
    catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo incorporar el proceso; revisa la aprobación y las decisiones."); }
  }
  async function closeYear() {
    if (!companyId || !canManage || confirmation !== `CERRAR ${detailYear}` || busy) return;
    try { await close.mutateAsync({ companyId, year: detailYear, confirmation }); setShowClose(false); setConfirmation(""); await refresh(); toast.success(`Año ${detailYear} cerrado en modo consulta.`); }
    catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo cerrar el año; se conserva su estado anterior."); }
  }
  return <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
    <header className="flex flex-wrap items-center gap-3"><Button variant="outline" onClick={() => navigate("/manager-dashboard")}>Volver</Button><div><h1 className="text-2xl font-bold text-slate-900">Gestionar años</h1><p className="mt-1 text-sm text-slate-600">La misma empresa, sus cuentas y accesos. Datos empresariales separados por año.</p></div></header>
    {(managerLoading || loading) ? <p>Cargando permisos…</p> : !canManage && <p role="alert" className="rounded-lg border p-4">Solo Gerencia o un administrador puede crear, recuperar, incorporar o cerrar años.</p>}
    {list.error && <p role="alert">No se pudieron cargar los años. <Button variant="outline" onClick={() => void list.refetch()}>Reintentar</Button></p>}
    <Card><CardHeader><CardTitle>Años disponibles</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2">{list.isLoading ? <p>Cargando…</p> : availableWorkspaces?.map(workspace => <Button key={workspace.id} variant={detailYear === workspace.year ? "default" : "outline"} onClick={() => { setDetailYear(workspace.year); setShowClose(false); setConfirmation(""); }} disabled={busy}>{workspace.year} · {workspace.status === "closed" ? "Cerrado" : "Abierto"}</Button>)}</CardContent></Card>
    {canManage && <Card><CardHeader><CardTitle>Crear un año sin cerrar el anterior</CardTitle></CardHeader><CardContent className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2"><div><Label htmlFor="new-year">Año nuevo</Label><Input id="new-year" type="number" min={2027} max={2100} value={newYear} onChange={event => { clearReview(); setNewYear(Number(event.target.value)); }} disabled={busy} /></div><div><Label htmlFor="source-year">Año de origen</Label><NativeSelect id="source-year" value={sourceYear} onChange={event => setSourceYear(Number(event.target.value))} disabled={busy}>{availableWorkspaces?.map(workspace => <option key={workspace.id} value={workspace.year}>{workspace.year}</option>)}</NativeSelect></div></div>
      <div><p className="mb-3 font-semibold">Estrategia: seis elecciones de conservación</p><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{choices.map(([key, label]) => <label key={key} className="flex items-center gap-3 rounded-lg border p-3"><Checkbox checked={strategy[key]} onCheckedChange={checked => setStrategy(previous => ({ ...previous, [key]: checked === true }))} disabled={busy} /><span>Conservar {label.toLowerCase()}</span></label>)}</div><p className="mt-3 text-sm text-slate-600">Una elección desmarcada deja ese contenido vacío en el destino. Las configuraciones que se conservan no trasladan mediciones ni avances del año anterior.</p></div>
      <p className="text-sm text-slate-600">El mapa, catálogo de procesos y puestos permanecen. Cada proceso se incorpora gradualmente después de su preparación y aprobación. Las capacitaciones históricas conservan sus hechos y procedencia; los cursos en línea siguen compartidos.</p>
      <Button disabled={busy || list.isLoading || Boolean(list.error) || !Number.isInteger(newYear) || newYear <= sourceYear || newYear > 2100 || Boolean(list.data?.workspaces.some(workspace => workspace.year === newYear))} onClick={() => void createYear()}>{create.isPending ? "Preparando año…" : `Crear ${newYear}`}</Button>
    </CardContent></Card>}
    {canManage && <Card className="border-amber-200"><CardHeader><CardTitle>Recuperación explícita de preparación interrumpida</CardTitle></CardHeader><CardContent className="space-y-4">
      <p className="text-sm text-slate-600">Revisar no recupera ni crea un año. La recuperación conserva 2026 y el año de origen: no borra datos, no cierra años y no incorpora procesos. Las decisiones guardadas no se sustituyen por las elecciones del formulario de creación.</p>
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || !companyId || !Number.isInteger(newYear) || newYear < 2027 || newYear > 2100} onClick={() => void reviewPreparation()}>{review.isFetching || reviewing ? `Revisando preparación ${newYear}…` : `Revisar preparación interrumpida ${newYear}`}</Button>{(preparation || reviewError || reviewing || review.isFetching) && <Button variant="outline" disabled={recover.isPending} onClick={clearReview}>Cancelar recuperación</Button>}</div>
      {reviewError && <p role="alert" className="text-sm text-red-700">{reviewError}</p>}
      {preparation && <div className="space-y-4" aria-label={`Revisión de preparación ${preparation.year}`}>
        <p className="font-semibold">Preparación de {preparation.year} · Año de origen guardado: {preparation.sourceYear}</p>
        <div><p className="mb-3 text-sm font-semibold">Seis decisiones guardadas · Solo lectura</p><dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{choices.map(([key, label]) => <div key={key} className="rounded-lg border p-3"><dt className="text-sm font-semibold">{label}</dt><dd className="text-sm">{preparation.strategy[key] ? "Conservar" : "No conservar · Vacío en el destino"}</dd></div>)}</dl></div>
        {preparation.blockers.length > 0 && <div role="alert" className="min-w-0 break-words rounded-lg border border-red-200 p-3 text-sm"><p className="font-semibold">Bloqueadores: no se puede recuperar</p><ul className="list-inside list-disc">{preparation.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul></div>}
        {!canRecover && preparation.blockers.length === 0 && <p role="alert" className="text-sm">Esta preparación no se puede recuperar con la revisión actual. No se modificó el año.</p>}
        {canRecover && <div role="group" aria-label="Confirmación de recuperación anual" className="space-y-3"><Label htmlFor="recovery-confirmation">Escribe exactamente RECUPERAR {preparation.year}</Label><Input id="recovery-confirmation" value={recoveryConfirmation} onChange={event => setRecoveryConfirmation(event.target.value)} disabled={busy} autoComplete="off" /><Button disabled={busy || recoveryConfirmation !== `RECUPERAR ${preparation.year}`} onClick={() => void recoverPreparation()}>{recover.isPending ? "Recuperando año…" : `Confirmar recuperación ${preparation.year}`}</Button></div>}
        {((preparation.ownershipConflicts ?? []).length > 0 || (preparation.ownershipConflictsTruncated ?? false)) && <section aria-label="Diagnóstico de propietario ambiguo" className="min-w-0 space-y-3">
          <div><h3 className="font-semibold text-slate-900">Propietario de caracterización ambiguo</h3><p className="mt-1 text-sm text-slate-600">Estas interpretaciones son candidatos, no asignaciones confirmadas. Este diagnóstico no cambia puestos ni procesos.</p></div>
          {(preparation.ownershipConflicts ?? []).map(conflict => <article key={`${conflict.table}:${conflict.recordId}`} className="min-w-0 space-y-3 break-words rounded-lg border border-amber-200 bg-amber-50/50 p-4">
            <header className="min-w-0 space-y-1"><h4 className="font-semibold">{conflict.table === "processParticipants" ? "Puesto" : "Recurso"} · {conflict.recordLabel ?? "Nombre no disponible: vínculo empresarial sin confirmar"}</h4><p className="text-sm text-slate-600">ID de registro: {conflict.recordId}</p>{conflict.referenceId !== null && <p className="text-sm text-slate-600">Referencia guardada: {conflict.referenceId}</p>}</header>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">{conflict.candidates.map((candidate, index) => <div key={`${candidate.kind}:${index}`} className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
              <h5 className="font-semibold text-slate-900">{candidate.kind === "characterization" ? "Como caracterización" : "Como referencia heredada de proceso"}</h5>
              {candidate.inSelectedCompany ? <div className="space-y-1"><p>Proceso: {candidate.processName ?? "Nombre no disponible"}</p><p>ID de proceso: {candidate.processId ?? "No disponible"}</p>{candidate.kind === "characterization" && candidate.characterizationId !== null && <p>ID de caracterización: {candidate.characterizationId}</p>}</div> : <p className="text-slate-600">Referencia fuera de la empresa seleccionada; datos ocultos</p>}
            </div>)}</div>
          </article>)}
          {(preparation.ownershipConflictsTruncated ?? false) && <p className="break-words rounded-lg border border-amber-200 p-3 text-sm text-amber-900">Diagnóstico limitado: hay más conflictos de propietario que los mostrados. El listado no es completo.</p>}
        </section>}
        <details className="min-w-0 rounded-lg border border-slate-200 p-3">
          <summary className="cursor-pointer break-words text-sm font-semibold text-slate-900">Inventario técnico · {preparation.presentTables.length} tablas presentes · {preparation.missingTables.length} tablas pendientes</summary>
          <p className="mt-3 text-sm text-slate-600">Solo se muestran nombres de tablas, no sus datos.</p>
          <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2"><div className="min-w-0 rounded-lg border p-3"><h3 className="text-sm font-semibold">Tablas presentes ({preparation.presentTables.length})</h3>{preparation.presentTables.length ? <ul className="break-words text-sm">{preparation.presentTables.map(table => <li key={table}>{table}</li>)}</ul> : <p className="text-sm">Ninguna</p>}</div><div className="min-w-0 rounded-lg border p-3"><h3 className="text-sm font-semibold">Tablas pendientes ({preparation.missingTables.length})</h3>{preparation.missingTables.length ? <ul className="break-words text-sm">{preparation.missingTables.map(table => <li key={table}>{table}</li>)}</ul> : <p className="text-sm">Ninguna</p>}</div></div>
        </details>
      </div>}
    </CardContent></Card>}
    <Card><CardHeader><CardTitle>Procesos de {detailYear}</CardTitle></CardHeader><CardContent className="space-y-4">
      {overview.isLoading ? <p>Cargando incorporación…</p> : overview.error ? <p role="alert">No se pudo obtener el estado de los procesos. <Button variant="outline" onClick={() => void overview.refetch()}>Reintentar</Button></p> : overview.data && <><p className="text-sm">{overview.data.incorporatedCount} de {overview.data.totalCount} procesos incorporados{overview.data.incorporatedCount < overview.data.totalCount ? " · Incorporación parcial" : ""}.</p><div className="space-y-3">{overview.data.processes.map(process => <div key={process.id} className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-semibold">{process.name}</p><Badge variant="outline" className="mt-1">{process.status === "incorporated" ? "Incorporado" : process.approved ? "Aprobado · Pendiente de incorporación" : "Pendiente de preparación o aprobación"}</Badge></div><div className="flex flex-wrap gap-2">{process.status !== "incorporated" && <Button variant="outline" size="sm" onClick={() => navigate(`/process-planning-cycles?companyId=${companyId}&processId=${process.id}&targetYear=${detailYear}`)}>Ver preparación</Button>}{canManage && process.status === "pending" && <Button size="sm" disabled={busy || !process.approved || overview.data?.workspace.status === "closed"} onClick={() => void incorporateProcess(process.id)}>{incorporate.isPending && incorporate.variables?.processId === process.id ? "Incorporando…" : "Incorporar aprobado"}</Button>}</div></div>)}</div>{overview.data.totalCount === 0 && <p>No hay procesos registrados para esta empresa.</p>}</>}
    </CardContent></Card>
    {!overview.isLoading && !overview.error && Boolean(overview.data?.historicalScalarReferences?.length) && <Card className="border-amber-200"><CardHeader><CardTitle>Referencias históricas pendientes</CardTitle></CardHeader><CardContent className="space-y-3"><p className="text-sm text-slate-600">Estos datos se conservan con sus identificadores originales. No impiden incorporar el resto del proceso, pero no crean puestos ni procesos activos y no resuelven una responsabilidad operativa.</p>{overview.data!.historicalScalarReferences.map(reference => <div key={`${reference.table}:${reference.childId}:${reference.column}`} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><p className="font-semibold">{reference.table === "processResources" ? "Recurso" : "Compromiso vinculado"} · ID {reference.childId}</p><p>{reference.parentTable === "processParticipants" ? "Puesto no disponible" : "Proceso no disponible"} · ID {reference.parentId}</p><p className="text-slate-600">Conservado desde {reference.sourceYear} · Sólo referencia histórica</p></div>)}</CardContent></Card>}
    <AnnualHistoricalPendingPanel companyId={companyId} year={detailYear} readOnly={!canManage || overview.isLoading || Boolean(overview.error) || overview.data?.workspace.status !== "open"} />
    {canManage && overview.data?.workspace.status === "open" && <Card className="border-amber-300"><CardHeader><CardTitle>Cierre explícito de {detailYear}</CardTitle></CardHeader><CardContent className="space-y-3"><p className="text-sm">Cerrar conserva el histórico en modo lectura e impide modificaciones en ese año. Crear otro año no realiza este cierre.</p>{!showClose ? <Button variant="outline" disabled={busy} onClick={() => setShowClose(true)}>Revisar cierre</Button> : <div role="group" aria-label="Confirmación de cierre anual" className="space-y-3"><Label htmlFor="close-confirmation">Escribe exactamente CERRAR {detailYear}</Label><Input id="close-confirmation" value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} /><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => { setShowClose(false); setConfirmation(""); }}>Cancelar</Button><Button variant="destructive" disabled={busy || confirmation !== `CERRAR ${detailYear}`} onClick={() => void closeYear()}>{close.isPending ? "Cerrando…" : `Confirmar cierre ${detailYear}`}</Button></div></div>}</CardContent></Card>}
  </main>;
}
