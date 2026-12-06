import { describe, expect, it } from "vitest";
import { initializeAnnualDocumentScope, getAnnualDocumentScope } from "../annualWorkspace";
import { getProcessCharacterizationHref } from "../processQuickNavigation";

initializeAnnualDocumentScope(Object.freeze({ companyId: 7, year: 2027, years: Object.freeze({ 7: 2027, 8: 2026, 9: 2028 }) }));
const parse = (processId: unknown, companyId: unknown) => new URL(getProcessCharacterizationHref(processId, companyId), "https://review.example");

describe("Regreso a Caracterización del proceso abierto", () => {
  it.each([21, 22, "90006", "90007"])("conserva el proceso %s sin depender de la selección recordada", processId => {
    const url = parse(processId, 7);
    expect(url.pathname).toBe("/process-characterization");
    expect(url.searchParams.get("processId")).toBe(String(processId));
    expect(url.searchParams.get("companyId")).toBe("7");
    expect(url.searchParams.get("managementYear")).toBe("2027");
  });
  it.each([[7, 2027], [8, 2026], [9, 2028]])("conserva el año de la empresa %s, no el de otra empresa", (companyId, year) => {
    expect(parse(21, companyId).searchParams.get("managementYear")).toBe(String(year));
  });
  it("añade el año del documento a enlaces de gerente y jefatura para mantenerlo tras recargar", () => {
    expect(getProcessCharacterizationHref(21, 7)).toBe("/process-characterization?processId=21&companyId=7&managementYear=2027");
    expect(getProcessCharacterizationHref("21", "7")).toBe(getProcessCharacterizationHref(21, 7));
  });
  it.each([null, undefined, 0, -1, 1.5, NaN, Infinity, "abc", "https://other.example"])("sin un proceso válido (%s) solicita elegirlo, no abre una caracterización ajena", processId => {
    const url = parse(processId, 7);
    expect(url.pathname).toBe("/process-map");
    expect(url.searchParams.has("processId")).toBe(false);
    expect(url.searchParams.get("companyId")).toBe("7");
    expect(url.searchParams.get("managementYear")).toBe("2027");
  });
  it("no copia rutas externas, filtros de indicadores ni parámetros de retorno de Desempeño", () => {
    const url = parse(21, 7);
    expect([...url.searchParams.keys()]).toEqual(["processId", "companyId", "managementYear"]);
    expect(url.origin).toBe("https://review.example");
  });
  it("no modifica el ámbito anual ni los datos al construir el enlace", () => {
    const scope = getAnnualDocumentScope();
    const original = JSON.stringify(scope);
    getProcessCharacterizationHref(22, 8);
    expect(getAnnualDocumentScope()).toBe(scope);
    expect(JSON.stringify(scope)).toBe(original);
    expect(Object.isFrozen(scope)).toBe(true);
  });
});
