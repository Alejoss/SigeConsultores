import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { formatCourseScore, type PublicQuestion } from "@shared/onlineCourses";
import { applyInteractiveEvent, interactiveScreenComplete, moveInteractiveProgress, normalizeInteractiveProgress, type InteractiveEvent, type InteractiveLessonContent, type InteractiveProgress } from "@shared/interactiveCourses";
import InteractiveCourseScreen, { InteractiveText } from "./InteractiveCourseComponents";
import { coursePath } from "./coursePaths";
import "./InteractiveLessonReader.css";

export type InteractiveLessonView = {
  id: number;
  number: number;
  title: string;
  contentVersion: string;
  interactiveContent: InteractiveLessonContent;
  interactiveProgress?: InteractiveProgress | null;
  assetUrls?: Record<string, string>;
  questions: PublicQuestion[];
  result: { passed: boolean; scoreTenths: number; code: string | null } | null;
};
type Props = { lesson: InteractiveLessonView; preview: boolean; readingIdentity: string; onBusy: (busy: boolean) => void; onProgress: (progress: InteractiveProgress) => void; refresh: () => Promise<unknown> };

/** The client sends actions, never claimed completion or a grade. */
export default function InteractiveLessonReader({ lesson, preview, readingIdentity, onBusy, onProgress, refresh }: Props) {
  const content = lesson.interactiveContent;
  const storageKey = `isge-course-interactive:${readingIdentity}:${lesson.id}:${lesson.contentVersion}`;
  const [progress, setProgress] = useState(() => {
    let local: InteractiveProgress | null = null;
    if (preview) { try { local = JSON.parse(localStorage.getItem(storageKey) || "null"); } catch { /* Preview cache is optional. */ } }
    return normalizeInteractiveProgress(preview ? local : lesson.interactiveProgress, content, lesson.contentVersion);
  });
  const save = trpc.onlineCourses.saveInteractiveProgress.useMutation();
  const evaluate = trpc.onlineCourses.evaluate.useMutation();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [detail, setDetail] = useState<{ correct: string }[]>([]);
  const [outcome, setOutcome] = useState<{ passed: boolean; scoreTenths: number } | null>(null);
  const pendingAttempt = useRef<{ id: string; fingerprint: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  const exam = progress.pageIndex === content.pantallas.length;
  const current = content.pantallas[Math.min(progress.pageIndex, content.pantallas.length - 1)];
  const passed = Boolean(lesson.result?.passed) || Boolean(outcome?.passed);
  const completed = progress.completedScreens.length;
  const percentage = passed ? 100 : Math.floor(completed / (content.pantallas.length + 1) * 100);
  const ready = progress.completedScreens.includes(current.id) || interactiveScreenComplete(current, progress.activities[current.id] || {});
  const currentStage = exam ? null : current.modulo;
  const minimum = content.evaluacion.aprueba;

  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [progress.pageIndex]);

  function confirm(next: InteractiveProgress) {
    const normalized = normalizeInteractiveProgress(next, content, lesson.contentVersion);
    setProgress(normalized);
    onProgress(normalized);
    if (preview) { try { localStorage.setItem(storageKey, JSON.stringify(normalized)); } catch { /* No worker record depends on localStorage. */ } }
  }
  async function update(event?: InteractiveEvent, pageIndex?: number) {
    if (lock.current) return;
    lock.current = true; setBusy(true); onBusy(true); setError("");
    try {
      let next: InteractiveProgress;
      if (preview) {
        next = event ? applyInteractiveEvent(content, progress, event) : moveInteractiveProgress(content, progress, pageIndex ?? progress.pageIndex);
      } else {
        next = await save.mutateAsync({ lessonId: lesson.id, contentVersion: lesson.contentVersion, ...(event ? { event } : { pageIndex }) });
      }
      confirm(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo guardar. Sigues en esta pantalla; vuelve a intentar con conexión.");
    } finally { lock.current = false; setBusy(false); onBusy(false); }
  }
  async function grade() {
    if (lock.current || !exam || passed || detail.length) return;
    const missing = lesson.questions.filter((_, i) => answers[i] === undefined).length;
    if (missing) { setError(`Faltan ${missing} ${missing === 1 ? "respuesta" : "respuestas"}. Responde todas antes de revisar.`); return; }
    lock.current = true; setBusy(true); onBusy(true); setError("");
    const ordered = lesson.questions.map((_, i) => answers[i]);
    const fingerprint = JSON.stringify(ordered);
    try {
      if (pendingAttempt.current?.fingerprint !== fingerprint) pendingAttempt.current = { id: crypto.randomUUID(), fingerprint };
      const result = await evaluate.mutateAsync({ lessonId: lesson.id, contentVersion: lesson.contentVersion, answers: ordered, requestId: pendingAttempt.current!.id });
      setDetail(result.detail);
      setOutcome({ passed: result.passed, scoreTenths: result.scoreTenths });
      pendingAttempt.current = null;
      const message = `${result.passed ? "Aprobado" : "No aprobado"} con ${result.correct} de ${result.total} aciertos · ${formatCourseScore(result.scoreTenths)}.`;
      setNotice(`${message}${result.preview ? " Vista previa: no se guarda ni emite un certificado." : result.passed ? " Tu certificado está disponible." : " Puedes volver a intentarlo."}`);
      if (!preview) await refresh().catch(() => setError("La calificación se guardó, pero no se pudo actualizar el módulo. Recarga cuando tengas conexión."));
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo revisar. Intenta de nuevo; el mismo envío no duplica el intento."); }
    finally { lock.current = false; setBusy(false); onBusy(false); }
  }

  return <main className="v2-reader interactive-course">
    <header className="v2-reader-progress" aria-label="Progreso de la capacitación">
      <div className="v2-progress-label"><strong>{exam ? "Evaluación final" : `Pantalla ${progress.pageIndex + 1} de ${content.pantallas.length}`}</strong><span>{percentage}%{passed ? " · Aprobada" : " · falta aprobar"}</span></div>
      <div className="v2-progress-track" role="progressbar" aria-label="Progreso, incluida la aprobación" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}><div style={{ width: `${percentage}%` }} /></div>
      <ol className="v2-stages" aria-label="Etapas">{content.modulos.map(stage => {
        const screens = content.pantallas.filter(screen => screen.modulo === stage.id);
        const done = screens.length > 0 && screens.every(screen => progress.completedScreens.includes(screen.id));
        return <li key={stage.id} aria-current={currentStage === stage.id ? "step" : undefined} className={currentStage === stage.id ? "current" : done ? "done" : ""}>{done ? "✓ " : ""}{stage.nombre}{done && <span className="sr-only"> · Etapa completa</span>}</li>;
      })}</ol>
    </header>
    <article className="v2-reader-card">
      <p className="v2-eyebrow">Capacitación interactiva · {content.duracionMin} minutos</p>
      <h1>{lesson.title}</h1>
      {progress.pageIndex === 0 && <div className="v2-objective"><strong>Objetivo</strong><InteractiveText text={content.objetivo} /></div>}
      {passed && <p className="v2-notice" role="status">✓ Capacitación aprobada · {formatCourseScore(outcome?.passed ? outcome.scoreTenths : lesson.result!.scoreTenths)} {!preview && <a href={coursePath(`/certificado/capacitacion/${lesson.id}`)}>Ver certificado</a>}</p>}
      <h2 ref={heading} tabIndex={-1} className="v2-screen-heading">{exam ? "Evaluación final" : current.titulo}</h2>
      {exam ? <section aria-label="Preguntas de evaluación">
        <p>Necesitas {minimum} de {lesson.questions.length} aciertos para aprobar. Las actividades anteriores son de práctica y no suman nota.</p>
        {lesson.questions.map((question, questionIndex) => <fieldset key={questionIndex} className="v2-exam-question" disabled={busy || passed || Boolean(detail.length)}>
          <legend>{questionIndex + 1}. {question.q}</legend>
          {question.orden.map(option => <label key={option.id} className={`v2-exam-option ${detail[questionIndex]?.correct === option.id ? "correct" : detail[questionIndex] && answers[questionIndex] === option.id ? "incorrect" : ""}`}>
            <input type="radio" name={`v2-${lesson.id}-${questionIndex}`} checked={answers[questionIndex] === option.id} onChange={() => { setAnswers(previous => ({ ...previous, [questionIndex]: option.id })); setError(""); }} />
            <span>{option.text}{detail[questionIndex]?.correct === option.id ? " · ✓ Respuesta correcta" : detail[questionIndex] && answers[questionIndex] === option.id ? " · ✗ Tu respuesta" : ""}</span>
          </label>)}
          {detail[questionIndex] && <p className="v2-exam-verdict">{answers[questionIndex] === detail[questionIndex].correct ? "✓ Correcta." : "✗ Incorrecta. Revisa la respuesta correcta marcada arriba."}</p>}
        </fieldset>)}
        {!passed && (!detail.length ? <button className="v2-primary" disabled={busy} onClick={() => void grade()}>{busy ? "Revisando…" : "Revisar respuestas"}</button> : <button className="v2-primary" disabled={busy} onClick={() => { setAnswers({}); setDetail([]); setOutcome(null); setNotice(""); setError(""); pendingAttempt.current = null; heading.current?.focus(); }}>Reintentar evaluación</button>)}
        {notice && <p className="v2-notice" role="status">{notice}</p>}
        {!!content.lecturas?.length && <section className="v2-readings"><h3>Para profundizar</h3>{content.lecturas.map(item => <p key={item.url}><a href={item.url} target="_blank" rel="noopener noreferrer">{item.titulo}</a> — {item.descripcion}</p>)}</section>}
        {content.nota && <InteractiveText text={content.nota} />}
      </section> : <InteractiveCourseScreen screen={current} showTitle={false} states={progress.activities[current.id] || {}} onEvent={event => void update(event)} busy={busy} assetUrls={lesson.assetUrls} />}
      {error && <p className="v2-error" role="alert">{error}</p>}
      {!exam && <p className="v2-completion" role="status">{ready ? "✓ Pantalla completa. Puedes continuar." : "Completa la actividad para continuar. Cada interacción se guarda al confirmarse."}</p>}
      {preview && <p className="v2-preview">Vista previa administrativa: las actividades se recuerdan sólo en este navegador; no alteran el avance del personal.</p>}
    </article>
    <nav className="v2-reader-navigation" aria-label="Navegación de la capacitación">
      <button className="v2-secondary" disabled={busy || progress.pageIndex === 0} onClick={() => void update(undefined, progress.pageIndex - 1)}>Atrás</button>
      {!exam ? <button className="v2-primary" disabled={busy || !ready} onClick={() => void update(undefined, progress.pageIndex + 1)}>{busy ? "Guardando…" : progress.pageIndex === content.pantallas.length - 1 ? "Ir a la evaluación" : "Continuar"}</button> : <a className="v2-secondary" href={coursePath("/")}>Volver al portal</a>}
    </nav>
  </main>;
}
