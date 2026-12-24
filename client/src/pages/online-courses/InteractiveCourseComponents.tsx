import { Fragment, useId, useState, type ReactNode } from "react";
import type {
  InteractiveActivityState,
  InteractiveComponent,
  InteractiveEvent,
  InteractiveScreen,
} from "@shared/interactiveCourses";
import "./InteractiveCourseComponents.css";

export interface InteractiveCourseScreenProps {
  screen: InteractiveScreen;
  states: Record<string, InteractiveActivityState>;
  onEvent: (event: InteractiveEvent) => void;
  busy?: boolean;
  /** The controller can own the visible heading and focus target. */
  showTitle?: boolean;
  /** Trusted platform resource URLs, indexed by the name after asset:. */
  assetUrls?: Record<string, string>;
}

/** Only React text nodes, strong and em are produced; author text is never HTML. */
function inlineText(text: string): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern = /\*\*([^*]+(?:\*(?!\*)[^*]+)*)\*\*|\*([^*\n]+)\*/g;
  let from = 0;
  for (const match of Array.from(text.matchAll(pattern))) {
    const at = match.index ?? 0;
    if (at > from) tokens.push(text.slice(from, at));
    tokens.push(
      match[1] !== undefined ? (
        <strong key={at}>{inlineText(match[1])}</strong>
      ) : (
        <em key={at}>{match[2]}</em>
      )
    );
    from = at + match[0].length;
  }
  if (from < text.length) tokens.push(text.slice(from));
  return tokens;
}

export function InteractiveText({
  text,
  className,
  inline = false,
}: {
  text: string;
  className?: string;
  inline?: boolean;
}) {
  if (inline) return <span className={className}>{inlineText(text)}</span>;
  return (
    <div className={["ic-text", className].filter(Boolean).join(" ")}>
      {text.split(/\r?\n\s*\r?\n/).map((paragraph, index) => (
        <p key={index}>{inlineText(paragraph)}</p>
      ))}
    </div>
  );
}

type ComponentOf<T extends InteractiveComponent["tipo"]> = Extract<
  InteractiveComponent,
  { tipo: T }
>;
type Send = (
  action: Omit<InteractiveEvent, "screenId" | "componentIndex">
) => void;
type ActivityProps<T extends InteractiveComponent["tipo"]> = {
  component: ComponentOf<T>;
  state: InteractiveActivityState;
  send: Send;
  busy: boolean;
};

const formatNumber = (value: number) =>
  new Intl.NumberFormat("es-EC", {
    maximumFractionDigits: 2,
  }).format(value);
const validIndex = (value: number, length: number) =>
  Number.isInteger(value) && value >= 0 && value < length;

function Highlight({ component }: { component: ComponentOf<"destacado"> }) {
  return (
    <InteractiveText
      className={`ic-highlight ic-highlight--${component.estilo ?? "callout"}`}
      text={component.texto}
    />
  );
}

