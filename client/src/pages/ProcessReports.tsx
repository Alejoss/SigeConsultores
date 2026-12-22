import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Plus, Send } from "lucide-react";
import DashboardLayout from "@/components/DashboardLayout";
import { ProcessQuickNavigation } from "@/components/ProcessQuickNavigation";
import { OperationalReportCard } from "@/components/OperationalReportCard";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAnnualWorkspace } from "@/contexts/AnnualWorkspaceContext";
import { useTeamAccessState } from "@/contexts/TeamAccessContext";
import { useAnnualExitGuard } from "@/hooks/useAnnualExitGuard";
import { flushAnnualExitGuards } from "@/lib/annualNavigation";
import {
  getCompanyIdFromSession,
  getProcessIdFromSession,
} from "@/lib/sessionScope";
import { getProcessCharacterizationHref } from "@/lib/processQuickNavigation";
import { ReportSaveQueue, reportFileBase64 } from "@/lib/reportSaveQueue";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import type { OperationalReport } from "@shared/operationalReports";

type DraftFields = {
  title: string;
  description: string;
  location: string;
  priority: "normal" | "urgent";
  responsibleProcessId: number | null;
};
export function ReportDraftEditor({
  companyId,
  processId,
  initial,
  destinations,
  onSent,
  onRefresh,
}: {
  companyId: number;
  processId: number;
  initial?: OperationalReport;
  destinations: { id: number; name: string }[];
  onSent: () => void;
  onRefresh: (activeId?: number) => unknown;
}) {
  const original: DraftFields = {
    title: initial?.title || "",
    description: initial?.description || "",
    location: initial?.location || "",
    priority: initial?.priority || "normal",
    responsibleProcessId: initial?.responsibleProcessId ?? null,
  };
  const [fields, setFields] = useState(original);
  const draft = useRef(original);
  const persisted = useRef(initial ? JSON.stringify(original) : "");
  const current = useRef(initial);
  const clientKey = useRef(initial?.clientKey || crypto.randomUUID());
  const queue = useRef(new ReportSaveQueue());
  const file = useRef<File | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const sendLock = useRef(false);
  const [pendingFileName, setPendingFileName] = useState("");
  const [savedFiles, setSavedFiles] = useState(initial?.files || []);
  const [savedAt, setSavedAt] = useState("");
  const save = trpc.operationalReports.saveDraft.useMutation();
  const send = trpc.operationalReports.send.useMutation();
  const upload = trpc.operationalReports.uploadFile.useMutation();
  const utils = trpc.useUtils();
  const scope = { companyId, processId };
  const annual = useAnnualWorkspace();
  const team = useTeamAccessState();
  const readOnly =
    annual.closed ||
    (team.isProcessLeader && (team.readOnly || team.isChecking)) ||
    Boolean(initial && !initial.canEditDraft);
  async function flush() {
    clearTimeout(timer.current);
    if (readOnly)
      return (
        persisted.current === JSON.stringify(draft.current) && !file.current
      );
    setSaving(true);
    const ok = await queue.current.enqueue(async () => {
      try {
        while (persisted.current !== JSON.stringify(draft.current)) {
          const snapshot = { ...draft.current };
          const next = await save.mutateAsync({
            ...scope,
            ...snapshot,
            clientKey: clientKey.current,
            id: current.current?.id,
            expectedVersion: current.current?.version,
          });
          current.current = next as OperationalReport;
          persisted.current = JSON.stringify(snapshot);
          setSavedAt(new Date().toLocaleTimeString("es-EC"));
        }
        if (file.current) {
          const selected = file.current;
          await upload.mutateAsync({
            ...scope,
            id: current.current!.id,
            fileName: selected.name,
            mimeType: selected.type as
              | "image/jpeg"
              | "image/png"
              | "image/webp"
              | "application/pdf",
            fileBase64: await reportFileBase64(selected),
          });
          const fresh = await utils.operationalReports.listSent.fetch(scope);
          const next = fresh.find(r => r.id === current.current?.id);
          if (next) {
            current.current = next as OperationalReport;
            setSavedFiles(next.files);
          }
          if (file.current === selected) {
            file.current = null;
            setPendingFileName("");
          }
        }
        setError("");
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : "No se pudo guardar. Tu texto sigue aquí."
        );
        throw e;
      }
    });
    setSaving(queue.current.pending > 0);
    if (ok) void onRefresh(current.current?.id);
    return ok;
  }
  useAnnualExitGuard(flush);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (
        persisted.current !== JSON.stringify(draft.current) ||
        queue.current.pending ||
        file.current
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("beforeunload", guard);
    };
  }, []);
  function change<K extends keyof DraftFields>(key: K, value: DraftFields[K]) {
    draft.current = { ...draft.current, [key]: value };
    setFields(draft.current);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void flush();
    }, 800);
  }
  async function submit() {
    if (readOnly || sendLock.current) return;
    sendLock.current = true;
    setSending(true);
    try {
      if (!(await flush()) || !current.current) return;
      await send.mutateAsync({
        ...scope,
        id: current.current.id,
        expectedVersion: current.current.version,
      });
      toast.success(
        "Reporte vinculado y enviado. El área responsable lo verá en Compromisos vinculados."
      );
      onSent();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "No se pudo enviar. Tu borrador permanece guardado."
      );
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }
  async function refreshVersion() {
    const fresh = await utils.operationalReports.listSent.fetch(scope);
    const next = fresh.find(r => r.id === current.current?.id);
    if (next?.status !== "draft") {
      setError("El reporte ya fue enviado. No se sobrescribió tu texto local.");
      return;
    }
    if (next) {
      current.current = next as OperationalReport;
      setSavedFiles(next.files);
      setError("");
    }
  }
  return (
    <Card className="overflow-hidden border-teal-200">
      <div className="border-b border-teal-100 bg-teal-50 px-5 py-4">
        <h2 className="font-semibold text-teal-900">
          {initial ? "Editar borrador" : "Nuevo reporte"}
        </h2>
        <p className="mt-1 text-sm text-teal-800">
          El borrador se guarda automáticamente. Solo se envía al pulsar
          Vincular y enviar.
        </p>
      </div>
      <CardContent className="space-y-4 p-5">
        <label className="block space-y-1 text-sm font-medium">
          Asunto
          <Input
            aria-label="Asunto"
            value={fields.title}
            maxLength={255}
            disabled={readOnly || sending}
            onChange={event => change("title", event.target.value)}
            placeholder="Ej.: Reparar tomacorriente del área legal"
          />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          Descripción del requerimiento
          <Textarea
            aria-label="Descripción del requerimiento"
            value={fields.description}
            maxLength={16000}
            rows={5}
            disabled={readOnly || sending}
            onChange={event => change("description", event.target.value)}
            placeholder="Describe el daño, desperfecto o mantenimiento requerido."
          />
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium">
            Ubicación opcional
            <Input
              aria-label="Ubicación opcional"
              value={fields.location}
              maxLength={255}
              disabled={readOnly || sending}
              onChange={event => change("location", event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Prioridad
            <select
              aria-label="Prioridad"
              className="h-10 w-full rounded-md border bg-white px-3"
              value={fields.priority}
              disabled={readOnly || sending}
              onChange={event =>
                change(
                  "priority",
                  event.target.value as DraftFields["priority"]
                )
              }
            >
              <option value="normal">Normal</option>
              <option value="urgent">Urgente</option>
            </select>
          </label>
        </div>
        <label className="block space-y-1 text-sm font-medium">
          Área responsable
          <select
            aria-label="Área responsable"
            className="h-10 w-full rounded-md border bg-white px-3"
            value={fields.responsibleProcessId || ""}
            disabled={readOnly || sending}
            onChange={event =>
              change("responsibleProcessId", Number(event.target.value) || null)
            }
          >
            <option value="">Selecciona un área de la empresa</option>
            {destinations.map(process => (
              <option key={process.id} value={process.id}>
                {process.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-2 text-sm font-medium">
          Foto o archivo opcional
          <Input
            aria-label="Foto o archivo opcional"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            disabled={readOnly || sending || saving}
            onChange={event => {
              const selected = event.target.files?.[0];
              if (selected) {
                file.current = selected;
                setPendingFileName(selected.name);
                void flush();
              }
              event.target.value = "";
            }}
          />
          <span className="block text-xs font-normal text-slate-500">
            JPG, PNG, WebP o PDF · Hasta 8 MB. No se requiere evidencia para
            enviar.
          </span>
        </label>
        {savedFiles.map(attachment => (
          <a
            className="mr-3 text-sm text-blue-700 underline"
            key={attachment.id}
            href={attachment.url}
            target="_blank"
            rel="noreferrer"
          >
            {attachment.fileName}
          </a>
        ))}
        {pendingFileName && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-amber-800">
            <p className="min-w-0 break-all">Archivo pendiente: {pendingFileName}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={saving || sending}
              onClick={() => {
                file.current = null;
                setPendingFileName("");
                void flush();
              }}
            >
              Retirar selección
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <p role="status" className="text-xs text-slate-500">
            {saving
              ? "Guardando borrador…"
              : savedAt
                ? `Guardado a las ${savedAt}`
                : "Borrador"}
          </p>
          <Button
            className="gap-2 bg-teal-700 hover:bg-teal-800"
            disabled={readOnly || sending}
            onClick={() => void submit()}
          >
            <Send size={16} />
            {sending ? "Enviando…" : "Vincular y enviar"}
          </Button>
        </div>
        {error && (
          <div
            role="alert"
            className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800"
          >
            <p>{error}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => void flush()}>
                Reintentar guardado
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refreshVersion()}
              >
                Actualizar versión conservando texto
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
export default function ProcessReports() {
  const [, navigate] = useLocation();
  const companyId = getCompanyIdFromSession();
  const processId = getProcessIdFromSession();
  const scope = { companyId: companyId || 0, processId: processId || 0 };
  const enabled = Boolean(companyId && processId);
  const list = trpc.operationalReports.listSent.useQuery(scope, {
    enabled,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const catalog = trpc.operationalReports.listAssignableProcesses.useQuery(
    scope,
    { enabled, retry: false }
  );
  const process = trpc.processMap.get.useQuery(
    { processId: processId || 0 },
    { enabled, retry: false }
  );
  const annual = useAnnualWorkspace();
  const team = useTeamAccessState();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [initial, setInitial] = useState<OperationalReport | undefined>();
  const [activeId, setActiveId] = useState<number | undefined>();
  const readOnly =
    annual.closed ||
    (team.isProcessLeader && (team.readOnly || team.isChecking));
  async function open(report?: OperationalReport) {
    if (!(await flushAnnualExitGuards())) return;
    setInitial(report);
    setActiveId(report?.id);
    setEditing(report?.id || "new");
  }
  async function back() {
    if (await flushAnnualExitGuards())
      navigate(getProcessCharacterizationHref(processId, companyId));
    else
      toast.error(
        "El guardado no se completó. Tus cambios permanecen en Reportes."
      );
  }
  const reports = (list.data || []) as OperationalReport[];
  return (
    <DashboardLayout>
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void back()}>
            <ArrowLeft size={16} className="mr-1" />
            Volver
          </Button>
          <ProcessQuickNavigation
            processId={processId}
            companyId={companyId}
            beforeNavigate={flushAnnualExitGuards}
          />
        </div>
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Reportes</h1>
            <p className="mt-1 text-sm text-slate-500">
              Proceso: {process.data?.name || "Área seleccionada"}
            </p>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
              Reporta un daño, desperfecto o mantenimiento a cualquier área de
              tu empresa. La recepción y el Seguimiento de atención se realizan
              en Compromisos vinculados.
            </p>
          </div>
          <Button
            disabled={
              !enabled || readOnly || Boolean(list.error || catalog.error)
            }
            onClick={() => void open()}
            className="gap-2 bg-teal-700 hover:bg-teal-800"
          >
            <Plus size={16} />
            Nuevo reporte
          </Button>
        </header>
        {!enabled ? (
          <p>Selecciona un proceso desde el Mapa de Procesos.</p>
        ) : list.isLoading || catalog.isLoading ? (
          <p role="status">Cargando reportes…</p>
        ) : list.error || catalog.error ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-4"
          >
            {list.error?.message || catalog.error?.message}
            <Button
              variant="outline"
              className="ml-3"
              onClick={() => {
                void list.refetch();
                void catalog.refetch();
              }}
            >
              Reintentar
            </Button>
          </div>
        ) : (
          <>
            {editing !== null && (
              <ReportDraftEditor
                key={editing}
                companyId={companyId!}
                processId={processId!}
                initial={initial}
                destinations={catalog.data || []}
                onRefresh={id => { setActiveId(id); return list.refetch(); }}
                onSent={() => {
                  setEditing(null);
                  setInitial(undefined);
                  setActiveId(undefined);
                  void list.refetch();
                }}
              />
            )}
            <section className="space-y-4">
              <h2 className="font-semibold text-slate-800">
                Reportes emitidos
              </h2>
              {reports.length ? (
                reports
                  .filter(
                    r =>
                      r.id !== editing &&
                      r.id !== activeId
                  )
                  .map(report =>
                    report.status === "draft" ? (
                      <Card key={report.id}>
                        <CardContent className="flex items-center justify-between gap-3 p-4">
                          <div>
                            <h3 className="font-semibold">
                              {report.title || "Borrador sin asunto"}
                            </h3>
                            <p className="mt-1 text-sm text-slate-500">
                              Borrador · {report.originYear} ·{" "}
                              {report.responsibleProcessName || "Sin vincular"}
                            </p>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!report.canEditDraft}
                            onClick={() => void open(report)}
                          >
                            Editar borrador
                          </Button>
                        </CardContent>
                      </Card>
                    ) : (
                      <OperationalReportCard
                        key={report.id}
                        report={report}
                        processId={processId!}
                        onRefresh={() => list.refetch()}
                        forceReadOnly
                      />
                    )
                  )
              ) : (
                <Card className="border-dashed">
                  <CardContent className="py-10 text-center text-sm text-slate-500">
                    Aún no hay reportes emitidos. Usa Nuevo reporte para
                    comenzar.
                  </CardContent>
                </Card>
              )}
            </section>
          </>
        )}
      </main>
    </DashboardLayout>
  );
}
