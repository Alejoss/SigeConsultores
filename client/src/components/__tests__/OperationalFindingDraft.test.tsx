import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFindingDraft } from "../OperationalFindingTask";
vi.mock("@/lib/trpc", () => ({ trpc: {} }));
vi.mock("../ProcessLinkDialog", () => ({ ProcessLinkDialog: () => null }));
vi.mock("../SourceEvidenceButton", () => ({ SourceEvidenceButton: () => null }));
async function tick(ms = 500) { await act(async () => { vi.advanceTimersByTime(ms); await Promise.resolve(); }); }
const remote = { closureTask: "Texto original", referenceResponsible: "SIG", targetDate: "2026-12-15" };
beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe("Borrador de tareas protegido", () => {
  it("no escribe al leer y conserva la última edición frente a una respuesta anterior", async () => {
    let finish!: () => void;
    const save = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(undefined);
    const { result, rerender } = renderHook(({ value }) => useFindingDraft(value, save, true), { initialProps: { value: remote } });
    await tick(); expect(save).not.toHaveBeenCalled();
    act(() => result.current.change("closureTask", "Primera edición")); await tick();
    act(() => result.current.change("closureTask", "Última edición con más texto"));
    rerender({ value: { ...remote, closureTask: "Primera edición", referenceResponsible: "Responsable actualizado" } });
    expect(result.current.draft.closureTask).toBe("Última edición con más texto");
    expect(result.current.draft.referenceResponsible).toBe("Responsable actualizado");
    await act(async () => finish()); await tick();
    expect(save).toHaveBeenNthCalledWith(2, { closureTask: "Última edición con más texto" });
    expect(result.current.draft.closureTask).toBe("Última edición con más texto");
  });
  it("conserva texto inválido o un fallo de red para corregirlo y no reintenta agresivamente", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("Sin conexión")).mockResolvedValue(undefined);
    const { result } = renderHook(() => useFindingDraft(remote, save, true));
    act(() => result.current.change("closureTask", "")); await tick();
    expect(save).not.toHaveBeenCalled(); expect(result.current.draft.closureTask).toBe("");
    act(() => result.current.change("closureTask", "Texto corregido")); await tick();
    expect(save).not.toHaveBeenCalled(); // errored queue waits for explicit retry
    act(() => result.current.retry()); await tick(0);
    expect(save).toHaveBeenCalledTimes(1); expect(result.current.error).toBe("Sin conexión");
    await tick(5000); expect(save).toHaveBeenCalledTimes(1);
    act(() => result.current.retry()); await tick(0);
    expect(save).toHaveBeenCalledTimes(2); expect(result.current.draft.closureTask).toBe("Texto corregido");
  });
  it("respeta solo consulta y hace flush de un borrador válido una sola vez", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const readonly = renderHook(() => useFindingDraft(remote, save, false));
    act(() => readonly.result.current.change("closureTask", "No permitido")); await tick();
    expect(save).not.toHaveBeenCalled(); expect(readonly.result.current.draft).toEqual(remote);
    readonly.unmount();
    const editable = renderHook(() => useFindingDraft(remote, save, true));
    act(() => editable.result.current.change("closureTask", "Edición al salir"));
    await act(async () => { expect(await editable.result.current.flush()).toBe(true); });
    editable.unmount(); await tick();
    expect(save).toHaveBeenCalledTimes(1); expect(save).toHaveBeenCalledWith({ closureTask: "Edición al salir" });
  });
});
