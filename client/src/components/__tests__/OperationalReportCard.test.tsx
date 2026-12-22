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
  ack: vi.fn(),
  update: vi.fn(),
  upload: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    operationalReports: {
      acknowledge: { useMutation: () => ({ mutateAsync: f.ack }) },
      updateAttention: { useMutation: () => ({ mutateAsync: f.update }) },
      uploadFile: { useMutation: () => ({ mutateAsync: f.upload }) },
    },
    useUtils: () => ({
      operationalReports: {
        listReceived: { fetch: f.fetch },
        listSent: { fetch: f.fetch },
      },
    }),
  },
}));
vi.mock("@/hooks/useAnnualExitGuard", () => ({ useAnnualExitGuard: () => {} }));
import { OperationalReportCard } from "../OperationalReportCard";
const row = {
  id: 1,
  companyId: 2,
  sourceProcessId: 3,
  responsibleProcessId: 4,
  clientKey: "key",
  title: "Reparar",
  description: "Tomacorriente",
  location: "Oficina",
  priority: "normal",
  status: "sent",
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
  canEditDraft: false,
  canAttend: true,
  readOnly: false,
} as OperationalReport;
const props = (report = row) => ({ report, processId: 4, onRefresh: vi.fn() });
beforeEach(() => {
  vi.useFakeTimers();
  f.ack
    .mockReset()
    .mockResolvedValue({
      ...row,
      status: "received",
      receivedAt: "2026-12-20",
      receivedBy: "Mantenimiento",
      version: 2,
    });
  f.update
    .mockReset()
    .mockImplementation(async input => ({
      ...row,
      ...input,
      status: "in_attention",
      receivedAt: "2026-12-20",
      version: 3,
    }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
describe("Reporte recibido en Compromisos vinculados", () => {
  it("abrir no confirma recibido; al marcarlo queda irreversible y no resuelto", async () => {
    render(<OperationalReportCard {...props()} />);
    expect(f.ack).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("checkbox", { name: "Recibido" }));
    });
    const received = screen.getByRole("checkbox", {
      name: "Recibido",
    }) as HTMLInputElement;
    expect(received.checked).toBe(true);
    expect(received.disabled).toBe(true);
    expect(
      (screen.getByRole("checkbox", { name: "Resuelto" }) as HTMLInputElement)
        .checked
    ).toBe(false);
  });
  it("no publica cada tecla ni al guardar fechas; registra nota al salir del campo", async () => {
    render(
      <OperationalReportCard
        {...props({ ...row, status: "received", receivedAt: "2026-12-20" })}
      />
    );
    const input = screen.getByLabelText(
      "Nueva observación de seguimiento"
    ) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Mi avance completo" } });
    expect(f.update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Fecha prevista de visita"), {
      target: { value: "2026-12-21" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });
    expect(f.update.mock.calls[0][0].note).toBeUndefined();
    expect(input.value).toBe("Mi avance completo");
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(f.update.mock.calls.at(-1)?.[0]).toMatchObject({
      note: "Mi avance completo",
      clientEventKey: expect.any(String),
    });
    expect(input.value).toBe("");
  });
  it("conserva la nota si falla el guardado", async () => {
    f.update.mockRejectedValue(new Error("No se pudo guardar"));
    render(
      <OperationalReportCard
        {...props({ ...row, status: "received", receivedAt: "2026-12-20" })}
      />
    );
    const input = screen.getByLabelText(
      "Nueva observación de seguimiento"
    ) as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: "Nota que no debe desaparecer" },
    });
    await act(async () => {
      fireEvent.blur(input);
    });
    expect(input.value).toBe("Nota que no debe desaparecer");
    expect(screen.getByRole("alert").textContent).toContain(
      "No se pudo guardar"
    );
  });
  it("retira sólo la selección local inválida sin borrar evidencia ni publicar la nota parcial", async () => {
    render(<OperationalReportCard {...props({
      ...row, status: "received", receivedAt: "2026-12-20",
      files: [{ id: 9, fileName: "evidencia.pdf", mimeType: "application/pdf", url: "https://example.test/evidencia.pdf", kind: "evidence", createdAt: "2026-12-20" }],
    })} />);
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Añadir evidencia opcional"), {
        target: { files: [new File(["contenido"], "prueba.exe", { type: "application/octet-stream" })] },
      });
    });
    expect(screen.getByRole("alert").textContent).toContain("Selecciona una foto");
    fireEvent.change(screen.getByLabelText("Nueva observación de seguimiento"), { target: { value: "Observación todavía incompleta" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retirar selección" }));
    });
    expect(screen.queryByText(/Archivo pendiente:/)).toBeNull();
    expect(screen.getByRole("link", { name: "evidencia.pdf" }).getAttribute("href")).toBe("https://example.test/evidencia.pdf");
    expect((screen.getByLabelText("Nueva observación de seguimiento") as HTMLTextAreaElement).value).toBe("Observación todavía incompleta");
    expect(f.update).not.toHaveBeenCalled();
  });
  it("el emisor solo consulta, incluso si es también destinatario", () => {
    render(
      <OperationalReportCard
        {...props({ ...row, responsibleProcessId: 3 })}
        processId={3}
        forceReadOnly
      />
    );
    expect(
      (screen.getByRole("checkbox", { name: "Recibido" }) as HTMLInputElement)
        .disabled
    ).toBe(true);
    expect(
      screen.queryByLabelText("Nueva observación de seguimiento")
    ).toBeNull();
  });
});
