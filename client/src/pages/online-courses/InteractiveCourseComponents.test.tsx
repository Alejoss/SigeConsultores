// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  InteractiveActivityState,
  InteractiveComponent,
  InteractiveScreen,
} from "@shared/interactiveCourses";
import InteractiveCourseScreen, {
  InteractiveText,
  interactiveAssetUrl,
  interactiveQuestionStatus,
  interactiveSequenceOrder,
} from "./InteractiveCourseComponents";

void React;
afterEach(cleanup);

const cards: InteractiveComponent = {
  tipo: "tarjetas_reveladas",
  tarjetas: [
    {
      icono: "",
      titulo: "Detener la tarea",
      detalle: "Interrumpe la tarea ante peligro inmediato.",
      tono: "red",
    },
    {
      icono: "",
      titulo: "Avisar",
      detalle: "Informa al responsable.",
      tono: "teal",
    },
  ],
  alCompletar: {
    tipo: "destacado",
    estilo: "callout",
    texto: "Todos están incluidos.",
  },
};
const questions: Extract<
  InteractiveComponent,
  { tipo: "preguntas_inmediatas" }
> = {
  tipo: "preguntas_inmediatas",
  modo: "lista",
  secuencial: true,
  items: [
    {
      enunciado: "Primera decisión",
      opciones: ["Opción A", "Opción B", "Opción C"],
      correcta: 2,
      explicacion: "La opción C elimina la causa.",
      pista: "Piensa en la causa.",
    },
    {
      enunciado: "Segunda decisión",
      opciones: ["Detener", "Seguir"],
      correcta: 0,
      explicacion: "Se debe detener por peligro inmediato.",
      pista: "Piensa en la urgencia.",
    },
  ],
};
const sequence: Extract<InteractiveComponent, { tipo: "ordenar_secuencia" }> = {
  tipo: "ordenar_secuencia",
  estilo: "escalera",
  etiquetas: { arriba: "Más segura", abajo: "Menos segura" },
  items: [
    { titulo: "Eliminar", detalle: "Quitar la causa." },
    { titulo: "Sustituir", detalle: "Cambiar por una alternativa." },
    { titulo: "Aislar", detalle: "Cubrir la fuente." },
  ],
  pistas: [
    "Quita el peligro por completo.",
    "Cambia por algo más seguro.",
    "Cubre la fuente.",
  ],
  mensajeFinal: "Primero se elimina el peligro.",
};
const chart: Extract<InteractiveComponent, { tipo: "grafico_barras" }> = {
  tipo: "grafico_barras",
  titulo: "Accidentes registrados",
  baseCero: true,
  datos: [
    { etiqueta: "2020", valor: 10275, detalle: "Registros de 2020." },
    { etiqueta: "2024", valor: 16392, detalle: "El año con más registros." },
  ],
};
const goals: Extract<InteractiveComponent, { tipo: "barras_meta" }> = {
  tipo: "barras_meta",
  boton: "Ver la meta",
  grupos: [
    {
      titulo: "Accidentes por cada 100.000",
      barras: [
        { etiqueta: "Meta 2030", valor: 315.82, max: 515.42, color: "verde" },
      ],
    },
  ],
};
const scene: Extract<InteractiveComponent, { tipo: "escena_interactiva" }> = {
  tipo: "escena_interactiva",
  imagen: "asset:bodega.svg",
  descripcionAccesible: "Bodega de trabajo con peligros.",
  puntos: [
    {
      id: "h1",
      nombre: "Charco de aceite",
      explicacion: "Puedes resbalar.",
      zona: { x: 26, y: 80, ancho: 28, alto: 16 },
      pista: "Mira el piso.",
    },
    {
      id: "h2",
      nombre: "Cable pelado",
      explicacion: "Puedes recibir una descarga.",
      zona: { x: 40, y: 40, ancho: 12, alto: 20 },
      pista: "Mira el tablero.",
    },
  ],
  textoFinal: "Un peligro existe aunque nadie se haya lastimado.",
};
const makeScreen = (
  componentes: InteractiveComponent[],
  id = "p01"
): InteractiveScreen => ({
  id,
  titulo: "Práctica de seguridad",
  modulo: "m1",
  completa: "al_interactuar",
  componentes,
});
function setup(
  componentes: InteractiveComponent[],
  states: Record<string, InteractiveActivityState> = {},
  busy = false
) {
  const onEvent = vi.fn();
  const courseScreen = makeScreen(componentes);
  const result = render(
    <InteractiveCourseScreen
      screen={courseScreen}
      states={states}
      onEvent={onEvent}
      busy={busy}
    />
  );
  return {
    ...result,
    onEvent,
    restore: (next: Record<string, InteractiveActivityState>) =>
      result.rerender(
        <InteractiveCourseScreen
          screen={courseScreen}
          states={next}
          onEvent={onEvent}
          busy={busy}
        />
      ),
  };
}
function loadScene() {
  fireEvent.load(screen.getByRole("img"));
}

