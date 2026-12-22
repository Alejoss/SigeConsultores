// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProcessIndicators from "../ProcessIndicators";
import { calculateObjectiveResultMetrics } from "@shared/objectiveResultMetrics";
import { calculateTolerableObjectiveResult } from "@shared/tolerableMargin";
vi.stubGlobal("React", React);

const mocks = vi.hoisted(() => ({
  search: "?processId=21&companyId=7&panel=ote",
  data: [] as any[],
  navigate: vi.fn(),
}));
vi.mock("wouter", () => ({ useLocation: () => ["/process-indicators", mocks.navigate], useSearch: () => mocks.search }));
vi.mock("@/lib/sessionScope", () => ({ getProcessIdFromSession: () => 21, getCompanyIdFromSession: () => 7 }));
// Deliberately read-only: no write permissions or mutation endpoints are required by the OTE detail.
vi.mock("@/lib/trpc", () => ({ trpc: {
  processMap: { get: { useQuery: () => ({ data: { id: 21, companyId: 7, name: "Proceso ficticio" } }) } },
  consolidatedIndicators: { getConsolidatedIndicators: { useQuery: () => ({ data: mocks.data, isLoading: false }) } },
  linkedCommitments: { listByProcess: { useQuery: () => ({ data: [], isLoading: false }) } },
  operationalReports: { listReceived: { useQuery: () => ({ data: [], isLoading: false, error: null, refetch: vi.fn() }) } },
} }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

function metrics(baseline = 160, goal = 200, currentValue = 180) {
  return calculateObjectiveResultMetrics({ baseline, goal, currentValue });
}
function fixture(overrides: Record<string, any> = {}) {
  return {
    id: 1, name: "Mejorar resultado empresarial", ponderacion: 100,
    puntoPartida: 160, metaLlegada: 200, avanceMeta: 999, porcentajeMetaAlcanzado: 50,
    resultMetrics: metrics(), trackingType: "puntual", unidadMedida: "unidades",
    pctOO: 14, tasksGlobalAvg: 100, hasOO: true,
    objetivosOperativos: [{
      id: "oo1", description: "Resultado operativo", ponderacion: 80,
      porcentajeAlcanzado: 50, resultMetrics: metrics(200, 160, 180),
      unidadMedida: "días", hasTasks: true, tasksAverage: 100,
      tasks: [{ id: "task1", description: "Preparar el informe", percentageCompleted: 100 }],
    }],
    ...overrides,
  };
}
function seed(ote = fixture(), value = 50) {
  mocks.data = [{ id: "alcanzado", value, oteRows: [ote] }];
}
function planPanel(button = screen.getByRole("button", { name: "Avance de OO y Tareas" })) {
  return document.getElementById(button.getAttribute("aria-controls")!)!;
}
function openPlan() {
  const button = screen.getByRole("button", { name: "Avance de OO y Tareas" });
  fireEvent.click(button);
  return planPanel(button);
}
const mount = () => render(React.createElement(ProcessIndicators));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.search = "?processId=21&companyId=7&panel=ote";
  seed();
});
afterEach(cleanup);

 describe("ProcessIndicators: result and plan execution are separate readings", () => {
  it("renders the six OTE figures with current result primary, not a giant percentage or circle", () => {
    const view = mount();
    const result = within(screen.getByRole("group", { name: "Resultado del OTE" }));
    for (const label of ["Punto de partida", "Resultado actual", "Meta", "Cambio respecto al inicio", "Variación relativa", "Avance hacia la meta"]) {
      expect(result.getByText(label)).toBeTruthy();
    }
    expect(result.getByText("180 unidades")).toBeTruthy();
    expect(result.getByText("+12,50 %")).toBeTruthy();
    expect(result.getByText("50,00 %")).toBeTruthy();
    expect(result.queryByText("999 unidades")).toBeNull();
    expect(view.container.querySelector(".text-6xl")).toBeNull();
    expect(view.container.querySelector(".recharts-pie")).toBeNull();
  });
  it("keeps OO results, completed tasks and legacy OO aggregate separately labelled", () => {
    mount();
    const execution = within(screen.getByRole("region", { name: "Ejecución del plan (OO y tareas)" }));
    expect(execution.getByText("Avance ponderado hacia las metas OO")).toBeTruthy();
    expect(execution.getByText("14,00 %")).toBeTruthy();
    expect(execution.getByText("Avance ponderado de tareas completadas")).toBeTruthy();
    expect(execution.getByText("100,00 %")).toBeTruthy();
    expect(execution.getByText("Completar tareas no equivale a lograr el resultado numérico del OTE.")).toBeTruthy();
    openPlan();
    const oo = within(screen.getByRole("group", { name: "Resultado del OO" }));
    expect(oo.getByText("-10,00 %")).toBeTruthy();
    expect(oo.getByText("50,00 %")).toBeTruthy();
    expect(screen.getByText("Avance de tareas completadas: 100,00 %")).toBeTruthy();
    expect(screen.getByText("Completada: 100,00 %")).toBeTruthy();
  });
  it.each([
    { value: 25, progress: "150,00 %", bounded: "100" },
    { value: -5, progress: "-150,00 %", bounded: "0" },
  ])("renders $progress without clipping text while bounding the visual bar", ({ value, progress, bounded }) => {
    seed(fixture({ resultMetrics: metrics(10, 20, value), porcentajeMetaAlcanzado: value > 0 ? 100 : -100 }));
    mount();
    const result = within(screen.getByRole("group", { name: "Resultado del OTE" }));
    expect(within(result.getByText("Avance hacia la meta").parentElement!).getByText(progress)).toBeTruthy();
    expect(result.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(bounded);
    expect(result.getByRole("progressbar").getAttribute("aria-valuetext")).toContain(progress);
  });
  it.each([
    { baseline: 0, goal: 10, current: 5, explanation: /inicio igual a cero/i },
    { baseline: -10, goal: 10, current: 0, explanation: /inicio negativo/i },
  ])("explains unavailable variation for baseline $baseline", ({ baseline, goal, current, explanation }) => {
    seed(fixture({ resultMetrics: metrics(baseline, goal, current) }));
    mount();
    const result = within(screen.getByRole("group", { name: "Resultado del OTE" }));
    expect(result.getByText(explanation)).toBeTruthy();
    expect(result.getByText("Cambio respecto al inicio")).toBeTruthy();
  });
  it("uses checklist counts and explanation, displaying January at array index zero", () => {
    seed(fixture({
      trackingType: "mensual_checklist", checklistValues: [true, false],
      resultMetrics: calculateObjectiveResultMetrics({ baseline: 0, goal: 12, currentValue: 1, numericComparison: false, goalProgressOverride: 100 / 12 }),
      hasOO: false, objetivosOperativos: [], tasksGlobalAvg: null,
    }));
    mount();
    const result = within(screen.getByRole("group", { name: "Resultado del OTE" }));
    expect(result.getByText("1 meses")).toBeTruthy();
    expect(result.getByText(/No aplica al seguimiento por cumplimiento/)).toBeTruthy();
    const january = screen.getByText("Ene").parentElement!;
    expect(within(january).getByText("✓")).toBeTruthy();
    expect(screen.getByText("Sin tareas")).toBeTruthy();
  });
  it("preserves supplied global OTE value and uses full-width responsive groups instead of side-by-side cards", () => {
    seed(fixture(), 70);
    mount();
    expect(screen.getByText("Avance ponderado hacia las metas de los OTE")).toBeTruthy();
    expect(screen.getByText("70,00 %")).toBeTruthy();
    const result = screen.getByRole("group", { name: "Resultado del OTE" });
    const greenPanel = result.parentElement!;
    expect(greenPanel.className).toContain("w-full");
    expect(greenPanel.className).toContain("min-w-0");
    expect(greenPanel.style.backgroundColor).toBe("rgb(20, 83, 45)");
    expect(greenPanel.className).not.toContain("col-span");
    expect(result.querySelector("dl")!.className).toContain("grid-cols-1 sm:grid-cols-2 lg:grid-cols-3");
    const execution = screen.getByRole("region", { name: "Ejecución del plan (OO y tareas)" });
    expect(execution.parentElement!.className).toContain("grid-cols-1 md:grid-cols-2");
    expect(execution.className).toContain("min-w-0");
    expect(screen.getByText("Avance ponderado hacia las metas de los OTE").className).toContain("break-words");
    const detail = openPlan();
    expect(greenPanel.nextElementSibling).toBe(detail);
    expect(detail.className).toContain("w-full");
    expect(detail.style.backgroundColor).toBe("rgb(240, 249, 255)");
    expect(screen.getByText("Resultado operativo").closest(".rounded-lg")!.getAttribute("style")).toContain("rgb(224, 242, 254)");
    expect(screen.getByText("Preparar el informe").className).toContain("min-w-0");
    expect(screen.getByText("Preparar el informe").className).toContain("break-words");
    expect(screen.getByText("Preparar el informe").parentElement!.className).toContain("flex-wrap");
  });
  it("keeps the OO list expandable independently and preserves its selection after reopening the detail", () => {
    const row = fixture();
    row.objetivosOperativos = Array.from({ length: 4 }, (_, index) => ({ ...row.objetivosOperativos[0], id: `oo-${index}`, description: `Operativo ${index + 1}`, hasTasks: false, tasks: [] }));
    seed(row);
    mount();
    openPlan();
    expect(screen.queryByText("Operativo 4")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ver 1 más/ }));
    expect(screen.getByText("Operativo 4")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Avance de OO y Tareas" });
    fireEvent.click(button);
    expect(screen.queryByRole("button", { name: /Ver menos/ })).toBeNull();
    fireEvent.click(button);
    expect(screen.getByText("Operativo 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Ver menos/ }));
    expect(screen.queryByText("Operativo 4")).toBeNull();
  });
  it("renames the overview OTE card without changing its supplied percentage", () => {
    mocks.search = "?processId=21&companyId=7";
    seed(fixture(), 70);
    mount();
    const label = screen.getByText("Avance ponderado hacia las metas de los OTE");
    expect(within(label.closest("button")!).getByText("70,00 %")).toBeTruthy();
  });
});

describe("OTE horizontal layout: accessible read-only disclosure and data preservation", () => {
  it("starts closed, links a stable controlled panel, and repeatedly opens/closes without hiding the green readings", () => {
    mount();
    const button = screen.getByRole("button", { name: "Avance de OO y Tareas" });
    const detail = planPanel(button);
    const greenPanel = screen.getByRole("group", { name: "Resultado del OTE" }).parentElement!;
    const greenText = greenPanel.textContent;
    const dataBefore = JSON.stringify(mocks.data);
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(detail.getAttribute("aria-labelledby")).toBe(button.id);
    expect(detail.hidden).toBe(true);
    expect(screen.queryByRole("group", { name: "Resultado del OO" })).toBeNull();
    expect(button.parentElement!.className).toContain("justify-end");
    for (let repeat = 0; repeat < 3; repeat++) {
      fireEvent.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(detail.hidden).toBe(false);
      expect(screen.getByRole("region", { name: "Avance de OO y Tareas" })).toBe(detail);
      expect(within(detail).getByText("Preparar el informe")).toBeTruthy();
      expect(screen.getByRole("group", { name: "Resultado del OO" })).toBeTruthy();
      fireEvent.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(detail.hidden).toBe(true);
      expect(screen.queryByRole("region", { name: "Avance de OO y Tareas" })).toBeNull();
      expect(greenPanel.textContent).toBe(greenText);
    }
    expect(JSON.stringify(mocks.data)).toBe(dataBefore);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
  it("supports Enter and Space on the native disclosure button", async () => {
    const user = userEvent.setup();
    mount();
    const button = screen.getByRole("button", { name: "Avance de OO y Tareas" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard(" ");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
  it("keeps multiple OTE disclosures independent even when their labels and source ids repeat", () => {
    const row = fixture();
    mocks.data = [{ id: "alcanzado", value: 50, oteRows: [row, { ...fixture(), id: 2 }] }];
    mount();
    const [first, second] = screen.getAllByRole("button", { name: "Avance de OO y Tareas" });
    const firstId = first.getAttribute("aria-controls");
    const secondId = second.getAttribute("aria-controls");
    expect(firstId).not.toBe(secondId);
    expect(first.id).not.toBe(second.id);
    expect(planPanel(first).hidden).toBe(true);
    expect(planPanel(second).hidden).toBe(true);
    fireEvent.click(second);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(first);
    fireEvent.click(second);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(second.getAttribute("aria-expanded")).toBe("false");
    expect(planPanel(first).hidden).toBe(false);
    expect(planPanel(second).hidden).toBe(true);
    expect(first.getAttribute("aria-controls")).toBe(firstId);
    expect(second.getAttribute("aria-controls")).toBe(secondId);
  });
  it("keeps Sin OO and Sin tareas in the visible summary and allows reading the empty detail without writes", () => {
    seed(fixture({ hasOO: false, objetivosOperativos: [], tasksGlobalAvg: null }));
    mount();
    const execution = within(screen.getByRole("region", { name: "Ejecución del plan (OO y tareas)" }));
    expect(execution.getByText("Sin OO")).toBeTruthy();
    expect(execution.getByText("Sin tareas")).toBeTruthy();
    const detail = openPlan();
    expect(within(detail).getByText("No hay Objetivos Operativos definidos")).toBeTruthy();
    expect(within(detail).queryByRole("group", { name: "Resultado del OO" })).toBeNull();
  });
  it("preserves fallback punctual calculations, decimals, OO progress above 100 and negative task percentages", () => {
    const row = fixture({ resultMetrics: undefined, puntoPartida: "6.8", metaLlegada: "13", avanceMeta: "16", unidadMedida: "%", pctOO: "148.39", tasksGlobalAvg: "-12.345" });
    row.objetivosOperativos[0] = {
      ...row.objetivosOperativos[0], resultMetrics: undefined, porcentajeAlcanzado: 148.39,
      tasksAverage: -12.345, tasks: [{ id: "task1", description: "Tarea decimal", percentageCompleted: -12.345 }],
    };
    seed(row);
    mount();
    const result = within(screen.getByRole("group", { name: "Resultado del OTE" }));
    expect(result.getByText("6,80 %")).toBeTruthy();
    expect(result.getByText("16,00 %")).toBeTruthy();
    expect(result.getByText("+9,20 p.p.")).toBeTruthy();
    expect(result.getByText("148,39 %")).toBeTruthy();
    expect(result.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    const detail = openPlan();
    expect(within(detail).getByText("Avance a meta OO: 148,39 %")).toBeTruthy();
    expect(within(detail).getByText("Completada: -12,35 %")).toBeTruthy();
    expect(within(detail).getByText("Avance de tareas completadas: -12,35 %")).toBeTruthy();
  });
  it.each([
    { method: "mensual_sumatoria", values: [1.25, -3.5] },
    { method: "mensual_sumatoria", values: { "1": 1.25, "2": -3.5 } },
    { method: "mensual_promedio", values: [1.25, -3.5] },
    { method: "mensual_promedio", values: { Ene: 1.25, Feb: -3.5 } },
  ])("preserves $method monthly values and supplied result across disclosure changes ($values)", ({ method, values }) => {
    seed(fixture({ trackingType: method, monthlyValues: values, unidadMedida: "%", resultMetrics: metrics(6.8, 13, 16) }));
    mount();
    const result = screen.getByRole("group", { name: "Resultado del OTE" });
    const greenPanel = result.parentElement!;
    const before = greenPanel.textContent;
    expect(within(screen.getByText("Ene").parentElement!).getByText("1,25 %")).toBeTruthy();
    expect(within(screen.getByText("Feb").parentElement!).getByText("-3,50 %")).toBeTruthy();
    expect(within(screen.getByText("Mar").parentElement!).getByText("—")).toBeTruthy();
    expect(within(result).getByText("148,39 %")).toBeTruthy();
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "Avance de OO y Tareas" }));
    expect(greenPanel.textContent).toBe(before);
  });
  it.each([
    [true, false, "1", "true"],
    { "1": true, "2": false, Mar: "1", abr: "true" },
  ])("preserves checklist boolean/string/month-key formats and fallback count semantics: %j", (checklistValues) => {
    seed(fixture({ resultMetrics: undefined, trackingType: "mensual_checklist", checklistValues, avanceMeta: 3, porcentajeMetaAlcanzado: 25 }));
    mount();
    const result = screen.getByRole("group", { name: "Resultado del OTE" });
    expect(within(result).getByText("3 meses")).toBeTruthy();
    expect(within(result).getByText("25,00 %")).toBeTruthy();
    for (const month of ["Ene", "Mar", "Abr"]) expect(within(screen.getByText(month).parentElement!).getByText("✓")).toBeTruthy();
    expect(within(screen.getByText("Feb").parentElement!).getByText("—")).toBeTruthy();
    const before = result.parentElement!.textContent;
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "Avance de OO y Tareas" }));
    expect(result.parentElement!.textContent).toBe(before);
  });
  it.each(["puntual", "mensual"] as const)("preserves tolerable margin %s, improvement explanations, range and secondary variation", (recordingMode) => {
    const tolerance = { lowerLimit: -20, upperLimit: 20, idealValue: 0, recordingMode, currentValue: 14, monthlyValues: [25, null, 14] };
    seed(fixture({ trackingType: "margen_tolerable", resultMetrics: undefined, puntoPartida: 25, tolerance, unidadMedida: "%", hasMarginOO: true, pctOO: 50 }));
    mount();
    const result = screen.getByRole("group", { name: "Resultado del OTE" });
    const panel = within(result);
    expect(panel.getByText("44,00 %")).toBeTruthy();
    expect(panel.getByText("Dentro del margen")).toBeTruthy();
    expect(panel.getByText(/Un porcentaje positivo indica reducción de la distancia al ideal/)).toBeTruthy();
    expect(panel.getByRole("img", { name: /Margen permitido/ })).toBeTruthy();
    expect(panel.queryByRole("progressbar")).toBeNull();
    expect(within(panel.getByRole("group", { name: "Lectura secundaria: variación del valor" })).getByText("-44,00 %")).toBeTruthy();
    expect(screen.getByText("Cumplimiento ponderado de los OO")).toBeTruthy();
    if (recordingMode === "mensual") {
      expect(panel.getByText("Resultado actual · última medición")).toBeTruthy();
      expect(panel.getByText("1 de 2 mediciones registradas dentro del margen. No se promedian desviaciones opuestas.")).toBeTruthy();
      expect(within(screen.getByText("Ene").parentElement!).getByText("Fuera")).toBeTruthy();
      expect(within(screen.getByText("Feb").parentElement!).getByText("Sin registro")).toBeTruthy();
      expect(within(screen.getByText("Mar").parentElement!).getByText("Dentro")).toBeTruthy();
    }
    const before = result.parentElement!.textContent;
    openPlan();
    fireEvent.click(screen.getByRole("button", { name: "Avance de OO y Tareas" }));
    expect(result.parentElement!.textContent).toBe(before);
  });
  it("preserves tolerant OO details and Sin tareas without confusing them with linear meta progress", () => {
    const row = fixture();
    row.objetivosOperativos[0] = { ...row.objetivosOperativos[0], resultMetrics: calculateTolerableObjectiveResult(25, { lowerLimit: -20, upperLimit: 20, idealValue: 0, currentValue: 35 }), hasTasks: false, tasks: [] };
    seed(row);
    mount();
    const detail = openPlan();
    const oo = within(within(detail).getByRole("group", { name: "Resultado del OO" }));
    expect(oo.getByText("-40,00 %")).toBeTruthy();
    expect(oo.getByText("Fuera del margen · por exceso")).toBeTruthy();
    expect(within(detail).getByText("Sin tareas")).toBeTruthy();
    expect(oo.queryByRole("progressbar")).toBeNull();
  });
});
