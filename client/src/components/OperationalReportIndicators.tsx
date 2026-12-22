import { trpc } from "@/lib/trpc";
import { useLocation } from "wouter";
import { getSelectedManagementYear } from "@/lib/annualWorkspace";
import { Button } from "@/components/ui/button";
export function getOperationalReportStats(
  rows: { status: string; receivedAt: unknown }[]
) {
  const total = rows.length;
  const resolved = rows.filter(r => r.status === "resolved").length;
  return {
    total,
    resolved,
    pending: total - resolved,
    awaitingReceipt: rows.filter(r => !r.receivedAt).length,
    percentage: total ? (resolved / total) * 100 : null,
  };
}
export function OperationalReportIndicators({
  companyId,
  processId,
}: {
  companyId: number;
  processId: number;
}) {
  const [, navigate] = useLocation();
  const query = trpc.operationalReports.listReceived.useQuery(
    { companyId, processId },
    { retry: false }
  );
  const stats = getOperationalReportStats(query.data || []);
  return (
    <section
      aria-label="Indicadores de Reportes"
      className="mt-6 rounded-2xl border border-teal-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-teal-900">
            Reportes recibidos
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Recibido confirma recepción. Solo Resuelto representa atención
            completada; no modifica los promedios de OE, OTE u OTG.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            navigate(
              `/linked-commitments?companyId=${companyId}&processId=${processId}&managementYear=${getSelectedManagementYear(companyId)}`
            )
          }
        >
          Ver en Compromisos vinculados
        </Button>
      </div>
      {query.isLoading ? (
        <p role="status" className="mt-4 text-sm">
          Cargando reportes…
        </p>
      ) : query.error ? (
        <p role="alert" className="mt-4 text-sm text-red-700">
          {query.error.message}
          <button
            className="ml-2 underline"
            onClick={() => void query.refetch()}
          >
            Reintentar
          </button>
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Por recibir", value: stats.awaitingReceipt },
            { label: "Pendientes de resolución", value: stats.pending },
            { label: "Resueltos", value: stats.resolved },
            {
              label: "Resolución",
              value:
                stats.percentage === null
                  ? "Sin reportes"
                  : `${stats.percentage.toFixed(2)}%`,
            },
          ].map(item => (
            <div className="rounded-xl bg-teal-50 p-3" key={item.label}>
              <p className="text-xs text-teal-800">{item.label}</p>
              <p className="mt-1 text-xl font-bold text-teal-900">
                {item.value}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
