import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { formatCourseScore, type LessonContent, type PublicQuestion } from "@shared/onlineCourses";
import { buildCourseLessonPages, normalizeCourseReadingPosition, type CourseReadingPosition } from "@shared/courseLessonPages";
import { coursePath } from "./coursePaths";
import { CourseNav, Shell } from "./PortalPage";
import CourseLessonHtml from "./CourseLessonHtml";
import InteractiveLessonReader from "./InteractiveLessonReader";
import type { InteractiveLessonContent, InteractiveProgress } from "@shared/interactiveCourses";

type LessonView = Partial<LessonContent> & {
  id: number;
  number: number;
  title: string;
  questions: PublicQuestion[];
  result: { passed: boolean; scoreTenths: number; code: string | null } | null;
  contentVersion: string;
  readingPosition: CourseReadingPosition | null;
  interactiveContent?: InteractiveLessonContent;
  interactiveProgress?: InteractiveProgress | null;
  assetUrls?: Record<string, string>;
};
type ModuleView = {
  module: { id: number; name: string; field: string };
  lessons: LessonView[];
  moduleCertificate: string | null;
  readingIdentity: string;
  preview: boolean;
  resumeLessonId?: number | null;
};
const readLocal = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const writeLocal = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* Server persistence remains authoritative for workers. */ } };

export default function CourseViewerPage() {
  const [location] = useLocation();
  const moduleId = Number(location.split("/").filter(Boolean).pop());
  const valid = Number.isInteger(moduleId) && moduleId > 0;
  const query = trpc.onlineCourses.module.useQuery({ moduleId }, { enabled: valid, retry: false });
  if (!valid) return <Shell><p>Módulo no válido.</p></Shell>;
  if (query.isLoading) return <Shell><p>Cargando…</p></Shell>;
  if (query.error || !query.data?.lessons.length) return <Shell><p>{query.error?.message || "No se pudo cargar el módulo."}</p><a className="underline" href={coursePath("/")}>Volver al portal</a></Shell>;
  const data = query.data as ModuleView;
  return <CourseModuleViewer key={`${data.readingIdentity}:${moduleId}`} data={data} refresh={() => query.refetch()} />;
}

function CourseModuleViewer({ data, refresh }: { data: ModuleView; refresh: () => Promise<unknown> }) {
  const { lessons, preview, readingIdentity } = data;
  const selectionKey = `isge-course-reading:${readingIdentity}:module:${data.module.id}`;
  const allowed = (index: number) => preview || index === 0 || Boolean(lessons[index - 1]?.result?.passed) || Boolean(lessons[index]?.result?.passed);
  const [activeId, setActiveId] = useState(() => {
    const saved = Number(readLocal(selectionKey)) || data.resumeLessonId;
    const index = lessons.findIndex(item => item.id === saved);
    return index >= 0 && allowed(index) ? lessons[index].id : lessons.find((_, i) => allowed(i) && !lessons[i].result?.passed)?.id || lessons[0].id;
  });
  const active = Math.max(0, lessons.findIndex(item => item.id === activeId));
  const lesson = lessons[active];
  const approved = lessons.filter(item => item.result?.passed).length;
  const preferenceKey = `isge-course-reading:${readingIdentity}:numbering`;
  const [numbering, setNumbering] = useState(() => readLocal(preferenceKey) !== "off");
  const [navigating, setNavigating] = useState(false);
  useEffect(() => { writeLocal(selectionKey, String(lesson.id)); }, [selectionKey, lesson.id]);
  const [positions, setPositions] = useState<Record<string, CourseReadingPosition>>({});
  const [interactivePositions, setInteractivePositions] = useState<Record<string, InteractiveProgress>>({});
  const lessonKey = `${lesson.id}:${lesson.contentVersion}`;
  const firstPending = lessons.findIndex((item, index) => allowed(index) && !item.result?.passed);

  return <div className={`min-h-screen bg-slate-50 text-slate-900 ${lesson.interactiveContent ? "v2-course-layout" : ""}`}>
    <div className="border-b bg-white px-4 py-3"><div className="mx-auto max-w-6xl"><CourseNav /></div></div>
    <div className="mx-auto max-w-6xl px-4 pt-4 text-sm"><a href={coursePath("/")} className="font-medium text-emerald-800 underline underline-offset-4">← Volver al portal</a></div>
    <div className="mx-auto grid max-w-6xl items-start gap-6 px-4 py-5 md:grid-cols-[230px_minmax(0,1fr)]">
      <aside className="rounded-xl border bg-white p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">{data.module.field}</p>
        <h2 className="mt-1 font-semibold">{data.module.name}</h2>
        <p className="mb-3 mt-2 text-xs text-slate-600">{preview ? "Vista previa: no registra calificaciones ni certificados." : `${approved} de ${lessons.length} capacitaciones aprobadas`}</p>
        <ol className="space-y-1 text-sm">{lessons.map((item, index) => <li key={item.id}><button disabled={!allowed(index) || navigating} aria-current={index === active ? "step" : undefined} className={`w-full rounded-lg px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-50 ${index === active ? "bg-emerald-800 text-white" : "hover:bg-emerald-50"}`} onClick={() => setActiveId(item.id)}>{item.number}. {item.title}<span className="block text-xs">{item.result?.passed ? "Aprobada" : !allowed(index) ? "Aprueba la anterior para continuar" : "Disponible"}</span></button></li>)}</ol>
        <p className="mt-3 text-xs leading-relaxed text-slate-500">El recorrido de lectura es independiente de la aprobación. {lesson.interactiveContent ? `Necesitas ${lesson.interactiveContent.evaluacion.aprueba} de ${lesson.questions.length} aciertos en esta evaluación.` : "Necesitas 80% en la evaluación."}</p>
        {firstPending >= 0 && active !== firstPending && <button disabled={navigating} className="mt-3 text-xs text-emerald-800 underline" onClick={() => setActiveId(lessons[firstPending].id)}>Ir a la pendiente</button>}
        {data.moduleCertificate && <a className="mt-3 block rounded-lg border px-3 py-2 text-center text-sm" href={coursePath(`/certificado/modulo/${data.module.id}`)}>Certificado del módulo</a>}
      </aside>
      {lesson.interactiveContent ? <InteractiveLessonReader key={`${readingIdentity}:${lessonKey}`} lesson={{ ...lesson, interactiveContent: lesson.interactiveContent, interactiveProgress: interactivePositions[lessonKey] ?? lesson.interactiveProgress }} preview={preview} readingIdentity={readingIdentity} onBusy={setNavigating} onProgress={value => setInteractivePositions(previous => ({ ...previous, [lessonKey]: value }))} refresh={refresh} /> : <LessonReader key={`${readingIdentity}:${lessonKey}`} lesson={{ ...lesson, readingPosition: positions[lessonKey] ?? lesson.readingPosition }} preview={preview} readingIdentity={readingIdentity} numbering={numbering} onNumbering={value => { setNumbering(value); writeLocal(preferenceKey, value ? "on" : "off"); }} onBusy={setNavigating} onPosition={value => setPositions(previous => ({ ...previous, [lessonKey]: value }))} refresh={refresh} />}
    </div>
  </div>;
}

