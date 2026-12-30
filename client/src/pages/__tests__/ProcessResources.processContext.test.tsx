// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProcessResources from '../ProcessResources';

vi.stubGlobal('React', React);
const mocks = vi.hoisted(() => ({
  names: {} as Record<number, any>,
  nameError: false,
  getName: vi.fn(),
  getCharacterization: vi.fn(),
  getParticipants: vi.fn(),
  getResources: vi.fn(),
  mutation: vi.fn(),
  navigate: vi.fn(),
  exportPDF: vi.fn(),
  participants: [] as any[],
  resources: [] as any[],
  participantsLoading: undefined as boolean | undefined,
  participantsError: undefined as boolean | undefined,
}));
vi.mock('wouter', () => ({ useLocation: () => ['/process-resources', mocks.navigate] }));
vi.mock('@/components/DashboardLayout', () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/_core/hooks/useManagerAuth', () => ({ useManagerAuth: () => ({ isManagerLogin: true }) }));
vi.mock('@/contexts/ProcessLeaderAuthContext', () => ({ useProcessLeaderAuth: () => ({ session: null }) }));
vi.mock('@/lib/exportResourcesToPDF', () => ({ exportResourcesToPDF: mocks.exportPDF }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/trpc', () => ({ trpc: {
  useUtils: () => ({ processResources: { list: { invalidate: vi.fn() } } }),
  processMap: { get: { useQuery: (input: any, options: any) => {
    mocks.getName(input, options);
    return { data: options.enabled ? mocks.names[input.processId] : undefined, isError: mocks.nameError };
  } } },
  processCharacterization: { getByProcessId: { useQuery: (input: any, options: any) => {
    mocks.getCharacterization(input, options);
    return { data: options.enabled ? { id: input.processId + 100, processId: input.processId } : undefined };
  } } },
  processParticipants: { list: { useQuery: (input: any, options: any) => {
    mocks.getParticipants(input, options);
    return {
      data: options.enabled ? mocks.participants : [],
      isLoading: mocks.participantsLoading,
      isError: mocks.participantsError,
    };
  } } },
  processResources: {
    list: { useQuery: (input: any, options: any) => {
      mocks.getResources(input, options);
      return { data: options.enabled ? mocks.resources : [], isLoading: false };
    } },
    create: { useMutation: () => ({ mutateAsync: mocks.mutation, isPending: false }) },
    update: { useMutation: () => ({ mutateAsync: mocks.mutation, isPending: false }) },
    delete: { useMutation: () => ({ mutateAsync: mocks.mutation, isPending: false }) },
  },
} }));
const COMPANY = 990001;
const CACHED_NAME = 'Nombre cacheado de otra área';
function route(processId = 990011) {
  window.history.replaceState({}, '', `/process-resources?companyId=${COMPANY}&processId=${processId}`);
}
function title() { return screen.getByText(/^Proceso:/, { selector: 'p' }).textContent; }
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('selectedCompanyId', '990999');
  localStorage.setItem('selectedProcessId', '990099');
  localStorage.setItem('selectedProcessName', CACHED_NAME);
  mocks.nameError = false;
  mocks.participantsLoading = undefined;
  mocks.participantsError = undefined;
  mocks.names = { 990011: { id: 990011, companyId: COMPANY, name: 'Finanzas de prueba' } };
  mocks.participants = [{ id: 990101, position: 'Contador de prueba' }];
  mocks.resources = [{ id: 990201, participantId: 990101, resourceName: 'Equipo de prueba', resourceElements: 'Texto existente\nSegunda línea intacta' }];
  route();
});
afterEach(cleanup);

