import { useAnnualExitGuard } from "@/hooks/useAnnualExitGuard";
import { useState, useEffect, useRef, useMemo, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useLocation, useSearch } from 'wouter';
import { ArrowLeft, Plus, Trash2, Save, AlertCircle, ChevronDown, ChevronUp, Download, Info } from 'lucide-react';
import { trpc } from '@/lib/trpc';
import { toast } from 'sonner';
import {
  MatrizFODARow, MatrizFODAIndicadores, FODAType, FactorType, SistemaGestionType,
  ProbabilidadType, ImpactoType, calcularNivelRiesgo, describirImpacto, ESCALA_IMPACTO,
  ESCALA_PROBABILIDAD, ETIQUETAS_SISTEMA_GESTION, MATRIZ_RIESGO,
  obtenerPresentacionRiesgo,
  AccionOTG, TrackingOTGType, MONTHS_SHORT, calcularPorcentajeAccion, calcularPorcentajeOTG,
} from '@/types/matrizFODA';
import { exportRiskMatrixToPDF } from '@/lib/exportRiskMatrixToPDF';
import { exportMatrizFODAToPDF } from '@/lib/exportMatrizFODAToPDF';

import { AutosavingObjectiveNarratives } from '@/components/ObjectiveNarrativeFields';
import { ProcessQuickNavigation, waitForNavigationMutations } from '@/components/ProcessQuickNavigation';
import { getCompanyIdFromSession } from '@/lib/sessionScope';
import { getProcessCharacterizationHref } from '@/lib/processQuickNavigation';
import { editedObjectiveNarratives, OBJECTIVE_NARRATIVE_KEYS, type ObjectiveNarratives } from '@/lib/objectiveNarratives';
import { ObjectiveResultSummary } from '@/components/ObjectiveResultSummary';
import { calculateOtgResultMetrics } from '@shared/otgResultMetrics';
import { formatObjectivePercent } from '@shared/objectiveResultMetrics';
import { TolerableMarginFields } from '@/components/TolerableMarginFields';
import { calculateTolerableMargin, calculateTolerableObjectiveResult, tolerableMarginStatusLabel } from '@shared/tolerableMargin';
import { parseStoredFodaArray } from '@shared/fodaStoredJson';

// ─── Helpers ────────────────────────────────────────────────────────────────────
/** Calcula el % alcanzado del OTG en función del valor alcanzado y la meta */
function calcularPorcentajeAlcanzado(alcanzado: number | undefined, puntoPartida: number | undefined, puntoLlegada: number | undefined): number {
  const pa = puntoPartida ?? 0;
  const pl = puntoLlegada ?? 0;
  const al = alcanzado ?? 0;
  if (pl === pa) return 0;
  const pct = ((al - pa) / (pl - pa)) * 100;
  return Math.min(100, Math.max(0, Math.round(pct)));
}

function RiskScaleHelp({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onMouseEnter={() => setOpen(true)}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen((current) => !current)}
          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 underline decoration-dotted underline-offset-4 hover:text-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded"
          aria-label={`Ver guía de ${label}`}
        >
          {label}
          <Info size={14} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(32rem,calc(100vw-2rem))] p-4">
        {children}
      </PopoverContent>
    </Popover>
  );
}

function ProbabilityGuide({ label = 'Probabilidad (A–E)' }: { label?: string }) {
  return (
    <RiskScaleHelp label={label}>
      <div className="space-y-2">
        <p className="font-semibold text-slate-900">Valoración de la probabilidad</p>
        {ESCALA_PROBABILIDAD.map((scale) => (
          <div key={scale.value} className="border-l-2 border-blue-300 pl-2">
            <p className="text-sm font-semibold text-slate-800">{scale.value} — {scale.nombre}</p>
            <p className="text-xs text-slate-600">{scale.descripcion}</p>
          </div>
        ))}
      </div>
    </RiskScaleHelp>
  );
}

function ImpactGuide({ label = 'Impacto (1–5)' }: { label?: string }) {
  return (
    <RiskScaleHelp label={label}>
      <div className="space-y-2">
        <p className="font-semibold text-slate-900">Valoración del impacto</p>
        {ESCALA_IMPACTO.map((scale) => (
          <div key={scale.value} className="border-l-2 border-orange-300 pl-2">
            <p className="text-sm font-semibold text-slate-800">{scale.value} — {scale.nombre}</p>
            <p className="text-xs text-slate-600">{scale.descripcion}</p>
          </div>
        ))}
      </div>
    </RiskScaleHelp>
  );
}

