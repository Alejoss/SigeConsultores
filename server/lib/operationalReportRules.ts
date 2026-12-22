import { TRPCError } from "@trpc/server";
import type { OperationalReportStatus } from "../../shared/operationalReports";

export const REPORT_MAX_FILE_BYTES = 8 * 1024 * 1024;
export function reportError(
  message: string,
  code: "BAD_REQUEST" | "FORBIDDEN" | "CONFLICT" | "NOT_FOUND" = "BAD_REQUEST"
): never {
  throw new TRPCError({ code, message });
}
export function reportDate(
  value: string | undefined,
  previous: string | null
): string | null {
  if (value === undefined) return previous;
  if (value === "") return null;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    reportError("La fecha indicada no es válida.");
  }
  return value;
}
export function validateReportDates(
  visit: string | null,
  solution: string | null
): void {
  if (visit && solution && visit > solution)
    reportError(
      "La visita no puede ser posterior a la fecha estimada de solución."
    );
}
export function checkReportVersion(actual: number, expected?: number): void {
  if (actual !== expected)
    reportError(
      "El reporte cambió. Actualiza su información antes de continuar; tu texto no se ha sobrescrito.",
      "CONFLICT"
    );
}
export function reportBelongsToYear(
  row: {
    status: OperationalReportStatus;
    originYear: number;
    resolvedYear: number | null;
  },
  year: number
): boolean {
  if (row.originYear > year) return false;
  if (row.status === "draft") return row.originYear === year;
  return row.status !== "resolved" || row.resolvedYear === year;
}
export function isReportHistorical(
  year: number,
  status: string,
  now = new Date()
): boolean {
  return status === "closed" || year < now.getUTCFullYear();
}
export function decodeReportFile(base64: string, mime: string): Buffer {
  if (
    base64.length > Math.ceil(REPORT_MAX_FILE_BYTES / 3) * 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      base64
    )
  )
    reportError("Archivo inválido o mayor a 8 MB.");
  const data = Buffer.from(base64, "base64");
  if (!data.length || data.length > REPORT_MAX_FILE_BYTES)
    reportError("El archivo debe tener contenido y no superar 8 MB.");
  const valid =
    mime === "image/jpeg"
      ? data.length >= 4 &&
        data[0] === 0xff &&
        data[1] === 0xd8 &&
        data[2] === 0xff
      : mime === "image/png"
        ? data.length >= 24 &&
          data
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
          data.subarray(12, 16).toString() === "IHDR"
        : mime === "image/webp"
          ? data.length >= 16 &&
            data.subarray(0, 4).toString() === "RIFF" &&
            data.subarray(8, 12).toString() === "WEBP"
          : mime === "application/pdf"
            ? data.length >= 8 && data.subarray(0, 5).toString() === "%PDF-"
            : false;
  if (!valid)
    reportError("Solo se admiten fotos JPG, PNG, WebP o PDF con firma válida.");
  return data;
}
