import { describe, expect, it } from "vitest";
import {
  applyInteractiveEvent,
  DEFAULT_INTERACTIVE_SIGNATURES,
  interactiveComponentComplete,
  interactiveQuestionComplete,
  interactiveScreenComplete,
  isAllowedInteractiveUrl,
  isInteractiveContent,
  moveInteractiveProgress,
  normalizeInteractiveProgress,
  validateInteractiveLessonFile,
} from "@shared/interactiveCourses";
import type {
  InteractiveComponent,
  InteractiveEvent,
  InteractiveLessonContent,
  InteractiveProgress,
  InteractiveQuestions,
  InteractiveScreen,
} from "@shared/interactiveCourses";
import {
  gradeAnswers,
  toPublicQuestions,
  validateLessonFile,
} from "@shared/onlineCourses";
import {
  buildCourseLessonPages,
  countCourseLessonPages,
} from "@shared/courseLessonPages";

const clone = <T>(value: T): T => structuredClone(value);
const paragraph = {
  tipo: "texto",
  estilo: "normal",
  texto: "Reconoce el peligro y avisa.",
} as const;
const cards = {
  tipo: "tarjetas_reveladas",
  tarjetas: [0, 1].map(index => ({
    icono: "",
    titulo: `Tarjeta ${index}`,
    detalle: "Detalle seguro.",
    tono: "teal" as const,
  })),
  alCompletar: { tipo: "destacado", estilo: "callout", texto: "Terminaste." },
} as const;
const questions: InteractiveQuestions = {
  tipo: "preguntas_inmediatas",
  modo: "lista",
  secuencial: true,
  items: [0, 1].map(index => ({
    enunciado: `Decisión ${index}`,
    opciones: ["A", "B", "C"],
    correcta: 0,
    explicacion: "Elimina el peligro.",
    pista: "Piensa antes de actuar.",
  })),
};
const sequence = {
  tipo: "ordenar_secuencia",
  estilo: "escalera",
  etiquetas: { arriba: "Más segura", abajo: "Menos segura" },
  items: [0, 1, 2].map(index => ({
    titulo: `Paso ${index}`,
    detalle: "Detalle.",
  })),
  pistas: ["Primera pista.", "Segunda pista.", "Tercera pista."],
  mensajeFinal: "La prevención primero.",
} as const;
const chart = {
  tipo: "grafico_barras",
  titulo: "Registros",
  baseCero: true,
  datos: [
    { etiqueta: "2024", valor: 0, detalle: "Sin registros." },
    { etiqueta: "2025", valor: 10, detalle: "Diez registros." },
  ],
} as const;
const goals = {
  tipo: "barras_meta",
  boton: "Ver la meta",
  grupos: [
    {
      titulo: "Objetivo",
      barras: [
        { etiqueta: "Actual", valor: 10, max: 10, color: "navy" },
        { etiqueta: "Meta", valor: 5, max: 10, color: "verde" },
      ],
    },
  ],
} as const;
const scene = {
  tipo: "escena_interactiva",
  imagen: "asset:bodega.svg",
  descripcionAccesible: "Bodega con dos peligros.",
  puntos: [0, 1].map(index => ({
    id: `h${index}`,
    nombre: `Peligro ${index}`,
    explicacion: "Debes corregirlo.",
    zona: { x: index * 20, y: 10, ancho: 20, alto: 20 },
    pista: "Busca en el piso.",
  })),
  textoFinal: "Encontraste los peligros.",
} as const;

function author() {
  return {
    schemaVersion: "2.0",
    id: "curso-test",
    titulo: "Curso de prueba",
    idioma: "es",
    duracionMin: 15,
    objetivo: "Al terminar, podrás identificar los peligros.",
    modulos: [{ id: "m1", nombre: "Prevención" }],
    pantallas: [
      {
        id: "p0",
        modulo: "m1",
        titulo: "Inicio",
        completa: "al_interactuar",
        componentes: [clone(cards)],
      },
      {
        id: "p1",
        modulo: "m1",
        titulo: "Decide",
        completa: "al_interactuar",
        componentes: [clone(questions)],
      },
      {
        id: "p2",
        modulo: "m1",
        titulo: "Ordena",
        completa: "al_interactuar",
        componentes: [clone(sequence)],
      },
      {
        id: "p3",
        modulo: "m1",
        titulo: "Observa",
        completa: "al_interactuar",
        componentes: [clone(scene), clone(goals), clone(chart)],
      },
      {
        id: "p4",
        modulo: "m1",
        titulo: "Cierre",
        completa: "siempre",
        componentes: [
          clone(paragraph),
          { tipo: "flujo", pasos: ["Avisas", "Se corrige", "Se verifica"] },
          {
            tipo: "destacado",
            estilo: "central",
            texto: "**Prevén** y *participa*.",
          },
        ],
      },
    ],
    evaluacion: {
      aprueba: 4,
      preguntas: [0, 1, 2, 3, 0].map((correcta, index) => ({
        enunciado: `Pregunta final ${index}`,
        opciones: ["Respuesta A", "Respuesta B", "Respuesta C", "Respuesta D"],
        correcta,
      })),
    },
    lecturas: [
      {
        titulo: "Más información",
        descripcion: "Fuente oficial.",
        url: "https://www.trabajo.gob.ec/politica",
      },
    ],
    nota: "Actúa con seguridad.",
  };
}
const content = () => validateInteractiveLessonFile(author()).content;
const start = (lesson = content()) =>
  normalizeInteractiveProgress(null, lesson, "rev-1");
