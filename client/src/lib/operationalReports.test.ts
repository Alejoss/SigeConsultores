import { describe, expect, it, vi } from "vitest";
vi.mock("./annualWorkspace",()=>({getSelectedManagementYear:()=>2027}));
import { ReportSaveQueue } from "./reportSaveQueue";
import { getConsolidatedActivityHref } from "./consolidatedScheduleNavigation";
import { getOperationalReportStats } from "../components/OperationalReportIndicators";
describe("Integración cliente de Reportes",()=>{
  it("serializa guardados y se recupera tras un error",async()=>{
    const queue=new ReportSaveQueue();const order:string[]=[];let release!:()=>void;
    const one=queue.enqueue(async()=>{order.push("primero");await new Promise<void>(r=>{release=r;});});
    const two=queue.enqueue(async()=>{order.push("segundo");throw new Error("falló");});
    await Promise.resolve();expect(order).toEqual(["primero"]);expect(queue.pending).toBe(2);release();expect(await one).toBe(true);expect(await two).toBe(false);expect(order).toEqual(["primero","segundo"]);
    expect(await queue.enqueue(async()=>{order.push("reintento");})).toBe(true);expect(await queue.wait()).toBe(true);expect(queue.pending).toBe(0);
  });
  it("enlaza al mismo Reporte en Compromisos conservando empresa, proceso y año",()=>{
    const href=getConsolidatedActivityHref({id:"operational-report:9",navigation:{destination:"operational_report",reportId:9}},3,2)!;const query=new URLSearchParams(href.split("?")[1]);expect(href.startsWith("/linked-commitments?")).toBe(true);expect(Object.fromEntries(query)).toEqual({processId:"3",companyId:"2",focusReportId:"9",managementYear:"2027"});
  });
  it("recibido no se cuenta como resuelto y sin reportes no inventa cero",()=>{
    expect(getOperationalReportStats([{status:"sent",receivedAt:null},{status:"received",receivedAt:"fecha"},{status:"resolved",receivedAt:"fecha"}])).toMatchObject({total:3,resolved:1,pending:2,awaitingReceipt:1});expect(getOperationalReportStats([]).percentage).toBeNull();
  });
});
