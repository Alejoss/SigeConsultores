import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { validateLessonFile } from "@shared/onlineCourses";
import { isInteractiveContent } from "@shared/interactiveCourses";

type Props = { moduleId: number; companyId?: number; onClose: () => void; onImported: (message: string) => Promise<unknown> };
export default function LessonImportDialog({ moduleId, companyId, onClose, onImported }: Props) {
  const create = trpc.onlineCourses.createLesson.useMutation();
  const upload = trpc.onlineCourses.uploadInteractiveAsset.useMutation();
  const resources = trpc.onlineCourses.listInteractiveAssets.useQuery({ moduleId, companyId }, { retry: false });
  const [input, setInput] = useState<unknown>(null);
  const [summary, setSummary] = useState<{ title: string; version: string; screens: number; questions: number; warnings: string[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [assetName, setAssetName] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node?.showModal) node.showModal(); else node?.setAttribute("open", "");
    fileInput.current?.focus();
    return () => { if (node?.close && node.open) node.close(); };
  }, []);
  async function select(file?: File) {
    setInput(null); setSummary(null); setNotice(""); setError("");
    if (!file) return;
    if (file.size > 400_000) { setError("El archivo JSON es demasiado grande. El contenido normalizado admite hasta 200.000 caracteres."); return; }
    try {
      const json: unknown = JSON.parse(await file.text());
      const parsed = validateLessonFile(json);
      setInput(json);
      setSummary({ title: parsed.title, version: isInteractiveContent(parsed.content) ? "2.0 interactiva" : "1.0 clásica", screens: isInteractiveContent(parsed.content) ? parsed.content.pantallas.length : parsed.content.bloques.length, questions: parsed.questions.length, warnings: parsed.warnings || [] });
    } catch (caught) { setError(caught instanceof SyntaxError ? "El archivo no contiene JSON válido. Pide a la IA un archivo .json, no un programa HTML ni texto con explicaciones." : caught instanceof Error ? caught.message : "No se pudo validar el archivo."); }
  }
  async function importLesson() {
    if (!input || busy) return;
    setBusy(true); setError("");
    try {
      const result = await create.mutateAsync({ moduleId, companyId, file: input });
      const warnings = "warnings" in result && Array.isArray(result.warnings) ? result.warnings : [];
      await onImported(`Capacitación cargada${summary ? ` · ${summary.title} · JSON ${summary.version}` : ""}${warnings.length ? `. Avisos: ${warnings.join(" · ")}` : ""}`);
      onClose();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo cargar. La capacitación no se sustituyó ni se eliminaron registros anteriores."); }
    finally { setBusy(false); }
  }
  async function uploadResource(file?: File) {
    if (!file || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (file.size > 150 * 1024) throw new Error("El recurso no puede superar 150 KB.");
      const name = assetName.trim() || file.name;
      const contentType = name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : name.toLowerCase().endsWith(".png") ? "image/png" : null;
      if (!contentType) throw new Error("Usa un recurso SVG o PNG con un nombre simple, sin carpetas.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = ""; for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index]);
      await upload.mutateAsync({ moduleId, companyId, name, contentType, contentBase64: btoa(binary) });
      await resources.refetch(); setNotice(`Recurso registrado: asset:${name}. Ya puedes referenciarlo en tu JSON.`); setAssetName("");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo registrar el recurso."); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} aria-labelledby="course-import-title" onCancel={event => { if (busy) event.preventDefault(); else onClose(); }} className="fixed inset-0 z-50 m-auto max-h-[90dvh] w-[calc(100%_-_24px)] max-w-xl overflow-y-auto rounded-xl border bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-950/50">
    <h3 id="course-import-title" className="mb-2 text-xl font-semibold">Cargar capacitación</h3>
    <p className="mb-4 text-base text-slate-600">Admite los JSON actuales y el formato interactivo 2.0. Se crea una capacitación nueva; no se reemplazan cursos, avances ni certificados anteriores.</p>
    <label className="block text-base font-medium">Archivo JSON<input ref={fileInput} type="file" accept=".json,application/json" disabled={busy} className="mt-2 block max-w-full text-base" onChange={event => void select(event.target.files?.[0])} /></label>
    {summary && <section className="my-4 rounded-lg border bg-slate-50 p-3" aria-label="Validación del archivo">
      <h4 className="font-semibold">{summary.title}</h4><p className="text-base">JSON {summary.version} · {summary.screens} {summary.version.startsWith("2") ? "pantallas" : "bloques"} · {summary.questions} preguntas finales</p>
      {!!summary.warnings.length && <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-base text-amber-950"><strong>Avisos editoriales (no impiden cargar)</strong><ul className="ml-5 mt-2 list-disc">{summary.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul></div>}
    </section>}
    <details className="my-4 rounded-lg border p-3"><summary className="cursor-pointer text-base font-medium">Recursos para escenas interactivas (SVG / PNG)</summary>
      <p className="mt-3 text-base text-slate-600">Registra el recurso antes de cargar el JSON. Usa <code>asset:nombre.svg</code> o <code>asset:nombre.png</code>. Máximo 150 KB; el servidor verifica y limpia el archivo.</p>
      {resources.isLoading ? <p>Cargando recursos…</p> : resources.error ? <p role="alert">{resources.error.message}</p> : <ul className="my-3 space-y-1 text-base">{resources.data?.assets.map(asset => <li key={asset.name}><code>asset:{asset.name}</code>{asset.bundled ? " · recurso de la plataforma" : " · recurso de este módulo"}</li>)}</ul>}
      <label className="block text-base">Nombre opcional<input className="my-2 w-full rounded-lg border px-3 py-2" value={assetName} onChange={event => setAssetName(event.target.value)} placeholder="bodega.svg" disabled={busy} /></label>
      <label className="block text-base">Registrar SVG o PNG<input type="file" accept=".svg,.png,image/svg+xml,image/png" className="mt-2 block max-w-full" disabled={busy} onChange={event => { void uploadResource(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
    </details>
    {notice && <p role="status" className="my-3 rounded-lg bg-emerald-50 p-3 text-base text-emerald-900">{notice}</p>}
    {error && <p role="alert" className="my-3 rounded-lg bg-red-50 p-3 text-base text-red-900">{error}</p>}
    <div className="mt-5 flex flex-wrap justify-end gap-3"><button type="button" disabled={busy} className="min-h-11 rounded-lg border px-4 py-2 text-base disabled:opacity-50" onClick={onClose}>Cerrar</button><button type="button" disabled={busy || !input} className="min-h-11 rounded-lg bg-emerald-800 px-4 py-2 text-base font-medium text-white disabled:opacity-50" onClick={() => void importLesson()}>{busy ? "Guardando…" : "Cargar capacitación"}</button></div>
  </dialog>;
}
