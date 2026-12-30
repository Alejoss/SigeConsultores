// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AnnualWorkspaces from "../AnnualWorkspaces";
const mocks = vi.hoisted(() => ({
  create: vi.fn(), incorporate: vi.fn(), close: vi.fn(), recover: vi.fn(), review: vi.fn(), reviewQuery: vi.fn(), invalidate: vi.fn(), navigate: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(),
  manager: true, admin: false, managerLoading: false, companyId: 7, status: "open", error: null as Error | null, historical: [] as any[], reviewFetching: false, recoverPending: false,
  workspaces: [{ id: 1, year: 2026, status: "open" }, { id: 2, year: 2027, status: "open" }],
  preparation: { workspaceId: 27, companyId: 7, year: 2027, sourceYear: 2026, strategy: { purpose: false, mission: true, vision: false, values: true, policy: false, strategicObjectives: true }, canRecover: true, blockers: [] as string[], presentTables: ["annual_27_purposes"], missingTables: ["annual_27_missions"], proof: "saved-proof" as string | null },
}));
vi.mock("wouter", () => ({ useLocation: () => ["/annual-workspaces", mocks.navigate] }));
vi.mock("@/_core/hooks/useManagerAuth", () => ({ useManagerAuth: () => ({ isManagerLogin: mocks.manager, isLoading: mocks.managerLoading }) }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: mocks.admin ? { role: "admin" } : null, loading: false }) }));
vi.mock("@/contexts/AnnualWorkspaceContext", () => ({ useAnnualWorkspace: () => ({ companyId: mocks.companyId, year: 2026 }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ annualWorkspaces: { invalidate: mocks.invalidate } }),
  annualWorkspaces: {
    list: { useQuery: () => ({ data: { workspaces: mocks.workspaces }, isLoading: false, error: null }) },
    overview: { useQuery: () => ({ data: { workspace: { status: mocks.status }, incorporatedCount: 1, totalCount: 3, historicalScalarReferences: mocks.historical, processes: [{ id: 11, name: "Proceso ya incorporado", status: "incorporated", approved: true }, { id: 12, name: "Proceso aprobado", status: "pending", approved: true }, { id: 13, name: "Proceso pendiente", status: "pending", approved: false }] }, isLoading: false, error: mocks.error }) },
    reviewPreparation: { useQuery: (input: unknown, options: unknown) => {
      mocks.reviewQuery(input, options);
      return { data: mocks.preparation, refetch: mocks.review, isFetching: mocks.reviewFetching };
    } },
    recoverPreparation: { useMutation: () => ({ mutateAsync: mocks.recover, isPending: mocks.recoverPending }) },
    create: { useMutation: () => ({ mutateAsync: mocks.create, isPending: false }) },
    incorporateProcess: { useMutation: () => ({ mutateAsync: mocks.incorporate, isPending: false }) },
    close: { useMutation: () => ({ mutateAsync: mocks.close, isPending: false }) },
  },
} }));
beforeEach(() => {
  vi.clearAllMocks(); mocks.manager = true; mocks.admin = false; mocks.managerLoading = false; mocks.companyId = 7; mocks.status = "open"; mocks.error = null; mocks.historical = []; mocks.reviewFetching = false; mocks.recoverPending = false;
  mocks.workspaces = [{ id: 1, year: 2026, status: "open" }, { id: 2, year: 2027, status: "open" }];
  mocks.preparation = { workspaceId: 27, companyId: 7, year: 2027, sourceYear: 2026, strategy: { purpose: false, mission: true, vision: false, values: true, policy: false, strategicObjectives: true }, canRecover: true, blockers: [], presentTables: ["annual_27_purposes"], missingTables: ["annual_27_missions"], proof: "saved-proof" };
  mocks.review.mockImplementation(async () => ({ data: mocks.preparation, error: null })); mocks.recover.mockResolvedValue({ year: 2027, status: "open" }); mocks.create.mockResolvedValue({ year: 2028 }); mocks.incorporate.mockResolvedValue({ alreadyIncorporated: false }); mocks.close.mockResolvedValue({ status: "closed" });
});
afterEach(cleanup);
async function reviewPreparation() {
  fireEvent.click(screen.getByRole("button", { name: "Revisar preparación interrumpida 2027" }));
  await waitFor(() => expect(screen.getByLabelText("Revisión de preparación 2027")).toBeTruthy());
}
describe("Gestión anual con contrato tRPC real", () => {
  it("presenta las seis decisiones y crea sin cerrar el año fuente", async () => {
    render(<AnnualWorkspaces />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(6);
    fireEvent.change(screen.getByLabelText("Año nuevo"), { target: { value: "2028" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Conservar misión" }));
    fireEvent.click(screen.getByRole("button", { name: "Crear 2028" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({ companyId: 7, year: 2028, sourceYear: 2026, strategy: { purpose: true, mission: false, vision: true, values: true, policy: true, strategicObjectives: true } }));
    expect(mocks.close).not.toHaveBeenCalled(); expect(mocks.incorporate).not.toHaveBeenCalled();
  });
  it("solo incorpora un proceso aprobado y comunica incorporación parcial", async () => {
    render(<AnnualWorkspaces />);
    expect(screen.getByText(/1 de 3 procesos incorporados/)).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Incorporar aprobado" });
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(false); expect((buttons[1] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(mocks.incorporate).toHaveBeenCalledWith({ companyId: 7, year: 2026, processId: 12 }));
  });
  it("requiere confirmación exacta de cierre y permite cancelar sin mutación", async () => {
    render(<AnnualWorkspaces />); fireEvent.click(screen.getByRole("button", { name: "Revisar cierre" }));
    const confirmation = screen.getByLabelText("Escribe exactamente CERRAR 2026");
    const close = screen.getByRole("button", { name: "Confirmar cierre 2026" }) as HTMLButtonElement;
    expect(close.disabled).toBe(true); fireEvent.change(confirmation, { target: { value: "cerrar 2026" } }); expect(close.disabled).toBe(true);
    fireEvent.change(confirmation, { target: { value: "CERRAR 2026" } }); expect(close.disabled).toBe(false);
    fireEvent.click(close); await waitFor(() => expect(mocks.close).toHaveBeenCalledWith({ companyId: 7, year: 2026, confirmation: "CERRAR 2026" }));
  });
  it("no presenta acciones de gestión a un jefe ni cierre/incorporación en closed", () => {
    mocks.manager = false; const first = render(<AnnualWorkspaces />); expect(screen.queryByRole("button", { name: "Crear 2027" })).toBeNull(); expect(screen.queryByRole("button", { name: "Incorporar aprobado" })).toBeNull(); first.unmount();
    mocks.manager = true; mocks.status = "closed"; render(<AnnualWorkspaces />); expect(screen.queryByRole("button", { name: "Revisar cierre" })).toBeNull(); expect(screen.getAllByRole("button", { name: "Incorporar aprobado" }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  });
  it("muestra las referencias históricas sin crear o reasignar padres ni modificar procesos", () => {
    mocks.historical = [{table:"processResources",childId:91,column:"participantId",parentTable:"processParticipants",parentId:901,sourceYear:2026},{table:"linkedCommitments",childId:92,column:"processId",parentTable:"processes",parentId:902,sourceYear:2026}];
    render(<AnnualWorkspaces />);
    expect(screen.getByText("Referencias históricas pendientes")).toBeTruthy();
    expect(screen.getByText(/Puesto no disponible · ID 901/)).toBeTruthy();
    expect(screen.getByText(/Proceso no disponible · ID 902/)).toBeTruthy();
    expect(screen.getByText(/no crean puestos ni procesos activos/)).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.incorporate).not.toHaveBeenCalled(); expect(mocks.close).not.toHaveBeenCalled();
  });
});
describe("Recuperación explícita de la preparación anual", () => {
  it("no revisa ni recupera al cargar, cambiar empresa/año o crear, incluso con datos en caché", async () => {
    const view = render(<AnnualWorkspaces />);
    expect(screen.queryByLabelText("Revisión de preparación 2027")).toBeNull();
    fireEvent.change(screen.getByLabelText("Año nuevo"), { target: { value: "2028" } });
    mocks.companyId = 8; view.rerender(<AnnualWorkspaces />);
    fireEvent.click(screen.getByRole("button", { name: "Crear 2028" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.review).not.toHaveBeenCalled(); expect(mocks.recover).not.toHaveBeenCalled();
    for (const [, options] of mocks.reviewQuery.mock.calls) expect(options).toMatchObject({ enabled: false, retry: false });
  });
  it("revisa solo por clic y muestra origen, decisiones guardadas y diagnóstico sin recuperar", async () => {
    render(<AnnualWorkspaces />);
    await reviewPreparation();
    expect(mocks.review).toHaveBeenCalledTimes(1);
    expect(mocks.reviewQuery).toHaveBeenCalledWith({ companyId: 7, year: 2027 }, expect.objectContaining({ enabled: false, retry: false }));
    expect(screen.getByText("Preparación de 2027 · Año de origen guardado: 2026")).toBeTruthy();
    const review = screen.getByLabelText("Revisión de preparación 2027");
    expect(within(review).getAllByRole("term")).toHaveLength(6);
    expect(within(review).queryByRole("checkbox")).toBeNull();
    expect(within(review).getByText("annual_27_purposes")).toBeTruthy(); expect(within(review).getByText("annual_27_missions")).toBeTruthy();
    expect(screen.getByText(/La recuperación conserva 2026/)).toBeTruthy();
    expect(mocks.recover).not.toHaveBeenCalled();
  });
  it("oculta recuperación sin autoridad actual y permite a admin revisarla", () => {
    mocks.manager = false; const view = render(<AnnualWorkspaces />);
    expect(screen.queryByRole("button", { name: /Revisar preparación interrumpida/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Confirmar recuperación/ })).toBeNull();
    mocks.admin = true; view.rerender(<AnnualWorkspaces />);
    expect(screen.getByRole("button", { name: "Revisar preparación interrumpida 2027" })).toBeTruthy();
    mocks.managerLoading = true; view.rerender(<AnnualWorkspaces />);
    expect(screen.queryByRole("button", { name: /Revisar preparación interrumpida/ })).toBeNull();
    expect(mocks.review).not.toHaveBeenCalled(); expect(mocks.recover).not.toHaveBeenCalled();
  });
  it.each(["bloqueadores", "no recuperable", "sin prueba"])("no ofrece confirmación con %s", async reason => {
    if (reason === "bloqueadores") mocks.preparation.blockers = ["Tabla incompleta: annual_27_purposes"];
    if (reason === "no recuperable") mocks.preparation.canRecover = false;
    if (reason === "sin prueba") mocks.preparation.proof = null;
    render(<AnnualWorkspaces />); await reviewPreparation();
    if (reason === "bloqueadores") expect(screen.getByText("Tabla incompleta: annual_27_purposes")).toBeTruthy();
    expect(screen.queryByLabelText("Escribe exactamente RECUPERAR 2027")).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirmar recuperación 2027" })).toBeNull();
    expect(mocks.recover).not.toHaveBeenCalled();
  });
  it("usa las seis decisiones y el origen guardados, no las elecciones locales; refresca sin navegar, cerrar, crear ni incorporar", async () => {
    render(<AnnualWorkspaces />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Conservar misión" }));
    fireEvent.change(screen.getByLabelText("Año de origen"), { target: { value: "2027" } });
    await reviewPreparation();
    const review = screen.getByLabelText("Revisión de preparación 2027");
    expect(within(review).getAllByText("No conservar · Vacío en el destino")).toHaveLength(3);
    expect(within(review).getAllByText("Conservar")).toHaveLength(3);
    fireEvent.change(screen.getByLabelText("Escribe exactamente RECUPERAR 2027"), { target: { value: "RECUPERAR 2027" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar recuperación 2027" }));
    await waitFor(() => expect(mocks.recover).toHaveBeenCalledWith({ companyId: 7, year: 2027, workspaceId: 27, sourceYear: 2026, strategy: mocks.preparation.strategy, proof: "saved-proof", confirmation: "RECUPERAR 2027" }));
    await waitFor(() => expect(screen.getByText("Procesos de 2027")).toBeTruthy());
    expect(mocks.invalidate).toHaveBeenCalledTimes(1); expect(mocks.toastSuccess).toHaveBeenCalled();
    expect(screen.queryByLabelText("Revisión de preparación 2027")).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.close).not.toHaveBeenCalled(); expect(mocks.incorporate).not.toHaveBeenCalled();
  });
  it("exige confirmación exacta sin espacios extra ni variantes de mayúsculas", async () => {
    render(<AnnualWorkspaces />); await reviewPreparation();
    const input = screen.getByLabelText("Escribe exactamente RECUPERAR 2027");
    const button = screen.getByRole("button", { name: "Confirmar recuperación 2027" }) as HTMLButtonElement;
    for (const value of ["", "recuperar 2027", "RECUPERAR2027", "RECUPERAR 2026", "RECUPERAR 2027 "]) {
      fireEvent.change(input, { target: { value } }); expect(button.disabled).toBe(true); fireEvent.click(button);
    }
    expect(mocks.recover).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "RECUPERAR 2027" } }); expect(button.disabled).toBe(false);
  });
  it("cancelar o cambiar año/empresa elimina revisión y confirmación sin ejecutar recuperación", async () => {
    const view = render(<AnnualWorkspaces />); await reviewPreparation();
    fireEvent.change(screen.getByLabelText("Escribe exactamente RECUPERAR 2027"), { target: { value: "RECUPERAR 2027" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar recuperación" }));
    expect(screen.queryByRole("button", { name: "Confirmar recuperación 2027" })).toBeNull();
    await reviewPreparation();
    expect((screen.getByLabelText("Escribe exactamente RECUPERAR 2027") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Escribe exactamente RECUPERAR 2027"), { target: { value: "RECUPERAR 2027" } });
    fireEvent.change(screen.getByLabelText("Año nuevo"), { target: { value: "2028" } });
    expect(screen.queryByLabelText("Revisión de preparación 2027")).toBeNull();
    fireEvent.change(screen.getByLabelText("Año nuevo"), { target: { value: "2027" } });
    expect(screen.queryByRole("button", { name: "Confirmar recuperación 2027" })).toBeNull();
    await reviewPreparation(); mocks.companyId = 8; view.rerender(<AnnualWorkspaces />);
    expect(screen.queryByLabelText("Revisión de preparación 2027")).toBeNull();
    expect(mocks.review).toHaveBeenCalledTimes(3); expect(mocks.recover).not.toHaveBeenCalled();
  });
  it.each(["empresa", "año"])("rechaza la respuesta de revisión de otra %s", async scope => {
    if (scope === "empresa") mocks.preparation.companyId = 8;
    else mocks.preparation.year = 2028;
    render(<AnnualWorkspaces />);
    fireEvent.click(screen.getByRole("button", { name: "Revisar preparación interrumpida 2027" }));
    await waitFor(() => expect(screen.getByText(/La revisión no corresponde a la empresa y al año solicitados/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Confirmar recuperación 2027" })).toBeNull(); expect(mocks.recover).not.toHaveBeenCalled();
  });
  it.each(["cancelar", "cambiar empresa"])("descarta una revisión tardía después de %s", async action => {
    let resolve!: (result: { data: typeof mocks.preparation; error: null }) => void;
    mocks.review.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const view = render(<AnnualWorkspaces />);
    fireEvent.click(screen.getByRole("button", { name: "Revisar preparación interrumpida 2027" }));
    expect((screen.getByRole("button", { name: "Crear 2027" }) as HTMLButtonElement).disabled).toBe(true);
    if (action === "cancelar") fireEvent.click(screen.getByRole("button", { name: "Cancelar recuperación" }));
    else { mocks.companyId = 8; view.rerender(<AnnualWorkspaces />); }
    resolve({ data: mocks.preparation, error: null });
    await waitFor(() => expect(mocks.review).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText("Revisión de preparación 2027")).toBeNull(); expect(mocks.recover).not.toHaveBeenCalled();
  });
  it("bloquea acciones durante query isFetching y durante la mutación de recuperación", async () => {
    const view = render(<AnnualWorkspaces />); await reviewPreparation();
    fireEvent.change(screen.getByLabelText("Escribe exactamente RECUPERAR 2027"), { target: { value: "RECUPERAR 2027" } });
    mocks.reviewFetching = true; view.rerender(<AnnualWorkspaces />);
    expect((screen.getByRole("button", { name: "Confirmar recuperación 2027" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByRole("button", { name: "Incorporar aprobado" }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    mocks.reviewFetching = false; mocks.recoverPending = true; view.rerender(<AnnualWorkspaces />);
    expect((screen.getByRole("button", { name: "Recuperando año…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Revisar cierre" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.recover).not.toHaveBeenCalled();
  });
  it("muestra errores literales de revisión y recuperación sin intentar otras mutaciones", async () => {
    mocks.review.mockResolvedValueOnce({ data: undefined, error: new Error("RECOVERY_BLOCKED: esquema parcial") });
    mocks.recover.mockRejectedValueOnce(new Error("RECOVERY_PROOF_STALE: vuelva a revisar"));
    render(<AnnualWorkspaces />);
    fireEvent.click(screen.getByRole("button", { name: "Revisar preparación interrumpida 2027" }));
    await waitFor(() => expect(screen.getByText("RECOVERY_BLOCKED: esquema parcial")).toBeTruthy());
    await reviewPreparation();
    fireEvent.change(screen.getByLabelText("Escribe exactamente RECUPERAR 2027"), { target: { value: "RECUPERAR 2027" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar recuperación 2027" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("RECOVERY_PROOF_STALE: vuelva a revisar"));
    expect(mocks.invalidate).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.close).not.toHaveBeenCalled(); expect(mocks.incorporate).not.toHaveBeenCalled();
  });
  it("oculta preparing en años disponibles y origen pero conserva el botón Crear separado y deshabilitado si ya existe", () => {
    mocks.workspaces = [{ id: 1, year: 2026, status: "open" }, { id: 27, year: 2027, status: "preparing" }];
    render(<AnnualWorkspaces />);
    expect(screen.queryByRole("button", { name: "2027 · Abierto" })).toBeNull();
    expect(within(screen.getByLabelText("Año de origen")).queryByRole("option", { name: "2027" })).toBeNull();
    expect((screen.getByRole("button", { name: "Crear 2027" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Revisar preparación interrumpida 2027" }) as HTMLButtonElement).disabled).toBe(false);
    expect(mocks.review).not.toHaveBeenCalled(); expect(mocks.recover).not.toHaveBeenCalled();
  });
});
