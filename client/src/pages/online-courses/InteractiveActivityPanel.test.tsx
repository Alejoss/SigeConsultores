import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import InteractiveActivityPanel from './InteractiveActivityPanel';
const mock = vi.hoisted(() => ({ data: null as any, query: vi.fn(), refetch: vi.fn(), write: vi.fn(), sheet: vi.fn() }));
vi.mock('@/lib/trpc', () => ({ trpc: { onlineCourses: { interactiveActivityReport: { useQuery: (input: unknown) => { mock.query(input); return { data: mock.data, refetch: mock.refetch, isLoading: false, isFetching: false, error: null }; } } } } }));
vi.mock('xlsx', () => ({ utils: { book_new: () => ({}), json_to_sheet: (rows: unknown) => rows, book_append_sheet: (...args: unknown[]) => mock.sheet(...args) }, writeFile: (...args: unknown[]) => mock.write(...args) }));
function show() { return render(<InteractiveActivityPanel companyId={14} workers={[{ id: 21, name: 'Prueba' }]} lessons={[{ id: 31, title: 'Curso' }]} onBack={vi.fn()} />); }
beforeEach(() => { cleanup(); vi.clearAllMocks(); mock.data = { limit: 500, truncated: false, attempts: [{ id: 1, workerName: 'Prueba', title: 'Curso', contentVersion: 'abc', attemptNumber: 1, startedAt: '2026-12-24T12:00:00Z', finishedAt: '2026-12-24T12:15:00Z', completedScreens: 2, correctCount: 3, questionCount: 5, scoreTenths: 60, passed: false }], progress: [{ workerId: 21, workerName: 'Prueba', lessonId: 31, title: 'Curso', contentVersion: 'abc', stale: false, pageIndex: 1, startedAt: '2026-12-24T12:00:00Z', updatedAt: '2026-12-24T12:15:00Z', screens: [{ screenId: 'p1', title: 'Reconoce', completed: true, activities: [{ componentIndex: 0, kind: 'tarjetas_reveladas', seen: 2, found: 0, sequenceSteps: 0, sequenceErrors: 0, activated: false, attempts: 0, correct: 0 }] }] }] }; });
describe('Interactive activity report', () => {
  it('shows confirmed attempts separately from formative practice and does not imply active time', () => {
    show(); expect(screen.getByText(/Intento 1 · Reprobado · 3\/5 aciertos/)).toBeInTheDocument(); expect(screen.getByText(/2 tarjetas vistas/)).toBeInTheDocument(); expect(screen.getByText(/no equivalen a tiempo activo/)).toBeInTheDocument();
  });
  it('sends company and explicit worker/lesson filters to the existing authorized API', () => {
    show(); fireEvent.change(screen.getByLabelText('Filtrar trabajador'), { target: { value: '21' } }); fireEvent.change(screen.getByLabelText('Filtrar capacitación'), { target: { value: '31' } }); expect(mock.query).toHaveBeenLastCalledWith({ companyId: 14, workerId: 21, lessonId: 31 });
  });
  it('exports confirmed attempts, screens and activities as separate sheets', () => {
    show(); fireEvent.click(screen.getByRole('button', { name: 'Exportar actividad a Excel' })); expect(mock.sheet).toHaveBeenCalledTimes(3); expect(mock.write).toHaveBeenCalledWith(expect.anything(), 'actividad-capacitaciones-interactivas.xlsx'); expect(mock.sheet.mock.calls[0][1][0]).toMatchObject({ Aciertos: 3, Resultado: 'Reprobado' });
  });
  it('distinguishes a retained older version and warns about the scoped row limit', () => {
    mock.data.truncated = true; mock.data.progress[0].stale = true; show(); expect(screen.getByText(/Registro conservado de una versión anterior/)).toBeInTheDocument(); expect(screen.getByText(/hasta 500 registros/)).toBeInTheDocument();
  });
});