function LessonReader({ lesson, preview, readingIdentity, numbering, onNumbering, onBusy, onPosition, refresh }: { lesson: LessonView; preview: boolean; readingIdentity: string; numbering: boolean; onNumbering: (value: boolean) => void; onBusy: (busy: boolean) => void; onPosition: (position: CourseReadingPosition) => void; refresh: () => Promise<unknown> }) {
  const pages = useMemo(() => buildCourseLessonPages(lesson), [lesson]);
  const positionKey = `isge-course-reading:${readingIdentity}:lesson:${lesson.id}:${lesson.contentVersion}`;
  const [position, setPosition] = useState(() => {
    let stored: CourseReadingPosition | null = null;
    if (preview) { try { stored = JSON.parse(readLocal(positionKey) || "null"); } catch { /* Ignore malformed browser state. */ } }
    return normalizeCourseReadingPosition(preview ? stored : lesson.readingPosition, lesson.contentVersion, pages.length);
  });
  const save = trpc.onlineCourses.saveReadingPosition.useMutation();
  const evaluate = trpc.onlineCourses.evaluate.useMutation();
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [detail, setDetail] = useState<{ correct: string }[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const initial = useRef(true);
  const isEvaluation = position.pageIndex === pages.length;
  const page = pages[Math.min(position.pageIndex, pages.length - 1)];
  useEffect(() => {
    if (initial.current) { initial.current = false; return; }
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [position.pageIndex]);

  async function move(index: number) {
    if (busyRef.current || index < 0 || index > pages.length) return;
    busyRef.current = true; setBusy(true); onBusy(true); setError("");
    try {
      const next = preview ? { ...position, pageIndex: index, furthestPage: Math.max(position.furthestPage, index) } : await save.mutateAsync({ lessonId: lesson.id, contentVersion: lesson.contentVersion, pageIndex: index });
      const normalized = normalizeCourseReadingPosition(next, lesson.contentVersion, pages.length);
      setPosition(normalized);
      onPosition(normalized);
      if (preview) writeLocal(positionKey, JSON.stringify(normalized));
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo guardar el avance. Intenta nuevamente; sigues en esta página."); }
    finally { busyRef.current = false; setBusy(false); onBusy(false); }
  }
  async function grade() {
    if (busyRef.current || !isEvaluation) return;
    if (lesson.questions.some((_, index) => !answers[index])) { setError("Responde todas las preguntas antes de calificar."); return; }
    busyRef.current = true; setBusy(true); onBusy(true); setError("");
    try {
      const result = await evaluate.mutateAsync({ lessonId: lesson.id, answers: lesson.questions.map((_, index) => answers[index]) });
      setDetail(result.detail);
      const outcome = result.passed ? `Aprobado con ${formatCourseScore(result.scoreTenths)}.` : `No aprobado (${formatCourseScore(result.scoreTenths)}). Necesitas 80%.`;
      setNotice(result.preview ? `${outcome} Vista previa: no se guarda.` : outcome);
      await refresh();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo calificar."); }
    finally { busyRef.current = false; setBusy(false); onBusy(false); }
  }

  return <main className="min-w-0">
    <div className="sticky top-0 z-20 rounded-t-xl border bg-white/95 px-4 py-3 shadow-sm backdrop-blur" aria-label="Avance de lectura">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span className="font-semibold text-emerald-800">{isEvaluation ? "Evaluación" : `Página ${position.pageIndex + 1} de ${pages.length}`}</span><span className="text-slate-500">{isEvaluation ? "Lectura recorrida · falta aprobar" : "Recorrido de lectura"}</span></div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-emerald-100" role="progressbar" aria-label="Recorrido de lectura" aria-valuemin={0} aria-valuemax={pages.length} aria-valuenow={Math.min(position.pageIndex + 1, pages.length)}><div className="h-full rounded-full bg-emerald-600 transition-[width] motion-reduce:transition-none" style={{ width: `${Math.min((position.pageIndex + 1) / pages.length, 1) * 100}%` }} /></div>
    </div>
    <article className="rounded-b-xl border border-t-0 bg-white p-4 sm:p-6">
      <p className="text-xs font-medium uppercase tracking-wide text-emerald-800">Capacitación {lesson.number}</p>
      <h1 className="mt-1 break-words text-xl font-semibold sm:text-2xl">{lesson.title}</h1>
      {lesson.result?.passed && <p className="mt-2 text-sm text-emerald-800">Capacitación aprobada · {formatCourseScore(lesson.result.scoreTenths)} <a className="underline" href={coursePath(`/certificado/capacitacion/${lesson.id}`)}>Ver certificado</a></p>}
      <div className="my-4 flex justify-end"><label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={numbering} onChange={event => onNumbering(event.target.checked)} />Numerar títulos de bloques</label></div>
      <h2 ref={heading} tabIndex={-1} className="mb-5 scroll-mt-24 break-words text-lg font-semibold outline-none" aria-live="polite">{isEvaluation ? "Evaluación de esta capacitación" : `${numbering && page.blockNumber ? `${page.blockNumber}. ` : ""}${page.title}`}</h2>
      {isEvaluation ? <section>
        <p className="mb-5 text-sm text-slate-600">Necesitas el 80% de aciertos para aprobar. Recorrer las páginas no registra una aprobación.</p>
        {lesson.questions.map((question, questionIndex) => <fieldset key={questionIndex} className="mb-5 rounded-xl border p-4" disabled={busy || Boolean(lesson.result?.passed)}><legend className="px-1 text-sm font-semibold">{questionIndex + 1}. {question.q}</legend>{question.orden.map(option => <label key={option.id} className="my-2 flex cursor-pointer items-start gap-3 rounded-lg p-2 text-sm hover:bg-slate-50"><input className="mt-1 shrink-0" type="radio" name={`q-${lesson.id}-${questionIndex}`} value={option.id} checked={answers[questionIndex] === option.id} onChange={() => setAnswers(previous => ({ ...previous, [questionIndex]: option.id }))} /><span>{option.text}{detail[questionIndex]?.correct === option.id ? " · correcta" : ""}</span></label>)}</fieldset>)}
        {!lesson.result?.passed && <button disabled={busy} className="rounded-lg bg-emerald-800 px-5 py-3 text-sm font-medium text-white disabled:opacity-50" onClick={() => void grade()}>{busy ? "Calificando…" : "Calificar"}</button>}
        {notice && <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm" role="status">{notice}</p>}
      </section> : <section className="min-h-40">
        {page.objective && <div className="mb-5 rounded-xl border border-emerald-100 bg-emerald-50 p-4"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-emerald-800">Al terminar podrás</p><CourseLessonHtml html={page.objective} /></div>}
        <CourseLessonHtml html={page.html} />
      </section>}
      {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
      <nav className="mt-8 flex items-center justify-between gap-3 border-t pt-5" aria-label="Páginas de la capacitación"><button disabled={busy || position.pageIndex === 0} className="min-h-11 rounded-lg border px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40" onClick={() => void move(position.pageIndex - 1)}>Anterior</button>{!isEvaluation ? <button disabled={busy} className="min-h-11 rounded-lg bg-emerald-800 px-4 py-2 text-sm font-medium text-white disabled:opacity-50" onClick={() => void move(position.pageIndex + 1)}>{busy ? "Guardando…" : position.pageIndex === pages.length - 1 ? "Ir a la evaluación" : "Siguiente"}</button> : <a className="text-sm text-emerald-800 underline" href={coursePath("/")}>Volver al portal</a>}</nav>
      {preview && <p className="mt-4 text-xs text-slate-500">Vista previa: tu posición se recuerda en este navegador, sin afectar el avance del personal.</p>}
    </article>
  </main>;
}
