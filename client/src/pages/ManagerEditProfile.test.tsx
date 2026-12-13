// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ManagerEditProfile from "./ManagerEditProfile";
const mocks = vi.hoisted(() => ({ password: vi.fn(), email: vi.fn(), success: vi.fn(), error: vi.fn(), navigate: vi.fn(), pending: false, authenticated: true, options: null as any }));
vi.mock("wouter", () => ({ useLocation: () => ["/manager-edit-profile", mocks.navigate] }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/_core/hooks/useManagerAuth", () => ({ useManagerAuth: () => ({ isManagerLogin: mocks.authenticated, managerCompanyId: 71, managerEmail: "current@example.invalid", isLoading: false }) }));
vi.mock("@/lib/trpc", () => ({ trpc: { managerAuth: {
  updateManagerPassword: { useMutation: (options: any) => { mocks.options = options; return { mutateAsync: mocks.password, isPending: mocks.pending }; } },
  updateManagerEmail: { useMutation: () => ({ mutateAsync: mocks.email, isPending: false }) },
} } }));
const CURRENT = "CurrentFixture123!", NEXT = "NextFixture456!";
function fields() {
  return { current: screen.getByLabelText("Contraseña Actual") as HTMLInputElement, next: screen.getByLabelText("Nueva Contraseña") as HTMLInputElement,
    confirm: screen.getByLabelText("Confirmar Nueva Contraseña") as HTMLInputElement };
}
function fill(current = CURRENT, next = NEXT, confirm = NEXT) {
  const inputs = fields();
  fireEvent.change(inputs.current, { target: { value: current } });
  fireEvent.change(inputs.next, { target: { value: next } });
  fireEvent.change(inputs.confirm, { target: { value: confirm } });
}
function submit() { fireEvent.submit(screen.getByRole("button", { name: "Actualizar Contraseña" }).closest("form")!); }
beforeEach(() => { vi.clearAllMocks(); mocks.pending = false; mocks.authenticated = true; mocks.options = null;
  mocks.password.mockImplementation(async () => { mocks.options.onSuccess(); return { success: true }; });
});
afterEach(cleanup);
describe("Manager profile password form", () => {
  it("reveals each field independently and preserves its text while editing and hiding", () => {
    render(<ManagerEditProfile />); fill();
    const inputs = fields();
    expect(inputs.current.autocomplete).toBe("current-password");
    expect(inputs.next.autocomplete).toBe("new-password"); expect(inputs.confirm.autocomplete).toBe("new-password");
    fireEvent.click(screen.getAllByRole("button", { name: "Mostrar contraseña" })[0]);
    expect(inputs.current.type).toBe("text"); expect(inputs.next.type).toBe("password"); expect(inputs.confirm.type).toBe("password");
    fireEvent.change(inputs.next, { target: { value: NEXT + "1" } }); expect(inputs.current.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Ocultar contraseña" }));
    expect(inputs.current.type).toBe("password"); expect(inputs.current.value).toBe(CURRENT);
    expect(mocks.password).not.toHaveBeenCalled();
  });
  it("submits the exact current password with the authenticated company and only clears on success", async () => {
    render(<ManagerEditProfile />); fill(); submit();
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith("Contraseña actualizada correctamente"));
    expect(mocks.password).toHaveBeenCalledWith({ companyId: 71, currentPassword: CURRENT, newPassword: NEXT });
    expect(fields().current.value).toBe(""); expect(fields().next.value).toBe(""); expect(fields().confirm.value).toBe("");
  });
  it("shows the server error and preserves every field on rejection without an unhandled promise", async () => {
    mocks.password.mockImplementation(async () => { const error = new Error("Contraseña actual incorrecta"); mocks.options.onError(error); throw error; });
    render(<ManagerEditProfile />); fill(); submit();
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("Error: Contraseña actual incorrecta"));
    expect(fields().current.value).toBe(CURRENT); expect(fields().next.value).toBe(NEXT); expect(fields().confirm.value).toBe(NEXT);
    expect(mocks.success).not.toHaveBeenCalled();
  });
  it.each([
    ["", NEXT, NEXT, "Por favor completa todos los campos"],
    [CURRENT, "Short1!", "Short1!", "La nueva contraseña debe tener al menos 12 caracteres"],
    [CURRENT, NEXT, NEXT + "1", "Las contraseñas no coinciden"],
    [CURRENT, CURRENT, CURRENT, "La nueva contraseña debe ser diferente a la actual"],
  ])("validates locally before any credential request: %s", (current, next, confirm, message) => {
    render(<ManagerEditProfile />); fill(current, next, confirm); submit();
    expect(mocks.error).toHaveBeenCalledWith(message); expect(mocks.password).not.toHaveBeenCalled();
  });
  it("serializes double submissions before mutation pending renders", async () => {
    let resolve!: () => void;
    mocks.password.mockImplementation(() => new Promise<void>(done => { resolve = done; }));
    render(<ManagerEditProfile />); fill(); submit(); submit();
    expect(mocks.password).toHaveBeenCalledOnce();
    resolve(); await waitFor(() => expect(fields().current.value).toBe(CURRENT));
  });
  it("disables all three fields and visibility controls while the change is in progress", () => {
    mocks.pending = true; render(<ManagerEditProfile />);
    expect(fields().current.disabled).toBe(true); expect(fields().next.disabled).toBe(true); expect(fields().confirm.disabled).toBe(true);
    expect(screen.getAllByRole("button", { name: "Mostrar contraseña" }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    expect((screen.getByRole("button", { name: "Actualizando..." }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("redirects an unauthenticated user without attempting a password update", () => {
    mocks.authenticated = false; render(<ManagerEditProfile />);
    expect(mocks.navigate).toHaveBeenCalledWith("/login"); expect(mocks.password).not.toHaveBeenCalled();
  });
});
