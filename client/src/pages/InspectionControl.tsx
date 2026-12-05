import { Fragment, useState, useEffect, useRef, useCallback } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocation } from "wouter";
import { Loader2, Plus, Trash2, Upload, Eye, ArrowLeft } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { useProcessLeaderAuth } from "@/contexts/ProcessLeaderAuthContext";
import { getCompanyIdFromLocationOrStorage } from "@/lib/utils";
import { OperationalFindingsPanel } from "@/components/OperationalFindingsPanel";
import { CompanyReadOnlyNotice, useCompanyManagementPermission } from "@/hooks/useCompanyManagementPermission";
import { AnnualHistoricalPendingPanel } from "@/components/AnnualHistoricalPendingPanel";

type InspectionRow = {
  id: number;
  companyId: number;
  managementSystem: string;
  inspectionDate: string;
  area: string;
  findings: number;
  closures: number;
  orderIndex: number;
};

function calcPercent(row: InspectionRow): string {
  if (row.findings === 0) return "—";
  return `${Math.round((row.closures / row.findings) * 100)}%`;
}

function FileModal({
  inspectionId,
  companyId,
  onClose,
  canManage,
}: {
  inspectionId: number;
  companyId: number;
  onClose: () => void;
  canManage: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);

  const { data: files = [], refetch } = trpc.auditsInspections.listInspectionFiles.useQuery({ inspectionId, companyId });
  const uploadMutation = trpc.auditsInspections.uploadInspectionFile.useMutation({
    onSuccess: () => { refetch(); toast.success("Archivo subido"); },
    onError: () => toast.error("Error al subir"),
  });
  const deleteMutation = trpc.auditsInspections.deleteInspectionFile.useMutation({
    onSuccess: () => { refetch(); toast.success("Archivo eliminado"); },
    onError: () => toast.error("Error al eliminar"),
  });

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const validTypes = [
      "application/pdf",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ];
    if (!validTypes.includes(file.type)) { toast.error("Solo PDF o Excel"); return; }
    if (file.size > 50 * 1024 * 1024) { toast.error("Máximo 50MB"); return; }
    setIsUploading(true);
    try {
      const arrayBuffer = await file.arrayBuffer();
      await uploadMutation.mutateAsync({
        inspectionId, companyId,
        fileName: file.name,
        fileData: Array.from(new Uint8Array(arrayBuffer)),
        mimeType: file.type,
      });
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md">
        <h3 className="text-lg font-bold mb-4 text-slate-800">Archivos de Hallazgos</h3>
        <input ref={fileInputRef} type="file" accept=".pdf,.xls,.xlsx" className="hidden" onChange={handleFileSelected} />
        {(files as { id: number; fileName: string; fileUrl: string }[]).length === 0 ? (
          <p className="text-slate-500 text-sm mb-4">No hay archivos subidos aún.</p>
        ) : (
          <ul className="space-y-2 mb-4">
            {(files as { id: number; fileName: string; fileUrl: string }[]).map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-2 border rounded p-2">
                <a href={f.fileUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline text-sm truncate max-w-[200px]">
                  {f.fileName}
                </a>
                {canManage && <Button size="sm" variant="ghost" className="text-red-500" onClick={() => deleteMutation.mutate({ id: f.id, companyId })}>
                  <Trash2 size={14} />
                </Button>}
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2 justify-between">
          {canManage && <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} disabled={isUploading}>
            {isUploading ? <Loader2 size={14} className="animate-spin mr-1" /> : <Upload size={14} className="mr-1" />}
            Subir archivo
          </Button>}
          <Button variant="outline" onClick={onClose}>Cerrar</Button>
        </div>
      </div>
    </div>
  );
}

export default function InspectionControl() {
  const [, setLocation] = useLocation();
  const { session: processLeaderSession } = useProcessLeaderAuth();
  const isProcessLeader = processLeaderSession !== null;
  const isManagerAccess = localStorage.getItem("managerCompanyId") !== null;

  const [companyId] = useState<number | null>(() => {
    if (isProcessLeader && processLeaderSession?.companyId) return processLeaderSession.companyId;
    if (isManagerAccess) {
      const id = localStorage.getItem("managerCompanyId");
      return id ? parseInt(id) : null;
    }
    return getCompanyIdFromLocationOrStorage();
  });
  const { canManageCompany } = useCompanyManagementPermission(companyId);

  const [rows, setRows] = useState<InspectionRow[]>([]);
  const [openFileModal, setOpenFileModal] = useState<number | null>(null);
  const saveTimers = useRef<Record<number, NodeJS.Timeout>>({});

  const { data, isLoading, refetch } = trpc.auditsInspections.listInspections.useQuery(
    { companyId: companyId! },
    { enabled: !!companyId }
  );

  const createMutation = trpc.auditsInspections.createInspection.useMutation({
    onSuccess: () => refetch(),
    onError: () => toast.error("Error al crear inspección"),
  });

  const updateMutation = trpc.auditsInspections.updateInspection.useMutation({
    onError: () => toast.error("Error al guardar"),
  });

  const deleteMutation = trpc.auditsInspections.deleteInspection.useMutation({
    onSuccess: () => { refetch(); toast.success("Inspección eliminada"); },
    onError: () => toast.error("Error al eliminar"),
  });

  useEffect(() => {
    if (data) setRows(data as InspectionRow[]);
  }, [data]);

  const handleChange = useCallback(
    (id: number, field: keyof InspectionRow, value: string | number) => {
      if (!canManageCompany) return;
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
      if (saveTimers.current[id]) clearTimeout(saveTimers.current[id]);
      saveTimers.current[id] = setTimeout(() => {
        updateMutation.mutate({ id, companyId: companyId!, [field]: value } as Parameters<typeof updateMutation.mutate>[0]);
      }, 600);
    },
    [canManageCompany, companyId, updateMutation]
  );

  if (!companyId) {
    return (
      <DashboardLayout>
        <Card><CardContent className="pt-6"><Loader2 className="animate-spin" /></CardContent></Card>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="max-w-full px-0 py-8 sm:px-4">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <Button variant="outline" size="sm" onClick={() => setLocation(`/audits-inspections?companyId=${companyId}`)}>
            <ArrowLeft size={16} className="mr-1" /> Volver
          </Button>
          <h1 className="text-xl font-bold text-slate-800">Control de Inspecciones</h1>
        </div>

        {!canManageCompany && <CompanyReadOnlyNotice />}

        <AnnualHistoricalPendingPanel companyId={companyId} kind="inspection_finding" readOnly={!canManageCompany} />

        {isLoading ? (
          <div className="flex items-center gap-2 text-slate-500"><Loader2 className="animate-spin" size={18} /> Cargando...</div>
        ) : (
          <Card className="border-2 border-blue-100">
            <CardContent className="px-2 pt-4 pb-4 overflow-x-auto sm:px-6" style={{ containerType: "inline-size" }}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-blue-700 font-semibold text-xs uppercase">
                    <th className="text-left p-2 min-w-[130px]">Sistema de Gestión</th>
                    <th className="text-left p-2 min-w-[110px]">Fecha</th>
                    <th className="text-left p-2 min-w-[120px]">Área</th>
                    <th className="text-center p-2 min-w-[80px]"># Hallazgos</th>
                    <th className="text-center p-2 min-w-[80px]"># Cierres</th>
                    <th className="text-center p-2 min-w-[50px]">%</th>
                    <th className="text-center p-2 min-w-[160px]">Archivos Hallazgos</th>
                    <th className="p-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <Fragment key={row.id}>
                    <tr className="border-t border-blue-50 hover:bg-blue-50/30">
                      <td className="p-2">
                        <Input
                          value={row.managementSystem}
                          readOnly={!canManageCompany}
                          onChange={(e) => handleChange(row.id, "managementSystem", e.target.value)}
                          placeholder="Sistema..."
                          className="border-blue-200 focus:border-blue-400 text-sm"
                        />
                      </td>
                      <td className="p-2">
                        <Input
                          value={row.inspectionDate}
                          readOnly={!canManageCompany}
                          onChange={(e) => handleChange(row.id, "inspectionDate", e.target.value)}
                          placeholder="dd-mm-aaaa"
                          className="border-blue-200 focus:border-blue-400 text-sm w-32"
                        />
                      </td>
                      <td className="p-2">
                        <Input
                          value={row.area}
                          readOnly={!canManageCompany}
                          onChange={(e) => handleChange(row.id, "area", e.target.value)}
                          placeholder="Área..."
                          className="border-blue-200 focus:border-blue-400 text-sm"
                        />
                      </td>
                      <td className="p-2 text-center">
                        <div className="mx-auto flex h-9 w-16 flex-col items-center justify-center rounded border border-blue-100 bg-blue-50/50 leading-none" title="Indicador automático: se calcula desde Gestionar hallazgos">
                          <span className="text-[9px] font-semibold text-blue-600">Hallazgos</span>
                          <span className="mt-0.5 text-sm font-bold text-slate-700">{row.findings}</span>
                        </div>
                      </td>
                      <td className="p-2 text-center">
                        <div className="mx-auto flex h-9 w-16 flex-col items-center justify-center rounded border border-blue-100 bg-blue-50/50 leading-none" title="Indicador automático: se actualiza cuando el proceso responsable confirma el cumplimiento">
                          <span className="text-[9px] font-semibold text-blue-600">Cierres</span>
                          <span className="mt-0.5 text-sm font-bold text-slate-700">{row.closures}</span>
                        </div>
                      </td>
                      <td className="p-2 text-center font-semibold text-blue-700">
                        {calcPercent(row)}
                      </td>
                      <td className="p-2">
                        <div className="flex gap-1 justify-center">
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs border-blue-300 text-blue-700 hover:bg-blue-50"
                            onClick={() => setOpenFileModal(row.id)}
                            disabled={!canManageCompany}
                          >
                            <Upload size={12} className="mr-1" /> Subir archivo
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs border-blue-300 text-blue-700 hover:bg-blue-50"
                            onClick={() => setOpenFileModal(row.id)}
                          >
                            <Eye size={12} className="mr-1" /> Ver archivo
                          </Button>
                        </div>
                      </td>
                      {canManageCompany && <td className="p-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-red-400 hover:text-red-600"
                          onClick={() => {
                            if (confirm("¿Eliminar esta inspección?"))
                              deleteMutation.mutate({ id: row.id, companyId: companyId! });
                          }}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </td>}
                    </tr>
                    <tr className="border-t border-blue-50 bg-slate-50/50">
                      <td colSpan={8} className="px-2 pb-3 pt-1">
                        <OperationalFindingsPanel
                          companyId={companyId!}
                          sourceType="inspection"
                          sourceId={row.id}
                          title="Gestionar hallazgos"
                          onSummaryChanged={refetch}
                          canManage={canManageCompany}
                        />
                      </td>
                    </tr>
                    </Fragment>
                  ))}
                </tbody>
              </table>

              {canManageCompany && <div className="mt-4">
                <Button
                  variant="outline"
                  className="border-dashed border-blue-300 text-blue-600 hover:bg-blue-50"
                  onClick={() => createMutation.mutate({ companyId: companyId! })}
                  disabled={createMutation.isPending}
                >
                  {createMutation.isPending ? <Loader2 size={16} className="animate-spin mr-2" /> : <Plus size={16} className="mr-2" />}
                  + Agregar nueva Inspección
                </Button>
              </div>}
            </CardContent>
          </Card>
        )}

        {openFileModal !== null && (
          <FileModal
            inspectionId={openFileModal}
            companyId={companyId!}
            onClose={() => setOpenFileModal(null)}
            canManage={canManageCompany}
          />
        )}
      </div>
    </DashboardLayout>
  );
}
