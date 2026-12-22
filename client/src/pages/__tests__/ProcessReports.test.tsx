import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OperationalReport } from "@shared/operationalReports";
const f = vi.hoisted(() => ({
  save: vi.fn(),
  send: vi.fn(),
  upload: vi.fn(),
  closed: false,
  guard: undefined as undefined | (() => Promise<boolean>),
  fetch: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    operationalReports: {
      saveDraft: { useMutation: () => ({ mutateAsync: f.save }) },
      send: { useMutation: () => ({ mutateAsync: f.send }) },
      uploadFile: { useMutation: () => ({ mutateAsync: f.upload }) },
    },
    useUtils: () => ({ operationalReports: { listSent: { fetch: f.fetch } } }),
  },
}));
vi.mock("@/contexts/AnnualWorkspaceContext", () => ({
  useAnnualWorkspace: () => ({ closed: f.closed }),
}));
vi.mock("@/contexts/TeamAccessContext", () => ({
  useTeamAccessState: () => ({ isProcessLeader: false }),
}));
vi.mock("@/hooks/useAnnualExitGuard", () => ({
  useAnnualExitGuard: (guard: () => Promise<boolean>) => {
    f.guard = guard;
  },
}));
vi.mock("@/components/DashboardLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ProcessQuickNavigation", () => ({
  ProcessQuickNavigation: () => null,
}));
vi.mock("@/components/OperationalReportCard", () => ({
  OperationalReportCard: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { ReportDraftEditor } from "../ProcessReports";
const row = {
  id: 1,
  companyId: 2,
  sourceProcessId: 3,
  responsibleProcessId: 4,
  clientKey: "draft-key",
  title: "Original",
  description: "Descripción original",
  location: "",
  priority: "normal",
  status: "draft",
  originYear: 2026,
  originWorkspaceId: null,
  receivedAt: null,
  receivedBy: null,
  resolvedAt: null,
  resolvedYear: null,
  visitDate: null,
  estimatedSolutionDate: null,
  version: 1,
  createdAt: "2026-12-20",
  updatedAt: "2026-12-20",
  sourceProcessName: "Legal",
  responsibleProcessName: "Mantenimiento",
  events: [],
  files: [],
  canEditDraft: true,
  canAttend: false,
  readOnly: false,
} as OperationalReport;
const props = () => ({
  companyId: 2,
  processId: 3,
  initial: row,
  destinations: [{ id: 4, name: "Mantenimiento" }],
  onSent: vi.fn(),
  onRefresh: vi.fn(),
});
beforeEach(() => {
  vi.useFakeTimers();
  f.closed = false;
  f.save
    .mockReset()
    .mockImplementation(async input => ({ ...row, ...input, version: 2 }));
  f.send.mockReset().mockResolvedValue({ ...row, status: "sent" });
  f.upload.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
describe("Borrador de Reportes", () => {
  it("espera 800 ms y no reescribe texto ni cursor con refetch", async () => {
    const p = props();
    const rendered = render(<ReportDraftEditor {...p} />);
    const input = screen.getByLabelText("Asunto") as HTMLInputElement;
    fireEvent.change(input, {
      target: { value: " Reparar sin perder texto " },
    });
    input.setSelectionRange(7, 7);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(799);
    });
    expect(f.save).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2);
    });
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(input.value).toBe(" Reparar sin perder texto ");
    expect(input.selectionStart).toBe(7);
    rendered.rerender(
      <ReportDraftEditor
        {...p}
        initial={{ ...row, title: "Respuesta vieja del servidor" }}
      />
    );
    expect(input.value).toBe(" Reparar sin perder texto ");
  });
  it("un error conserva el texto y la guarda impide salir hasta reintentar", async () => {
    f.save.mockRejectedValue(new Error("Conflicto de versión"));
    render(<ReportDraftEditor {...props()} />);
    fireEvent.change(screen.getByLabelText("Descripción del requerimiento"), {
      target: { value: "Mi descripción no se borra" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });
    expect(screen.getByRole("alert").textContent).toContain("Conflicto");
    expect(
      (
        screen.getByLabelText(
          "Descripción del requerimiento"
        ) as HTMLTextAreaElement
      ).value
    ).toBe("Mi descripción no se borra");
    let allowed = true;
    await act(async () => {
      allowed = await f.guard!();
    });
    expect(allowed).toBe(false);
    f.save.mockResolvedValue({ ...row, version: 2 });
    await act(async () => {
      allowed = await f.guard!();
    });
    expect(allowed).toBe(true);
  });
  it("solo envía explícitamente y espera el guardado, sin exigir archivo", async () => {
    const p = props();
    render(<ReportDraftEditor {...p} />);
    fireEvent.change(screen.getByLabelText("Asunto"), {
      target: { value: "Reparar ahora" },
    });
    expect(f.send).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Vincular y enviar" })
      );
    });
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.send).toHaveBeenCalledWith(
      expect.objectContaining({ expectedVersion: 2, id: 1 })
    );
    expect(f.upload).not.toHaveBeenCalled();
    expect(p.onSent).toHaveBeenCalledOnce();
  });
  it("permite retirar una selección inválida y enviar conservando el borrador", async () => {
    render(<ReportDraftEditor {...props()} />);
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Foto o archivo opcional"), {
        target: { files: [new File(["contenido"], "prueba.exe", { type: "application/octet-stream" })] },
      });
    });
    expect(screen.getByRole("alert").textContent).toContain("Selecciona una foto");
    let allowed = true;
    await act(async () => { allowed = await f.guard!(); });
    expect(allowed).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retirar selección" }));
    });
    expect(screen.queryByText(/Archivo pendiente:/)).toBeNull();
    expect((screen.getByLabelText("Descripción del requerimiento") as HTMLTextAreaElement).value).toBe(row.description);
    await act(async () => { allowed = await f.guard!(); });
    expect(allowed).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Vincular y enviar" }));
    });
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.upload).not.toHaveBeenCalled();
  });
  it("un año cerrado no autosalva ni envía", async () => {
    f.closed = true;
    render(<ReportDraftEditor {...props()} />);
    expect((screen.getByLabelText("Asunto") as HTMLInputElement).disabled).toBe(
      true
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Vincular y enviar",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(f.save).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
});
