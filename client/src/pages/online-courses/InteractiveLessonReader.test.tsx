import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyInteractiveEvent, moveInteractiveProgress, normalizeInteractiveProgress } from '@shared/interactiveCourses';
import InteractiveLessonReader, { type InteractiveLessonView } from './InteractiveLessonReader';
const mock = vi.hoisted(() => ({ save: vi.fn(), evaluate: vi.fn() }));
vi.mock('@/lib/trpc', () => ({ trpc: { onlineCourses: {
  saveInteractiveProgress: { useMutation: () => ({ mutateAsync: mock.save }) },
  evaluate: { useMutation: () => ({ mutateAsync: mock.evaluate }) },
} } }));
function fixture(): InteractiveLessonView {
  return { id: 101, number: 1, title: 'Prueba interactiva', contentVersion: 'a'.repeat(64), result: null, interactiveProgress: null, questions: Array.from({ length: 4 }, (_, i) => ({ q: `Pregunta ${i + 1}`, orden: ['A', 'B', 'C', 'D'].map((text, index) => ({ id: String(index), text })) })), interactiveContent: {
    schemaVersion: '2.0', id: 'autor-distinto', titulo: 'Prueba interactiva', idioma: 'es', duracionMin: 7, objetivo: 'Podrás decidir con seguridad.', modulos: [{ id: 'm1', nombre: 'Practico' }], evaluacion: { aprueba: 2 }, pantallas: [
      { id: 'p1', modulo: 'm1', titulo: 'Una tarjeta', completa: 'al_interactuar', componentes: [{ tipo: 'tarjetas_reveladas', tarjetas: [{ icono: '', titulo: 'Descubrir', detalle: 'Detalle guardado', tono: 'teal' }] }] },
      { id: 'p2', modulo: 'm1', titulo: 'Cierre', completa: 'siempre', componentes: [{ tipo: 'destacado', estilo: 'central', texto: 'Ya puedes evaluar.' }] },
    ],
  } };
}
let lesson: InteractiveLessonView;
const onBusy = vi.fn(), onProgress = vi.fn(), refresh = vi.fn();
function show(preview = false, identity = 'trabajador-1') { return render(<InteractiveLessonReader lesson={lesson} preview={preview} readingIdentity={identity} onBusy={onBusy} onProgress={onProgress} refresh={refresh} />); }
beforeEach(() => {
  cleanup(); localStorage.clear(); vi.clearAllMocks(); lesson = fixture();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  mock.save.mockImplementation(async (input: any) => {
    const state = normalizeInteractiveProgress(lesson.interactiveProgress, lesson.interactiveContent, lesson.contentVersion);
    const next = input.event ? applyInteractiveEvent(lesson.interactiveContent, state, input.event) : moveInteractiveProgress(lesson.interactiveContent, state, input.pageIndex);
    lesson.interactiveProgress = next; return next;
  });
  mock.evaluate.mockResolvedValue({ correct: 2, total: 4, scoreTenths: 50, passed: true, preview: false, detail: [{ correct: '0' }, { correct: '0' }, { correct: '1' }, { correct: '1' }] });
  refresh.mockResolvedValue({});
});
async function click(name: string | RegExp) { fireEvent.click(screen.getByRole('button', { name })); await waitFor(() => expect(screen.queryByRole('button', { name: 'Guardando…' })).toBeNull()); }
describe('Interactive lesson controller', () => {
  it('sends an action, waits for server completion, and reaches the exam without the legacy save route', async () => {
    show(); expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled();
    await click(/Descubrir/); await waitFor(() => expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled());
    expect(mock.save).toHaveBeenCalledWith({ lessonId: 101, contentVersion: lesson.contentVersion, event: { screenId: 'p1', componentIndex: 0, kind: 'reveal', index: 0 } });
    await click('Continuar'); expect(screen.getByRole('heading', { name: 'Cierre' })).toBeVisible();
    await click('Ir a la evaluación'); expect(screen.getByText(/Necesitas 2 de 4 aciertos/)).toBeVisible();
    await click('Revisar respuestas'); expect(screen.getByRole('alert')).toHaveTextContent('Faltan 4 respuestas');
    const questions = screen.getAllByRole('group');
    questions.filter(node => node.tagName === 'FIELDSET').forEach(node => fireEvent.click(node.querySelector('input')!));
    await click('Revisar respuestas'); await waitFor(() => expect(mock.evaluate).toHaveBeenCalled());
    expect(mock.evaluate.mock.calls[0][0]).toMatchObject({ lessonId: 101, answers: ['0', '0', '0', '0'], requestId: expect.any(String) });
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByRole('link', { name: 'Ver certificado' })).toBeVisible();
  });
  it('does not unlock or lose the current page on a failed activity save', async () => {
    mock.save.mockRejectedValue(new Error('Sin conexión')); show();
    await click(/Descubrir/); await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Sin conexión'));
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled(); expect(onProgress).not.toHaveBeenCalled();
    expect(screen.getByText('Pantalla 1 de 2')).toBeVisible();
  });
  it('restores confirmed partial activity across remounts, not worker local storage', async () => {
    const view = show(); await click(/Descubrir/); await waitFor(() => expect(onProgress).toHaveBeenCalled());
    view.unmount(); show(); expect(screen.getByText('Detalle guardado')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled();
    expect(localStorage.length).toBe(0);
  });
  it('uses only local preview state and never emits a worker certificate', async () => {
    const view = show(true); await click(/Descubrir/); await click('Continuar');
    expect(mock.save).not.toHaveBeenCalled(); view.unmount(); show(true);
    expect(screen.getByText('Pantalla 2 de 2')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Ver certificado' })).toBeNull();
  });
  it('separates preview identities and exposes a fresh retry only after a failed grade', async () => {
    mock.evaluate.mockResolvedValue({ correct: 1, total: 4, scoreTenths: 25, passed: false, preview: true, detail: Array.from({ length: 4 }, () => ({ correct: '1' })) });
    const view = show(true); await click(/Descubrir/); await click('Continuar'); await click('Ir a la evaluación');
    screen.getAllByRole('radio').filter((_, i) => i % 4 === 0).forEach(node => fireEvent.click(node));
    await click('Revisar respuestas'); await waitFor(() => expect(screen.getByRole('button', { name: 'Reintentar evaluación' })).toBeVisible());
    await click('Reintentar evaluación'); expect(screen.getAllByRole('radio').every(node => !(node as HTMLInputElement).checked)).toBe(true);
    view.unmount(); show(true, 'otra-identidad'); expect(screen.getByText('Pantalla 1 de 2')).toBeVisible();
  });
});