const event = (
  lesson: InteractiveLessonContent,
  progress: InteractiveProgress,
  change: Partial<InteractiveEvent> = {}
) =>
  applyInteractiveEvent(lesson, progress, {
    screenId: lesson.pantallas[progress.pageIndex].id,
    componentIndex: 0,
    kind: "reveal",
    index: 0,
    ...change,
  });
function completeCards(
  lesson: InteractiveLessonContent,
  progress: InteractiveProgress
) {
  return event(lesson, event(lesson, progress), { index: 1 });
}
function mutated(path: string, change: (value: any) => void) {
  const input = author();
  change(input);
  expect(() => validateInteractiveLessonFile(input)).toThrow(path);
}

describe("JSONv2 validator and schema contract", () => {
  it("accepts all nine components, preserves declarative markdown, and separates final answers", () => {
    const input = author(),
      snapshot = JSON.stringify(input),
      parsed = validateInteractiveLessonFile(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(parsed.title).toBe(input.titulo);
    expect(parsed.questions).toHaveLength(5);
    expect(parsed.questions[1]).toEqual({
      q: "Pregunta final 1",
      orden: [
        { id: "0", text: "Respuesta A" },
        { id: "1", text: "Respuesta B" },
        { id: "2", text: "Respuesta C" },
        { id: "3", text: "Respuesta D" },
      ],
      correct: "1",
    });
    expect(parsed.content.evaluacion).toEqual({ aprueba: 4 });
    expect(JSON.stringify(parsed.content)).not.toContain("Pregunta final");
    expect(parsed.content.certificado?.firmas).toEqual([
      ...DEFAULT_INTERACTIVE_SIGNATURES,
    ]);
    expect(parsed.warnings).toEqual([]);
    expect(validateLessonFile(input)).toEqual(parsed);
    expect(isInteractiveContent(parsed.content)).toBe(true);
    expect(isInteractiveContent(null)).toBe(false);
    expect(isInteractiveContent({})).toBe(false);
    expect(toPublicQuestions(parsed.questions)[0]).not.toHaveProperty(
      "correct"
    );
  });
  it("allows omitted decorative icons and normalizes them to empty text", () => {
    const input: any = author();
    delete input.pantallas[0].componentes[0].tarjetas[0].icono;
    expect(
      (
        validateInteractiveLessonFile(input).content.pantallas[0]
          .componentes[0] as any
      ).tarjetas[0].icono
    ).toBe("");
  });
  it("defaults formative secuencial and final threshold, with configurable two signatures", () => {
    const input: any = author();
    delete input.pantallas[1].componentes[0].secuencial;
    delete input.evaluacion.aprueba;
    input.certificado = { firmas: ["Técnico SST", "Dirección"] };
    const parsed = validateInteractiveLessonFile(input);
    expect(
      (parsed.content.pantallas[1].componentes[0] as InteractiveQuestions)
        .secuencial
    ).toBe(false);
    expect(parsed.content.evaluacion.aprueba).toBe(4);
    expect(parsed.content.certificado?.firmas).toEqual([
      "Técnico SST",
      "Dirección",
    ]);
    mutated(
      "certificado.firmas",
      v => (v.certificado = { firmas: ["Solo una"] })
    );
  });
  it.each([
    ["schemaVersion", v => (v.schemaVersion = "3.0")],
    ["id", v => (v.id = "con espacios")],
    ["idioma", v => (v.idioma = "en")],
    ["duracionMin", v => (v.duracionMin = 0)],
    ["duracionMin", v => (v.duracionMin = 481)],
    ["duracionMin", v => (v.duracionMin = 1.2)],
    ["titulo", v => (v.titulo = "a".repeat(161))],
    ["modulos[0].nombre", v => (v.modulos[0].nombre = "a".repeat(121))],
    ["pantallas[0].titulo", v => (v.pantallas[0].titulo = "a".repeat(61))],
    ["objetivo", v => (v.objetivo = "a".repeat(5001))],
  ] as [string, (v: any) => void][])(
    "reports bounded field %s",
    (path, change) => mutated(path, change)
  );
  it("rejects duplicate IDs, unknown modules and invalid scene IDs at exact paths", () => {
    mutated("modulos[1].id", v => v.modulos.push(clone(v.modulos[0])));
    mutated("pantallas[1].id", v => (v.pantallas[1].id = v.pantallas[0].id));
    mutated("pantallas[0].modulo", v => (v.pantallas[0].modulo = "unknown"));
    mutated(
      "pantallas[3].componentes[0].puntos[1].id",
      v => (v.pantallas[3].componentes[0].puntos[1].id = "h0")
    );
    mutated("pantallas[0].id", v => (v.pantallas[0].id = "__proto__"));
  });
  it("reports a nested correct-answer path verbatim", () => {
    mutated(
      "pantallas[3].componentes[1].items[2].correcta: debe ser un número entero entre 0 y 2.",
      v => {
        v.pantallas[3].componentes[1] = clone(questions);
        v.pantallas[3].componentes[1].items.push(clone(questions.items[0]));
        v.pantallas[3].componentes[1].items[2].correcta = 3;
      }
    );
    mutated(
      "evaluacion.preguntas[2].correcta",
      v => (v.evaluacion.preguntas[2].correcta = -1)
    );
    mutated("evaluacion.aprueba", v => (v.evaluacion.aprueba = 6));
  });
  it.each([
    [
      "modulos",
      v =>
        (v.modulos = Array.from({ length: 21 }, (_, i) => ({
          id: `m${i}`,
          nombre: "Módulo",
        }))),
    ],
    [
      "pantallas",
      v =>
        (v.pantallas = Array.from({ length: 101 }, (_, i) => ({
          ...clone(v.pantallas[4]),
          id: `p${i}`,
        }))),
    ],
    [
      "pantallas[0].componentes",
      v => (v.pantallas[0].componentes = Array(13).fill(paragraph)),
    ],
    [
      "pantallas[0].componentes[0].tarjetas",
      v =>
        (v.pantallas[0].componentes[0].tarjetas = Array(7).fill(
          cards.tarjetas[0]
        )),
    ],
    [
      "pantallas[1].componentes[0].items",
      v =>
        (v.pantallas[1].componentes[0].items = Array(6).fill(
          questions.items[0]
        )),
    ],
    [
      "pantallas[1].componentes[0].items[0].opciones",
      v => (v.pantallas[1].componentes[0].items[0].opciones = ["A"]),
    ],
    [
      "pantallas[2].componentes[0].items",
      v => (v.pantallas[2].componentes[0].items = sequence.items.slice(0, 2)),
    ],
    [
      "evaluacion.preguntas",
      v => (v.evaluacion.preguntas = v.evaluacion.preguntas.slice(0, 3)),
    ],
    [
      "evaluacion.preguntas[0].opciones",
      v => (v.evaluacion.preguntas[0].opciones = ["A", "B", "C"]),
    ],
    [
      "pantallas[4].componentes[1].pasos[0]",
      v =>
        (v.pantallas[4].componentes[1].pasos[0] = "uno dos tres cuatro cinco"),
    ],
  ] as [string, (v: any) => void][])(
    "enforces list limits at %s",
    (path, change) => mutated(path, change)
  );
  it("rejects empty components and non-interactive al_interactuar including charts", () => {
    mutated("pantallas[0].componentes", v => (v.pantallas[0].componentes = []));
    mutated(
      "pantallas[0].completa",
      v => (v.pantallas[0].componentes = [paragraph])
    );
    mutated(
      "pantallas[0].completa",
      v => (v.pantallas[0].componentes = [chart])
    );
  });
  it("rejects arbitrary component types, CSS, script and unknown properties", () => {
    mutated(
      "pantallas[0].componentes[0].tipo",
      v => (v.pantallas[0].componentes[0].tipo = "video")
    );
    mutated(
      "pantallas[4].componentes[0].html",
      v => (v.pantallas[4].componentes[0].html = "<b>Code</b>")
    );
    mutated(
      "pantallas[4].componentes[0].style",
      v => (v.pantallas[4].componentes[0].style = "color:red")
    );
    mutated("script", v => (v.script = "alert(1)"));
    mutated(
      "pantallas[0].componentes[0].alCompletar.tipo",
      v => (v.pantallas[0].componentes[0].alCompletar.tipo = "texto")
    );
  });
  it.each([
    "<script>alert(1)</script>",
    "<b>negrita</b>",
    "&lt;img src=x onerror=alert(1)&gt;",
    "&amp;lt;svg onload=alert(1)&amp;gt;",
    "&#60;script&#62;alert(1)&#60;/script&#62;",
    "&#x3c;script&#x3e;",
    "javascript:alert(1)",
    "document.cookie",
    'eval("bad")',
    "%3Cscript%3Ealert(1)%3C/script%3E",
    ".card { color: red; }",
    "alert(1)",
    "&" + "amp;".repeat(12) + "lt;script&gt;",
  ])("rejects unsafe or entity-encoded author text %s", unsafe =>
    mutated(
      "pantallas[4].componentes[0].texto",
      v => (v.pantallas[4].componentes[0].texto = unsafe)
    )
  );
  it("applies safe text to every nested text family", () => {
    mutated(
      "pantallas[0].componentes[0].tarjetas[0].detalle",
      v =>
        (v.pantallas[0].componentes[0].tarjetas[0].detalle = "&lt;script&gt;")
    );
    mutated(
      "pantallas[1].componentes[0].items[0].pista",
      v => (v.pantallas[1].componentes[0].items[0].pista = "<iframe>")
    );
    mutated(
      "pantallas[2].componentes[0].pistas[0]",
      v => (v.pantallas[2].componentes[0].pistas[0] = "<style>")
    );
    mutated(
      "pantallas[3].componentes[0].puntos[0].nombre",
      v => (v.pantallas[3].componentes[0].puntos[0].nombre = "<svg>")
    );
    mutated(
      "lecturas[0].descripcion",
      v => (v.lecturas[0].descripcion = "<b>x</b>")
    );
    mutated(
      "evaluacion.preguntas[0].opciones[0]",
      v => (v.evaluacion.preguntas[0].opciones[0] = "<img>")
    );
  });
  it.each([
    "https://isge360.com",
    "https://capacitaciones.isge360.com",
    "https://www.trabajo.gob.ec/a",
    "https://salud.gob.ec",
    "https://iess.gob.ec",
    "https://www.ilo.org",
    "https://www.insst.es",
  ])("allows exact and safely matched HTTPS domains %s", url =>
    expect(isAllowedInteractiveUrl(url)).toBe(true)
  );
  it.each([
    "http://isge360.com",
    "https://isge360.com.evil.test",
    "https://evilisge360.com",
    "https://isge360.com@evil.test",
    "https://evil@isge360.com",
    "https://isge360.com:444",
    "javascript:alert(1)",
    "data:image/svg+xml,x",
    "//isge360.com",
    "https://isge360.com\\@evil.test",
    "https://isge360.com\n.evil.test",
    "https://isge360.com.",
  ])("rejects unsafe URL %s", url => {
    expect(isAllowedInteractiveUrl(url)).toBe(false);
    mutated("lecturas[0].url", v => (v.lecturas[0].url = url));
  });
  it.each([
    "asset:../bodega.svg",
    "asset:dir/bodega.png",
    "asset:bodega.jpg",
    "https://isge360.com/bodega.svg",
    "asset:bodega.svg?x=1",
  ])("rejects unsafe asset %s", imagen =>
    mutated(
      "pantallas[3].componentes[0].imagen",
      v => (v.pantallas[3].componentes[0].imagen = imagen)
    )
  );
  it("checks finite chart values, colors and scene coordinates", () => {
    mutated(
      "pantallas[3].componentes[2].datos[0].valor",
      v => (v.pantallas[3].componentes[2].datos[0].valor = NaN)
    );
    mutated(
      "pantallas[3].componentes[2].datos[0].valor",
      v => (v.pantallas[3].componentes[2].datos[0].valor = Infinity)
    );
    mutated(
      "pantallas[3].componentes[2].baseCero",
      v => (v.pantallas[3].componentes[2].baseCero = false)
    );
    mutated(
      "pantallas[3].componentes[1].grupos[0].barras[0].valor",
      v => (v.pantallas[3].componentes[1].grupos[0].barras[0].valor = 11)
    );
    mutated(
      "pantallas[3].componentes[1].grupos[0].barras[0].max",
      v => (v.pantallas[3].componentes[1].grupos[0].barras[0].max = 0)
    );
    mutated(
      "pantallas[3].componentes[1].grupos[0].barras[0].color",
      v => (v.pantallas[3].componentes[1].grupos[0].barras[0].color = "#fff")
    );
    mutated(
      "pantallas[3].componentes[0].puntos[0].zona.ancho",
      v => (v.pantallas[3].componentes[0].puntos[0].zona.ancho = 0)
    );
    mutated(
      "pantallas[3].componentes[0].puntos[0].zona.ancho",
      v => (v.pantallas[3].componentes[0].puntos[0].zona.x = 99)
    );
  });
  it("bounds payloads and rejects non-JSON and malformed objects", () => {
    mutated("archivo", v => (v.nota = "a".repeat(200_000)));
    expect(() => validateInteractiveLessonFile(null)).toThrow(
      "debe ser un objeto"
    );
    expect(() => validateInteractiveLessonFile([])).toThrow(
      "debe ser un objeto"
    );
    const circular: any = {};
    circular.self = circular;
    expect(() => validateInteractiveLessonFile(circular)).toThrow(
      "archivo: debe ser JSON válido"
    );
  });
  it("returns all editorial warnings rather than blocking", () => {
    const input: any = author();
    input.pantallas = Array.from({ length: 26 }, (_, i) => ({
      id: `p${i}`,
      modulo: "m1",
      titulo: "Lectura",
      completa: "siempre",
      componentes: [
        { ...paragraph, texto: Array(41).fill("palabra").join(" ") },
      ],
    }));
    input.evaluacion.preguntas.forEach((q: any) => (q.correcta = 0));
    const warnings = validateInteractiveLessonFile(input).warnings;
    expect(warnings.some(w => w.includes("40 palabras"))).toBe(true);
    expect(warnings.some(w => w.includes("2 pantallas seguidas"))).toBe(true);
    expect(warnings.some(w => w.includes("25 pantallas"))).toBe(true);
    expect(warnings.some(w => w.includes("misma posición"))).toBe(true);
  });
});

describe("pure interactive rules and server-owned progress", () => {
  it("starts empty without pre-completing future read-only screens", () => {
    const lesson = content(),
      progress = start(lesson);
    expect(progress).toEqual({
      contentVersion: "rev-1",
      pageIndex: 0,
      completedScreens: [],
      activities: {},
    });
    expect(() => moveInteractiveProgress(lesson, progress, 1)).toThrow(
      "pageIndex"
    );
    expect(() => moveInteractiveProgress(lesson, progress, 5)).toThrow(
      "pageIndex"
    );
  });
  it("accumulates distinct revealed cards idempotently and never mutates input", () => {
    const lesson = content(),
      progress = start(lesson),
      snapshot = clone(progress);
    const partial = event(lesson, progress);
    expect(progress).toEqual(snapshot);
    expect(partial.activities.p0["0"]).toEqual({ seen: [0] });
    expect(partial.completedScreens).toEqual([]);
    expect(event(lesson, partial)).toEqual(partial);
    const complete = event(lesson, partial, { index: 1 });
    expect(complete.completedScreens).toEqual(["p0"]);
    expect(moveInteractiveProgress(lesson, complete, 1).pageIndex).toBe(1);
    expect(() => moveInteractiveProgress(lesson, complete, 3)).toThrow(
      "futuras"
    );
  });
  it("requires every mandatory component, never charts or static text", () => {
    const screen = content().pantallas[3];
    const found = { found: ["h0", "h1"] };
    expect(interactiveScreenComplete(screen, { "0": found })).toBe(false);
    expect(
      interactiveScreenComplete(screen, {
        "0": found,
        "1": { activated: true },
      })
    ).toBe(true);
    expect(
      interactiveComponentComplete(chart as unknown as InteractiveComponent)
    ).toBe(true);
    expect(
      interactiveScreenComplete({
        ...screen,
        componentes: [paragraph],
        completa: "al_interactuar",
      } as InteractiveScreen)
    ).toBe(false);
    expect(interactiveScreenComplete({ ...screen, completa: "siempre" })).toBe(
      true
    );
  });
  it("finishes a two-option question on one wrong answer and ignores subsequent guesses", () => {
    const lesson = content();
    (lesson.pantallas[0].componentes[0] as any) = {
      ...clone(questions),
      secuencial: false,
      items: [{ ...questions.items[0], opciones: ["A", "B"] }],
    };
    const wrong = event(lesson, start(lesson), {
      kind: "answer",
      questionIndex: 0,
      index: 1,
    });
    expect(wrong.completedScreens).toEqual(["p0"]);
    expect(
      event(lesson, wrong, { kind: "answer", questionIndex: 0, index: 0 })
    ).toEqual(wrong);
    expect(interactiveQuestionComplete(questions.items[0], [1, 1])).toBe(false);
    expect(interactiveQuestionComplete(questions.items[0], [1, 2])).toBe(true);
    expect(interactiveQuestionComplete(questions.items[0], [0])).toBe(true);
  });
  it("enforces sequential questions, distinct-option retries, and formative error completion", () => {
    const lesson = content();
    let progress = moveInteractiveProgress(
      lesson,
      completeCards(lesson, start(lesson)),
      1
    );
    expect(() =>
      event(lesson, progress, { kind: "answer", questionIndex: 1 })
    ).toThrow("evento.questionIndex");
    progress = event(lesson, progress, {
      kind: "answer",
      questionIndex: 0,
      index: 1,
    });
    const repeated = event(lesson, progress, {
      kind: "answer",
      questionIndex: 0,
      index: 1,
    });
    expect(repeated).toEqual(progress);
    expect(progress.completedScreens).toEqual(["p0"]);
    expect(() =>
      event(lesson, progress, { kind: "answer", questionIndex: 1 })
    ).toThrow("anterior");
    progress = event(lesson, progress, {
      kind: "answer",
      questionIndex: 0,
      index: 2,
    });
    progress = event(lesson, progress, {
      kind: "answer",
      questionIndex: 1,
      index: 0,
    });
    expect(progress.activities.p1["0"].answers).toEqual({
      "0": [1, 2],
      "1": [0],
    });
    expect(progress.completedScreens).toEqual(["p0", "p1"]);
  });
  it("allows non-sequential decisions in any order", () => {
    const lesson = content();
    lesson.pantallas[0].componentes[0] = {
      ...clone(questions),
      secuencial: false,
    };
    let progress = event(lesson, start(lesson), {
      kind: "answer",
      questionIndex: 1,
    });
    expect(progress.completedScreens).toEqual([]);
    progress = event(lesson, progress, { kind: "answer", questionIndex: 0 });
    expect(progress.completedScreens).toEqual(["p0"]);
  });
  it("validates the correct next sequence index and saves errors/last choice for hints", () => {
    const lesson = content();
    lesson.pantallas[0].componentes[0] = clone(
      sequence
    ) as unknown as InteractiveComponent;
    let progress = event(lesson, start(lesson), { kind: "sequence", index: 2 });
    expect(progress.activities.p0["0"]).toMatchObject({
      sequence: [],
      sequenceErrors: 1,
      lastChoice: 2,
    });
    progress = event(lesson, progress, { kind: "sequence", index: 0 });
    expect(event(lesson, progress, { kind: "sequence", index: 0 })).toEqual(
      progress
    );
    progress = event(lesson, progress, { kind: "sequence", index: 1 });
    progress = event(lesson, progress, { kind: "sequence", index: 2 });
    expect(progress.activities.p0["0"]).toMatchObject({
      sequence: [0, 1, 2],
      sequenceErrors: 1,
    });
    expect(progress.completedScreens).toEqual(["p0"]);
  });
  it("records found zones idempotently and hints select the next pending zone", () => {
    const lesson = content();
    lesson.pantallas[0].componentes[0] = clone(
      scene
    ) as unknown as InteractiveComponent;
    let progress = event(lesson, start(lesson), { kind: "hint" });
    expect(progress.activities.p0["0"].hintPoint).toBe("h0");
    expect(progress.completedScreens).toEqual([]);
    progress = event(lesson, progress, { kind: "point", pointId: "h0" });
    expect(progress.activities.p0["0"]).toEqual({ found: ["h0"] });
    expect(event(lesson, progress, { kind: "point", pointId: "h0" })).toEqual(
      progress
    );
    progress = event(lesson, progress, { kind: "hint" });
    expect(progress.activities.p0["0"].hintPoint).toBe("h1");
    progress = event(lesson, progress, { kind: "point", pointId: "h1" });
    expect(progress.completedScreens).toEqual(["p0"]);
  });
  it("chart selection is optional and activation is idempotent", () => {
    const lesson = content();
    lesson.pantallas[0] = {
      ...lesson.pantallas[0],
      componentes: [
        clone(goals),
        clone(chart),
      ] as unknown as InteractiveComponent[],
    };
    let progress = event(lesson, start(lesson), {
      kind: "chart",
      componentIndex: 1,
      index: 1,
    });
    expect(progress.activities.p0["1"]).toEqual({ selectedBar: 1 });
    expect(progress.completedScreens).toEqual([]);
    progress = event(lesson, progress, { kind: "activate" });
    expect(progress.completedScreens).toEqual(["p0"]);
    expect(event(lesson, progress, { kind: "activate" })).toEqual(progress);
  });
  it("rejects future/previous screen events, incompatible kinds, indexes, and self-reported state", () => {
    const lesson = content(),
      progress = start(lesson);
    expect(() => event(lesson, progress, { screenId: "p1" })).toThrow(
      "evento.screenId"
    );
    expect(() => event(lesson, progress, { componentIndex: 1 })).toThrow(
      "evento.componentIndex"
    );
    expect(() => event(lesson, progress, { index: -1 })).toThrow(
      "evento.index"
    );
    expect(() => event(lesson, progress, { index: 0.5 })).toThrow(
      "evento.index"
    );
    expect(() => event(lesson, progress, { index: 2 })).toThrow("evento.index");
    expect(() =>
      event(lesson, progress, { kind: "point", pointId: "h0" })
    ).toThrow("evento.kind");
    expect(() =>
      applyInteractiveEvent(lesson, progress, {
        screenId: "p0",
        componentIndex: 0,
        kind: "reveal",
        index: 0,
        seen: [0, 1],
      } as any)
    ).toThrow("evento.seen");
    const later = moveInteractiveProgress(
      lesson,
      completeCards(lesson, progress),
      1
    );
    expect(() => event(lesson, later, { screenId: "p0" })).toThrow(
      "evento.screenId"
    );
    const withScene = content();
    withScene.pantallas[0].componentes[0] = clone(
      scene
    ) as unknown as InteractiveComponent;
    expect(() =>
      event(withScene, start(withScene), { kind: "point", pointId: "h999" })
    ).toThrow("evento.pointId");
  });
  it("resumes valid partial progress and bounds unknown indexes, options and future state", () => {
    const lesson = content(),
      progress = event(lesson, start(lesson));
    const raw: any = clone(progress);
    raw.pageIndex = 99;
    raw.completedScreens = ["bad", "p4"];
    raw.activities.p0["0"].seen = [0, 0, 99, -1];
    raw.activities.p1 = { "0": { answers: { "0": [0], "1": [0] } } };
    raw.activities.unknown = { "0": { activated: true } };
    raw.activities.p0["99"] = { activated: true };
    const normalized = normalizeInteractiveProgress(raw, lesson, "rev-1");
    expect(normalized).toEqual(progress);
    expect(normalizeInteractiveProgress(progress, lesson, "rev-2")).toEqual({
      ...start(lesson),
      contentVersion: "rev-2",
    });
    expect(
      normalizeInteractiveProgress(raw, lesson, "rev-1").completedScreens
    ).not.toContain("p4");
  });
  it("does not trust completed flags without required activities or out-of-order sequence state", () => {
    const lesson = content(),
      raw: any = start(lesson);
    raw.completedScreens = lesson.pantallas.map(s => s.id);
    raw.pageIndex = 5;
    expect(normalizeInteractiveProgress(raw, lesson, "rev-1")).toEqual(
      start(lesson)
    );
    lesson.pantallas[0].componentes[0] = clone(
      sequence
    ) as unknown as InteractiveComponent;
    raw.activities = {
      p0: { "0": { sequence: [0, 2, 1], sequenceErrors: -1, lastChoice: 99 } },
    };
    expect(
      normalizeInteractiveProgress(raw, lesson, "rev-1").activities.p0["0"]
    ).toEqual({ sequence: [0], sequenceErrors: 0 });
  });
  it("sanitizes sequential answers and limits wrong guesses at the termination rule", () => {
    const lesson = content();
    lesson.pantallas[0].componentes[0] = clone(questions);
    const raw: any = start(lesson);
    raw.activities = {
      p0: { "0": { answers: { "0": [1, 1, 99], "1": [0] } } },
    };
    expect(
      normalizeInteractiveProgress(raw, lesson, "rev-1").activities.p0["0"]
        .answers
    ).toEqual({ "0": [1] });
    raw.activities.p0["0"].answers = { "0": [1, 2, 0], "1": [0] };
    expect(
      normalizeInteractiveProgress(raw, lesson, "rev-1").activities.p0["0"]
        .answers
    ).toEqual({ "0": [1, 2], "1": [0] });
  });
  it("permits backtracking and re-entry, and evaluation only after all screens are complete", () => {
    const lesson = content();
    let progress = completeCards(lesson, start(lesson));
    progress = moveInteractiveProgress(lesson, progress, 1);
    progress = event(lesson, progress, { kind: "answer", questionIndex: 0 });
    progress = event(lesson, progress, { kind: "answer", questionIndex: 1 });
    progress = moveInteractiveProgress(lesson, progress, 0);
    expect(progress.completedScreens).toEqual(["p0", "p1"]);
    progress = moveInteractiveProgress(lesson, progress, 2);
    for (const index of [0, 1, 2])
      progress = event(lesson, progress, { kind: "sequence", index });
    progress = moveInteractiveProgress(lesson, progress, 3);
    progress = event(lesson, progress, { kind: "point", pointId: "h0" });
    progress = event(lesson, progress, { kind: "point", pointId: "h1" });
    expect(() => moveInteractiveProgress(lesson, progress, 4)).toThrow(
      "actual"
    );
    progress = event(lesson, progress, { kind: "activate", componentIndex: 1 });
    expect(() => moveInteractiveProgress(lesson, progress, 5)).toThrow(
      "futuras"
    );
    progress = moveInteractiveProgress(lesson, progress, 4);
    expect(progress.completedScreens).toEqual(["p0", "p1", "p2", "p3", "p4"]);
    progress = moveInteractiveProgress(lesson, progress, 5);
    expect(progress.pageIndex).toBe(5);
    expect(() => event(lesson, progress)).toThrow();
    expect(moveInteractiveProgress(lesson, progress, 0).pageIndex).toBe(0);
    expect(() => moveInteractiveProgress(lesson, progress, -1)).toThrow(
      "pageIndex"
    );
  });
  it("marks always screens only when visited or abandoned, never on normalization", () => {
    const lesson = content();
    lesson.pantallas = lesson.pantallas.map(screen => ({
      ...screen,
      completa: "siempre",
      componentes: [paragraph],
    }));
    let progress = start(lesson);
    expect(progress.completedScreens).toEqual([]);
    expect(() => moveInteractiveProgress(lesson, progress, 3)).toThrow(
      "futuras"
    );
    progress = moveInteractiveProgress(lesson, progress, 1);
    expect(progress.completedScreens).toEqual(["p0", "p1"]);
    expect(
      normalizeInteractiveProgress(progress, lesson, "rev-1").completedScreens
    ).toEqual(["p0", "p1"]);
    progress = moveInteractiveProgress(lesson, progress, 2);
    expect(progress.completedScreens).toEqual(["p0", "p1", "p2"]);
  });
});

describe("shared pages, grading and exact v1 compatibility", () => {
  it("builds exactly one JSONv2 page per screen with no generated HTML or final questions", () => {
    const lesson = content(),
      pages = buildCourseLessonPages(lesson);
    expect(pages).toHaveLength(lesson.pantallas.length);
    expect(pages.map(p => p.kind)).toEqual(Array(5).fill("interactive"));
    expect(pages[0]).toEqual({
      key: "p0",
      kind: "interactive",
      title: "Inicio",
      html: "",
      screen: lesson.pantallas[0],
    });
    expect(countCourseLessonPages(lesson)).toBe(5);
  });
  it("uses the explicit v2 count threshold and keeps 80% exactly when omitted", () => {
    const parsed = validateInteractiveLessonFile(author()),
      correct = parsed.questions.map(q => q.correct),
      three = [...correct],
      four = [...correct];
    three[0] = "bad";
    three[1] = "bad";
    four[0] = "bad";
    expect(gradeAnswers(parsed.questions, three)).toMatchObject({
      correct: 3,
      total: 5,
      scoreTenths: 60,
      passed: false,
    });
    expect(gradeAnswers(parsed.questions, four)).toMatchObject({
      correct: 4,
      total: 5,
      scoreTenths: 80,
      passed: true,
    });
    expect(gradeAnswers(parsed.questions, three, 3).passed).toBe(true);
    expect(gradeAnswers(parsed.questions, four, 5).passed).toBe(false);
    expect(() => gradeAnswers(parsed.questions, four, 0)).toThrow(
      "evaluacion.aprueba"
    );
    expect(() => gradeAnswers(parsed.questions, four, 3.5)).toThrow(
      "evaluacion.aprueba"
    );
    expect(() => gradeAnswers(parsed.questions, ["0"])).toThrow("no válida");
  });
  it("keeps v1 fields, legacy HTML handling, title truncation and missing-field defaults unchanged", () => {
    const q = {
      q: "¿Qué haces?",
      orden: [{ id: "a", text: "Avisar" }],
      correct: "a",
    };
    const input = {
      title: `  ${"T".repeat(170)}  `,
      objetivo: "Objetivo",
      intro: "<b>Introducción v1</b>",
      bloques: [
        { t: "Bloque", html: '<div style="color:red">V1</div>' },
        null,
        42,
      ],
      lecturas: '<a href="http://legacy.test">Leer</a>',
      preguntas: [q, q],
    };
    const parsed = validateLessonFile(input);
    expect(parsed).toEqual({
      title: "T".repeat(160),
      content: {
        objetivo: "Objetivo",
        icono: "",
        intro: "<b>Introducción v1</b>",
        bloques: [{ t: "Bloque", html: '<div style="color:red">V1</div>' }],
        cierre: "",
        ejemplo: "",
        lecturas: '<a href="http://legacy.test">Leer</a>',
        nota: "",
      },
      questions: [q, q],
    });
    expect(parsed).not.toHaveProperty("warnings");
    expect(buildCourseLessonPages(parsed.content).map(p => p.kind)).toEqual([
      "introduction",
      "block",
      "lecturas",
    ]);
    expect(countCourseLessonPages({})).toBe(1);
    expect(() =>
      validateLessonFile({ title: "Curso", preguntas: [q] })
    ).toThrow("al menos 2 preguntas");
    expect(() => validateLessonFile({ preguntas: [q, q] })).toThrow(
      'Falta el campo "title"'
    );
  });
  it.each(["1.0", "3.0", null, 2, undefined])(
    "rejects explicit unknown schemaVersion %s rather than falling back to v1",
    schemaVersion => {
      expect(() =>
        validateLessonFile({
          schemaVersion,
          title: "V1",
          preguntas: [
            { q: "Q", orden: [{ id: "0", text: "A" }], correct: "0" },
            { q: "Q2", orden: [{ id: "0", text: "A" }], correct: "0" },
          ],
        })
      ).toThrow("schemaVersion");
    }
  );
});
