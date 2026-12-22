import { useEffect, useRef, useState } from "react";
import { ClipboardCheck, Paperclip } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { useAnnualExitGuard } from "@/hooks/useAnnualExitGuard";
import { ReportSaveQueue, reportFileBase64 } from "@/lib/reportSaveQueue";
import {
  REPORT_STATUS_LABELS,
  type OperationalReport,
} from "@shared/operationalReports";

const dateText = (date: Date | string | null) =>
  date instanceof Date
    ? date.toISOString().slice(0, 10)
    : date?.slice(0, 10) || "";
const eventLabel: Record<string, string> = {
  sent: "Enviado",
  received: "Recepción confirmada",
  attention_updated: "Seguimiento registrado",
  resolved: "Resuelto",
  reopened: "Reabierto",
  file_added: "Archivo añadido",
};
export function OperationalReportCard({
  report,
  processId,
  onRefresh,
  highlighted = false,
  forceReadOnly = false,
}: {
  report: OperationalReport;
  processId: number;
  onRefresh: () => unknown;
  highlighted?: boolean;
  forceReadOnly?: boolean;
}) {
  const current = useRef(report);
  const queue = useRef(new ReportSaveQueue());
  const dates = useRef({
    visitDate: dateText(report.visitDate),
    estimatedSolutionDate: dateText(report.estimatedSolutionDate),
  });
  const dirtyDates = useRef(false);
  const pendingNote = useRef<{ text: string; key: string } | null>(null);
  const noteRef = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const uploadFile = useRef<File | null>(null);
  const [view, setView] = useState(report);
  const [fields, setFields] = useState(dates.current);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingFileName, setPendingFileName] = useState("");
  const ack = trpc.operationalReports.acknowledge.useMutation();
  const update = trpc.operationalReports.updateAttention.useMutation();
  const upload = trpc.operationalReports.uploadFile.useMutation();
  const utils = trpc.useUtils();
  const scope = { companyId: report.companyId, processId };
  const editable = report.canAttend && !report.readOnly && !forceReadOnly;
  useEffect(() => {
    if (
      !queue.current.pending &&
      !dirtyDates.current &&
      !pendingNote.current &&
      !uploadFile.current
    ) {
      current.current = report;
      setView(report);
      dates.current = {
        visitDate: dateText(report.visitDate),
        estimatedSolutionDate: dateText(report.estimatedSolutionDate),
      };
      setFields(dates.current);
    }
  }, [report]);
  function remember(next: OperationalReport) {
    current.current = next;
    setView(next);
  }
  async function action(task: () => Promise<void>) {
    setBusy(true);
    const ok = await queue.current.enqueue(async () => {
      try {
        await task();
        setError("");
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : "No se pudo guardar. Tu información permanece aquí."
        );
        throw e;
      }
    });
    setBusy(queue.current.pending > 0);
    if (ok) void onRefresh();
    return ok;
  }
  function captureNote() {
    if (noteRef.current.trim() && !pendingNote.current)
      pendingNote.current = { text: noteRef.current, key: crypto.randomUUID() };
  }
  async function flush(commitNote = true) {
    clearTimeout(timer.current);
    if (!editable)
      return !dirtyDates.current && !noteRef.current && !uploadFile.current;
    if (commitNote) captureNote();
    const ok = await action(async () => {
      while (dirtyDates.current || pendingNote.current) {
        const draft = { ...dates.current };
        const submitted = pendingNote.current;
        const next = await update.mutateAsync({
          ...scope,
          id: report.id,
          expectedVersion: current.current.version,
          ...(dirtyDates.current ? draft : {}),
          ...(submitted
            ? { note: submitted.text, clientEventKey: submitted.key }
            : {}),
        });
        remember(next as OperationalReport);
        dirtyDates.current =
          JSON.stringify(draft) !== JSON.stringify(dates.current);
        if (pendingNote.current === submitted) pendingNote.current = null;
        if (submitted && noteRef.current === submitted.text) {
          noteRef.current = "";
          setNote("");
        }
      }
      if (uploadFile.current) {
        const selected = uploadFile.current;
        await upload.mutateAsync({
          ...scope,
          id: report.id,
          fileName: selected.name,
          mimeType: selected.type as
            | "image/jpeg"
            | "image/png"
            | "image/webp"
            | "application/pdf",
          fileBase64: await reportFileBase64(selected),
        });
        const refreshed =
          await utils.operationalReports.listReceived.fetch(scope);
        const next = refreshed.find(r => r.id === report.id);
        if (next) remember(next as OperationalReport);
        if (uploadFile.current === selected) {
          uploadFile.current = null;
          setPendingFileName("");
        }
      }
    });
    return (
      ok &&
      !dirtyDates.current &&
      !uploadFile.current &&
      (!commitNote || !noteRef.current.trim())
    );
  }
  useAnnualExitGuard(() => flush());
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (
        dirtyDates.current ||
        noteRef.current ||
        queue.current.pending ||
        uploadFile.current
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
  function changeDate(field: keyof typeof fields, value: string) {
    dates.current = { ...dates.current, [field]: value };
    setFields(dates.current);
    dirtyDates.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void flush(false);
    }, 800);
  }
  async function markReceived() {
    if (!editable || current.current.receivedAt) return;
    await action(async () =>
      remember(
        (await ack.mutateAsync({
          ...scope,
          id: report.id,
          expectedVersion: current.current.version,
        })) as OperationalReport
      )
    );
  }
  async function resolve(value: boolean) {
    if (!editable || !(await flush())) return;
    await action(async () =>
      remember(
        (await update.mutateAsync({
          ...scope,
          id: report.id,
          expectedVersion: current.current.version,
          resolved: value,
          clientEventKey: crypto.randomUUID(),
        })) as OperationalReport
      )
    );
  }
  async function refreshVersion() {
    const refreshed = editable
      ? await utils.operationalReports.listReceived.fetch(scope)
      : await utils.operationalReports.listSent.fetch(scope);
    const next = refreshed.find(r => r.id === report.id);
    if (next) {
      remember(next as OperationalReport);
      setError("");
    }
    // Typed dates/note deliberately remain untouched; retry is explicit.
  }
  return (
    <Card
      id={`operational-report-${report.id}`}
      className={`overflow-hidden border-teal-200 ${highlighted ? "ring-2 ring-blue-500 ring-offset-2" : ""}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-100 bg-teal-50 px-5 py-3">
        <span className="flex items-center gap-2 text-sm font-semibold text-teal-900">
          <ClipboardCheck size={17} />{" "}
          {report.sourceProcessId === processId && !editable
            ? "Reporte emitido"
            : "Reporte recibido"}{" "}
          · {report.originYear}
        </span>
        <div className="flex gap-2 text-xs">
          <span className="rounded-full bg-white px-3 py-1 font-semibold text-teal-800">
            {REPORT_STATUS_LABELS[view.status]}
          </span>
          {report.priority === "urgent" && (
            <span className="rounded-full bg-red-100 px-3 py-1 font-semibold text-red-800">
              Urgente
            </span>
          )}
        </div>
      </div>
      <CardContent className="space-y-5 p-5">
        <div>
          <h3 className="text-lg font-semibold text-slate-900">
            {report.title || "Sin asunto"}
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            De {report.sourceProcessName} · Para{" "}
            {report.responsibleProcessName || "Sin vincular"}
          </p>
          <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
            {report.description}
          </p>
          {report.location && (
            <p className="mt-2 text-sm text-slate-600">
              Ubicación: {report.location}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-5 rounded-lg bg-slate-50 p-3 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={Boolean(view.receivedAt)}
              disabled={!editable || busy || Boolean(view.receivedAt)}
              onChange={() => void markReceived()}
            />
            Recibido
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={view.status === "resolved"}
              disabled={!editable || busy || !view.receivedAt}
              onChange={event => void resolve(event.target.checked)}
            />
            Resuelto
          </label>
          {view.receivedAt && (
            <span className="text-xs text-slate-500">
              Recibido el {dateText(view.receivedAt)} por {view.receivedBy}
            </span>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1 text-sm font-medium">
            Fecha prevista de visita
            <Input
              aria-label="Fecha prevista de visita"
              type="date"
              value={fields.visitDate}
              disabled={!editable || !view.receivedAt}
              onChange={event => changeDate("visitDate", event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Fecha estimada de solución
            <Input
              aria-label="Fecha estimada de solución"
              type="date"
              value={fields.estimatedSolutionDate}
              disabled={!editable || !view.receivedAt}
              onChange={event =>
                changeDate("estimatedSolutionDate", event.target.value)
              }
            />
          </label>
        </div>
        <div className="space-y-3 border-t pt-4">
          <h4 className="font-semibold text-slate-800">
            Seguimiento de atención
          </h4>
          {view.events.length ? (
            <ol className="space-y-3 border-l-2 border-teal-100 pl-4">
              {view.events.map(event => (
                <li key={event.id}>
                  <p className="text-xs text-slate-500">
                    {new Date(event.createdAt).toLocaleString("es-EC")} ·{" "}
                    {event.actorName} · {eventLabel[event.kind] || event.kind}
                  </p>
                  {event.note && (
                    <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                      {event.note}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-slate-500">
              Aún no hay seguimiento registrado.
            </p>
          )}
          {editable && (
            <>
              <Textarea
                aria-label="Nueva observación de seguimiento"
                placeholder="Escribe un avance u observación. Se registra al salir del campo, sin sustituir la bitácora anterior."
                value={note}
                disabled={!view.receivedAt}
                onChange={event => {
                  noteRef.current = event.target.value;
                  setNote(event.target.value);
                }}
                onBlur={() => {
                  if (noteRef.current.trim()) void flush();
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!view.receivedAt || busy}
                onClick={() => void flush()}
              >
                Registrar seguimiento
              </Button>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {view.files.map(file => (
            <a
              key={file.id}
              className="flex items-center gap-1 text-sm text-blue-700 underline"
              href={file.url}
              target="_blank"
              rel="noreferrer"
            >
              <Paperclip size={14} />
              {file.fileName}
            </a>
          ))}
          {editable && (
            <label className="cursor-pointer text-sm font-medium text-teal-800">
              <span className="rounded-md border border-teal-200 px-3 py-2">
                Añadir evidencia opcional
              </span>
              <input
                className="sr-only"
                aria-label="Añadir evidencia opcional"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                disabled={!view.receivedAt || busy}
                onChange={event => {
                  const file = event.target.files?.[0];
                  if (file) {
                    uploadFile.current = file;
                    setPendingFileName(file.name);
                    void flush();
                  }
                  event.target.value = "";
                }}
              />
            </label>
          )}
        </div>
        {pendingFileName && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-amber-800">
            <p className="min-w-0 break-all">Archivo pendiente: {pendingFileName}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                uploadFile.current = null;
                setPendingFileName("");
                void flush(false);
              }}
            >
              Retirar selección
            </Button>
          </div>
        )}
        {busy && (
          <p role="status" className="text-xs text-teal-700">
            Guardando…
          </p>
        )}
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
        {!editable && (
          <p className="text-xs text-slate-500">
            Seguimiento de solo consulta. La recepción y atención corresponden
            al área responsable.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
