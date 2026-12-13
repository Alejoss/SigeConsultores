import { describe, expect, it } from 'vitest';
import { exactOtgSnapshot, parseOtgMatrix, plannedOtgActions, resetOtgExecution } from '../annual/otgActivities';
import { annualActivityIdentity, mergeAnnualAlertActivities } from '../annual/alertIdentity';

const task = (id = 'task-a') => ({ id, accion: 'Preparar informe', responsable: 'Responsable ficticio', fechaImplementacion: '2027-04-01', ponderacion: 60, tipoSeguimiento: 'puntual', puntoPartidaAccion: 10, puntoLlegadaAccion: 100, valorPuntual: 90, porcentajeCompletado: 90, monthlyValues: [90], checklistValues: [true], unknownField: { keep: true }, tolerance: { lowerLimit: -20, upperLimit: 20, idealValue: 0, recordingMode: 'mensual', currentValue: 14, monthlyValues: [14] } });
const row = () => ({ id: 11, elemento: 'Conocimiento', accionATomar: 'Preservar conocimiento', fechaFinalPrevista: '2027-06-01', objetivoTactico: 'Conservar la gestión', situacionInicial: 'Texto intacto', resultadoEsperado: 'Otro texto intacto', indicador: 'Porcentaje documentado', puntoPartida: 10, puntoLlegada: 100, alcanzado: 90, porcentajeAlcanzadoOTG: 90, porcentajeCumplimiento: 90, mejoraImplementada: 'SI', objetivoLogrado: 'SI', observacion: 'Ejecución anterior', evidencia: 'Evidencia anterior', medioVerificacion: 'Registro anterior', fechaImplementacion: '2026-11-30', acciones: [task(), task('task-b')] });
const nav = { fodaRecordId: 31, fodaRowId: 11, fodaRowIndex: 0, fodaActionId: 'task-a', fodaActionIndex: 0 };
const record = () => ({ id: 31, processId: 51, matrixData: JSON.stringify([row()]) });

describe('tareas OTG: aprobación exacta y conservación del año de origen', () => {
  it('vincula workspace, registro, fila y tarea sin incorporar sus hermanas', () => {
    const source = record();
    const snapshot = exactOtgSnapshot(42, source, nav);
    expect(snapshot).toMatchObject({ version: 1, sourceWorkspaceId: 42, recordId: 31, rowIndex: 0, row: { id: 11, acciones: [task()] } });
    expect(snapshot.row.acciones).toHaveLength(1);
    expect(source).toEqual(record());
  });
  it('una decisión general no autoriza tareas anidadas', () => {
    const snapshot = exactOtgSnapshot(42, record(), { fodaRecordId: 31, fodaRowId: 11, fodaRowIndex: 0 });
    expect(snapshot.row.acciones).toEqual([]);
    expect(snapshot.row.objetivoTactico).toBe(row().objetivoTactico);
  });
  it('detecta cambios de tarea, de definición y de workspace sin depender de updatedAt', () => {
    const before = exactOtgSnapshot(42, record(), nav);
    const changed = row(); changed.acciones[0].responsable = 'Otra persona';
    expect(exactOtgSnapshot(42, { id: 31, matrixData: [changed] }, nav)).not.toEqual(before);
    changed.objetivoTactico = 'Otra definición';
    expect(exactOtgSnapshot(42, { id: 31, matrixData: [changed] }, nav)).not.toEqual(before);
    expect(exactOtgSnapshot(43, record(), nav)).not.toEqual(before);
  });
  it.each([
    { ...nav, fodaRecordId: 32 }, { ...nav, fodaRowId: 12 }, { ...nav, fodaRowIndex: 1 },
    { ...nav, fodaActionId: 'missing' }, { ...nav, fodaActionIndex: 1 }, { ...nav, fodaActionIndex: undefined },
  ])('rechaza una identidad o índice diferente: %j', invalid => {
    expect(() => exactOtgSnapshot(42, record(), invalid)).toThrow(/identidad/);
  });
  it('rechaza IDs duplicados de fila y tarea en lugar de seleccionar la primera', () => {
    expect(() => parseOtgMatrix([row(), row()])).toThrow(/identidad única/);
    const duplicate = row(); duplicate.acciones[1].id = 'task-a';
    expect(() => parseOtgMatrix([duplicate])).toThrow(/identidad única/);
  });
  it('rechaza tareas reales sin fecha y JSON inválido, pero ignora borradores vacíos identificados', () => {
    const undated = row(); undated.acciones[0].fechaImplementacion = '';
    expect(() => parseOtgMatrix([undated])).toThrow(/fecha planificada válida/);
    expect(() => parseOtgMatrix('{invalid')).toThrow(/formato válido/);
    expect(() => parseOtgMatrix([{ id: 11, acciones: [null] }])).toThrow(/formato válido/);
    expect(plannedOtgActions({ id: 11, acciones: [{ id: 'draft', accion: '', fechaImplementacion: '' }] })).toEqual([]);
  });
  it('reinicia solo ejecución de fila y conserva definiciones, fechas planificadas y fuente', () => {
    const source = row(); const reset = resetOtgExecution(source);
    expect(reset).toMatchObject({ id: 11, situacionInicial: 'Texto intacto', resultadoEsperado: 'Otro texto intacto', indicador: 'Porcentaje documentado', puntoPartida: 10, puntoLlegada: 100, fechaFinalPrevista: '2027-06-01', alcanzado: null, porcentajeAlcanzadoOTG: 0, porcentajeCumplimiento: 0, mejoraImplementada: 'NO', objetivoLogrado: 'NO', observacion: '', evidencia: '', medioVerificacion: '', fechaImplementacion: '', acciones: [] });
    expect(source).toEqual(row());
  });
  it('reinicia puntual, mensual y tolerancia sin tocar metas, IDs, responsables ni fecha planificada de tarea', () => {
    const source = task(); const reset = resetOtgExecution(source, true);
    expect(reset).toMatchObject({ id: 'task-a', accion: 'Preparar informe', responsable: 'Responsable ficticio', fechaImplementacion: '2027-04-01', ponderacion: 60, puntoLlegadaAccion: 100, valorPuntual: null, porcentajeCompletado: 0, monthlyValues: [], checklistValues: [], unknownField: { keep: true }, tolerance: { lowerLimit: -20, upperLimit: 20, idealValue: 0, recordingMode: 'mensual', currentValue: null, monthlyValues: [] } });
    expect(source).toEqual(task());
  });
  it('no fusiona tareas distintas ni las confunde con la acción general del OTG', () => {
    const first: any = { id: 'a', type: 'foda', navigation: { destination: 'foda', ...nav }, badge: 'OTG' };
    const second = { ...first, id: 'b', navigation: { ...first.navigation, fodaActionId: 'task-b', fodaActionIndex: 1 } };
    const parent = { ...first, id: 'parent', navigation: { ...first.navigation, fodaActionId: undefined, fodaActionIndex: undefined } };
    expect(new Set([first, second, parent].map(annualActivityIdentity)).size).toBe(3);
    expect(mergeAnnualAlertActivities([first, second, parent].map(activity => ({ year: 2027, activity })))).toHaveLength(3);
  });
});