describe("InteractiveText: texto seguro", () => {
  it("produce párrafos, negrita y énfasis, no HTML del autor", () => {
    const { container } = render(
      <InteractiveText
        text={
          "Texto **importante** y *énfasis*.\n\n<script>window.__executed=true</script><img src=x onerror=alert(1)> &lt;b&gt;"
        }
      />
    );
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelector("strong")).toHaveTextContent("importante");
    expect(container.querySelector("em")).toHaveTextContent("énfasis");
    expect(container.querySelectorAll("script,img,b")).toHaveLength(0);
    expect(container).toHaveTextContent(
      "<script>window.__executed=true</script>"
    );
    expect(
      (window as unknown as Record<string, unknown>).__executed
    ).toBeUndefined();
  });
  it("admite el contrato text/className del controlador y texto inline seguro", () => {
    const { container } = render(
      <InteractiveText text="**Seguro**" className="nota" inline />
    );
    expect(container.firstChild).toHaveClass("nota");
    expect(container.querySelector("strong")).toHaveTextContent("Seguro");
    expect(container.querySelector("p")).toBeNull();
  });
});

describe("InteractiveCourseScreen: nueve componentes", () => {
  it("renderiza los nueve tipos sin eventos ni progreso falso al montar", () => {
    const types: InteractiveComponent[] = [
      { tipo: "texto", estilo: "lead", texto: "Reconoce los peligros." },
      { tipo: "destacado", estilo: "alerta", texto: "Detén la tarea." },
      cards,
      questions,
      { tipo: "flujo", pasos: ["Avisas", "Se corrige", "Se verifica"] },
      sequence,
      chart,
      goals,
      scene,
    ];
    const { container, onEvent } = setup(types);
    expect(container.querySelectorAll("[data-component-type]")).toHaveLength(9);
    expect(screen.getByText("Reconoce los peligros.")).toBeVisible();
    expect(screen.getByText("Detén la tarea.")).toBeVisible();
    expect(
      screen.getByRole("list", { name: "Pasos del flujo" })
    ).toHaveTextContent("Se corrige");
    expect(onEvent).not.toHaveBeenCalled();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("tarjetas: emite reveal y espera estado confirmado antes de mostrar el detalle", async () => {
    const { onEvent, restore } = setup([cards]);
    await userEvent.click(
      screen.getByRole("button", { name: "Detener la tarea Toca para ver" })
    );
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "reveal",
      index: 0,
    });
    expect(
      screen.queryByText("Interrumpe la tarea ante peligro inmediato.")
    ).not.toBeInTheDocument();
    restore({ "0": { seen: [0] } });
    expect(
      screen.getByText("Interrumpe la tarea ante peligro inmediato.")
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Detener la tarea ✓ Vista" })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/Vistas: 1 de 2/)).toBeVisible();
    expect(screen.queryByText("Todos están incluidos.")).toBeNull();
    restore({ "0": { seen: [0, 1] } });
    expect(screen.getByText("Todos están incluidos.")).toBeVisible();
  });

  it("preguntas: secuencial oculta futuras, reintento deshabilita la opción ya elegida", async () => {
    const { onEvent, restore } = setup([questions]);
    expect(screen.queryByText("Segunda decisión")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Opción A" }));
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "answer",
      index: 0,
      questionIndex: 0,
    });
    expect(screen.getByRole("button", { name: "Opción A" })).toBeEnabled();
    restore({ "0": { answers: { "0": [0] } } });
    expect(screen.getByRole("button", { name: /Opción A/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Opción B" })).toBeEnabled();
    expect(screen.getByText("Piensa en la causa.")).toBeVisible();
    expect(screen.queryByText("Segunda decisión")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Opción B" }));
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "answer",
      index: 1,
      questionIndex: 0,
    });
    restore({ "0": { answers: { "0": [0, 1] } } });
    expect(screen.getByText("La opción C elimina la causa.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Opción C ✓ Respuesta correcta/ })
    ).toBeDisabled();
    expect(screen.getByText("Segunda decisión")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Seguir" }));
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "answer",
      index: 1,
      questionIndex: 1,
    });
    restore({ "0": { answers: { "0": [0, 1], "1": [1] } } });
    expect(
      screen.getByText("Se debe detener por peligro inmediato.")
    ).toBeVisible();
    expect(screen.getByText(/Preguntas terminadas: 2 de 2/)).toBeVisible();
  });

  it("preguntas: respuestas distintas, acierto y no secuencial restaurados", () => {
    expect(
      interactiveQuestionStatus(questions.items[0], [0, 0, 99, -1])
    ).toMatchObject({ wrongCount: 1, finished: false });
    expect(interactiveQuestionStatus(questions.items[0], [0, 2])).toMatchObject(
      { correct: true, finished: true }
    );
    expect(interactiveQuestionStatus(questions.items[1], [1])).toMatchObject({
      correct: false,
      finished: true,
    });
    setup([{ ...questions, secuencial: false }], {
      "0": { answers: { "0": [2] } },
    });
    expect(screen.getByText("Segunda decisión")).toBeVisible();
    expect(screen.getByText("✓ Correcto.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Detener" })).toBeEnabled();
  });

  it("secuencia: mezcla determinista, no comienza por la correcta y no muta items", () => {
    const original = structuredClone(sequence.items);
    for (const seed of ["p01:0", "p02:0", "p01:3", "a"]) {
      const order = interactiveSequenceOrder(6, seed);
      expect(order).toEqual(interactiveSequenceOrder(6, seed));
      expect(order[0]).not.toBe(0);
      expect([...order].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    }
    setup([sequence]);
    const buttons = within(
      screen.getByLabelText("Medidas por ordenar")
    ).getAllByRole("button");
    expect(buttons[0]).not.toHaveTextContent("Eliminar");
    expect(sequence.items).toEqual(original);
  });

  it("secuencia: evento usa el índice correcto, restaura escalera y pista del paso sin completar por error", async () => {
    const states = { "0": { sequence: [0], sequenceErrors: 1, lastChoice: 2 } };
    const before = structuredClone(states);
    const { onEvent, restore } = setup([sequence], states);
    expect(screen.getByText("Quitar la causa.")).toBeVisible();
    expect(screen.getByText("Cambia por algo más seguro.")).toBeVisible();
    expect(screen.queryByText("✓ Secuencia terminada.")).toBeNull();
    expect(
      screen.getByRole("list", { name: "Pasos ubicados" }).firstChild
    ).toHaveStyle({ width: "100%" });
    await userEvent.click(screen.getByRole("button", { name: "Sustituir" }));
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "sequence",
      index: 1,
    });
    expect(states).toEqual(before);
    restore({ "0": { sequence: [0, 1, 2], sequenceErrors: 1, lastChoice: 2 } });
    expect(screen.getByText("✓ Secuencia terminada.")).toBeVisible();
    expect(screen.getByText("Primero se elimina el peligro.")).toBeVisible();
    const steps = within(
      screen.getByRole("list", { name: "Pasos ubicados" })
    ).getAllByRole("listitem");
    expect(steps[2]).toHaveStyle({ width: "70%" });
  });

  it("secuencia: un estado corrupto no crea una escalera ni final ficticios", () => {
    setup([sequence], {
      "0": { sequence: [2, 1, 0], sequenceErrors: 3, lastChoice: 2 },
    });
    expect(screen.getByText("Pasos ubicados: 0 de 3.")).toBeVisible();
    expect(
      screen.getByRole("list", { name: "Pasos ubicados" })
    ).toBeEmptyDOMElement();
    expect(screen.queryByText("✓ Secuencia terminada.")).toBeNull();
  });

  it("gráfico: base cero, valores españoles, selección restaurada y evento chart", async () => {
    const { onEvent, restore } = setup([chart], { "0": { selectedBar: 1 } });
    const button = screen.getByRole("button", { name: "2024: 16.392" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("El año con más registros.")).toBeVisible();
    expect(screen.getByText("0 · Base de la escala")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "2020: 10.275" }));
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "chart",
      index: 0,
    });
    expect(button).toHaveAttribute("aria-pressed", "true");
    restore({ "0": { selectedBar: 0 } });
    expect(screen.getByText("Registros de 2020.")).toBeVisible();
    expect(
      screen.getByText("Este gráfico no bloquea el avance.")
    ).toBeVisible();
  });

  it("gráfico: máximo siete barras y valores cero visibles", () => {
    const { container } = setup([
      {
        ...chart,
        datos: Array.from({ length: 9 }, (_, index) => ({
          etiqueta: `Dato ${index}`,
          valor: 0,
          detalle: "Sin registros.",
        })),
      },
    ]);
    expect(container.querySelectorAll(".ic-chart-button")).toHaveLength(7);
    expect(screen.getByRole("button", { name: "Dato 0: 0" })).toBeVisible();
  });

  it("metas: barras inicialmente vacías, etiquetas fuera de fill y evento activate sin índice", async () => {
    const { container, onEvent, restore } = setup([goals]);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0"
    );
    expect(container.querySelector(".ic-goal-fill")).toHaveStyle({
      width: "0%",
    });
    expect(container.querySelector(".ic-goal-fill")).toBeEmptyDOMElement();
    expect(screen.getByText(/Meta 2030/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Ver la meta" }));
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "activate",
    });
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0"
    );
    restore({ "0": { activated: true } });
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "315.82"
    );
    expect(screen.getByRole("button", { name: "Ver la meta" })).toBeDisabled();
    expect(
      screen.getByText("✓ Metas visibles. Actividad terminada.")
    ).toBeVisible();
  });

  it("escena: img de almacén, nombres no desvelados, puntos y pistas persistidos", async () => {
    const { container, onEvent, restore } = setup([scene], {
      "0": { found: ["h1"], hintPoint: "h2" },
    });
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "/course-assets/bodega.svg"
    );
    loadScene();
    expect(screen.getByText("Encontrados: 1 de 2.")).toBeVisible();
    expect(screen.getByText("Puedes resbalar.")).toBeVisible();
    expect(screen.getByText("Mira el tablero.")).toBeVisible();
    const target = screen.getByRole("button", {
      name: "Cable pelado: descubrir peligro",
    });
    expect(target).toHaveClass("ic-hotspot--hint");
    expect(target.textContent).not.toContain("Cable pelado");
    expect(container.querySelector("svg")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Dame una pista" })
    );
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "hint",
    });
    await userEvent.click(target);
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "point",
      pointId: "h2",
    });
    expect(screen.getByText("Encontrados: 1 de 2.")).toBeVisible();
    restore({ "0": { found: ["h1", "h2"] } });
    expect(screen.getByText("Encontrados: 2 de 2.")).toBeVisible();
    expect(
      screen.getByText("Un peligro existe aunque nadie se haya lastimado.")
    ).toBeVisible();
    expect(screen.getByText("Puedes recibir una descarga.")).toBeVisible();
  });

  it("escena: alternativa accesible activa cada punto con payload point", async () => {
    const { onEvent } = setup([scene]);
    loadScene();
    fireEvent.click(
      screen.getByText(
        "Alternativa accesible: explorar los peligros en una lista"
      )
    );
    const details = screen
      .getByText("Alternativa accesible: explorar los peligros en una lista")
      .closest("details")!;
    details.open = true;
    await userEvent.click(
      screen.getByRole("button", { name: "Explorar Charco de aceite" })
    );
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "point",
      pointId: "h1",
    });
  });

  it("escena: imagen ausente o fallida no permite acciones ni desbloquea", async () => {
    const { onEvent } = setup([{ ...scene, imagen: "asset:ausente.png" }]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No se pudo cargar la imagen"
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Dame una pista" })
    ).toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: "Dame una pista" })
    );
    expect(onEvent).not.toHaveBeenCalled();
    cleanup();
    const next = setup([scene]);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "no es posible completar"
    );
    expect(
      screen.getByRole("button", { name: "Dame una pista" })
    ).toBeDisabled();
    expect(next.onEvent).not.toHaveBeenCalled();
  });

  it("recursos: sólo reference asset, fallback permitido y mapas name/asset:name", () => {
    expect(interactiveAssetUrl("asset:bodega.svg")).toBe(
      "/course-assets/bodega.svg"
    );
    expect(interactiveAssetUrl("asset:otra.svg")).toBeUndefined();
    expect(
      interactiveAssetUrl("https://evil.example/imagen.png")
    ).toBeUndefined();
    expect(interactiveAssetUrl("asset:../bodega.svg")).toBeUndefined();
    expect(
      interactiveAssetUrl("asset:otra.png", {
        "otra.png": "https://store.isge360.com/otra.png?signed=true",
      })
    ).toContain("https://store.isge360.com");
    expect(
      interactiveAssetUrl("asset:otra.png", {
        "asset:otra.png": "/course-assets/otra.png",
      })
    ).toBe("/course-assets/otra.png");
    for (const url of [
      "javascript:alert(1)",
      "data:image/svg+xml,<svg/>",
      "//evil.example/x",
      "https://user:pass@example.com/x",
      "https:\\evil.example/x",
    ]) {
      expect(
        interactiveAssetUrl("asset:bodega.svg", { "bodega.svg": url })
      ).toBeUndefined();
    }
  });

  it("busy bloquea eventos y expone el estado de guardado sin falsear progreso", async () => {
    const { container, onEvent } = setup(
      [cards, questions, sequence, chart, goals, scene],
      {},
      true
    );
    expect(container.querySelector(".interactive-course")).toHaveAttribute(
      "aria-busy",
      "true"
    );
    expect(screen.getByText("Guardando tu acción…")).toBeVisible();
    for (const button of screen.getAllByRole("button"))
      expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Ver la meta" }));
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("teclado: botones nativos Tab, Enter y espacio emiten las acciones", async () => {
    const user = userEvent.setup();
    const { onEvent } = setup([cards]);
    await user.tab();
    expect(
      screen.getByRole("button", { name: "Detener la tarea Toca para ver" })
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "reveal",
      index: 0,
    });
    await user.tab();
    await user.keyboard(" ");
    expect(onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "reveal",
      index: 1,
    });
    cleanup();
    const pointTest = setup([scene]);
    loadScene();
    await user.tab();
    expect(
      screen.getByRole("button", {
        name: "Charco de aceite: descubrir peligro",
      })
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(pointTest.onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "point",
      pointId: "h1",
    });
    await user.tab();
    await user.keyboard(" ");
    expect(pointTest.onEvent).toHaveBeenLastCalledWith({
      screenId: "p01",
      componentIndex: 0,
      kind: "point",
      pointId: "h2",
    });
  });

  it("index de componente corresponde a su ubicación real y ninguna acción añade flags", async () => {
    const { onEvent } = setup([
      { tipo: "texto", estilo: "normal", texto: "Introducción" },
      goals,
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Ver la meta" }));
    const event = onEvent.mock.calls[0][0];
    expect(event).toEqual({
      screenId: "p01",
      componentIndex: 1,
      kind: "activate",
    });
    expect(event).not.toHaveProperty("complete");
    expect(event).not.toHaveProperty("completado");
    expect(event).not.toHaveProperty("activated");
  });

  it("showTitle false deja el título al controlador y mantiene nombre accesible", () => {
    render(
      <InteractiveCourseScreen
        screen={makeScreen([
          { tipo: "texto", estilo: "normal", texto: "Contenido de cierre" },
        ])}
        states={{}}
        onEvent={vi.fn()}
        showTitle={false}
      />
    );
    expect(
      screen.queryByRole("heading", { name: "Práctica de seguridad" })
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "Práctica de seguridad" })
    ).not.toHaveAttribute("aria-labelledby");
    expect(screen.getByText("Contenido de cierre")).toBeVisible();
  });

  it("todos los textos del autor incluidos iconos, título y tarjetas se escapan", () => {
    const malicious = '<img src=x onerror="alert(1)"><script>alert(1)</script>';
    const { container } = setup(
      [
        {
          ...cards,
          tipo: "tarjetas_reveladas",
          tarjetas: [
            {
              icono: malicious,
              titulo: malicious,
              detalle: malicious,
              tono: "teal",
            },
          ],
        },
      ],
      { "0": { seen: [0] } }
    );
    expect(container.querySelectorAll("script,img")).toHaveLength(0);
    expect(container).toHaveTextContent(malicious);
    expect(container.querySelectorAll("[onclick],[onerror]")).toHaveLength(0);
  });
});
