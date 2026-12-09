// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import CourseLessonHtml from "./CourseLessonHtml";

void React;

afterEach(cleanup);

describe("CourseLessonHtml", () => {
  it("renderiza tarjetas, listas, details y tablas permitidas", async () => {
    render(<CourseLessonHtml html={'<section class="arbitrary"><div style="color: red; padding: 8px"><h2>Tarjeta</h2><p>Texto <strong>importante</strong></p><ul><li>Uno</li><li>Dos</li></ul><details><summary>Ver más</summary><p>Contenido adicional</p></details><table><thead><tr><th>Campo</th></tr></thead><tbody><tr><td>Valor</td></tr></tbody></table></div></section>'} />);
    expect(await screen.findByRole("heading", { name: "Tarjeta" })).toBeVisible();
    expect(screen.getByRole("list")).toBeVisible();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Uno");
    expect(screen.getByRole("group")).toHaveTextContent("Contenido adicional");
    expect(screen.getByRole("table")).toBeVisible();
    expect(screen.getByText("Tarjeta").closest("div")).toHaveStyle({ color: "rgb(255, 0, 0)", padding: "8px" });
    expect(document.querySelector(".arbitrary")).not.toBeInTheDocument();
  });

  it("elimina nodos y atributos peligrosos, filtra URLs y CSS inseguro", async () => {
    render(<CourseLessonHtml html={'<p onclick="alert(1)" id="x" name="y">Seguro<script>alert(1)</script><iframe src="https://evil.example"></iframe><svg><circle /></svg><form><input /></form></p><a href="javascript:alert(1)">Malo</a><a href="https://example.com/path">Bueno</a><a href="data:text/html,evil">Datos</a><img src="https://example.com/image.png" onerror="alert(1)" style="color: blue; position: fixed; background-image: url(https://evil.example/x)" />'} />);
    expect(await screen.findByText("Seguro")).toBeVisible();
    expect(screen.queryByText("alert(1)")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Malo" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Bueno" })).toHaveAttribute("href", "https://example.com/path");
    expect(screen.getByRole("link", { name: "Bueno" })).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "Bueno" })).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "Datos" })).not.toBeInTheDocument();
    expect(document.querySelector("img")).toHaveAttribute("src", "https://example.com/image.png");
    expect(document.querySelector("img")).not.toHaveAttribute("onerror");
    expect(screen.getByText("Seguro")).not.toHaveAttribute("id");
    expect(screen.getByText("Seguro")).not.toHaveAttribute("name");
  });
});
