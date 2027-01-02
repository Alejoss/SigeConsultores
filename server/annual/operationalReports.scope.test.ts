import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  workspace: { id: 880001, companyId: 880002, year: 2027, status: "open", storage: "namespace" } as any,
  processStatus: "incorporated",
  lease: vi.fn(),
}));
vi.mock("../db", () => ({ getDb: async () => {
  const chain: any = {};
  chain.select = () => chain;
  chain.from = () => chain;
  chain.where = () => chain;
  chain.limit = async () => [{ companyId: 880002, processId: 880003 }];
  return chain;
} }));
vi.mock("./store", () => ({
  getWorkspaceForScope: async () => f.workspace,
  getProcessWorkspaceStatus: async () => f.processStatus,
}));
vi.mock("./runtime", () => ({
  getAnnualScope: () => ({ workspace: f.workspace }),
  withoutAnnualScope: (fn: () => unknown) => fn(),
  runInAnnualScope: (_workspace: unknown, fn: () => unknown) => fn(),
  runWithAnnualWriteGuard: (fn: () => unknown) => fn(),
  runWithAnnualInputValidation: (_check: unknown, fn: () => unknown) => fn(),
  validateAnnualWriteAccess: (...args: unknown[]) => f.lease(...args),
  assertAnnualWorkspaceWritable: (workspace: { status: string }) => {
    if (workspace.status === "closed") throw Object.assign(new Error("Año cerrado"), { code: "FORBIDDEN" });
  },
}));
import { runInAnnualRequestScope, usesAnnualBusinessScope } from "./requestScope";

const ctx = () => ({
  user: { role: "admin" }, manager: null, processLeader: null,
  req: { headers: { "x-isge-company-id": "880002", "x-isge-year": "2027" } }, res: {},
} as any);
const input = { companyId: 880002, processId: 880003, id: 880004 };

beforeEach(() => {
  f.workspace = { id: 880001, companyId: 880002, year: 2027, status: "open", storage: "namespace" };
  f.processStatus = "incorporated";
  f.lease.mockReset();
});

describe("Reportes conserva las guardas de caracterización anual", () => {
  it("usa alcance anual para consultas, atención y adjuntos, no los trata como autenticación global", () => {
    for (const method of ["listSent", "listReceived", "saveDraft", "send", "acknowledge", "updateAttention", "uploadFile"])
      expect(usesAnnualBusinessScope(`operationalReports.${method}`)).toBe(true);
  });

  it("admite atención en un año abierto con proceso incorporado y conserva la guarda de escritura", async () => {
    const operation = vi.fn(() => "atendido");
    await expect(runInAnnualRequestScope({ ctx: ctx(), path: "operationalReports.updateAttention", type: "mutation", rawInput: input }, operation)).resolves.toBe("atendido");
    expect(f.lease).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledOnce();
  });

  it("rechaza mutaciones de Reportes mientras el proceso está pendiente de incorporación", async () => {
    f.processStatus = "pending";
    for (const method of ["saveDraft", "send", "acknowledge", "updateAttention", "uploadFile"]) {
      const operation = vi.fn();
      await expect(runInAnnualRequestScope({ ctx: ctx(), path: `operationalReports.${method}`, type: "mutation", rawInput: input }, operation)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(operation).not.toHaveBeenCalled();
    }
  });

  it("permite consultar pendientes sin incorporarlos ni escribir datos implícitamente", async () => {
    f.processStatus = "pending";
    const operation = vi.fn(() => []);
    await expect(runInAnnualRequestScope({ ctx: ctx(), path: "operationalReports.listReceived", type: "query", rawInput: input }, operation)).resolves.toEqual([]);
    expect(f.lease).not.toHaveBeenCalled();
  });

  it("rechaza incluso los adjuntos antes del resolver si el año está cerrado", async () => {
    f.workspace.status = "closed";
    const operation = vi.fn();
    await expect(runInAnnualRequestScope({ ctx: ctx(), path: "operationalReports.uploadFile", type: "mutation", rawInput: input }, operation)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(operation).not.toHaveBeenCalled();
    expect(f.lease).not.toHaveBeenCalled();
  });

  it("rechaza el input de otra empresa antes de acceder al reporte", async () => {
    const operation = vi.fn();
    await expect(runInAnnualRequestScope({ ctx: ctx(), path: "operationalReports.listReceived", type: "query", rawInput: { ...input, companyId: 880009 } }, operation)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(operation).not.toHaveBeenCalled();
  });
});
