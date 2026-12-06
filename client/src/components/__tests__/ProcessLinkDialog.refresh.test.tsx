import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessLinkDialog } from "../ProcessLinkDialog";

const mocks = vi.hoisted(() => ({
  progress: vi.fn(), mutate: vi.fn(), progressInvalidate: vi.fn(), evidenceInvalidate: vi.fn(),
  tasksInvalidate: vi.fn(), findingsInvalidate: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ linkedCommitments: { listSourceProgress: { invalidate: mocks.progressInvalidate }, listSourceEvidence: { invalidate: mocks.evidenceInvalidate } }, operationalFindings: { listTasks: { invalidate: mocks.tasksInvalidate }, list: { invalidate: mocks.findingsInvalidate } } }),
  linkedCommitments: {
    listAssignableComplianceProcesses: { useQuery: () => ({ data: [], isLoading: false }) },
    listAssignableFindingProcesses: { useQuery: () => ({ data: [{ id: 101, name: "Área ficticia", processType: "soporte" }], isLoading: false }) },
    listSourceProgress: { useQuery: mocks.progress }, createLinks: { useMutation: () => ({ mutateAsync: mocks.mutate, isPending: false }) },
  }, processMap: { list: { useQuery: () => ({ data: [], isLoading: false }) } },
} }));
const source = { companyId: 99001, sourceType: "audit_finding" as const, sourceId: 99002, taskId: 99003 };
function mount(extra: Partial<React.ComponentProps<typeof ProcessLinkDialog>> = {}) {
  const onClose = vi.fn(), onLinked = vi.fn().mockResolvedValue(undefined);
  render(<ProcessLinkDialog {...source} title="Tarea adicional" onClose={onClose} onLinked={onLinked} {...extra} />);
  return { onClose, onLinked };
}
function selectAndLink() {
  fireEvent.click(screen.getByText("Área ficticia").closest("label")!.querySelector("input")!);
  fireEvent.click(screen.getByRole("button", { name: "Vincular seleccionados" }));
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.progress.mockReturnValue({ data: { total: 0, fulfilled: 0, processIds: [] }, isLoading: false, error: null });
  mocks.mutate.mockResolvedValue({ created: 1 });
  for (const fn of [mocks.progressInvalidate, mocks.evidenceInvalidate, mocks.tasksInvalidate, mocks.findingsInvalidate]) fn.mockResolvedValue(undefined);
});
afterEach(cleanup);
describe("Vinculación inmediata por tarea", () => {
  it("espera el refresco de todas las consultas exactas antes de cerrar en el primer intento", async () => {
    let finish!: () => void;
    mocks.tasksInvalidate.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    const { onClose, onLinked } = mount();
    selectAndLink();
    await waitFor(() => expect(mocks.tasksInvalidate).toHaveBeenCalledWith({ companyId: source.companyId, findingId: source.sourceId }));
    expect(mocks.mutate).toHaveBeenCalledWith({ ...source, processIds: [101] });
    expect(mocks.progressInvalidate).toHaveBeenCalledWith(source);
    expect(mocks.evidenceInvalidate).toHaveBeenCalledWith(source);
    expect(mocks.findingsInvalidate).toHaveBeenCalledWith({ companyId: source.companyId });
    expect(onClose).not.toHaveBeenCalled(); expect(onLinked).not.toHaveBeenCalled();
    await act(async () => finish());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onLinked).toHaveBeenCalledTimes(1); expect(mocks.mutate).toHaveBeenCalledTimes(1);
  });
  it("conserva un vínculo guardado si falla el refresco y reintenta sin repetir la mutación", async () => {
    mocks.progressInvalidate.mockRejectedValueOnce(new Error("Refresco temporal fallido"));
    const { onClose } = mount(); selectAndLink();
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("El vínculo se guardó");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar actualización" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.mutate).toHaveBeenCalledTimes(1); expect(mocks.progressInvalidate).toHaveBeenCalledTimes(2);
  });
  it("el fallo de escritura conserva el selector para reintentar la escritura verdadera", async () => {
    mocks.mutate.mockRejectedValueOnce(new Error("No se guardó"));
    const { onClose } = mount(); selectAndLink();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("No se guardó"));
    expect(mocks.tasksInvalidate).not.toHaveBeenCalled(); expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Vincular seleccionados" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
  });
  it("no permite vincular en modo de solo consulta ni cuando falló la lectura del progreso", () => {
    mount({ canManage: false });
    expect((screen.getByRole("button", { name: "Vincular seleccionados" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.progress).toHaveBeenCalledWith(source);
    cleanup();
    mocks.progress.mockReturnValue({ error: new Error("Sin progreso"), isLoading: false });
    mount();
    expect(screen.getByRole("alert").textContent).toContain("Sin progreso");
    expect((screen.getByRole("button", { name: "Vincular seleccionados" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
