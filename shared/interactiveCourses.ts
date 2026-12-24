import type { LessonContent, LessonQuestion } from "./onlineCourses";

export const INTERACTIVE_ALLOWED_DOMAINS = [
  "isge360.com",
  "trabajo.gob.ec",
  "salud.gob.ec",
  "iess.gob.ec",
  "ilo.org",
  "insst.es",
] as const;
export const INTERACTIVE_TONES = [
  "teal",
  "ora",
  "grn",
  "blu",
  "red",
  "yel",
] as const;
export const INTERACTIVE_BAR_COLORS = [
  "navy",
  "verde",
  ...INTERACTIVE_TONES,
] as const;
export const DEFAULT_INTERACTIVE_SIGNATURES = [
  "Responsable de SST",
  "Representante legal",
] as const;
/** Hard resource limits added to bound author input; editorial recommendations remain warnings. */
export const INTERACTIVE_LIMITS = {
  payloadBytes: 200_000,
  screens: 100,
  components: 12,
  text: 5000,
  modules: 20,
  name: 120,
  durationMin: 1,
  durationMax: 480,
  readings: 20,
  groups: 7,
  points: 20,
} as const;

export type InteractiveTone = (typeof INTERACTIVE_TONES)[number];
export type InteractiveBarColor = (typeof INTERACTIVE_BAR_COLORS)[number];
export type InteractiveText = {
  tipo: "texto";
  estilo: "lead" | "normal" | "suave";
  texto: string;
};
export type InteractiveHighlight = {
  tipo: "destacado";
  estilo: "central" | "callout" | "alerta";
  texto: string;
};
export type InteractiveCards = {
  tipo: "tarjetas_reveladas";
  tarjetas: {
    icono: string;
    titulo: string;
    detalle: string;
    tono: InteractiveTone;
  }[];
  alCompletar?: InteractiveHighlight;
};
export type InteractiveImmediateQuestion = {
  enunciado: string;
  opciones: string[];
  correcta: number;
  explicacion: string;
  pista?: string;
};
export type InteractiveQuestions = {
  tipo: "preguntas_inmediatas";
  modo: "botones" | "lista";
  secuencial: boolean;
  items: InteractiveImmediateQuestion[];
};
export type InteractiveFlow = { tipo: "flujo"; pasos: string[] };
export type InteractiveSequence = {
  tipo: "ordenar_secuencia";
  estilo: "escalera";
  etiquetas?: { arriba: string; abajo: string };
  items: { titulo: string; detalle: string }[];
  pistas?: string[];
  mensajeFinal?: string;
};
export type InteractiveChart = {
  tipo: "grafico_barras";
  titulo: string;
  baseCero: true;
  datos: { etiqueta: string; valor: number; detalle: string }[];
};
export type InteractiveGoals = {
  tipo: "barras_meta";
  boton: string;
  grupos: {
    titulo: string;
    barras: {
      etiqueta: string;
      valor: number;
      max: number;
      color: InteractiveBarColor;
    }[];
  }[];
};
export type InteractiveScene = {
  tipo: "escena_interactiva";
  imagen: string;
  descripcionAccesible: string;
  puntos: {
    id: string;
    nombre: string;
    explicacion: string;
    zona: { x: number; y: number; ancho: number; alto: number };
    pista?: string;
  }[];
  textoFinal?: string;
};
export type InteractiveComponent =
  | InteractiveText
  | InteractiveHighlight
  | InteractiveCards
  | InteractiveQuestions
  | InteractiveFlow
  | InteractiveSequence
  | InteractiveChart
  | InteractiveGoals
  | InteractiveScene;
export type InteractiveScreen = {
  id: string;
  modulo: string;
  titulo: string;
  completa: "siempre" | "al_interactuar";
  componentes: InteractiveComponent[];
};
/** Public content never contains final-evaluation questions or correct answers. */
export type InteractiveLessonContent = {
  schemaVersion: "2.0";
  id: string;
  titulo: string;
  idioma: "es";
  duracionMin: number;
  objetivo: string;
  modulos: { id: string; nombre: string }[];
  pantallas: InteractiveScreen[];
  evaluacion: { aprueba: number };
  certificado?: { firmas: string[] };
  lecturas?: { titulo: string; descripcion: string; url: string }[];
  nota?: string;
};
export type AnyLessonContent = LessonContent | InteractiveLessonContent;
export type ParsedInteractiveLessonFile = {
  title: string;
  content: InteractiveLessonContent;
  questions: LessonQuestion[];
  warnings: string[];
};
export type InteractiveActivityState = {
  seen?: number[];
  answers?: Record<string, number[]>;
  sequence?: number[];
  sequenceErrors?: number;
  lastChoice?: number;
  activated?: boolean;
  found?: string[];
  selectedBar?: number;
  hintPoint?: string;
};
export type InteractiveProgress = {
  contentVersion: string;
  pageIndex: number;
  completedScreens: string[];
  activities: Record<string, Record<string, InteractiveActivityState>>;
};
export type InteractiveEvent = {
  screenId: string;
  componentIndex: number;
  kind:
    | "reveal"
    | "answer"
    | "sequence"
    | "activate"
    | "point"
    | "chart"
    | "hint";
  index?: number;
  questionIndex?: number;
  pointId?: string;
};