function RiskMatrixGuide({
  probabilidad,
  impacto,
  estimacion,
  label = 'Nivel de Riesgo',
}: {
  probabilidad?: ProbabilidadType;
  impacto?: ImpactoType;
  estimacion?: MatrizFODARow['estimacion'];
  label?: string;
}) {
  const selectedKey = probabilidad && impacto ? `${probabilidad}${impacto}` : undefined;
  const selectedPresentation = obtenerPresentacionRiesgo(estimacion);

  return (
    <RiskScaleHelp label={label}>
      <div className="space-y-3">
        <div>
          <p className="font-semibold text-slate-900">Tabla de valoración del riesgo</p>
          <p className="mt-1 text-xs text-slate-600">Cruza la probabilidad (A–E) con el impacto (1–5). La celda seleccionada se resalta.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[430px] border-collapse text-center text-xs">
            <thead>
              <tr>
                <th className="border bg-slate-100 p-1.5">Prob. / Impacto</th>
                {ESCALA_IMPACTO.map((scale) => (
                  <th key={scale.value} className="border bg-slate-100 p-1.5" title={scale.nombre}>
                    {scale.value}<span className="block text-[10px] font-normal">{scale.nombre}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ESCALA_PROBABILIDAD.map((probabilityScale) => (
                <tr key={probabilityScale.value}>
                  <th className="border bg-slate-100 p-1.5 text-left">
                    {probabilityScale.value}<span className="ml-1 text-[10px] font-normal">{probabilityScale.nombre}</span>
                  </th>
                  {ESCALA_IMPACTO.map((impactScale) => {
                    const key = `${probabilityScale.value}${impactScale.value}`;
                    const risk = MATRIZ_RIESGO[key as keyof typeof MATRIZ_RIESGO];
                    const presentation = obtenerPresentacionRiesgo(risk.estimacion);
                    return (
                      <td
                        key={key}
                        className={`border p-1.5 ${presentation?.cellClassName} ${key === selectedKey ? 'ring-2 ring-inset ring-slate-900 font-bold' : ''}`}
                      >
                        <span className="block font-semibold">{key}</span>
                        <span className="text-[10px]">{presentation?.categoria}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-600">Rojo: <strong>Grave</strong> · Amarillo: <strong>Medio</strong> · Verde: <strong>Bajo</strong>.</p>
        {selectedPresentation && <p className="text-xs font-semibold text-slate-700">Nivel técnico actual: {estimacion} · Presentación: {selectedPresentation.categoria}.</p>}
      </div>
    </RiskScaleHelp>
  );
}

function riskBadgeClass(estimacion?: MatrizFODARow['estimacion']) {
  return obtenerPresentacionRiesgo(estimacion)?.className || 'bg-slate-200 text-slate-600';
}

function visibleRiskLevel(nivel?: string, estimacion?: MatrizFODARow['estimacion']) {
  const presentation = obtenerPresentacionRiesgo(estimacion);
  return nivel ? `${nivel}${presentation ? ` · ${presentation.categoria}` : ''}` : '-';
}

// ─── AccionOTGRow ────────────────────────────────────────────────────────────────
function AccionOTGRow({
  accion,
  onChange,
  onDelete,
}: {
  accion: AccionOTG;
  onChange: (updated: AccionOTG) => void;
  onDelete: () => void;
}) {
  const ponderacionRef = useRef<HTMLInputElement>(null);
  const partidaRef = useRef<HTMLInputElement>(null);
  const llegadaRef = useRef<HTMLInputElement>(null);

  const update = (field: keyof AccionOTG, value: any) => {
    onChange({ ...accion, [field]: value });
  };

  const updateMonthly = (idx: number, val: number) => {
    const vals = [...(accion.monthlyValues || Array(12).fill(0))];
    vals[idx] = val;
    update('monthlyValues', vals);
  };

  const updateChecklist = (idx: number, val: boolean) => {
    const vals = [...(accion.checklistValues || Array(12).fill(false))];
    vals[idx] = val;
    update('checklistValues', vals);
  };

  const pct = calcularPorcentajeAccion(accion);

  return (
    <div className="border rounded-lg p-4 bg-sky-50 border-sky-200 space-y-4 relative">
      {/* Descripción */}
      <div>
        <label className="text-xs font-semibold text-slate-600">Descripción de la Tarea</label>
        <textarea
          defaultValue={accion.accion}
          onBlur={(e) => update('accion', e.target.value)}
          rows={2}
          className="w-full border rounded p-2 text-sm resize-y mt-1"
          placeholder="Describe la acción a tomar..."
        />
      </div>

      {/* Punto Partida + Llegada + Unidad */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label className="text-xs font-semibold text-slate-600">Punto de Partida</label>
          <input
            ref={partidaRef}
            type="number" step="any"
            defaultValue={accion.puntoPartidaAccion ?? 0}
            onBlur={(e) => { const v = parseFloat(e.target.value) || 0; if (partidaRef.current) partidaRef.current.value = String(v); update('puntoPartidaAccion', v); }}
            className="w-full border rounded p-2 text-sm mt-1"
          />
        </div>
        {accion.tipoSeguimiento !== 'margen_tolerable' && <div>
          <label className="text-xs font-semibold text-slate-600">Punto de Llegada (Meta)</label>
          <input
            ref={llegadaRef}
            type="number" step="any"
            defaultValue={accion.puntoLlegadaAccion ?? 0}
            onBlur={(e) => { const v = parseFloat(e.target.value) || 0; if (llegadaRef.current) llegadaRef.current.value = String(v); update('puntoLlegadaAccion', v); }}
            className="w-full border rounded p-2 text-sm mt-1"
          />
        </div>}
        <div>
          <label className="text-xs font-semibold text-slate-600">Unidad de Medida</label>
          <input
            type="text"
            defaultValue={accion.unidadMedidaAccion || ''}
            onBlur={(e) => update('unidadMedidaAccion', e.target.value)}
            className="w-full border rounded p-2 text-sm mt-1"
            placeholder="ej: capacitaciones, kg, %..."
          />
        </div>
      </div>

      {/* Ponderación + Responsable + Fecha */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label className="text-xs font-semibold text-slate-600">Ponderación (%)</label>
          <input
            ref={ponderacionRef}
            type="number" step="1" min={0} max={100}
            defaultValue={accion.ponderacion ?? 0}
            onBlur={(e) => { const v = parseFloat(e.target.value) || 0; if (ponderacionRef.current) ponderacionRef.current.value = String(v); update('ponderacion', v); }}
            className="w-full border rounded p-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-600">Responsable</label>
          <input
            type="text"
            defaultValue={accion.responsable}
            onBlur={(e) => update('responsable', e.target.value)}
            className="w-full border rounded p-2 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-600">Fecha de Implementación</label>
          <input
            type="date"
            defaultValue={accion.fechaImplementacion}
            onBlur={(e) => update('fechaImplementacion', e.target.value)}
            className="w-full border rounded p-2 text-sm mt-1"
          />
        </div>
      </div>

      {/* Tipo de Seguimiento */}
      <div>
        <label className="text-xs font-semibold text-slate-600">Tipo de Seguimiento</label>
        <select
          value={accion.tipoSeguimiento}
          onChange={(e) => onChange({ ...accion, tipoSeguimiento: e.target.value as TrackingOTGType, ...(e.target.value === 'margen_tolerable' && !accion.tolerance ? { tolerance: { recordingMode: 'puntual', currentValue: null } } : {}) })}
          className="w-full border rounded p-2 text-sm mt-1"
        >
          <option value="puntual">Puntual (valor directo)</option>
          <option value="mensual_sumatoria">Mensual Sumatoria (12 meses)</option>
          <option value="mensual_promedio">Mensual Promedio (12 meses)</option>
          <option value="mensual_checklist">Lista de Verificación Mensual</option>
          <option value="margen_tolerable">Margen tolerable</option>
        </select>
      </div>

      {accion.tipoSeguimiento === 'margen_tolerable' && <>
        <TolerableMarginFields value={accion.tolerance} onChange={config => update('tolerance', config)} labelPrefix="Tarea OTG" />
        <ObjectiveResultSummary metrics={calculateTolerableObjectiveResult(accion.puntoPartidaAccion, accion.tolerance)} unit={accion.unidadMedidaAccion || ''} title="Resultado de la tarea OTG" compact />
      </>}
      {/* Campos según tipo */}
      {accion.tipoSeguimiento === 'puntual' && (
        <div>
          <label className="text-xs font-semibold text-slate-600">Avance</label>
          <input
            type="number" step="any" min={0}
            defaultValue={accion.valorPuntual ?? 0}
            onBlur={(e) => update('valorPuntual', parseFloat(e.target.value) || 0)}
            className="w-full border rounded p-2 text-sm mt-1"
          />
        </div>
      )}

      {(accion.tipoSeguimiento === 'mensual_sumatoria' || accion.tipoSeguimiento === 'mensual_promedio') && (
        <div className="space-y-3">
          <label className="text-xs font-semibold text-slate-600 block">
            Valores Mensuales ({accion.tipoSeguimiento === 'mensual_sumatoria' ? 'Sumatoria' : 'Promedio'})
          </label>
          <div className="grid grid-cols-6 md:grid-cols-12 gap-1" translate="no">
            {MONTHS_SHORT.map((mes, idx) => (
              <div key={idx} className="text-center">
                <div className="text-xs text-slate-500 mb-1">{mes}</div>
                <input
                  type="number" step="any"
                  defaultValue={(accion.monthlyValues || Array(12).fill(0))[idx]}
                  onBlur={(e) => updateMonthly(idx, parseFloat(e.target.value) || 0)}
                  className="w-full border rounded p-1 text-xs text-center"
                />
              </div>
            ))}
          </div>
          <div className="text-sm text-slate-600 bg-blue-50 border border-blue-200 rounded p-2">
            {accion.tipoSeguimiento === 'mensual_sumatoria' ? (
              <>Total: <strong>{((accion.monthlyValues || Array(12).fill(0)).reduce((s: number, v: number) => s + (v || 0), 0)).toFixed(2)}{accion.unidadMedidaAccion ? ` ${accion.unidadMedidaAccion}` : ''}</strong></>
            ) : (
              <>Promedio: <strong>{(() => { const vals = accion.monthlyValues || Array(12).fill(0); const nz = vals.filter((v: number) => v !== 0); return nz.length > 0 ? (nz.reduce((s: number, v: number) => s + v, 0) / nz.length).toFixed(2) : '0.00'; })()}{accion.unidadMedidaAccion ? ` ${accion.unidadMedidaAccion}` : ''}</strong></>
            )}
          </div>
        </div>
      )}

      {accion.tipoSeguimiento === 'mensual_checklist' && (
        <div className="space-y-3">
          <label className="text-xs font-semibold text-slate-600 block">Lista de Verificación Mensual</label>
          <div className="flex gap-2 flex-wrap" translate="no">
            {MONTHS_SHORT.map((mes, idx) => {
              const checked = (accion.checklistValues || Array(12).fill(false))[idx];
              return (
                <div key={idx} className="flex flex-col items-center gap-1">
                  <button
                    type="button"
                    onClick={() => updateChecklist(idx, !checked)}
                    className={`w-9 h-9 rounded border-2 transition-all flex items-center justify-center text-sm font-bold cursor-pointer ${checked ? 'bg-green-500 border-green-600 text-white hover:bg-green-600' : 'bg-white border-gray-300 text-gray-600 hover:border-gray-400'}`}
                  >
                    {checked ? '✓' : ''}
                  </button>
                  <span className="text-xs text-slate-600 font-semibold">{mes}</span>
                </div>
              );
            })}
          </div>
          <div className="text-sm text-slate-600 bg-blue-50 border border-blue-200 rounded p-2">
            Meses cumplidos: <strong>{(accion.checklistValues || Array(12).fill(false)).filter(Boolean).length} / 12</strong>
          </div>
        </div>
      )}

      {/* % Completado + Eliminar */}
      <div className="flex items-center justify-between pt-2 border-t border-sky-200">
        <button
          onClick={onDelete}
          className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded transition-colors"
        >
          Eliminar
        </button>
        <div className="text-sm font-semibold">
          {accion.tipoSeguimiento === 'margen_tolerable' ? tolerableMarginStatusLabel(calculateTolerableMargin(accion.tolerance)) : <>% Completado: <span className="text-blue-700 font-bold">{formatObjectivePercent(pct)}</span></>}
        </div>
      </div>
    </div>
  );
}

// ─── Componente principal ────────────────────────────────────────────────────────────────
export default function ProcessRiskMatrix() {
  const [, setLocation] = useLocation();
  const searchParams = useSearch();
  const queryClient = useQueryClient();
  const companyId = getCompanyIdFromSession();
  const focusParams = useMemo(() => new URLSearchParams(searchParams), [searchParams]);
  const focusFodaRecordId = Number(focusParams.get('focusFodaRecordId'));
  const focusFodaRowId = focusParams.get('focusFodaRowId');
  const hasFocusFodaRowIndex = focusParams.has('focusFodaRowIndex');
  const focusFodaRowIndex = Number(focusParams.get('focusFodaRowIndex'));
  const [processId, setProcessId] = useState<number | null>(null);
  const [rows, setRows] = useState<MatrizFODARow[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isAutoSaving, setIsAutoSaving] = useState(false);
  const [isReturning, setIsReturning] = useState(false);
  const returningRef = useRef(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [expandedRows, setExpandedRows] = useState<Set<number>>(new Set());
  const initialLoadDoneRef = useRef(false);
  const skipInitialAutoSaveRef = useRef<MatrizFODARow[] | null>(null);
  const fodaSyncDoneRef = useRef(false);
  const savingRef = useRef(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMatrixSaveRef = useRef(false);
  // Navigation starts before blur-triggered renders; always flush the latest committed draft.
  const navigationDraftRef = useRef({ rows, processId });
  navigationDraftRef.current = { rows, processId };
  const focusedRowRef = useRef<string | null>(null);
  const narrativeDraftsRef = useRef<Record<number, ObjectiveNarratives>>({});
  const persistedRowIdsRef = useRef(new Set<string>());
  const failedNarrativeRowsRef = useRef(new Set<string>());
  const saveNarrativesMutation = trpc.processFODA.saveObjectiveNarratives.useMutation({
    onError: (_error, input) => {
      failedNarrativeRowsRef.current.add(`${input.processId}:${input.recordId ?? 'new'}:${input.rowId}`);
    },
    onSuccess: (_data, input) => {
      failedNarrativeRowsRef.current.delete(`${input.processId}:${input.recordId ?? 'new'}:${input.rowId}`);
    },
  });

  useEffect(() => {
    const queryProcessId = Number(new URLSearchParams(searchParams).get('processId'));
    const stored = queryProcessId || Number(localStorage.getItem('selectedProcessId'));
    if (stored > 0) setProcessId(stored);
  }, [searchParams]);

  const { data: processData, isError: isProcessError } = trpc.processMap.get.useQuery(
    { processId: processId || 0 },
    { enabled: processId !== null }
  );
  const processName = processData?.id === processId
    ? processData.name
    : isProcessError ? 'Nombre no disponible' : 'Cargando nombre del proceso...';

  const { data: fodaData } = trpc.processFODA.get.useQuery(
    { processId: processId || 0, recordId: focusFodaRecordId || undefined },
    { enabled: processId !== null }
  );

  // Sync FODA → OTG rows (after initial load, only once)
  useEffect(() => {
    if (!fodaData || !initialLoadDoneRef.current || fodaSyncDoneRef.current) return;
    fodaSyncDoneRef.current = true;
    try {
      const allFodaItems: Array<{ fodaElementId?: string; statement: string; type: FODAType; subprocess: string; policyObjectiveId?: number | null; policyObjective: string; policyObjectiveDescription?: string }> = [
        ...parseStoredFodaArray(fodaData.strengths).map((i: any) => ({ ...i, type: 'Fortaleza' as FODAType })),
        ...parseStoredFodaArray(fodaData.opportunities).map((i: any) => ({ ...i, type: 'Oportunidad' as FODAType })),
        ...parseStoredFodaArray(fodaData.weaknesses).map((i: any) => ({ ...i, type: 'Debilidad' as FODAType })),
        ...parseStoredFodaArray(fodaData.threats).map((i: any) => ({ ...i, type: 'Amenaza' as FODAType })),
      ];
      const fodaStatements = new Set(allFodaItems.map(i => i.statement).filter(Boolean));
      setRows(prev => {
        const existingStatements = new Set(prev.map(r => r.elemento).filter(Boolean));
        const toAdd: MatrizFODARow[] = allFodaItems
          .filter(i => i.statement && !existingStatements.has(i.statement))
          .map((item, idx) => ({
            id: Date.now() + idx,
            sourceFodaElementId: item.fodaElementId,
            subproceso: item.subprocess || '', policyObjectiveId: item.policyObjectiveId ?? null,
            policyObjectiveDescription: item.policyObjectiveDescription || '', objetivoPolitica: item.policyObjective || '',
            elemento: item.statement || '', foda: item.type, factor: 'Humano' as FactorType,
            consecuencia: '', sistemaGestion: 'Calidad' as SistemaGestionType,
            probabilidad: (item.type === 'Debilidad' || item.type === 'Amenaza') ? 'A' as ProbabilidadType : undefined,
            impacto: (item.type === 'Debilidad' || item.type === 'Amenaza') ? 1 as ImpactoType : undefined,
            accionATomar: '', planContingencia: '', planContinuidad: '', simulacro: '',
            comunicado: 'NO' as 'SI' | 'NO', partesInteresadas: '', evidencia: '',
            mejoraImplementada: 'NO' as 'SI' | 'NO', observacion: '', medioVerificacion: '',
            objetivoLogrado: 'NO' as 'SI' | 'NO',
          }));
        // Los OTG son evidencia histórica: un cambio o eliminación en FODA no los borra.
        if (toAdd.length === 0) return prev;
        return [...prev, ...toAdd];
      });
    } catch (e) { console.error('Error syncing FODA to OTG:', e); }
  }, [fodaData]);

  // Initial load
  useEffect(() => {
    if (fodaData && !initialLoadDoneRef.current) {
      try {
        let newRows: MatrizFODARow[] = [];
        const fodaLookup: Record<string, string> = {};
        try {
          const allFodaItems = [
            ...parseStoredFodaArray(fodaData.strengths),
            ...parseStoredFodaArray(fodaData.opportunities),
            ...parseStoredFodaArray(fodaData.weaknesses),
            ...parseStoredFodaArray(fodaData.threats),
          ];
          allFodaItems.forEach((item: any) => { if (item.statement && item.policyObjective) fodaLookup[item.statement] = item.policyObjective; });
        } catch (e) { console.error('Error building FODA lookup:', e); }

        if (fodaData.matrixData) {
          try {
            const parsed = JSON.parse(fodaData.matrixData);
            if (Array.isArray(parsed) && parsed.length > 0) {
              persistedRowIdsRef.current = new Set(parsed.map(row => String(row.id)));
              newRows = parsed.map((row: any) => {
                const pct = calcularPorcentajeAlcanzado(
                  (row as any).alcanzado,
                  (row as any).puntoPartida,
                  (row as any).puntoLlegada,
                );
                // Recalcular porcentajeCompletado de cada acción al cargar
                const accionesRecalculadas = (row.acciones || []).map((a: any) => ({
                  ...a,
                  porcentajeCompletado: calcularPorcentajeAccion(a as AccionOTG),
                }));
                return {
                  ...row,
                  acciones: accionesRecalculadas,
                  porcentajeCumplimiento: calcularPorcentajeOTG(accionesRecalculadas),
                  objetivoPolitica: row.objetivoPolitica || fodaLookup[row.elemento] || '',
                  ...(row.resultTrackingType === 'margen_tolerable' ? {} : {
                    porcentajeAlcanzadoOTG: pct,
                    mejoraImplementada: pct >= 100 ? 'SI' : 'NO',
                  }),
                };
              });
            }
          } catch (e) { console.error('Error parsing matrixData:', e); }
        }

        if (newRows.length === 0) {
          const strengths = parseStoredFodaArray(fodaData.strengths);
          const opportunities = parseStoredFodaArray(fodaData.opportunities);
          const weaknesses = parseStoredFodaArray(fodaData.weaknesses);
          const threats = parseStoredFodaArray(fodaData.threats);
          let id = 1;
          const addRows = (items: any[], type: FODAType) => {
            items.forEach((item) => {
              newRows.push({
                id, sourceFodaElementId: item.fodaElementId,
                subproceso: item.subprocess || '', policyObjectiveId: item.policyObjectiveId ?? null,
                policyObjectiveDescription: item.policyObjectiveDescription || '', objetivoPolitica: item.policyObjective || '',
                elemento: item.statement || '', foda: type, factor: 'Humano', consecuencia: '',
                sistemaGestion: 'Calidad',
                probabilidad: type === 'Debilidad' || type === 'Amenaza' ? 'A' : undefined,
                impacto: type === 'Debilidad' || type === 'Amenaza' ? 1 : undefined,
                accionATomar: '', planContingencia: '', planContinuidad: '', simulacro: '',
                comunicado: 'NO', partesInteresadas: '', evidencia: '',
                mejoraImplementada: 'NO', observacion: '', medioVerificacion: '', objetivoLogrado: 'NO',
              });
              id++;
            });
          };
          addRows(strengths, 'Fortaleza'); addRows(opportunities, 'Oportunidad');
          addRows(weaknesses, 'Debilidad'); addRows(threats, 'Amenaza');
        }
        // La carga solo normaliza la vista local. No debe regrabar registros
        // históricos por el simple hecho de abrir la matriz.
        skipInitialAutoSaveRef.current = newRows;
        setRows(newRows);
        initialLoadDoneRef.current = true;
      } catch (error) { console.error('Error loading FODA data:', error); }
    }
  }, [fodaData]);

  useEffect(() => {
    if ((!focusFodaRowId && !hasFocusFodaRowIndex) || !rows.length) return;
    const row = (focusFodaRowId ? rows.find(item => String(item.id) === focusFodaRowId) : undefined) || rows[focusFodaRowIndex];
    if (!row) return;
    const targetId = `foda-row-${encodeURIComponent(String(row.id))}`;
    if (focusedRowRef.current === targetId) return;
    focusedRowRef.current = targetId;
    setExpandedRows(current => new Set(current).add(row.id));
    window.setTimeout(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
  }, [rows, focusFodaRowId, focusFodaRowIndex, hasFocusFodaRowIndex]);

  // Indicadores
  const indicadores = useMemo<MatrizFODAIndicadores>(() => {
    const totalPlanificado = rows.length;
    // % Alcanzado OTG: promedio del porcentajeAlcanzadoOTG de cada fila
    const pctAlcanzadoOTG = totalPlanificado > 0
      ? Math.round(rows.reduce((sum, r) => sum + (r.resultTrackingType === 'margen_tolerable' ? calculateTolerableMargin(r.tolerance).compliancePercent ?? 0 : (r as any).porcentajeAlcanzadoOTG ?? 0), 0) / totalPlanificado)
      : 0;
    // % Alcanzado en Tareas: promedio del porcentajeCumplimiento (acciones ponderadas) de cada fila
    const pctAlcanzadoTareas = totalPlanificado > 0
      ? Math.round(rows.reduce((sum, r) => sum + (calcularPorcentajeOTG(r.acciones || [])), 0) / totalPlanificado)
      : 0;
    const totalAlcanzado = pctAlcanzadoOTG;
    const porcentajeComunicado = totalPlanificado > 0 ? Math.round((rows.filter((r) => r.comunicado === 'SI').length / totalPlanificado) * 100) : 0;
    const totalAlcanzadoCount = rows.filter((r) => r.mejoraImplementada === 'SI').length;
    const alcancePorSistema = {
      Calidad: { alcanzados: 0, total: 0, porcentaje: 0 },
      Ambiente: { alcanzados: 0, total: 0, porcentaje: 0 },
      SSO: { alcanzados: 0, total: 0, porcentaje: 0 },
      'Seguridad Física': { alcanzados: 0, total: 0, porcentaje: 0 },
      'Responsabilidad Social': { alcanzados: 0, total: 0, porcentaje: 0 },
      Otro: { alcanzados: 0, total: 0, porcentaje: 0 },
    };
    rows.forEach((row) => {
      const sistema = row.sistemaGestion || 'Calidad';
      if (alcancePorSistema[sistema as keyof typeof alcancePorSistema]) {
        alcancePorSistema[sistema as keyof typeof alcancePorSistema].total++;
        if (row.mejoraImplementada === 'SI') alcancePorSistema[sistema as keyof typeof alcancePorSistema].alcanzados++;
      }
    });
    Object.keys(alcancePorSistema).forEach((s) => {
      const k = s as keyof typeof alcancePorSistema;
      if (alcancePorSistema[k].total > 0) alcancePorSistema[k].porcentaje = Math.round((alcancePorSistema[k].alcanzados / alcancePorSistema[k].total) * 100);
    });
    return { totalPlanificado, totalAlcanzado, pctAlcanzadoOTG, pctAlcanzadoTareas, porcentajeComunicado, alcancePorSistema };
  }, [rows]);

  // Full saves omit narratives on existing rows; the server preserves those omitted keys.
  // Only a new row's explicitly edited drafts belong in matrix creation.
  const serializeMatrix = (currentRows: MatrizFODARow[]) => JSON.stringify(currentRows.map(row => {
    const { situacionInicial, resultadoEsperado, indicador, ...remaining } = row;
    return persistedRowIdsRef.current.has(String(row.id)) ? remaining : {
      ...remaining,
      ...editedObjectiveNarratives(narrativeDraftsRef.current[row.id] || {}, [...OBJECTIVE_NARRATIVE_KEYS]),
    };
  }));

  // Mutation — definida UNA vez, sin incluirla en deps del autosave
  const saveMatrixMutation = trpc.processFODA.saveMatrixData.useMutation({
    onSuccess: (_data, input) => {
      persistedRowIdsRef.current = new Set(JSON.parse(input.matrixData).map((row: MatrizFODARow) => String(row.id)));
      // This render enables dedicated narrative saving for rows just created in the matrix.
      setIsAutoSaving(false); setLastSaved(new Date());
    },
    onError: (error: any) => {
      setIsAutoSaving(false);
      pendingMatrixSaveRef.current = true;
      toast.error('Error guardando: ' + (error?.message || 'Error desconocido'));
    },
    onSettled: () => { savingRef.current = false; },
  });

  // Ref estable para mutate (evita incluir mutation en deps del useEffect)
  const mutateRef = useRef(saveMatrixMutation.mutate);
  useEffect(() => { mutateRef.current = saveMatrixMutation.mutate; });

  // Auto-save — solo depende de rows y processId
  useEffect(() => {
    if (!initialLoadDoneRef.current) return;
    if (skipInitialAutoSaveRef.current) {
      // Loading sets the ref before React commits newRows; skip both renders.
      if (rows === skipInitialAutoSaveRef.current) skipInitialAutoSaveRef.current = null;
      return;
    }
    pendingMatrixSaveRef.current = true;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (pendingMatrixSaveRef.current && rows.length > 0 && processId && !savingRef.current) {
        pendingMatrixSaveRef.current = false;
        savingRef.current = true;
        setIsAutoSaving(true);
        mutateRef.current({ processId, matrixData: serializeMatrix(rows) });
      }
    }, 1500);
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    };
  }, [rows, processId]);

  const flushBeforeNavigate = async (): Promise<boolean> => {
    const cancelDebounce = () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    };
    cancelDebounce();
    // Serialize behind an older matrix/narrative request instead of overwriting newer edits.
    if (!(await waitForNavigationMutations(queryClient))) return false;
    if (failedNarrativeRowsRef.current.size > 0) return false;
    while (pendingMatrixSaveRef.current) {
      cancelDebounce();
      const draft = navigationDraftRef.current;
      if (!draft.processId || !initialLoadDoneRef.current) return false;
      try {
        const matrixData = serializeMatrix(draft.rows);
        pendingMatrixSaveRef.current = false;
        savingRef.current = true;
        setIsAutoSaving(true);
        await saveMatrixMutation.mutateAsync({ processId: draft.processId, matrixData });
      } catch {
        pendingMatrixSaveRef.current = true;
        return false;
      }
    }
    return failedNarrativeRowsRef.current.size === 0;
  };

  const updateRow = (id: number, field: keyof MatrizFODARow, value: any) => {
    setRows(rows.map((row) => {
      if (row.id !== id) return row;
      const updated = { ...row, [field]: value };
      if ((field === 'probabilidad' || field === 'impacto') && updated.probabilidad && updated.impacto) {
        const riesgo = calcularNivelRiesgo(updated.probabilidad, updated.impacto);
        if (riesgo) { updated.nivelRiesgo = riesgo.nivelRiesgo; updated.estimacion = riesgo.estimacion; }
      }
      if ((field === 'probabilidadNueva' || field === 'impacto') && updated.probabilidadNueva && updated.impacto) {
        const riesgo = calcularNivelRiesgo(updated.probabilidadNueva, updated.impacto);
        if (riesgo) { updated.nivelRiesgoNuevo = riesgo.nivelRiesgo; updated.estimacionNueva = riesgo.estimacion; }
      }
      if (field === 'fechaFinalPrevista' && updated.fechaFinalPrevista) {
        const today = new Date();
        const finalDate = new Date(updated.fechaFinalPrevista);
        updated.diasRestantes = Math.ceil((finalDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      }
      // Recalcular mejoraImplementada automáticamente cuando cambia alcanzado/puntoLlegada/puntoPartida
      if (updated.resultTrackingType !== 'margen_tolerable' && (field === 'alcanzado' || field === 'puntoLlegada' || field === 'puntoPartida')) {
        const pct = calcularPorcentajeAlcanzado(
          field === 'alcanzado' ? value : (updated as any).alcanzado,
          field === 'puntoPartida' ? value : (updated as any).puntoPartida,
          field === 'puntoLlegada' ? value : (updated as any).puntoLlegada,
        );
        (updated as any).porcentajeAlcanzadoOTG = pct;
          if (pct >= 100) { updated.mejoraImplementada = 'SI'; } else { updated.mejoraImplementada = 'NO'; }
        // mejoraImplementada es 100% automático según el % alcanzado
      }
      return updated;
    }));
  };

  const addRow = () => {
    const newId = Math.max(...rows.map((r) => r.id), 0) + 1;
    setRows([...rows, {
      id: newId, subproceso: '', elemento: '', foda: 'Debilidad', factor: 'Humano',
      consecuencia: '', sistemaGestion: 'Calidad', probabilidad: 'A', impacto: 1,
      accionATomar: '', planContingencia: '', planContinuidad: '', simulacro: '',
      comunicado: 'NO', partesInteresadas: '', evidencia: '',
      mejoraImplementada: 'NO', observacion: '', medioVerificacion: '', objetivoLogrado: 'NO',
    }]);
  };

  const deleteRow = (id: number) => setRows(rows.filter((r) => r.id !== id));

  const updateAcciones = (rowId: number, acciones: AccionOTG[]) => {
    setRows(rows.map((row) => {
      if (row.id !== rowId) return row;
      return { ...row, acciones, porcentajeCumplimiento: calcularPorcentajeOTG(acciones) };
    }));
  };

  const addAccion = (rowId: number) => {
    const row = rows.find((r) => r.id === rowId);
    if (!row) return;
    const newAccion: AccionOTG = {
      id: crypto.randomUUID(), accion: '', ponderacion: 0, responsable: '',
      fechaImplementacion: '', tipoSeguimiento: 'puntual', valorPuntual: 0, porcentajeCompletado: 0,
    };
    updateAcciones(rowId, [...(row.acciones || []), newAccion]);
  };

  const toggleRowExpanded = (id: number) => {
    const newExpanded = new Set(expandedRows);
    if (newExpanded.has(id)) newExpanded.delete(id); else newExpanded.add(id);
    setExpandedRows(newExpanded);
  };

  const handleManualSave = () => {
  if (!processId) return;
    setIsSaving(true);
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = null;
    pendingMatrixSaveRef.current = false;
    saveMatrixMutation.mutate(
      { processId, matrixData: serializeMatrix(rows) },
      { onSuccess: () => { setIsSaving(false); toast.success('Guardado correctamente'); }, onError: () => setIsSaving(false) }
    );
  };

  const quickNavigation = (
    <ProcessQuickNavigation
      processId={processId}
      companyId={companyId}
      indicatorPanel="otg"
      beforeNavigate={flushBeforeNavigate}
    />
  );

  useAnnualExitGuard(flushBeforeNavigate);
  const handleBack = async () => {
    if (returningRef.current) return;
    returningRef.current = true;
    setIsReturning(true);
    try {
      if (await flushBeforeNavigate()) setLocation(getProcessCharacterizationHref(processId, companyId));
    } finally {
      returningRef.current = false;
      setIsReturning(false);
    }
  };
  if (!processId) {
    return (
      <div className="p-6">
        <div className="flex flex-wrap items-center gap-2 mb-6">{quickNavigation}</div>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3 text-slate-600"><AlertCircle size={20} /><p>Por favor, selecciona un proceso primero</p></div>
            <Button className="w-full mt-4" onClick={() => setLocation(getProcessCharacterizationHref(processId, companyId))}>Ir a Caracterización de Procesos</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6 bg-white min-h-screen">
      {/* Encabezado */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold text-blue-900">OTG - OBJETIVOS TÁCTICOS DE GESTIÓN</h1>
          <p className="text-slate-600 mt-2">Proceso: <strong>{processName}</strong></p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={handleManualSave} className="gap-2 bg-blue-600 hover:bg-blue-700" disabled={isSaving}>
            <Save size={16} />{isSaving ? 'Guardando...' : 'Guardar'}
          </Button>
          <Button onClick={() => { exportMatrizFODAToPDF(rows.map(row => ({ ...row, ...narrativeDraftsRef.current[row.id] })), processName); toast.success('PDF exportado'); }} className="gap-2 bg-green-600 hover:bg-green-700">
            <Download size={16} />Descargar Matriz
          </Button>
          {quickNavigation}
          <Button variant="outline" onClick={handleBack} disabled={isReturning} className="gap-2">
            <ArrowLeft size={16} />VOLVER
          </Button>
        </div>
      </div>

      {/* Indicadores */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card><CardContent className="pt-4"><p className="text-sm text-slate-600 break-words">Avance hacia las metas OTG (normalizado)</p><p className="text-2xl font-bold text-blue-600">{formatObjectivePercent((indicadores as any).pctAlcanzadoOTG ?? 0)}</p><p className="text-xs text-slate-500 mt-1">Promedio normalizado del avance a meta; para margen tolerable usa las mediciones dentro de límites. No es la variación del indicador.</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-sm text-slate-600">Avance de ejecución de tareas OTG</p><p className="text-2xl font-bold text-green-600">{formatObjectivePercent((indicadores as any).pctAlcanzadoTareas ?? 0)}</p><p className="text-xs text-slate-500 mt-1">Completar tareas no equivale a lograr el resultado numérico del OTG.</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-sm text-slate-600">% Comunicado</p><p className="text-2xl font-bold text-purple-600">{formatObjectivePercent(indicadores.porcentajeComunicado)}</p></CardContent></Card>
      </div>

      {/* Indicadores por sistema */}
      {Object.values(indicadores.alcancePorSistema).some((s) => s.total > 0) && (
        <Card>
          <CardContent className="pt-4">
            <p className="text-sm font-semibold text-slate-700 mb-3">Indicadores por Sistema de Gestión</p>
            <div className="grid grid-cols-1 md:grid-cols-6 gap-4">
              {Object.entries(indicadores.alcancePorSistema).map(([sistema, datos]) =>
                datos.total > 0 ? (
                  <div key={sistema} className="p-3 border rounded-lg bg-slate-50">
                    <p className="text-xs font-semibold text-slate-700 mb-1">{sistema}</p>
                    <p className="text-lg font-bold text-blue-600">{datos.alcanzados}/{datos.total}</p>
                    <p className={`text-sm font-bold ${datos.porcentaje >= 80 ? 'text-green-600' : datos.porcentaje >= 50 ? 'text-yellow-600' : 'text-red-600'}`}>{formatObjectivePercent(datos.porcentaje)}</p>
                  </div>
                ) : null
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Criterios de Riesgo */}
      <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs text-slate-600">
        <span className="font-semibold">Criterios de Riesgo:</span>
        <span className="ml-2">🔴 <strong>Crítico:</strong> A1-A5, B2-B5, C4-C5</span>
        <span className="ml-2">🟠 <strong>Alto:</strong> A2-A3, B1, B3-B4, C3, D5</span>
        <span className="ml-2">🟡 <strong>Medio:</strong> A4, B1, C1-C2, D3-D4, E5</span>
        <span className="ml-2">🟢 <strong>Bajo:</strong> C1, D1-D2, E1-E4</span>
      </div>

      {/* Filas OTG */}
      <div className="space-y-4">
        {rows.map((row) => {
          const isExpanded = expandedRows.has(row.id);
          const pctOTG = calcularPorcentajeOTG(row.acciones || []);
          // Read-only business metrics; never attach them to rows or historical percentages.
          const resultMetrics = calculateOtgResultMetrics(row);
          const isDA = row.foda === 'Debilidad' || row.foda === 'Amenaza';

          return (
            <Card
              key={row.id}
              id={`foda-row-${encodeURIComponent(String(row.id))}`}
              className={`border-l-4 border-l-blue-500 ${
                String(row.id) === focusFodaRowId ||
                (!focusFodaRowId && hasFocusFodaRowIndex && rows.indexOf(row) === focusFodaRowIndex)
                  ? 'ring-2 ring-blue-500 ring-offset-2'
                  : ''
              }`}
            >
              {/* Header colapsable */}
              <CardHeader className="pb-3">
                <div className="flex items-center gap-2">
                  {/* Botón basura — IZQUIERDA, lejos de la flecha */}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => { e.stopPropagation(); deleteRow(row.id); }}
                    className="text-red-600 hover:bg-red-50 shrink-0"
                    title="Eliminar OTG"
                  >
                    <Trash2 size={14} />
                  </Button>

                  {/* Área clickable para expandir/colapsar */}
                  <div
                    className="flex-1 min-w-0 cursor-pointer hover:bg-slate-50 rounded p-2 transition-colors"
                    onClick={() => toggleRowExpanded(row.id)}
                  >
                    <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-sm items-center">
                      <div className="md:col-span-2 font-semibold text-slate-900 truncate">
                        {row.accionATomar || row.elemento || `OTG #${row.id}`}
                      </div>
                      <div>
                        <span className={`font-semibold px-1.5 py-0.5 rounded text-white text-xs ${
                          row.foda === 'Fortaleza' ? 'bg-green-500' :
                          row.foda === 'Oportunidad' ? 'bg-blue-500' :
                          row.foda === 'Debilidad' ? 'bg-orange-500' : 'bg-red-500'
                        }`}>{row.foda}</span>
                      </div>
                      <div className="text-slate-600 text-xs font-semibold">{row.sistemaGestion}</div>
                      <div className="flex flex-wrap items-center gap-2 md:justify-end min-w-0">
                        <span className={`font-semibold text-xs ${row.mejoraImplementada === 'SI' ? 'text-green-600' : 'text-red-600'}`}>
                          {row.mejoraImplementada === 'SI' ? '✓ SI' : '✗ NO'}
                        </span>
                        <span className="text-xs font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded break-words" title="Resultado del OTG">{resultMetrics.tolerance ? tolerableMarginStatusLabel(resultMetrics.tolerance) : <>OTG: {formatObjectivePercent(resultMetrics.goalProgress)}</>}</span>
                        <span className="text-xs font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded" title="Avance de ejecución de tareas OTG">Tareas: {formatObjectivePercent(pctOTG)}</span>
                        {isExpanded ? <ChevronUp size={18} className="text-slate-500" /> : <ChevronDown size={18} className="text-slate-500" />}
                      </div>
                    </div>
                    {!isExpanded && <div className="min-w-0 mt-3 border-t border-slate-100 pt-3">
                      <ObjectiveResultSummary metrics={resultMetrics} unit={row.unidadMedida || ''} title="Resultado del OTG" compact />
                    </div>}
                  </div>
                </div>
              </CardHeader>

              {/* Contenido expandible */}
              {isExpanded && (
                <CardContent className="space-y-6 border-t pt-6">

                  {/* A. IDENTIFICACIÓN */}
                  <div>
                    <h3 className="font-semibold text-blue-900 mb-4">A. IDENTIFICACIÓN</h3>

                    {/* Subproceso + Objetivo de la Política */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Subproceso</label>
                        <input type="text" value={row.subproceso} onChange={(e) => updateRow(row.id, 'subproceso', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Objetivo de la Política</label>
                        <input type="text" value={row.objetivoPolitica || ''} readOnly className="w-full border rounded p-2 text-sm mt-1 bg-slate-50 text-slate-700" placeholder="—" />
                      </div>
                    </div>

                    {/* Elemento */}
                    <div className="mt-4">
                      <label className="text-xs font-semibold text-slate-600">Elemento (FODA)</label>
                      <input type="text" value={row.elemento} onChange={(e) => updateRow(row.id, 'elemento', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                    </div>

                    {/* FODA + Factor + Sistema — una sola línea */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
                      <div>
                        <label className="text-xs font-semibold text-slate-600">FODA</label>
                        <select value={row.foda} onChange={(e) => updateRow(row.id, 'foda', e.target.value as FODAType)} className="w-full border rounded p-2 text-sm mt-1">
                          <option value="Fortaleza">Fortaleza</option>
                          <option value="Oportunidad">Oportunidad</option>
                          <option value="Debilidad">Debilidad</option>
                          <option value="Amenaza">Amenaza</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Factor</label>
                        <select value={row.factor} onChange={(e) => updateRow(row.id, 'factor', e.target.value as FactorType)} className="w-full border rounded p-2 text-sm mt-1">
                          <option value="Humano">Humano</option>
                          <option value="Tecnológico">Tecnológico</option>
                          <option value="Natural">Natural</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Sistema de Gestión</label>
                        <select value={row.sistemaGestion} onChange={(e) => updateRow(row.id, 'sistemaGestion', e.target.value as SistemaGestionType)} className="w-full border rounded p-2 text-sm mt-1">
                          <option value="Calidad">Calidad</option>
                          <option value="Ambiente">Ambiente</option>
                          <option value="SSO">SSO</option>
                          <option value="Seguridad Física">{ETIQUETAS_SISTEMA_GESTION['Seguridad Física']}</option>
                          <option value="Responsabilidad Social">Responsabilidad Social</option>
                          <option value="Otro">Otro</option>
                        </select>
                        {row.sistemaGestion === 'Otro' && (
                          <input type="text" value={(row as any).otroSistemaGestion || ''} onChange={(e) => updateRow(row.id, 'otroSistemaGestion' as any, e.target.value)} placeholder="Especificar" className="w-full border rounded p-2 text-sm mt-2" />
                        )}
                      </div>
                    </div>

                    {/* Consecuencia — solo D/A */}
                    {isDA && (
                      <div className="mt-4">
                        <label className="text-xs font-semibold text-slate-600">Consecuencia de la Materialización</label>
                        <Textarea value={row.consecuencia} onChange={(e) => updateRow(row.id, 'consecuencia', e.target.value)} className="w-full text-sm min-h-[80px] mt-1" />
                      </div>
                    )}

                    {/* Objetivo Táctico de Gestión */}
                    <div className="mt-4">
                      <label className="text-xs font-semibold text-slate-600">Objetivo Táctico de Gestión</label>
                      <Textarea
                        value={row.accionATomar}
                        onChange={(e) => updateRow(row.id, 'accionATomar', e.target.value)}
                        className="w-full text-sm min-h-[70px] mt-1"
                        placeholder="Describe el objetivo táctico de gestión..."
                      />
                    </div>

                    <div className="mt-4">
                      <AutosavingObjectiveNarratives
                        initialValues={{ ...row, ...narrativeDraftsRef.current[row.id] }}
                        autosaveKey={`otg:${processId}:${fodaData?.id ?? 'new'}:${row.id}`}
                        save={persistedRowIdsRef.current.has(String(row.id)) ? patch => saveNarrativesMutation.mutateAsync({
                          processId, recordId: fodaData?.id, rowId: row.id, ...patch,
                        }) : undefined}
                        onChange={patch => {
                          narrativeDraftsRef.current[row.id] = { ...narrativeDraftsRef.current[row.id], ...patch };
                          // Existing rows do not touch rows/updateRow; new drafts join the normal creation save.
                          if (!persistedRowIdsRef.current.has(String(row.id))) setRows(current => [...current]);
                        }}
                      />
                    </div>

                    <div className="mt-4">
                      <label className="block text-xs font-semibold text-slate-600" htmlFor={`result-tracking-${row.id}`}>Tipo de seguimiento del resultado OTG</label>
                      <select id={`result-tracking-${row.id}`} className="mt-1 w-full rounded border p-2 text-sm" value={row.resultTrackingType || 'puntual'} onChange={e => updateRow(row.id, 'resultTrackingType', e.target.value)}>
                        <option value="puntual">Puntual (valor directo)</option><option value="margen_tolerable">Margen tolerable</option>
                      </select>
                    </div>
                    {row.resultTrackingType === 'margen_tolerable' && <div className="mt-4"><TolerableMarginFields value={row.tolerance} onChange={config => updateRow(row.id, 'tolerance', config)} labelPrefix="OTG" /></div>}
                    {/* Punto de Partida + Llegada + Unidad + Responsable */}
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-4">
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Punto de Partida</label>
                        <input
                          type="number" step="any"
                          value={(row as any).puntoPartida ?? ''}
                          onChange={(e) => updateRow(row.id, 'puntoPartida' as any, parseFloat(e.target.value) || 0)}
                          className="w-full border rounded p-2 text-sm mt-1"
                          placeholder="0"
                        />
                      </div>
                      {row.resultTrackingType !== 'margen_tolerable' && <div>
                        <label className="text-xs font-semibold text-slate-600">Meta (punto de llegada)</label>
                        <input
                          type="number" step="any"
                          value={(row as any).puntoLlegada ?? ''}
                          onChange={(e) => updateRow(row.id, 'puntoLlegada' as any, parseFloat(e.target.value) || 0)}
                          className="w-full border rounded p-2 text-sm mt-1"
                          placeholder="100"
                        />
                      </div>}
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Unidad de Medida</label>
                        <input
                          type="text"
                          value={(row as any).unidadMedida || ''}
                          onChange={(e) => updateRow(row.id, 'unidadMedida' as any, e.target.value)}
                          className="w-full border rounded p-2 text-sm mt-1"
                          placeholder="ej: %, kg, unidades..."
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-600">Responsable</label>
                        <input
                          type="text"
                          value={(row as any).responsableOTG || ''}
                          onChange={(e) => updateRow(row.id, 'responsableOTG' as any, e.target.value)}
                          className="w-full border rounded p-2 text-sm mt-1"
                          placeholder="Nombre del responsable"
                        />
                      </div>
                    </div>

                    {/* Captura intacta; el resumen deriva el resultado sin alterar el guardado. */}
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4">
                      {row.resultTrackingType !== 'margen_tolerable' && <div className="min-w-0">
                        <label className="text-xs font-semibold text-slate-600">Resultado actual</label>
                        <input
                          type="number" step="any"
                          value={(row as any).alcanzado ?? ''}
                          onChange={(e) => updateRow(row.id, 'alcanzado' as any, parseFloat(e.target.value) || 0)}
                          className="w-full border rounded p-2 text-sm mt-1"
                          placeholder="Valor del resultado actual"
                        />
                      </div>}
                      <div className={`${row.resultTrackingType === 'margen_tolerable' ? 'lg:col-span-3' : 'lg:col-span-2'} min-w-0 border border-slate-200 rounded-lg p-3 sm:p-4 bg-slate-50`}>
                        <ObjectiveResultSummary metrics={resultMetrics} unit={row.unidadMedida || ''} title="Resultado del OTG" />
                      </div>
                    </div>

                    {/* Fechas planificación — solo para F/O (en D/A van en la sección de acciones) */}
                    {!isDA && (
                      <div className="grid grid-cols-2 gap-4 mt-4">
                        <div>
                          <label className="text-xs font-semibold text-slate-600">Fecha de Planificación de la Mejora</label>
                          <input type="date" value={row.fechaInicial || ''} onChange={(e) => updateRow(row.id, 'fechaInicial', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                        </div>
                        <div>
                          <label className="text-xs font-semibold text-slate-600">Fecha Final Prevista</label>
                          <input type="date" value={row.fechaFinalPrevista || ''} onChange={(e) => updateRow(row.id, 'fechaFinalPrevista', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                        </div>
                      </div>
                    )}
                    {!isDA && row.diasRestantes !== undefined && (
                      <div className={`p-2 rounded text-sm font-semibold text-center mt-2 ${row.diasRestantes >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                        A tiempo: {row.diasRestantes} días {row.diasRestantes >= 0 ? 'restantes' : 'pasados'}
                      </div>
                    )}

                    {/* Acciones OTG — Fortalezas y Oportunidades (sin título de sección) */}
                    {!isDA && (
                      <div className="mt-6 space-y-3">
                        {(row.acciones || []).map((accion) => (
                          <AccionOTGRow
                            key={accion.id}
                            accion={accion}
                            onChange={(updated) => {
                              const newAcciones = (row.acciones || []).map((a) => a.id === updated.id ? updated : a);
                              updateAcciones(row.id, newAcciones);
                            }}
                            onDelete={() => {
                              const newAcciones = (row.acciones || []).filter((a) => a.id !== accion.id);
                              updateAcciones(row.id, newAcciones);
                            }}
                          />
                        ))}
                        <button
                          onClick={() => addAccion(row.id)}
                          className="w-full py-2 px-4 bg-sky-500 hover:bg-sky-600 text-white text-sm font-semibold rounded transition-colors flex items-center justify-center gap-2"
                        >
                          <Plus size={14} />Agregar nueva tarea
                        </button>
                        {(row.acciones || []).length > 0 && (
                          <div className="text-right text-sm font-semibold text-blue-700 bg-blue-50 p-2 rounded">
                            Avance de ejecución de tareas OTG: <span className="text-lg">{formatObjectivePercent(calcularPorcentajeOTG(row.acciones || []))}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* ─── DEBILIDADES Y AMENAZAS ─── */}
                  {isDA && (
                    <>
                      {/* (sin título) OTG — fechas y acciones */}
                      <div>
                        {/* Fechas planificación */}
                        <div className="grid grid-cols-2 gap-4 mb-4">
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Fecha de Planificación de la Mejora</label>
                            <input type="date" value={row.fechaInicial || ''} onChange={(e) => updateRow(row.id, 'fechaInicial', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Fecha Final Prevista</label>
                            <input type="date" value={row.fechaFinalPrevista || ''} onChange={(e) => updateRow(row.id, 'fechaFinalPrevista', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                          </div>
                        </div>
                        {row.diasRestantes !== undefined && (
                          <div className={`p-2 rounded text-sm font-semibold text-center mb-4 ${row.diasRestantes >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                            A tiempo: {row.diasRestantes} días {row.diasRestantes >= 0 ? 'restantes' : 'pasados'}
                          </div>
                        )}

                        {/* Acciones OTG */}
                        <div className="space-y-3">
                          {(row.acciones || []).map((accion) => (
                            <AccionOTGRow
                              key={accion.id}
                              accion={accion}
                              onChange={(updated) => {
                                const newAcciones = (row.acciones || []).map((a) => a.id === updated.id ? updated : a);
                                updateAcciones(row.id, newAcciones);
                              }}
                              onDelete={() => {
                                const newAcciones = (row.acciones || []).filter((a) => a.id !== accion.id);
                                updateAcciones(row.id, newAcciones);
                              }}
                            />
                          ))}
                          <button
                            onClick={() => addAccion(row.id)}
                            className="w-full py-2 px-4 bg-sky-500 hover:bg-sky-600 text-white text-sm font-semibold rounded transition-colors flex items-center justify-center gap-2"
                          >
                            <Plus size={14} />Agregar nueva tarea
                          </button>
                          {(row.acciones || []).length > 0 && (
                            <div className="text-right text-sm font-semibold text-blue-700 bg-blue-50 p-2 rounded">
                              Avance de ejecución de tareas OTG: <span className="text-lg">{formatObjectivePercent(calcularPorcentajeOTG(row.acciones || []))}</span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* B. VALORACIÓN DE DEBILIDADES Y AMENAZAS */}
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-4">B. VALORACIÓN DE DEBILIDADES Y AMENAZAS</h3>
                        <div className="grid grid-cols-3 gap-4">
                          <div>
                            <ProbabilityGuide />
                            <select value={row.probabilidad || 'A'} onChange={(e) => updateRow(row.id, 'probabilidad', e.target.value as ProbabilidadType)} className="w-full border rounded p-2 text-sm mt-1" translate="no">
                              {ESCALA_PROBABILIDAD.map((scale) => <option key={scale.value} value={scale.value}>{scale.value} — {scale.nombre}</option>)}
                            </select>
                          </div>
                          <div>
                            <ImpactGuide />
                            <select value={row.impacto || 1} onChange={(e) => updateRow(row.id, 'impacto', parseInt(e.target.value) as ImpactoType)} className="w-full border rounded p-2 text-sm mt-1">
                              {ESCALA_IMPACTO.map((scale) => <option key={scale.value} value={scale.value}>{describirImpacto(scale.value)}</option>)}
                            </select>
                          </div>
                          <div>
                            <RiskMatrixGuide probabilidad={row.probabilidad} impacto={row.impacto} estimacion={row.estimacion} />
                            <div className={`w-full border rounded p-2 text-sm font-semibold text-center mt-1 ${riskBadgeClass(row.estimacion)}`}>{visibleRiskLevel(row.nivelRiesgo, row.estimacion)}</div>
                          </div>
                        </div>
                      </div>

                      {/* C. PLANES Y SIMULACROS */}
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-4">C. PLANES Y SIMULACROS</h3>
                        <div className="space-y-4">
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Plan de Contingencia</label>
                            <Textarea value={row.planContingencia} onChange={(e) => updateRow(row.id, 'planContingencia', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Plan de Continuidad del Negocio</label>
                            <Textarea value={row.planContinuidad} onChange={(e) => updateRow(row.id, 'planContinuidad', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Simulacro</label>
                            <Textarea value={row.simulacro} onChange={(e) => updateRow(row.id, 'simulacro', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                        </div>
                      </div>

                      {/* D. COMUNICACIÓN */}
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-4">D. COMUNICACIÓN DE ELEMENTOS DEL FODA</h3>
                        <div className="space-y-4">
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Comunicado</label>
                            <select value={row.comunicado} onChange={(e) => updateRow(row.id, 'comunicado', e.target.value as 'SI' | 'NO')} className={`w-full border rounded p-2 text-sm font-semibold mt-1 ${row.comunicado === 'SI' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              <option value="SI">SI</option><option value="NO">NO</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Partes Interesadas Comunicadas</label>
                            <Textarea value={row.partesInteresadas} onChange={(e) => updateRow(row.id, 'partesInteresadas', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Evidencia</label>
                            <Textarea value={row.evidencia} onChange={(e) => updateRow(row.id, 'evidencia', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                        </div>
                      </div>

                      {/* E. SEGUIMIENTO Y REEVALUACIÓN */}
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-4">E. SEGUIMIENTO Y REEVALUACIÓN</h3>
                        <div className="space-y-4">
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Implantada la Mejora</label>
                            <select value={row.mejoraImplementada} onChange={(e) => updateRow(row.id, 'mejoraImplementada', e.target.value as 'SI' | 'NO')} className={`w-full border rounded p-2 text-sm font-semibold mt-1 ${row.mejoraImplementada === 'SI' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              <option value="SI">SI</option><option value="NO">NO</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Observación</label>
                            <Textarea value={row.observacion} onChange={(e) => updateRow(row.id, 'observacion', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Medio de Verificación</label>
                            <Textarea value={row.medioVerificacion} onChange={(e) => updateRow(row.id, 'medioVerificacion', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Fecha de Implementación</label>
                            <input type="date" value={row.fechaImplementacion || ''} onChange={(e) => updateRow(row.id, 'fechaImplementacion', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Implementación Cumplió su Objetivo</label>
                            <select value={row.objetivoLogrado} onChange={(e) => updateRow(row.id, 'objetivoLogrado', e.target.value as 'SI' | 'NO')} className={`w-full border rounded p-2 text-sm font-semibold mt-1 ${row.objetivoLogrado === 'SI' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              <option value="SI">SI</option><option value="NO">NO</option>
                            </select>
                          </div>

                          {/* Reevaluación */}
                          <div className="border-t pt-4">
                            <h4 className="font-semibold text-slate-700 mb-3">Reevaluación de Riesgo</h4>
                            <div className="grid grid-cols-3 gap-4">
                              <div>
                                <ProbabilityGuide label="Probabilidad nueva (A–E)" />
                                <select value={row.probabilidadNueva || row.probabilidad || 'A'} onChange={(e) => updateRow(row.id, 'probabilidadNueva', e.target.value as ProbabilidadType)} className="w-full border rounded p-2 text-sm mt-1" translate="no">
                                  {ESCALA_PROBABILIDAD.map((scale) => <option key={scale.value} value={scale.value}>{scale.value} — {scale.nombre}</option>)}
                                </select>
                              </div>
                              <div>
                                <ImpactGuide label="Impacto (sin cambios)" />
                                <div className="w-full border rounded p-2 text-sm bg-slate-100 text-slate-700 font-semibold mt-1">{describirImpacto(row.impacto)}</div>
                              </div>
                              <div>
                                <RiskMatrixGuide probabilidad={row.probabilidadNueva || row.probabilidad} impacto={row.impacto} estimacion={row.estimacionNueva} label="Nuevo Nivel de Riesgo" />
                                <div className={`w-full border rounded p-2 text-sm font-semibold text-center mt-1 ${riskBadgeClass(row.estimacionNueva)}`}>{visibleRiskLevel(row.nivelRiesgoNuevo, row.estimacionNueva)}</div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                  {/* Secciones para FORTALEZAS Y OPORTUNIDADES */}
                  {!isDA && (
                    <>
                      {/* B. COMUNICACIÓN */}
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-4">B. COMUNICACIÓN DE ELEMENTOS DEL FODA</h3>
                        <div className="space-y-4">
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Comunicado</label>
                            <select value={row.comunicado} onChange={(e) => updateRow(row.id, 'comunicado', e.target.value as 'SI' | 'NO')} className={`w-full border rounded p-2 text-sm font-semibold mt-1 ${row.comunicado === 'SI' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              <option value="SI">SI</option><option value="NO">NO</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Partes Interesadas Comunicadas</label>
                            <Textarea value={row.partesInteresadas} onChange={(e) => updateRow(row.id, 'partesInteresadas', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Evidencia</label>
                            <Textarea value={row.evidencia} onChange={(e) => updateRow(row.id, 'evidencia', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                        </div>
                      </div>

                      {/* C. SEGUIMIENTO */}
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-4">C. SEGUIMIENTO Y REEVALUACIÓN</h3>
                        <div className="space-y-4">
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Implantada la Mejora</label>
                            <select value={row.mejoraImplementada} onChange={(e) => updateRow(row.id, 'mejoraImplementada', e.target.value as 'SI' | 'NO')} className={`w-full border rounded p-2 text-sm font-semibold mt-1 ${row.mejoraImplementada === 'SI' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              <option value="SI">SI</option><option value="NO">NO</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Observación</label>
                            <Textarea value={row.observacion} onChange={(e) => updateRow(row.id, 'observacion', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Medio de Verificación</label>
                            <Textarea value={row.medioVerificacion} onChange={(e) => updateRow(row.id, 'medioVerificacion', e.target.value)} className="w-full text-sm min-h-[60px] mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Fecha de Implementación</label>
                            <input type="date" value={row.fechaImplementacion || ''} onChange={(e) => updateRow(row.id, 'fechaImplementacion', e.target.value)} className="w-full border rounded p-2 text-sm mt-1" />
                          </div>
                          <div>
                            <label className="text-xs font-semibold text-slate-600">Implementación Cumplió su Objetivo</label>
                            <select value={row.objetivoLogrado} onChange={(e) => updateRow(row.id, 'objetivoLogrado', e.target.value as 'SI' | 'NO')} className={`w-full border rounded p-2 text-sm font-semibold mt-1 ${row.objetivoLogrado === 'SI' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                              <option value="SI">SI</option><option value="NO">NO</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                </CardContent>
              )}
            </Card>
          );
        })}
      </div>

      {/* Botón Agregar OTG */}
      <Button onClick={addRow} className="gap-2">
        <Plus size={16} />Agregar OTG
      </Button>

      {/* Exportar + estado guardado */}
      <div className="flex gap-2 mt-6 items-center">
        <Button
          onClick={() => {
            const exportData = rows.map(row => ({
              id: row.id, enunciado: row.elemento || '', tipo: row.foda as any,
              sistemaGestion: String(row.sistemaGestion || ''), probabilidad: String(row.probabilidad || ''),
              impacto: String(row.impacto || ''), nivelRiesgo: String(row.nivelRiesgo || ''), evaluacion: '',
            }));
            exportRiskMatrixToPDF(exportData, processName);
            toast.success('PDF exportado correctamente');
          }}
          className="gap-2 bg-green-600 hover:bg-green-700"
          size="lg"
        >
          <Download size={20} />Exportar a PDF
        </Button>
        {isAutoSaving && <span className="text-xs text-slate-400 ml-2">Guardando...</span>}
        {lastSaved && !isAutoSaving && (
          <div className="text-xs text-slate-500 ml-auto">Guardado: {lastSaved.toLocaleTimeString('es-ES')}</div>
        )}
      </div>
    </div>
  );
}
