import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { coursePath } from "./coursePaths";
import { CourseNav, Shell } from "./PortalPage";
import "./CertificatePage.css";

export default function CertificatePage() {
  const [location] = useLocation();
  const parts = location.split("/").filter(Boolean);
  const id = Number(parts[parts.length - 1]);
  const kind = parts[parts.length - 2];
  const valid = kind === "capacitacion" || kind === "modulo" || kind === "campo";
  const certificate = trpc.onlineCourses.certificate.useQuery(
    { kind: valid ? kind : "capacitacion", id },
    { enabled: valid && Number.isInteger(id) && id > 0, retry: false }
  );

  if (!valid) return <Shell><p>Certificado no disponible.</p></Shell>;
  if (certificate.isLoading) return <Shell><p>Cargando…</p></Shell>;
  if (certificate.error || !certificate.data) return <Shell><p>{certificate.error?.message || "Certificado no disponible."}</p></Shell>;
  const data = certificate.data;
  const presentation = data as typeof data & { durationMin?: number; stages?: string[]; signatures?: string[]; logoUrl?: string | null; correct?: number; total?: number };
  const signatures = presentation.signatures?.length === 2 ? presentation.signatures : ["Responsable de Talento Humano", "Representante legal"];

  return <main className="isge-course-certificate mx-auto max-w-3xl px-4 py-8 sm:px-6">
    <div className="print:hidden"><CourseNav /></div>
    <div className="mb-4 flex flex-wrap gap-2 print:hidden">
      <button className="min-h-11 rounded-md bg-emerald-700 px-3 py-2 text-base text-white" onClick={() => window.print()}>Imprimir o guardar en PDF</button>
      <a className="min-h-11 rounded-md border px-3 py-2 text-base" href={coursePath("/")}>Volver al portal</a>
    </div>
    <article className="isge-certificate-paper">
      {presentation.logoUrl && <img src={presentation.logoUrl} className="isge-certificate-logo" alt={`Logo de ${data.companyName}`} />}
      <p className="isge-certificate-company">{data.companyName}</p>
      <p className="isge-certificate-heading">Certificado de aprobación</p>
      <p className="mt-6">Se confiere el presente certificado a</p>
      <p className="isge-certificate-name">{data.workerName}</p>
      <p className="text-base text-slate-600">C.I. {data.cedula}</p>
      <p className="mt-5">por haber aprobado {data.kind === "capacitacion" ? "la capacitación" : data.kind === "modulo" ? "el módulo" : "el campo"}</p>
      <h1 className="isge-certificate-title">{data.title}</h1>
      {data.subtitle && <p className="text-base">{data.subtitle}</p>}
      {data.lines.length > 0 && <ul className="isge-certificate-lines">{data.lines.map((line, index) => <li key={`${line.label}-${index}`}><span>{line.label}</span><span>{line.detail}</span></li>)}</ul>}
      {!!presentation.stages?.length && <section className="isge-certificate-stages"><h2>Etapas recorridas</h2><ol>{presentation.stages.map((stage, index) => <li key={`${stage}-${index}`}>{stage}</li>)}</ol></section>}
      <p className="mt-5 font-medium">Duración: {presentation.durationMin !== undefined ? `${presentation.durationMin} minutos` : `${data.hours} ${data.hours === 1 ? "hora" : "horas"}`} de formación. Nota: {data.scoreLabel}.</p>
      {typeof presentation.correct === "number" && typeof presentation.total === "number" && <p className="mt-2 text-base">Aciertos: {presentation.correct} de {presentation.total}.</p>}
      <p className="isge-certificate-approved">APROBADO</p>
      <div className="isge-certificate-signatures">{signatures.map((signature, index) => <div key={index}>{signature}</div>)}</div>
      <p className="isge-certificate-footer">Emitido el {data.issuedOn}. Código: {data.code}.</p>
    </article>
    <p className="mt-4 text-base text-slate-600 print:hidden">La identidad, la fecha de emisión y el código proceden del registro oficial de la plataforma. Si detectas un error en tus datos, comunícalo al administrador de tu empresa.</p>
  </main>;
}