export function isInteractiveContent(
  value: unknown
): value is InteractiveLessonContent {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { schemaVersion?: unknown }).schemaVersion === "2.0"
  );
}

type Row = Record<string, unknown>;
function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`);
}
function record(value: unknown, path: string, keys?: readonly string[]): Row {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    fail(path, "debe ser un objeto.");
  const row = value as Row;
  if (keys)
    for (const key of Object.keys(row))
      if (!keys.includes(key))
        fail(path ? `${path}.${key}` : key, "campo no permitido.");
  return row;
}
function list(
  value: unknown,
  path: string,
  min: number,
  max: number
): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    fail(path, `debe contener entre ${min} y ${max} elementos.`);
  return value;
}
/** Decode potential tags only to inspect, never to render author-provided HTML. */
function inspectText(value: string): string {
  let text = value;
  try {
    text = decodeURIComponent(text);
  } catch {
    /* Ordinary prose can contain a literal percent sign. */
  }
  for (let round = 0; round < value.length; round++) {
    const next = text
      .replace(
        /&#(?:x([\da-f]+)|(\d+));?/gi,
        (match, hex: string, dec: string) => {
          const code = Number.parseInt(hex || dec, hex ? 16 : 10);
          return code > 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : match;
        }
      )
      .replace(
        /&(lt|gt|amp|quot|apos|colon|tab|newline);?/gi,
        (_, name: string) =>
          ({
            lt: "<",
            gt: ">",
            amp: "&",
            quot: '"',
            apos: "'",
            colon: ":",
            tab: "\t",
            newline: "\n",
          })[name.toLowerCase()] || ""
      );
    if (next === text) break;
    text = next;
  }
  return text;
}
function text(
  value: unknown,
  path: string,
  max: number = INTERACTIVE_LIMITS.text,
  allowEmpty = false
): string {
  if (
    typeof value !== "string" ||
    (!allowEmpty && !value.trim()) ||
    value.length > max
  )
    fail(
      path,
      `debe ser texto${allowEmpty ? "" : " no vacío"} de hasta ${max} caracteres.`
    );
  const decoded = inspectText(value);
  if (
    /[<>]/.test(decoded) ||
    /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|\bon\w+\s*=|\b(?:eval|Function|alert|prompt|confirm|setTimeout|setInterval)\s*\(|\b(?:document|window|console)\s*\.|@(?:import|font-face)\b|[.#][\w-]+\s*\{[^}]*:[^}]*\}|<\s*script|\bexpression\s*\(/i.test(
      decoded
    )
  )
    fail(path, "no se permite HTML, CSS ni JavaScript.");
  return value.trim();
}
function number(
  value: unknown,
  path: string,
  min: number,
  max: number,
  integer = false
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  )
    fail(
      path,
      `debe ser un número${integer ? " entero" : ""} entre ${min} y ${max}.`
    );
  return value;
}
function choice<T extends string>(
  value: unknown,
  path: string,
  values: readonly T[]
): T {
  if (typeof value !== "string" || !values.includes(value as T))
    fail(path, `debe ser ${values.join(", ")}.`);
  return value as T;
}
function identifier(value: unknown, path: string): string {
  const id = text(value, path, INTERACTIVE_LIMITS.name);
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) ||
    ["__proto__", "constructor", "prototype"].includes(id)
  )
    fail(
      path,
      "identificador no válido; use letras, números, guiones o guiones bajos, sin espacios."
    );
  return id;
}
function unique(id: string, ids: Set<string>, path: string): void {
  if (ids.has(id)) fail(path, "identificador duplicado.");
  ids.add(id);
}
function optionalText(
  row: Row,
  key: string,
  path: string,
  max?: number
): string | undefined {
  return row[key] === undefined
    ? undefined
    : text(row[key], `${path}.${key}`, max);
}
function highlight(value: unknown, path: string): InteractiveHighlight {
  const row = record(value, path, ["tipo", "estilo", "texto"]);
  return {
    tipo: choice(row.tipo, `${path}.tipo`, ["destacado"]),
    estilo: choice(row.estilo, `${path}.estilo`, [
      "central",
      "callout",
      "alerta",
    ]),
    texto: text(row.texto, `${path}.texto`),
  };
}
function parseQuestion(
  value: unknown,
  path: string,
  final = false
): InteractiveImmediateQuestion {
  const row = record(
    value,
    path,
    final
      ? ["enunciado", "opciones", "correcta"]
      : ["enunciado", "opciones", "correcta", "explicacion", "pista"]
  );
  const opciones = list(row.opciones, `${path}.opciones`, final ? 4 : 2, 4).map(
    (option, index) => text(option, `${path}.opciones[${index}]`)
  );
  return {
    enunciado: text(row.enunciado, `${path}.enunciado`),
    opciones,
    correcta: number(
      row.correcta,
      `${path}.correcta`,
      0,
      opciones.length - 1,
      true
    ),
    explicacion: final ? "" : text(row.explicacion, `${path}.explicacion`),
    ...(row.pista === undefined
      ? {}
      : { pista: text(row.pista, `${path}.pista`) }),
  };
}
function parseComponent(
  value: unknown,
  path: string,
  warnings: string[]
): InteractiveComponent {
  const raw = record(value, path);
  const tipo = choice(raw.tipo, `${path}.tipo`, [
    "texto",
    "destacado",
    "tarjetas_reveladas",
    "preguntas_inmediatas",
    "flujo",
    "ordenar_secuencia",
    "grafico_barras",
    "barras_meta",
    "escena_interactiva",
  ]);
  switch (tipo) {
    case "texto": {
      const row = record(raw, path, ["tipo", "estilo", "texto"]);
      const texto = text(row.texto, `${path}.texto`);
      if (texto.split(/\s+/).length > 40)
        warnings.push(`${path}.texto: más de 40 palabras; conviene abreviar.`);
      return {
        tipo,
        estilo: choice(row.estilo, `${path}.estilo`, [
          "lead",
          "normal",
          "suave",
        ]),
        texto,
      };
    }
    case "destacado":
      return highlight(raw, path);
    case "tarjetas_reveladas": {
      const row = record(raw, path, ["tipo", "tarjetas", "alCompletar"]);
      const tarjetas = list(row.tarjetas, `${path}.tarjetas`, 1, 6).map(
        (card, index) => {
          const p = `${path}.tarjetas[${index}]`,
            r = record(card, p, ["icono", "titulo", "detalle", "tono"]);
          return {
            icono:
              r.icono === undefined
                ? ""
                : text(r.icono, `${p}.icono`, 120, true),
            titulo: text(r.titulo, `${p}.titulo`, 120),
            detalle: text(r.detalle, `${p}.detalle`),
            tono: choice(r.tono, `${p}.tono`, INTERACTIVE_TONES),
          };
        }
      );
      return {
        tipo,
        tarjetas,
        ...(row.alCompletar === undefined
          ? {}
          : { alCompletar: highlight(row.alCompletar, `${path}.alCompletar`) }),
      };
    }
    case "preguntas_inmediatas": {
      const row = record(raw, path, ["tipo", "modo", "secuencial", "items"]);
      if (row.secuencial !== undefined && typeof row.secuencial !== "boolean")
        fail(`${path}.secuencial`, "debe ser booleano.");
      return {
        tipo,
        modo: choice(row.modo, `${path}.modo`, ["botones", "lista"]),
        secuencial: row.secuencial === true,
        items: list(row.items, `${path}.items`, 1, 5).map((item, index) =>
          parseQuestion(item, `${path}.items[${index}]`)
        ),
      };
    }
    case "flujo": {
      const row = record(raw, path, ["tipo", "pasos"]);
      const pasos = list(row.pasos, `${path}.pasos`, 1, 5).map(
        (step, index) => {
          const p = `${path}.pasos[${index}]`,
            result = text(step, p, 120);
          if (result.split(/\s+/).length > 4)
            fail(p, "debe tener como máximo 4 palabras.");
          return result;
        }
      );
      return { tipo, pasos };
    }
    case "ordenar_secuencia": {
      const row = record(raw, path, [
        "tipo",
        "estilo",
        "etiquetas",
        "items",
        "pistas",
        "mensajeFinal",
      ]);
      const items = list(row.items, `${path}.items`, 3, 6).map(
        (item, index) => {
          const p = `${path}.items[${index}]`,
            r = record(item, p, ["titulo", "detalle"]);
          return {
            titulo: text(r.titulo, `${p}.titulo`, 120),
            detalle: text(r.detalle, `${p}.detalle`),
          };
        }
      );
      let etiquetas: InteractiveSequence["etiquetas"];
      if (row.etiquetas !== undefined) {
        const r = record(row.etiquetas, `${path}.etiquetas`, [
          "arriba",
          "abajo",
        ]);
        etiquetas = {
          arriba: text(r.arriba, `${path}.etiquetas.arriba`, 120),
          abajo: text(r.abajo, `${path}.etiquetas.abajo`, 120),
        };
      }
      const pistas =
        row.pistas === undefined
          ? undefined
          : list(row.pistas, `${path}.pistas`, items.length, items.length).map(
              (hint, index) => text(hint, `${path}.pistas[${index}]`)
            );
      return {
        tipo,
        estilo: choice(row.estilo, `${path}.estilo`, ["escalera"]),
        items,
        ...(etiquetas ? { etiquetas } : {}),
        ...(pistas ? { pistas } : {}),
        ...(row.mensajeFinal === undefined
          ? {}
          : { mensajeFinal: optionalText(row, "mensajeFinal", path) }),
      };
    }
    case "grafico_barras": {
      const row = record(raw, path, ["tipo", "titulo", "baseCero", "datos"]);
      if (row.baseCero !== true) fail(`${path}.baseCero`, "debe ser true.");
      const datos = list(row.datos, `${path}.datos`, 1, 7).map(
        (item, index) => {
          const p = `${path}.datos[${index}]`,
            r = record(item, p, ["etiqueta", "valor", "detalle"]);
          return {
            etiqueta: text(r.etiqueta, `${p}.etiqueta`, 120),
            valor: number(r.valor, `${p}.valor`, 0, Number.MAX_SAFE_INTEGER),
            detalle: text(r.detalle, `${p}.detalle`),
          };
        }
      );
      return {
        tipo,
        titulo: text(row.titulo, `${path}.titulo`, 120),
        baseCero: true,
        datos,
      };
    }
    case "barras_meta": {
      const row = record(raw, path, ["tipo", "boton", "grupos"]);
      const grupos = list(
        row.grupos,
        `${path}.grupos`,
        1,
        INTERACTIVE_LIMITS.groups
      ).map((group, index) => {
        const p = `${path}.grupos[${index}]`,
          r = record(group, p, ["titulo", "barras"]);
        const barras = list(r.barras, `${p}.barras`, 1, 7).map((bar, i) => {
          const bp = `${p}.barras[${i}]`,
            b = record(bar, bp, ["etiqueta", "valor", "max", "color"]);
          const max = number(
            b.max,
            `${bp}.max`,
            Number.MIN_VALUE,
            Number.MAX_SAFE_INTEGER
          );
          return {
            etiqueta: text(b.etiqueta, `${bp}.etiqueta`, 120),
            valor: number(b.valor, `${bp}.valor`, 0, max),
            max,
            color: choice(b.color, `${bp}.color`, INTERACTIVE_BAR_COLORS),
          };
        });
        return { titulo: text(r.titulo, `${p}.titulo`, 120), barras };
      });
      return { tipo, boton: text(row.boton, `${path}.boton`, 120), grupos };
    }
    case "escena_interactiva": {
      const row = record(raw, path, [
        "tipo",
        "imagen",
        "descripcionAccesible",
        "puntos",
        "textoFinal",
      ]);
      const imagen = text(row.imagen, `${path}.imagen`, 120);
      if (!/^asset:[a-zA-Z0-9][a-zA-Z0-9_-]*\.(?:svg|png)$/.test(imagen))
        fail(
          `${path}.imagen`,
          "debe ser asset:nombre.svg o asset:nombre.png, sin rutas."
        );
      const ids = new Set<string>();
      const puntos = list(
        row.puntos,
        `${path}.puntos`,
        1,
        INTERACTIVE_LIMITS.points
      ).map((point, index) => {
        const p = `${path}.puntos[${index}]`,
          r = record(point, p, [
            "id",
            "nombre",
            "explicacion",
            "zona",
            "pista",
          ]);
        const id = identifier(r.id, `${p}.id`);
        unique(id, ids, `${p}.id`);
        const z = record(r.zona, `${p}.zona`, ["x", "y", "ancho", "alto"]);
        const zona = {
          x: number(z.x, `${p}.zona.x`, 0, 100),
          y: number(z.y, `${p}.zona.y`, 0, 100),
          ancho: number(z.ancho, `${p}.zona.ancho`, Number.MIN_VALUE, 100),
          alto: number(z.alto, `${p}.zona.alto`, Number.MIN_VALUE, 100),
        };
        if (zona.x + zona.ancho > 100)
          fail(`${p}.zona.ancho`, "la zona debe quedar dentro de la imagen.");
        if (zona.y + zona.alto > 100)
          fail(`${p}.zona.alto`, "la zona debe quedar dentro de la imagen.");
        return {
          id,
          nombre: text(r.nombre, `${p}.nombre`, 120),
          explicacion: text(r.explicacion, `${p}.explicacion`),
          zona,
          ...(r.pista === undefined
            ? {}
            : { pista: text(r.pista, `${p}.pista`) }),
        };
      });
      return {
        tipo,
        imagen,
        descripcionAccesible: text(
          row.descripcionAccesible,
          `${path}.descripcionAccesible`
        ),
        puntos,
        ...(row.textoFinal === undefined
          ? {}
          : { textoFinal: optionalText(row, "textoFinal", path) }),
      };
    }
  }
}
export function isAllowedInteractiveUrl(value: string): boolean {
  try {
    if (value !== value.trim() || /[\s\\\u0000-\u001f]/.test(value))
      return false;
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === "443") &&
      INTERACTIVE_ALLOWED_DOMAINS.some(
        domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`)
      )
    );
  } catch {
    return false;
  }
}
export function validateInteractiveLessonFile(
  input: unknown
): ParsedInteractiveLessonFile {
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    fail("archivo", "debe ser JSON válido.");
  }
  if (
    !serialized ||
    new TextEncoder().encode(serialized).length >
      INTERACTIVE_LIMITS.payloadBytes
  )
    fail(
      "archivo",
      `el tamaño máximo es ${INTERACTIVE_LIMITS.payloadBytes} bytes.`
    );
  const row = record(input, "", [
    "schemaVersion",
    "id",
    "titulo",
    "idioma",
    "duracionMin",
    "objetivo",
    "modulos",
    "pantallas",
    "evaluacion",
    "certificado",
    "lecturas",
    "nota",
  ]);
  choice(row.schemaVersion, "schemaVersion", ["2.0"]);
  const warnings: string[] = [],
    moduleIds = new Set<string>(),
    screenIds = new Set<string>();
  const modulos = list(
    row.modulos,
    "modulos",
    1,
    INTERACTIVE_LIMITS.modules
  ).map((module, index) => {
    const p = `modulos[${index}]`,
      r = record(module, p, ["id", "nombre"]);
    const id = identifier(r.id, `${p}.id`);
    unique(id, moduleIds, `${p}.id`);
    return {
      id,
      nombre: text(r.nombre, `${p}.nombre`, INTERACTIVE_LIMITS.name),
    };
  });
  let readingRun = 0;
  const pantallas = list(
    row.pantallas,
    "pantallas",
    1,
    INTERACTIVE_LIMITS.screens
  ).map((screen, index): InteractiveScreen => {
    const p = `pantallas[${index}]`,
      r = record(screen, p, [
        "id",
        "modulo",
        "titulo",
        "completa",
        "componentes",
      ]);
    const id = identifier(r.id, `${p}.id`);
    unique(id, screenIds, `${p}.id`);
    const modulo = identifier(r.modulo, `${p}.modulo`);
    if (!moduleIds.has(modulo))
      fail(`${p}.modulo`, "debe referenciar un módulo existente.");
    const componentes = list(
      r.componentes,
      `${p}.componentes`,
      1,
      INTERACTIVE_LIMITS.components
    ).map((component, i) =>
      parseComponent(component, `${p}.componentes[${i}]`, warnings)
    );
    const completa = choice(r.completa, `${p}.completa`, [
      "siempre",
      "al_interactuar",
    ]);
    const interactive = componentes.some(isRequiredInteractiveComponent);
    if (completa === "al_interactuar" && !interactive)
      fail(
        `${p}.completa`,
        "al_interactuar requiere al menos un componente interactivo obligatorio."
      );
    readingRun = interactive ? 0 : readingRun + 1;
    if (readingRun === 3)
      warnings.push(
        `${p}: más de 2 pantallas seguidas sin interacción obligatoria.`
      );
    return {
      id,
      modulo,
      titulo: text(r.titulo, `${p}.titulo`, 60),
      completa,
      componentes,
    };
  });
  if (pantallas.length > 25)
    warnings.push("pantallas: más de 25 pantallas; revise la duración.");
  const evaluacion = record(row.evaluacion, "evaluacion", [
    "aprueba",
    "preguntas",
  ]);
  const finalQuestions = list(
    evaluacion.preguntas,
    "evaluacion.preguntas",
    4,
    10
  ).map((q, index) => parseQuestion(q, `evaluacion.preguntas[${index}]`, true));
  const aprueba =
    evaluacion.aprueba === undefined
      ? Math.ceil(finalQuestions.length * 0.8)
      : number(
          evaluacion.aprueba,
          "evaluacion.aprueba",
          1,
          finalQuestions.length,
          true
        );
  if (finalQuestions.every(q => q.correcta === finalQuestions[0].correcta))
    warnings.push(
      "evaluacion.preguntas: todas las respuestas correctas están en la misma posición."
    );
  let certificado: InteractiveLessonContent["certificado"] = {
    firmas: [...DEFAULT_INTERACTIVE_SIGNATURES],
  };
  if (row.certificado !== undefined) {
    const r = record(row.certificado, "certificado", ["firmas"]);
    certificado = {
      firmas:
        r.firmas === undefined
          ? [...DEFAULT_INTERACTIVE_SIGNATURES]
          : list(r.firmas, "certificado.firmas", 2, 2).map((signature, index) =>
              text(signature, `certificado.firmas[${index}]`, 120)
            ),
    };
  }
  const lecturas =
    row.lecturas === undefined
      ? undefined
      : list(row.lecturas, "lecturas", 0, INTERACTIVE_LIMITS.readings).map(
          (reading, index) => {
            const p = `lecturas[${index}]`,
              r = record(reading, p, ["titulo", "descripcion", "url"]);
            const url = text(r.url, `${p}.url`, 2048);
            if (!isAllowedInteractiveUrl(url))
              fail(
                `${p}.url`,
                `solo HTTPS en dominios permitidos: ${INTERACTIVE_ALLOWED_DOMAINS.join(", ")}.`
              );
            return {
              titulo: text(r.titulo, `${p}.titulo`, 120),
              descripcion: text(r.descripcion, `${p}.descripcion`),
              url,
            };
          }
        );
  const content: InteractiveLessonContent = {
    schemaVersion: "2.0",
    id: identifier(row.id, "id"),
    titulo: text(row.titulo, "titulo", 160),
    idioma: choice(row.idioma, "idioma", ["es"]),
    duracionMin: number(
      row.duracionMin,
      "duracionMin",
      INTERACTIVE_LIMITS.durationMin,
      INTERACTIVE_LIMITS.durationMax,
      true
    ),
    objetivo: text(row.objetivo, "objetivo"),
    modulos,
    pantallas,
    evaluacion: { aprueba },
    certificado,
    ...(lecturas ? { lecturas } : {}),
    ...(row.nota === undefined ? {} : { nota: text(row.nota, "nota") }),
  };
  return {
    title: content.titulo,
    content,
    questions: finalQuestions.map(q => ({
      q: q.enunciado,
      orden: q.opciones.map((option, index) => ({
        id: String(index),
        text: option,
      })),
      correct: String(q.correcta),
    })),
    warnings,
  };
}

