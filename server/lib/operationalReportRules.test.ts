import { describe, expect, it } from "vitest";
import {
  checkReportVersion,
  decodeReportFile,
  isReportHistorical,
  reportBelongsToYear,
  reportDate,
  validateReportDates,
  REPORT_MAX_FILE_BYTES,
} from "./operationalReportRules";
describe("Reglas de Reportes", () => {
  it("conserva, limpia y valida fechas reales, incluyendo años bisiestos", () => {
    expect(reportDate(undefined, "2026-12-20")).toBe("2026-12-20");
    expect(reportDate("", "2026-12-20")).toBeNull();
    expect(reportDate("2028-02-29", null)).toBe("2028-02-29");
    for (const date of ["2027-02-29", "2026-02-30", "2026-13-01", "20/12/2026"])
      expect(() => reportDate(date, null)).toThrow();
  });
  it("no permite visita posterior a solución, pero admite campos opcionales", () => {
    expect(() => validateReportDates("2026-12-25", "2026-12-20")).toThrow();
    expect(() => validateReportDates(null, "2026-12-20")).not.toThrow();
  });
  it("rechaza versiones obsoletas sin sobrescribir", () => {
    expect(() => checkReportVersion(3, 2)).toThrow();
    expect(() => checkReportVersion(3)).toThrow();
    expect(() => checkReportVersion(3, 3)).not.toThrow();
  });
  it("arrastra pendientes, no borradores ni resueltos de otro año", () => {
    expect(
      reportBelongsToYear(
        { status: "in_attention", originYear: 2026, resolvedYear: null },
        2027
      )
    ).toBe(true);
    expect(
      reportBelongsToYear(
        { status: "draft", originYear: 2026, resolvedYear: null },
        2027
      )
    ).toBe(false);
    expect(
      reportBelongsToYear(
        { status: "resolved", originYear: 2026, resolvedYear: 2027 },
        2027
      )
    ).toBe(true);
    expect(
      reportBelongsToYear(
        { status: "resolved", originYear: 2026, resolvedYear: 2026 },
        2027
      )
    ).toBe(false);
    expect(
      reportBelongsToYear(
        { status: "sent", originYear: 2027, resolvedYear: null },
        2026
      )
    ).toBe(false);
  });
  it("trata cerrados y años pasados como históricos de solo lectura", () => {
    expect(isReportHistorical(2026, "closed", new Date("2026-12-20Z"))).toBe(
      true
    );
    expect(isReportHistorical(2026, "open", new Date("2027-01-01Z"))).toBe(
      true
    );
    expect(isReportHistorical(2027, "open", new Date("2026-12-20Z"))).toBe(
      false
    );
  });
  it("acepta firmas de PDF/JPG y rechaza MIME falso, contenido vacío y base64 inválido", () => {
    expect(
      decodeReportFile(
        Buffer.from("%PDF-1.7\nfixture").toString("base64"),
        "application/pdf"
      ).length
    ).toBeGreaterThan(0);
    expect(
      decodeReportFile(
        Buffer.from([255, 216, 255, 224, 1]).toString("base64"),
        "image/jpeg"
      ).length
    ).toBe(5);
    for (const [data, mime] of [
      ["", "application/pdf"],
      ["not-base64!", "image/png"],
      [Buffer.from("<svg>evil</svg>").toString("base64"), "image/png"],
      [Buffer.from("%PDF-1.7").toString("base64"), "text/html"],
    ])
      expect(() => decodeReportFile(data, mime)).toThrow();
    expect(() =>
      decodeReportFile(
        Buffer.alloc(REPORT_MAX_FILE_BYTES + 1).toString("base64"),
        "application/pdf"
      )
    ).toThrow();
  });
});