describe('Recursos: título del proceso autorizado sin alterar datos', () => {
  it.each([
    [990011, 'Finanzas de prueba'],
    [990012, 'Operaciones de prueba'],
    [990013, 'Producción de prueba'],
  ])('resuelve el título del proceso de la URL %s y no usa el nombre cacheado', (id, name) => {
    route(id);
    mocks.names = { [id]: { id, companyId: COMPANY, name } };
    const before = JSON.stringify({ participants: mocks.participants, resources: mocks.resources });
    render(<ProcessResources />);
    expect(title()).toBe(`Proceso: ${name}`);
    expect(screen.queryByText(CACHED_NAME)).toBeNull();
    expect(screen.getByText('Contador de prueba')).toBeTruthy();
    const enabled = mocks.getName.mock.calls.filter(([, options]) => options.enabled);
    expect(enabled.length).toBeGreaterThan(0);
    expect(enabled.every(([input]) => input.processId === id)).toBe(true);
    expect(mocks.getParticipants.mock.calls.filter(([, o]) => o.enabled)
      .every(([input]) => input.companyId === COMPANY && input.processCharacterizationId === id + 100)).toBe(true);
    expect(JSON.stringify({ participants: mocks.participants, resources: mocks.resources })).toBe(before);
    expect(localStorage.getItem('selectedProcessName')).toBe(CACHED_NAME);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('usa el nombre correcto en el PDF y conserva los datos de los recursos', () => {
    const before = JSON.stringify(mocks.resources);
    render(<ProcessResources />);
    fireEvent.click(screen.getByRole('button', { name: 'EXPORTAR RECURSOS' }));
    expect(mocks.exportPDF).toHaveBeenCalledWith([{ participant: mocks.participants[0], resources: mocks.resources }], 'Finanzas de prueba');
    fireEvent.click(screen.getByText('Contador de prueba'));
    expect(screen.getByText('Equipo de prueba')).toBeTruthy();
    expect(screen.getByText(/Texto existente/).textContent).toBe('Texto existente\nSegunda línea intacta');
    expect(JSON.stringify(mocks.resources)).toBe(before);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('muestra referencias históricas separadas, literalmente y sin mutaciones ni puestos nuevos', () => {
    const activeResource = mocks.resources[0];
    const historicalResource = {
      id: 990202,
      participantId: 990999,
      participant: 'Contador de prueba',
      resourceName: 'Recurso histórico íntegro',
      resourceElements: 'Primera línea histórica\nSegunda línea histórica',
    };
    mocks.resources = [activeResource, historicalResource];
    const before = JSON.stringify({ participants: mocks.participants, resources: mocks.resources });

    render(<ProcessResources />);

    expect(screen.getByText('Recursos con referencia a un puesto no disponible')).toBeTruthy();
    expect(screen.getByText('990202')).toBeTruthy();
    expect(screen.getByText('990999')).toBeTruthy();
    expect(screen.getByText('Recurso histórico íntegro')).toBeTruthy();
    expect(screen.getByText(/Primera línea histórica/).textContent).toBe('Primera línea histórica\nSegunda línea histórica');
    expect(screen.getByText('Etiqueta almacenada (histórica): Contador de prueba')).toBeTruthy();
    expect(JSON.stringify({ participants: mocks.participants, resources: mocks.resources })).toBe(before);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('conserva recursos visibles y exportables sin crear puestos cuando el catálogo actual está vacío', () => {
    mocks.participants = [];
    mocks.resources = [{id: 990202, participantId: 990999, participant: 'Etiqueta antigua', resourceName: 'Histórico sin puestos', resourceElements: 'Uno\nDos'}];
    render(<ProcessResources />);
    expect(screen.getByText('Histórico sin puestos')).toBeTruthy();
    expect(screen.getByText('Etiqueta almacenada (histórica): Etiqueta antigua')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Agregar Recurso'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Editar'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Eliminar'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'EXPORTAR RECURSOS'}));
    expect(mocks.exportPDF).toHaveBeenCalledWith([], 'Finanzas de prueba', mocks.resources);
    expect(mocks.participants).toEqual([]); expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('no clasifica históricos durante loading o error de participantes y deshabilita PDF', () => {
    mocks.resources = [
      ...mocks.resources,
      { id: 990202, participantId: 990999, resourceName: 'No clasificar', resourceElements: 'Aún no confirmado' },
    ];
    mocks.participantsLoading = true;
    const loadingView = render(<ProcessResources />);
    expect(screen.queryByText('Recursos con referencia a un puesto no disponible')).toBeNull();
    expect(screen.getByText('Confirmando participantes actuales...')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'EXPORTAR RECURSOS' }) as HTMLButtonElement).disabled).toBe(true);
    loadingView.unmount();

    mocks.participantsLoading = undefined;
    mocks.participantsError = true;
    render(<ProcessResources />);
    expect(screen.queryByText('Recursos con referencia a un puesto no disponible')).toBeNull();
    expect(screen.getByText(/No se pudo confirmar la lista de participantes actuales/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'EXPORTAR RECURSOS' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('envía históricos aparte al PDF y mantiene activos sin mezclar etiquetas o nombres', () => {
    const historicalResource = {
      id: 990202,
      participantId: 990999,
      participantName: 'Contador de prueba',
      resourceName: 'Histórico PDF',
      resourceElements: 'Línea uno\nLínea dos',
    };
    mocks.resources = [mocks.resources[0], historicalResource];
    render(<ProcessResources />);
    fireEvent.click(screen.getByRole('button', { name: 'EXPORTAR RECURSOS' }));
    expect(mocks.exportPDF).toHaveBeenCalledWith(
      [{ participant: mocks.participants[0], resources: [mocks.resources[0]] }],
      'Finanzas de prueba',
      [historicalResource],
    );
  });

  it('no hace match de históricos por nombre de etiqueta almacenada', () => {
    const historicalResource = {
      id: 990202,
      participantId: 990999,
      participantName: 'Contador de prueba',
      resourceName: 'Etiqueta no define puesto',
      resourceElements: 'Contenido histórico',
    };
    mocks.resources = [mocks.resources[0], historicalResource];
    mocks.participants = [{ id: 990101, position: 'Otro puesto actual' }];
    render(<ProcessResources />);
    expect(screen.getByText('Recursos con referencia a un puesto no disponible')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'EXPORTAR RECURSOS' }));
    expect(mocks.exportPDF).toHaveBeenCalledWith(
      [{ participant: mocks.participants[0], resources: [mocks.resources[0]] }],
      'Finanzas de prueba',
      [mocks.resources[1]],
    );
  });

  it.each([
    [undefined, false, 'Cargando nombre del proceso...'],
    [null, false, 'Nombre no disponible'],
    [{ id: 990099, companyId: COMPANY, name: CACHED_NAME }, false, 'Nombre no disponible'],
    [{ id: 990011, companyId: 990999, name: CACHED_NAME }, false, 'Nombre no disponible'],
    [{ id: 990011, companyId: COMPANY, name: '   ' }, false, 'Nombre no disponible'],
    [{ id: 990011, companyId: COMPANY, name: CACHED_NAME }, true, 'Nombre no disponible'],
  ])('no usa un nombre stale, ajeno o fallido ni permite exportarlo', (response, error, expected) => {
    mocks.names[990011] = response;
    mocks.nameError = error;
    render(<ProcessResources />);
    expect(title()).toBe(`Proceso: ${expected}`);
    expect(screen.queryByText(CACHED_NAME)).toBeNull();
    const button = screen.getByRole('button', { name: 'EXPORTAR RECURSOS' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(mocks.exportPDF).not.toHaveBeenCalled();
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('un nombre que llega tarde actualiza sólo el título, sin modificar puestos o recursos', () => {
    mocks.names = {};
    const view = render(<ProcessResources />);
    expect(title()).toBe('Proceso: Cargando nombre del proceso...');
    mocks.names[990011] = { id: 990011, companyId: COMPANY, name: 'Finanzas de prueba' };
    view.rerender(<ProcessResources />);
    expect(title()).toBe('Proceso: Finanzas de prueba');
    expect(screen.getByText('Contador de prueba')).toBeTruthy();
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it('volver conserva la identidad de proceso y empresa de la URL', () => {
    render(<ProcessResources />);
    fireEvent.click(screen.getByRole('button', { name: 'VOLVER' }));
    expect(mocks.navigate).toHaveBeenCalledWith(`/process-characterization?processId=990011&companyId=${COMPANY}&managementYear=2026`);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });
});