export function isRequiredInteractiveComponent(
  component: InteractiveComponent
): boolean {
  return [
    "tarjetas_reveladas",
    "preguntas_inmediatas",
    "ordenar_secuencia",
    "barras_meta",
    "escena_interactiva",
  ].includes(component.tipo);
}
/** Formative questions finish on a correct choice or the distinct-error limit, not a score. */
export function interactiveQuestionComplete(
  question: InteractiveImmediateQuestion,
  answers: number[] = []
): boolean {
  const choices = Array.from(
    new Set(
      answers.filter(
        index =>
          Number.isInteger(index) &&
          index >= 0 &&
          index < question.opciones.length
      )
    )
  );
  return (
    choices.includes(question.correcta) ||
    choices.filter(index => index !== question.correcta).length >=
      (question.opciones.length === 2 ? 1 : 2)
  );
}
export function interactiveComponentComplete(
  component: InteractiveComponent,
  state: InteractiveActivityState = {}
): boolean {
  switch (component.tipo) {
    case "tarjetas_reveladas":
      return component.tarjetas.every((_, index) =>
        state.seen?.includes(index)
      );
    case "preguntas_inmediatas":
      return component.items.every((item, index) =>
        interactiveQuestionComplete(item, state.answers?.[String(index)])
      );
    case "ordenar_secuencia":
      return component.items.every(
        (_, index) => state.sequence?.[index] === index
      );
    case "barras_meta":
      return state.activated === true;
    case "escena_interactiva":
      return component.puntos.every(point => state.found?.includes(point.id));
    default:
      return true;
  }
}
export function interactiveScreenComplete(
  screen: InteractiveScreen,
  states: Record<string, InteractiveActivityState> = {}
): boolean {
  if (screen.completa === "siempre") return true;
  const required = screen.componentes
    .map((component, index) => ({ component, index }))
    .filter(({ component }) => isRequiredInteractiveComponent(component));
  return (
    required.length > 0 &&
    required.every(({ component, index }) =>
      interactiveComponentComplete(component, states[String(index)])
    )
  );
}
function rawRecord(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
}
function safeInteger(value: unknown, max: number): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
    ? value
    : undefined;
}
function distinctNumbers(value: unknown, max: number): number[] {
  return Array.isArray(value)
    ? Array.from(
        new Set(
          value
            .slice(0, 100)
            .filter(
              (item): item is number => safeInteger(item, max) !== undefined
            )
        )
      )
    : [];
}
function normalizeActivity(
  value: unknown,
  component: InteractiveComponent
): InteractiveActivityState {
  const raw = rawRecord(value);
  switch (component.tipo) {
    case "tarjetas_reveladas":
      return { seen: distinctNumbers(raw.seen, component.tarjetas.length - 1) };
    case "preguntas_inmediatas": {
      const answers: Record<string, number[]> = {},
        input = rawRecord(raw.answers);
      for (let index = 0; index < component.items.length; index++) {
        const item = component.items[index],
          choices: number[] = [];
        for (const choice of distinctNumbers(
          input[String(index)],
          item.opciones.length - 1
        )) {
          if (interactiveQuestionComplete(item, choices)) break;
          choices.push(choice);
        }
        if (choices.length) answers[String(index)] = choices;
        if (component.secuencial && !interactiveQuestionComplete(item, choices))
          break;
      }
      return { answers };
    }
    case "ordenar_secuencia": {
      const sequence: number[] = [];
      if (Array.isArray(raw.sequence))
        for (const item of raw.sequence.slice(0, component.items.length)) {
          if (item !== sequence.length) break;
          sequence.push(item);
        }
      const lastChoice = safeInteger(
        raw.lastChoice,
        component.items.length - 1
      );
      return {
        sequence,
        sequenceErrors: safeInteger(raw.sequenceErrors, 1_000_000) ?? 0,
        ...(lastChoice === undefined ? {} : { lastChoice }),
      };
    }
    case "barras_meta":
      return { activated: raw.activated === true };
    case "escena_interactiva": {
      const pointIds = new Set(component.puntos.map(point => point.id));
      const found = Array.isArray(raw.found)
        ? Array.from(
            new Set(
              raw.found
                .slice(0, 100)
                .filter(
                  (id): id is string =>
                    typeof id === "string" && pointIds.has(id)
                )
            )
          )
        : [];
      return {
        found,
        ...(typeof raw.hintPoint === "string" &&
        pointIds.has(raw.hintPoint) &&
        !found.includes(raw.hintPoint)
          ? { hintPoint: raw.hintPoint }
          : {}),
      };
    }
    case "grafico_barras": {
      const selectedBar = safeInteger(
        raw.selectedBar,
        component.datos.length - 1
      );
      return selectedBar === undefined ? {} : { selectedBar };
    }
    default:
      return {};
  }
}
/** Only for server-owned records. Never accept this whole object from a participant. */
export function normalizeInteractiveProgress(
  raw: unknown,
  content: InteractiveLessonContent,
  contentVersion: string
): InteractiveProgress {
  const input = rawRecord(raw);
  const empty: InteractiveProgress = {
    contentVersion,
    pageIndex: 0,
    completedScreens: [],
    activities: {},
  };
  if (input.contentVersion !== contentVersion) return empty;
  const completed = new Set(
    Array.isArray(input.completedScreens)
      ? input.completedScreens.filter(
          (id): id is string => typeof id === "string"
        )
      : []
  );
  const activities: InteractiveProgress["activities"] = {},
    source = rawRecord(input.activities);
  const completedScreens: string[] = [];
  let frontier = 0;
  for (let index = 0; index < content.pantallas.length; index++) {
    const screen = content.pantallas[index],
      states: Record<string, InteractiveActivityState> = {},
      sourceStates = rawRecord(source[screen.id]);
    for (let i = 0; i < screen.componentes.length; i++)
      if (Object.hasOwn(sourceStates, String(i)))
        states[String(i)] = normalizeActivity(
          sourceStates[String(i)],
          screen.componentes[i]
        );
    if (Object.keys(states).length) activities[screen.id] = states;
    if (completed.has(screen.id) && interactiveScreenComplete(screen, states)) {
      completedScreens.push(screen.id);
      frontier = index + 1;
    } else {
      frontier = index;
      break;
    }
  }
  // The first incomplete screen is reachable; no state from screens beyond it survives.
  const requestedIndex =
    safeInteger(input.pageIndex, Number.MAX_SAFE_INTEGER) ?? 0;
  return {
    contentVersion,
    pageIndex: Math.min(requestedIndex, frontier),
    completedScreens,
    activities,
  };
}
function updateCompletion(
  content: InteractiveLessonContent,
  progress: InteractiveProgress,
  screen: InteractiveScreen
): InteractiveProgress {
  if (!interactiveScreenComplete(screen, progress.activities[screen.id]))
    return progress;
  const completed = new Set([...progress.completedScreens, screen.id]);
  return {
    ...progress,
    completedScreens: content.pantallas
      .filter(s => completed.has(s.id))
      .map(s => s.id),
  };
}
function eventIndex(value: unknown, max: number, path: string): number {
  return number(value, path, 0, max, true);
}
export function applyInteractiveEvent(
  content: InteractiveLessonContent,
  progress: InteractiveProgress,
  event: InteractiveEvent
): InteractiveProgress {
  const next = normalizeInteractiveProgress(
    progress,
    content,
    progress.contentVersion
  );
  const input = record(event, "evento", [
    "screenId",
    "componentIndex",
    "kind",
    "index",
    "questionIndex",
    "pointId",
  ]);
  const screen = content.pantallas[next.pageIndex];
  if (!screen || input.screenId !== screen.id)
    fail(
      "evento.screenId",
      "la actividad debe pertenecer a la pantalla actual; no se permiten pantallas futuras."
    );
  const componentIndex = eventIndex(
    input.componentIndex,
    screen.componentes.length - 1,
    "evento.componentIndex"
  );
  const component = screen.componentes[componentIndex],
    key = String(componentIndex);
  const state = next.activities[screen.id]?.[key] ?? {};
  let updated: InteractiveActivityState;
  switch (input.kind) {
    case "reveal": {
      if (component.tipo !== "tarjetas_reveladas")
        fail("evento.kind", "reveal requiere tarjetas_reveladas.");
      const index = eventIndex(
        input.index,
        component.tarjetas.length - 1,
        "evento.index"
      );
      updated = { seen: Array.from(new Set([...(state.seen ?? []), index])) };
      break;
    }
    case "answer": {
      if (component.tipo !== "preguntas_inmediatas")
        fail("evento.kind", "answer requiere preguntas_inmediatas.");
      const questionIndex = eventIndex(
        input.questionIndex,
        component.items.length - 1,
        "evento.questionIndex"
      );
      const item = component.items[questionIndex],
        index = eventIndex(
          input.index,
          item.opciones.length - 1,
          "evento.index"
        );
      if (
        component.secuencial &&
        component.items
          .slice(0, questionIndex)
          .some(
            (question, i) =>
              !interactiveQuestionComplete(question, state.answers?.[String(i)])
          )
      )
        fail("evento.questionIndex", "termine primero la pregunta anterior.");
      const answers = state.answers ?? {},
        previous = answers[String(questionIndex)] ?? [];
      updated = {
        answers: {
          ...answers,
          [String(questionIndex)]:
            interactiveQuestionComplete(item, previous) ||
            previous.includes(index)
              ? [...previous]
              : [...previous, index],
        },
      };
      break;
    }
    case "sequence": {
      if (component.tipo !== "ordenar_secuencia")
        fail("evento.kind", "sequence requiere ordenar_secuencia.");
      const index = eventIndex(
          input.index,
          component.items.length - 1,
          "evento.index"
        ),
        sequence = state.sequence ?? [];
      if (sequence.includes(index)) updated = { ...state };
      else if (index === sequence.length)
        updated = {
          ...state,
          sequence: [...sequence, index],
          lastChoice: index,
        };
      else
        updated = {
          ...state,
          sequence: [...sequence],
          sequenceErrors: Math.min((state.sequenceErrors ?? 0) + 1, 1_000_000),
          lastChoice: index,
        };
      break;
    }
    case "activate": {
      if (component.tipo !== "barras_meta")
        fail("evento.kind", "activate requiere barras_meta.");
      updated = { activated: true };
      break;
    }
    case "point": {
      if (component.tipo !== "escena_interactiva")
        fail("evento.kind", "point requiere escena_interactiva.");
      if (
        typeof input.pointId !== "string" ||
        !component.puntos.some(point => point.id === input.pointId)
      )
        fail("evento.pointId", "debe identificar una zona existente.");
      const found = Array.from(
        new Set([...(state.found ?? []), input.pointId])
      );
      updated = {
        found,
        ...(state.hintPoint && !found.includes(state.hintPoint)
          ? { hintPoint: state.hintPoint }
          : {}),
      };
      break;
    }
    case "hint": {
      if (component.tipo !== "escena_interactiva")
        fail("evento.kind", "hint requiere escena_interactiva.");
      const point = component.puntos.find(
        point => !state.found?.includes(point.id)
      );
      updated = { ...state, ...(point ? { hintPoint: point.id } : {}) };
      break;
    }
    case "chart": {
      if (component.tipo !== "grafico_barras")
        fail("evento.kind", "chart requiere grafico_barras.");
      updated = {
        selectedBar: eventIndex(
          input.index,
          component.datos.length - 1,
          "evento.index"
        ),
      };
      break;
    }
    default:
      fail("evento.kind", "tipo de evento no permitido.");
  }
  return updateCompletion(
    content,
    {
      ...next,
      activities: {
        ...next.activities,
        [screen.id]: { ...next.activities[screen.id], [key]: updated },
      },
    },
    screen
  );
}
export function moveInteractiveProgress(
  content: InteractiveLessonContent,
  progress: InteractiveProgress,
  pageIndex: number
): InteractiveProgress {
  const index = number(
    pageIndex,
    "pageIndex",
    0,
    content.pantallas.length,
    true
  );
  let next = normalizeInteractiveProgress(
    progress,
    content,
    progress.contentVersion
  );
  const current = content.pantallas[next.pageIndex];
  if (current) next = updateCompletion(content, next, current);
  if (index > next.pageIndex) {
    if (
      !current ||
      !interactiveScreenComplete(current, next.activities[current.id])
    )
      fail("pageIndex", "complete primero la pantalla actual.");
    const frontier = content.pantallas.findIndex(
      screen => !next.completedScreens.includes(screen.id)
    );
    if (index > (frontier < 0 ? content.pantallas.length : frontier))
      fail(
        "pageIndex",
        "no se permite saltar pantallas futuras sin completar."
      );
  }
  if (
    index === content.pantallas.length &&
    next.completedScreens.length !== content.pantallas.length
  )
    fail("pageIndex", "complete todas las pantallas antes de la evaluación.");
  next = { ...next, pageIndex: index };
  const target = content.pantallas[index];
  if (target) next = updateCompletion(content, next, target);
  return next;
}
