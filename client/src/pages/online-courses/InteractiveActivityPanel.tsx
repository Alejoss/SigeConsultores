import { useState } from 'react';
import * as XLSX from 'xlsx';
import { trpc } from '@/lib/trpc';
import { formatCourseScore } from '@shared/onlineCourses';

type Props = { companyId?: number; workers: { id: number; name: string }[]; lessons: { id: number; title: string }[]; onBack: () => void };
const when = (value: Date | string) => new Date(value).toLocaleString('es-EC');
export default function InteractiveActivityPanel({ companyId, workers, lessons, onBack }: Props) {
  const [workerId, setWorker] = useState<number>();
  const [lessonId, setLesson] = useState<number>();
  const report = trpc.onlineCourses.interactiveActivityReport.useQuery({ companyId, workerId, lessonId }, { retry: false });
  function exportWorkbook() {
    if (!report.data) return;
    const book = XLSX.utils.book_new();
    const attempts = report.data.attempts.map(row => ({ Trabajador: row.workerName, Capacitación: row.title, Versión: row.contentVersion, Intento: row.attemptNumber, Inicio: when(row.startedAt), Fin: when(row.finishedAt), 'Pantallas completas': row.completedScreens, Aciertos: row.correctCount, Preguntas: row.questionCount, Nota: formatCourseScore(row.scoreTenths), Resultado: row.passed ? 'Aprobado' : 'Reprobado' }));
    const screens = report.data.progress.flatMap(row => row.screens.map(screen => ({ Trabajador: row.workerName, Capacitación: row.title, Versión: row.contentVersion, 'Versión anterior': row.stale ? 'Sí' : 'No', Pantalla: screen.title, Estado: screen.completed ? 'Completa' : 'Pendiente', Inicio: when(row.startedAt), Actualización: when(row.updatedAt) })));
    const activities = report.data.progress.flatMap(row => row.screens.flatMap(screen => screen.activities.map(activity => ({ Trabajador: row.workerName, Capacitación: row.title, Pantalla: screen.title, Componente: activity.componentIndex + 1, Tipo: activity.kind, 'Tarjetas vistas': activity.seen, 'Peligros encontrados': activity.found, 'Pasos ordenados': activity.sequenceSteps, 'Errores de orden': activity.sequenceErrors, 'Barras activadas': activity.activated ? 'Sí' : 'No', 'Intentos formativos': activity.attempts, 'Aciertos formativos': activity.correct }))));
    for (const [name, rows] of [['Intentos', attempts], ['Pantallas', screens], ['Actividades', activities]] as const) XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), name);
    XLSX.writeFile(book, 'actividad-capacitaciones-interactivas.xlsx');
  }
  return <section className="mb-8 rounded-xl border bg-white p-4 text-slate-900" aria-labelledby="interactive-report-title">
    <button className="mb-3 min-h-11 rounded-lg border px-3 text-base" onClick={onBack}>Volver a seguimiento</button>
    <h2 id="interactive-report-title" className="text-xl font-semibold">Actividad de capacitaciones interactivas</h2>
    <p className="mt-2 text-base text-slate-600">Estado confirmado por el servidor. La práctica enseña y no suma nota. Inicio y fin pueden incluir pausas; no equivalen a tiempo activo.</p>
    <div className="my-4 flex flex-wrap gap-3">
      <label className="min-w-0 text-base">Trabajador<select aria-label="Filtrar trabajador" className="mt-1 block min-h-11 max-w-full rounded-lg border px-2" value={workerId || ''} onChange={event => setWorker(Number(event.target.value) || undefined)}><option value="">Todos</option>{workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}</select></label>
      <label className="min-w-0 text-base">Capacitación<select aria-label="Filtrar capacitación" className="mt-1 block min-h-11 max-w-full rounded-lg border px-2" value={lessonId || ''} onChange={event => setLesson(Number(event.target.value) || undefined)}><option value="">Todas</option>{lessons.map(lesson => <option key={lesson.id} value={lesson.id}>{lesson.title}</option>)}</select></label>
      <button className="min-h-11 rounded-lg border px-3 text-base disabled:opacity-50" disabled={!report.data || report.isFetching} onClick={exportWorkbook}>Exportar actividad a Excel</button>
      <button className="min-h-11 rounded-lg border px-3 text-base" onClick={() => void report.refetch()}>Actualizar</button>
    </div>
    {report.isLoading && <p role="status">Cargando actividad…</p>}
    {report.error && <p role="alert" className="text-red-800">{report.error.message}</p>}
    {report.data?.truncated && <p role="status" className="rounded-lg bg-amber-50 p-3 text-amber-950">Se muestran hasta {report.data.limit} registros por lista. Filtra por trabajador o capacitación para acotar los resultados.</p>}
    <h3 className="my-3 text-lg font-semibold">Intentos de evaluación</h3>
    <div className="space-y-3">{report.data?.attempts.map(row => <article key={row.id} className="rounded-lg border p-3 text-base"><h4 className="font-semibold">{row.workerName} · {row.title}</h4><p>Intento {row.attemptNumber} · {row.passed ? 'Aprobado' : 'Reprobado'} · {row.correctCount}/{row.questionCount} aciertos · {formatCourseScore(row.scoreTenths)}</p><p className="mt-1 break-words text-slate-600">Inicio: {when(row.startedAt)} · Fin: {when(row.finishedAt)} · {row.completedScreens} pantallas completas.</p></article>)}{report.data && !report.data.attempts.length && <p>Sin intentos de evaluación registrados.</p>}</div>
    <h3 className="my-4 text-lg font-semibold">Recorrido y práctica</h3>
    <div className="space-y-3">{report.data?.progress.map(row => <details key={`${row.workerId}-${row.lessonId}-${row.contentVersion}`} className="rounded-lg border p-3 text-base"><summary className="min-h-11 cursor-pointer break-words font-semibold">{row.workerName} · {row.title} · {row.screens.filter(screen => screen.completed).length}/{row.screens.length} pantallas completas{row.stale ? ' · Versión anterior' : ''}</summary><p className="my-2 text-slate-600">Última posición: {row.pageIndex + 1} · Actualización: {when(row.updatedAt)}</p>{row.stale && <p className="mb-2 text-amber-950">Registro conservado de una versión anterior; no representa el avance del contenido vigente.</p>}<ol className="space-y-2">{row.screens.map(screen => <li key={screen.screenId} className="rounded-lg bg-slate-50 p-3"><b>{screen.title}</b> · {screen.completed ? 'Completa' : 'Pendiente'}<ul className="mt-2 space-y-1">{screen.activities.map(activity => <li key={activity.componentIndex} className="break-words">{activity.kind.replaceAll('_', ' ')}: {activity.seen} tarjetas vistas; {activity.found} peligros; {activity.sequenceSteps} pasos; {activity.sequenceErrors} errores de orden; {activity.attempts} intentos y {activity.correct} aciertos formativos{activity.activated ? '; barras activadas' : ''}.</li>)}</ul></li>)}</ol></details>)}{report.data && !report.data.progress.length && <p>Sin recorridos interactivos registrados.</p>}</div>
  </section>;
}
