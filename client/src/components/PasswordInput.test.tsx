// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasswordInput } from "./PasswordInput";

afterEach(cleanup);

const input = (name: string) =>
  screen.getByLabelText(name) as HTMLInputElement;
const toggle = (name: string) => screen.getByRole("button", { name });

describe("PasswordInput", () => {
  it("muestra y oculta sin reemplazar el input, ni perder valor o cursor", () => {
    render(<PasswordInput aria-label="Contraseña" />);
    const field = input("Contraseña");
    fireEvent.change(field, { target: { value: "secreta" } });
    field.focus();
    field.setSelectionRange(3, 3);

    fireEvent.click(toggle("Mostrar contraseña"));
    expect(input("Contraseña")).toBe(field);
    expect(field.type).toBe("text");
    expect(field.value).toBe("secreta");
    expect(field.selectionStart).toBe(3);
    expect(toggle("Ocultar contraseña")).toBeTruthy();

    fireEvent.click(toggle("Ocultar contraseña"));
    expect(input("Contraseña")).toBe(field);
    expect(field.type).toBe("password");
    expect(field.value).toBe("secreta");
    expect(field.selectionStart).toBe(3);
  });

  it("conserva identidad, valor y visibilidad a través de un rerender externo", () => {
    const Wrapper = ({ version }: { version: number }) => (
      <PasswordInput aria-label="Contraseña" placeholder={`v${version}`} />
    );
    const view = render(<Wrapper version={1} />);
    const field = input("Contraseña");
    fireEvent.change(field, { target: { value: "texto" } });
    fireEvent.click(toggle("Mostrar contraseña"));

    view.rerender(<Wrapper version={2} />);
    expect(input("Contraseña")).toBe(field);
    expect(field.type).toBe("text");
    expect(field.value).toBe("texto");
    expect(field.getAttribute("placeholder")).toBe("v2");
  });

  it("mantiene tres campos independientes", () => {
    render(
      <>
        <PasswordInput aria-label="Primera" />
        <PasswordInput aria-label="Segunda" />
        <PasswordInput aria-label="Tercera" />
      </>
    );
    const first = input("Primera");
    const second = input("Segunda");
    const third = input("Tercera");
    // Use each field's own sibling button, rather than relying on a shared state.
    fireEvent.click(first.parentElement!.querySelector("button")!);
    fireEvent.click(third.parentElement!.querySelector("button")!);
    expect(first.type).toBe("text");
    expect(second.type).toBe("password");
    expect(third.type).toBe("text");
  });

  it("soporta control aceptado por el padre y rerender externo", () => {
    const Controlled = () => {
      const [visible, setVisible] = useState(false);
      return (
        <>
          <PasswordInput
            aria-label="Controlada"
            visible={visible}
            onVisibleChange={setVisible}
          />
          <button type="button" onClick={() => setVisible(false)}>
            Forzar oculta
          </button>
        </>
      );
    };
    render(<Controlled />);
    const field = input("Controlada");
    fireEvent.click(toggle("Mostrar contraseña"));
    expect(field.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Forzar oculta" }));
    expect(input("Controlada")).toBe(field);
    expect(field.type).toBe("password");
  });

  it("permite que el padre rechace el cambio controlado", () => {
    const onVisibleChange = vi.fn();
    render(
      <PasswordInput
        aria-label="Rechazada"
        visible={false}
        onVisibleChange={onVisibleChange}
      />
    );
    fireEvent.click(toggle("Mostrar contraseña"));
    expect(onVisibleChange).toHaveBeenCalledWith(true);
    expect(input("Rechazada").type).toBe("password");
    expect(toggle("Mostrar contraseña")).toBeTruthy();
  });

  it("empieza oculta, bloquea el campo y mantiene el botón accesible cuando está disabled", () => {
    render(<PasswordInput aria-label="Bloqueada" disabled />);
    expect(input("Bloqueada").type).toBe("password");
    expect(input("Bloqueada").disabled).toBe(true);
    const button = toggle("Mostrar contraseña");
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("tabindex")).not.toBe("-1");
    fireEvent.click(button);
    expect(input("Bloqueada").type).toBe("password");
  });

  it("tolera un hermano inyectado junto al input sin reemplazarlo al cambiar el ojo", () => {
    const { container } = render(<PasswordInput aria-label="Con extensión" />);
    const field = input("Con extensión");
    const injected = document.createElement("span");
    injected.dataset.passwordManager = "true";
    field.parentElement!.insertBefore(injected, field.nextSibling);

    fireEvent.click(toggle("Mostrar contraseña"));
    expect(input("Con extensión")).toBe(field);
    expect(field.type).toBe("text");
    expect(field.nextSibling).toBe(injected);
    expect(container.querySelectorAll("input")).toHaveLength(1);
  });
});