function RevealCards({
  component,
  state,
  send,
  busy,
}: ActivityProps<"tarjetas_reveladas">) {
  const id = useId();
  const seen = new Set(
    (state.seen ?? []).filter(index =>
      validIndex(index, component.tarjetas.length)
    )
  );
  const finished =
    component.tarjetas.length > 0 && seen.size === component.tarjetas.length;
  return (
    <section aria-label="Tarjetas para descubrir" className="ic-activity">
      <p className="ic-instruction">Toca cada tarjeta para ver su detalle.</p>
      <div className="ic-cards">
        {component.tarjetas.map((card, index) => {
          const viewed = seen.has(index);
          return (
            <div
              className={`ic-card ic-tone--${card.tono ?? "teal"}`}
              key={index}
            >
              <button
                type="button"
                aria-expanded={viewed}
                aria-controls={`${id}-${index}`}
                disabled={busy}
                onClick={() => {
                  if (!viewed) send({ kind: "reveal", index });
                }}
              >
                <span className="ic-card-title">
                  {card.icono && (
                    <span className="ic-author-icon" aria-hidden="true">
                      {card.icono}
                    </span>
                  )}
                  <InteractiveText text={card.titulo} inline />
                </span>
                <span className="ic-card-state">
                  {viewed ? "✓ Vista" : "Toca para ver"}
                </span>
              </button>
              <div id={`${id}-${index}`} hidden={!viewed}>
                {viewed && (
                  <InteractiveText
                    text={card.detalle}
                    className="ic-card-detail"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="ic-progress-text"
      >
        Vistas: {seen.size} de {component.tarjetas.length}
        {finished ? ". ✓ Todas las tarjetas vistas." : ""}
      </p>
      {finished && component.alCompletar && (
        <Highlight component={component.alCompletar} />
      )}
    </section>
  );
}

export function interactiveQuestionStatus(
  question: ComponentOf<"preguntas_inmediatas">["items"][number],
  history: number[] = []
) {
  const answers = Array.from(
    new Set(
      history.filter(index => validIndex(index, question.opciones.length))
    )
  );
  const correct = answers.includes(question.correcta);
  const wrongCount = answers.filter(
    index => index !== question.correcta
  ).length;
  return {
    answers,
    correct,
    wrongCount,
    finished: correct || wrongCount >= (question.opciones.length === 2 ? 1 : 2),
  };
}

function ImmediateQuestions({
  component,
  state,
  send,
  busy,
}: ActivityProps<"preguntas_inmediatas">) {
  const id = useId();
  const statuses = component.items.map((question, index) =>
    interactiveQuestionStatus(question, state.answers?.[String(index)])
  );
  const finishedCount = statuses.filter(status => status.finished).length;
  return (
    <section className="ic-questions" aria-label="Preguntas de práctica">
      {component.items.map((question, questionIndex) => {
        if (
          component.secuencial &&
          statuses.slice(0, questionIndex).some(status => !status.finished)
        )
          return null;
        const status = statuses[questionIndex];
        const feedbackId = `${id}-feedback-${questionIndex}`;
        return (
          <fieldset className="ic-question" key={questionIndex}>
            <legend>
              <InteractiveText text={question.enunciado} inline />
            </legend>
            <div
              className={`ic-options ${component.modo === "lista" ? "ic-options--list" : ""}`}
            >
              {question.opciones.map((option, index) => {
                const tried = status.answers.includes(index);
                const correct = status.finished && index === question.correcta;
                const wrong = tried && index !== question.correcta;
                return (
                  <button
                    type="button"
                    key={index}
                    disabled={busy || status.finished || tried}
                    className={`ic-option ${correct ? "ic-success" : wrong ? "ic-error" : ""}`}
                    aria-describedby={feedbackId}
                    onClick={() =>
                      send({ kind: "answer", index, questionIndex })
                    }
                  >
                    <InteractiveText text={option} inline />
                    {correct && (
                      <span className="ic-option-state">
                        ✓ Respuesta correcta
                      </span>
                    )}
                    {wrong && (
                      <span className="ic-option-state">
                        ✗ Intento incorrecto
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div
              id={feedbackId}
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className={`ic-feedback ${status.correct ? "ic-success" : status.wrongCount ? "ic-error" : ""}`}
            >
              {status.finished ? (
                <>
                  <p>
                    <strong>
                      {status.correct
                        ? "✓ Correcto."
                        : "✗ La respuesta correcta es:"}
                    </strong>
                    {!status.correct && (
                      <>
                        {" "}
                        <InteractiveText
                          text={question.opciones[question.correcta]}
                          inline
                        />
                        .
                      </>
                    )}
                  </p>
                  <InteractiveText text={question.explicacion ?? ""} />
                  <p className="ic-secondary">
                    Pregunta terminada. Esta práctica no suma nota.
                  </p>
                </>
              ) : status.wrongCount > 0 ? (
                <>
                  <p>
                    <strong>
                      ✗ No es correcto. Puedes reintentar con otra opción.
                    </strong>
                  </p>
                  <InteractiveText
                    text={
                      question.pista ??
                      "Piensa otra vez en la situación antes de elegir."
                    }
                  />
                </>
              ) : null}
            </div>
          </fieldset>
        );
      })}
      <p role="status" aria-live="polite" className="ic-progress-text">
        Preguntas terminadas: {finishedCount} de {component.items.length}.
      </p>
    </section>
  );
}

/** A stable permutation across renders/reloads; the first suggestion is never step zero. */
export function interactiveSequenceOrder(
  length: number,
  seed: string
): number[] {
  const order = Array.from({ length }, (_, index) => index);
  let hash = 2166136261;
  for (const char of seed)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  for (let index = length - 1; index > 0; index--) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const target = (hash >>> 0) % (index + 1);
    [order[index], order[target]] = [order[target], order[index]];
  }
  if (length > 1 && order[0] === 0) [order[0], order[1]] = [order[1], order[0]];
  return order;
}

function Sequence({
  component,
  state,
  send,
  busy,
  seed,
}: ActivityProps<"ordenar_secuencia"> & { seed: string }) {
  // Only a confirmed correct prefix can populate the staircase.
  const placed: number[] = [];
  for (const index of state.sequence ?? []) {
    if (index !== placed.length || index >= component.items.length) break;
    placed.push(index);
  }
  const step = placed.length;
  const finished =
    component.items.length > 0 && step === component.items.length;
  const error =
    (state.sequenceErrors ?? 0) > 0 &&
    state.lastChoice !== undefined &&
    state.lastChoice !== step - 1;
  return (
    <section className="ic-sequence" aria-label="Ordenar la secuencia">
      <p className="ic-instruction">Toca las medidas en el orden correcto.</p>
      <p className="ic-direction">{component.etiquetas?.arriba ?? "Inicio"}</p>
      <ol className="ic-staircase" aria-label="Pasos ubicados">
        {placed.map(index => (
          <li
            key={index}
            className={`ic-stair ic-stair--${index % 6}`}
            style={{
              width: `${100 - (component.items.length > 1 ? (index * 30) / (component.items.length - 1) : 0)}%`,
            }}
          >
            <strong>
              ✓ {index + 1}.{" "}
              <InteractiveText text={component.items[index].titulo} inline />
            </strong>
            <InteractiveText text={component.items[index].detalle} />
          </li>
        ))}
      </ol>
      <p className="ic-direction">{component.etiquetas?.abajo ?? "Final"}</p>
      {!finished && (
        <div className="ic-sequence-pool" aria-label="Medidas por ordenar">
          {interactiveSequenceOrder(component.items.length, seed)
            .filter(index => index >= step)
            .map(index => (
              <button
                type="button"
                key={`${index}-${state.sequenceErrors ?? 0}`}
                disabled={busy}
                className={`ic-sequence-option ${error && state.lastChoice === index ? "ic-shake ic-error" : ""}`}
                onClick={() => send({ kind: "sequence", index })}
              >
                <InteractiveText text={component.items[index].titulo} inline />
              </button>
            ))}
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={`ic-feedback ${error && !finished ? "ic-error" : "ic-success"}`}
      >
        <p>
          Pasos ubicados: {step} de {component.items.length}.
        </p>
        {finished ? (
          <>
            <p>
              <strong>✓ Secuencia terminada.</strong>
            </p>
            <InteractiveText text={component.mensajeFinal ?? ""} />
          </>
        ) : error ? (
          <>
            <p>
              <strong>✗ Esa medida no es el siguiente paso.</strong>
            </p>
            <InteractiveText
              text={
                component.pistas?.[step] ??
                "Piensa qué medida es más segura en este paso."
              }
            />
          </>
        ) : step > 0 ? (
          <p>✓ Bien. Elige la siguiente medida.</p>
        ) : (
          <p>Elige la primera medida.</p>
        )}
      </div>
    </section>
  );
}

function BarChart({
  component,
  state,
  send,
  busy,
}: ActivityProps<"grafico_barras">) {
  const data = component.datos.slice(0, 7);
  const maximum = Math.max(1, ...data.map(bar => bar.valor));
  const selected =
    state.selectedBar !== undefined &&
    validIndex(state.selectedBar, data.length)
      ? state.selectedBar
      : undefined;
  return (
    <section
      className="ic-bar-chart"
      aria-label={component.titulo ?? "Gráfico de barras"}
    >
      {component.titulo && <h3>{component.titulo}</h3>}
      <p className="ic-secondary">
        Escala desde 0 hasta {formatNumber(maximum)}. Toca una barra para ver su
        detalle.
      </p>
      <div
        className="ic-chart"
        role="group"
        aria-label="Datos del gráfico, base cero"
      >
        {data.map((bar, index) => (
          <button
            type="button"
            key={index}
            className={`ic-chart-button ${selected === index ? "ic-chart-button--selected" : ""}`}
            aria-label={`${bar.etiqueta}: ${formatNumber(bar.valor)}`}
            aria-pressed={selected === index}
            disabled={busy}
            onClick={() => send({ kind: "chart", index })}
          >
            <span className="ic-chart-area" aria-hidden="true">
              <span
                className="ic-chart-bar"
                style={{
                  height: `${(Math.max(0, bar.valor) / maximum) * 100}%`,
                }}
              />
            </span>
            <span className="ic-chart-label">{bar.etiqueta}</span>
            <span className="ic-chart-value">{formatNumber(bar.valor)}</span>
            {selected === index && (
              <span className="ic-sr-only">Seleccionada</span>
            )}
          </button>
        ))}
      </div>
      <p className="ic-chart-zero">0 · Base de la escala</p>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="ic-feedback"
      >
        {selected !== undefined ? (
          <>
            <strong>
              {data[selected].etiqueta}: {formatNumber(data[selected].valor)}
            </strong>
            <InteractiveText text={data[selected].detalle ?? ""} />
          </>
        ) : (
          <p>No hay ninguna barra seleccionada.</p>
        )}
      </div>
      <p className="ic-secondary">Este gráfico no bloquea el avance.</p>
    </section>
  );
}

function GoalBars({
  component,
  state,
  send,
  busy,
}: ActivityProps<"barras_meta">) {
  return (
    <section className="ic-goals" aria-label="Barras de metas">
      {component.grupos.map((group, groupIndex) => (
        <div className="ic-goal-group" key={groupIndex}>
          <h3>{group.titulo}</h3>
          {group.barras.map((bar, index) => {
            const value = state.activated
              ? Math.max(0, Math.min(bar.valor, bar.max))
              : 0;
            const percentage = bar.max > 0 ? (value / bar.max) * 100 : 0;
            return (
              <div className="ic-goal" key={index}>
                <p className="ic-goal-label">
                  {bar.etiqueta}{" "}
                  <span className="ic-secondary">
                    ({formatNumber(bar.valor)} de {formatNumber(bar.max)})
                  </span>
                </p>
                <div
                  className="ic-goal-track"
                  role="progressbar"
                  aria-label={bar.etiqueta}
                  aria-valuemin={0}
                  aria-valuemax={bar.max}
                  aria-valuenow={value}
                  aria-valuetext={
                    state.activated
                      ? `${formatNumber(bar.valor)} de ${formatNumber(bar.max)}`
                      : "Pendiente de activar"
                  }
                >
                  <span
                    className={`ic-goal-fill ic-goal-fill--${bar.color ?? "navy"}`}
                    style={{ width: `${percentage}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ))}
      <button
        type="button"
        className="ic-primary"
        disabled={busy || Boolean(state.activated)}
        onClick={() => send({ kind: "activate" })}
      >
        {component.boton ?? "Ver la meta"}
      </button>
      <p role="status" aria-live="polite" className="ic-progress-text">
        {state.activated
          ? "✓ Metas visibles. Actividad terminada."
          : "Las barras empiezan vacías. Actívalas para ver la meta."}
      </p>
    </section>
  );
}

/** Author URLs are never accepted. The supplied map is the platform resource boundary. */
export function interactiveAssetUrl(
  reference: string,
  assetUrls: Record<string, string> = {}
): string | undefined {
  const match = /^asset:([a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:svg|png))$/.exec(
    reference
  );
  if (!match) return undefined;
  const name = match[1];
  const mapped = Object.prototype.hasOwnProperty.call(assetUrls, name)
    ? assetUrls[name]
    : Object.prototype.hasOwnProperty.call(assetUrls, reference)
      ? assetUrls[reference]
      : undefined;
  if (mapped !== undefined) {
    if (/^\/(?!\/)[^\\\u0000-\u0020]*$/.test(mapped)) return mapped;
    try {
      const url = new URL(mapped);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !/[\\\u0000-\u0020]/.test(mapped)
      )
        return mapped;
    } catch {
      /* Missing or unsafe platform resource. */
    }
    return undefined;
  }
  return name === "bodega.svg" ? "/course-assets/bodega.svg" : undefined;
}

function Scene({
  component,
  state,
  send,
  busy,
  assetUrls,
}: ActivityProps<"escena_interactiva"> & {
  assetUrls?: Record<string, string>;
}) {
  const url = interactiveAssetUrl(component.imagen, assetUrls);
  return (
    <SceneResource
      key={url ?? component.imagen}
      component={component}
      state={state}
      send={send}
      busy={busy}
      url={url}
    />
  );
}

function SceneResource({
  component,
  state,
  send,
  busy,
  url,
}: ActivityProps<"escena_interactiva"> & { url?: string }) {
  // Loading is transient presentation state, never persisted activity/completion state.
  const [resourceStatus, setResourceStatus] = useState<
    "loading" | "ready" | "error"
  >(url ? "loading" : "error");
  const found = new Set(
    (state.found ?? []).filter(id =>
      component.puntos.some(point => point.id === id)
    )
  );
  const complete =
    component.puntos.length > 0 && found.size === component.puntos.length;
  const hinted = component.puntos.find(
    point => point.id === state.hintPoint && !found.has(point.id)
  );
  const unavailable = resourceStatus !== "ready";
  const disabled = busy || unavailable;
  const discover = (pointId: string) => {
    if (
      !disabled &&
      !found.has(pointId) &&
      component.puntos.some(point => point.id === pointId)
    )
      send({ kind: "point", pointId });
  };
  return (
    <section
      className="ic-scene-activity"
      aria-label="Escena para encontrar peligros"
    >
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="ic-progress-text"
      >
        Encontrados: {found.size} de {component.puntos.length}.
      </p>
      {resourceStatus === "error" && (
        <p role="alert" className="ic-feedback ic-error">
          No se pudo cargar la imagen de esta actividad. El recurso debe estar
          disponible en el almacén de la plataforma; no es posible completar la
          escena sin él.
        </p>
      )}
      {resourceStatus === "loading" && (
        <p role="status" className="ic-secondary">
          Cargando la imagen de la actividad…
        </p>
      )}
      {url && (
        <div className="ic-scene">
          <img
            src={url}
            alt={component.descripcionAccesible}
            onLoad={() => setResourceStatus("ready")}
            onError={() => setResourceStatus("error")}
          />
          {resourceStatus === "ready" &&
            component.puntos.map((point, index) => {
              const seen = found.has(point.id);
              const isHinted = hinted?.id === point.id;
              const zone = point.zona;
              const width = Math.max(0, Math.min(100, zone.ancho));
              const height = Math.max(0, Math.min(100, zone.alto));
              return (
                <button
                  type="button"
                  key={point.id}
                  disabled={disabled || seen}
                  aria-label={`${point.nombre}${seen ? ": encontrado" : ": descubrir peligro"}`}
                  aria-pressed={seen}
                  className={`ic-hotspot ${seen ? "ic-hotspot--found" : ""} ${isHinted ? "ic-hotspot--hint" : ""}`}
                  style={{
                    left: `clamp(0px, ${Math.max(0, zone.x)}%, calc(100% - max(44px, ${width}%)))`,
                    top: `clamp(0px, ${Math.max(0, zone.y)}%, calc(100% - max(44px, ${height}%)))`,
                    width: `${width}%`,
                    height: `${height}%`,
                  }}
                  onClick={() => discover(point.id)}
                >
                  {seen ? (
                    <span aria-hidden="true">✓</span>
                  ) : (
                    <span className="ic-sr-only">Zona {index + 1}</span>
                  )}
                </button>
              );
            })}
        </div>
      )}
      <button
        type="button"
        className="ic-primary"
        disabled={disabled || complete}
        onClick={() => send({ kind: "hint" })}
      >
        Dame una pista
      </button>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="ic-feedback"
      >
        {hinted && resourceStatus === "ready" && (
          <>
            <strong>Pista: </strong>
            <InteractiveText
              text={hinted.pista ?? "Busca en la zona resaltada."}
              inline
            />
          </>
        )}
        {complete && resourceStatus === "ready" && (
          <>
            <p>
              <strong>✓ Encontraste todos los peligros.</strong>
            </p>
            <InteractiveText text={component.textoFinal ?? ""} />
          </>
        )}
      </div>
      <details className="ic-scene-alternative">
        <summary>
          Alternativa accesible: explorar los peligros en una lista
        </summary>
        <p className="ic-secondary">
          También puedes encontrar cada punto desde estos botones, con Tab,
          Enter o espacio.
        </p>
        <ul>
          {component.puntos.map((point, index) => (
            <li key={point.id}>
              <button
                type="button"
                disabled={disabled || found.has(point.id)}
                aria-label={`Explorar ${point.nombre}`}
                onClick={() => discover(point.id)}
              >
                {found.has(point.id)
                  ? `✓ ${point.nombre} · Encontrado`
                  : `Explorar punto ${index + 1}`}
              </button>
            </li>
          ))}
        </ul>
      </details>
      <div
        className="ic-found-details"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {component.puntos
          .filter(point => found.has(point.id))
          .map(point => (
            <article className="ic-feedback ic-success" key={point.id}>
              <h3>✓ {point.nombre} · Encontrado</h3>
              <InteractiveText text={point.explicacion} />
            </article>
          ))}
      </div>
    </section>
  );
}

export default function InteractiveCourseScreen({
  screen,
  states,
  onEvent,
  busy = false,
  assetUrls,
  showTitle = true,
}: InteractiveCourseScreenProps) {
  const titleId = useId();
  return (
    <section
      className="interactive-course"
      aria-labelledby={showTitle ? titleId : undefined}
      aria-label={showTitle ? undefined : screen.titulo}
      aria-busy={busy}
      lang="es"
    >
      {showTitle && (
        <h2 id={titleId} className="ic-screen-title">
          {screen.titulo}
        </h2>
      )}
      {busy && (
        <p role="status" aria-live="polite" className="ic-secondary">
          Guardando tu acción…
        </p>
      )}
      {screen.componentes.map((component, componentIndex) => {
        const state = states[String(componentIndex)] ?? {};
        const send: Send = action => {
          if (!busy)
            onEvent({ screenId: screen.id, componentIndex, ...action });
        };
        const common = { state, send, busy };
        let content: ReactNode;
        switch (component.tipo) {
          case "texto":
            content = (
              <InteractiveText
                text={component.texto}
                className={`ic-copy--${component.estilo ?? "normal"}`}
              />
            );
            break;
          case "destacado":
            content = <Highlight component={component} />;
            break;
          case "tarjetas_reveladas":
            content = <RevealCards component={component} {...common} />;
            break;
          case "preguntas_inmediatas":
            content = <ImmediateQuestions component={component} {...common} />;
            break;
          case "flujo":
            content = (
              <ol className="ic-flow" aria-label="Pasos del flujo">
                {component.pasos.map((step, index) => (
                  <li key={index}>
                    <span className="ic-flow-chip">
                      <span className="ic-sr-only">Paso {index + 1}: </span>
                      <InteractiveText text={step} inline />
                    </span>
                    {index < component.pasos.length - 1 && (
                      <span className="ic-flow-arrow" aria-hidden="true">
                        →
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            );
            break;
          case "ordenar_secuencia":
            content = (
              <Sequence
                component={component}
                {...common}
                seed={`${screen.id}:${componentIndex}`}
              />
            );
            break;
          case "grafico_barras":
            content = <BarChart component={component} {...common} />;
            break;
          case "barras_meta":
            content = <GoalBars component={component} {...common} />;
            break;
          case "escena_interactiva":
            content = (
              <Scene component={component} {...common} assetUrls={assetUrls} />
            );
            break;
          default:
            content = (
              <p role="alert" className="ic-feedback ic-error">
                Este componente no está disponible.
              </p>
            );
        }
        return (
          <Fragment key={`${screen.id}:${componentIndex}`}>
            <div className="ic-component" data-component-type={component.tipo}>
              {content}
            </div>
          </Fragment>
        );
      })}
    </section>
  );
}
