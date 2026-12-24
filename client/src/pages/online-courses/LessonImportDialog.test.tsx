import React from 'react';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import LessonImportDialog from './LessonImportDialog';
const mock = vi.hoisted(() => ({ create: vi.fn(), upload: vi.fn(), refetch: vi.fn(), imported: vi.fn(), close: vi.fn() }));
vi.mock('@/lib/trpc', () => ({ trpc: { onlineCourses: {
  createLesson: { useMutation: () => ({ mutateAsync: mock.create }) },
  uploadInteractiveAsset: { useMutation: () => ({ mutateAsync: mock.upload }) },
  listInteractiveAssets: { useQuery: () => ({ data: { assets: [{ name: 'bodega.svg', url: '/course-assets/bodega.svg', bundled: true }] }, refetch: mock.refetch }) },
} } }));
function file(text: string, name = 'curso.json') { const value = new File([text], name, { type: 'application/json' }); Object.defineProperty(value, 'text', { value: async () => text }); return value; }
function show() { return render(<LessonImportDialog moduleId={8} companyId={23} onClose={mock.close} onImported={mock.imported} />); }
function select(value: File) { fireEvent.change(screen.getByLabelText('Archivo JSON'), { target: { files: [value] } }); }
function demo() { return JSON.parse(readFileSync('docs/examples/ejemplo-minimo-interactivo-v2.json', 'utf8')); }
beforeEach(() => {
  cleanup(); vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  mock.create.mockResolvedValue({ id: 88, warnings: [] }); mock.imported.mockResolvedValue(undefined); mock.refetch.mockResolvedValue({});
});
describe('Compatible JSON import dialog', () => {
  it('validates v2 and requires an explicit import after selection, keeping company scope', async () => {
    show(); const data = demo(); select(file(JSON.stringify(data)));
    await screen.findByText(/2.0 interactiva/); expect(mock.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cargar capacitación' }));
    await waitFor(() => expect(mock.create).toHaveBeenCalledWith({ moduleId: 8, companyId: 23, file: data }));
    expect(mock.imported).toHaveBeenCalledWith(expect.stringContaining('Capacitación cargada')); expect(mock.close).toHaveBeenCalled();
  });
  it('keeps legacy JSON supported without requiring schemaVersion', async () => {
    show(); select(file(JSON.stringify({ title: 'Curso anterior', bloques: [{ t: 'Caso', html: '<p>V1 permitido</p>' }], preguntas: [1, 2].map(i => ({ q: `Pregunta ${i}`, orden: [{ id: 'a', text: 'A' }], correct: 'a' })) })));
    await screen.findByText(/1.0 clásica/); expect(screen.getByRole('button', { name: 'Cargar capacitación' })).toBeEnabled();
  });
  it('rejects arbitrary HTML with an exact route, and invalid syntax without an import', async () => {
    show(); const data = demo(); data.pantallas[0].componentes[0].texto = '<script>alert(1)</script>'; select(file(JSON.stringify(data)));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('pantallas[0].componentes[0].texto'));
    expect(screen.getByRole('button', { name: 'Cargar capacitación' })).toBeDisabled();
    select(file('<html>programa</html>')); await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('JSON válido'));
    expect(mock.create).not.toHaveBeenCalled();
  });
  it('shows editorial warnings before importing and preserves the dialog on a server rejection', async () => {
    show(); const data = demo(); data.pantallas[0].componentes[0].texto = 'Apoyo '.repeat(41); select(file(JSON.stringify(data)));
    await screen.findByText(/más de 40 palabras/); mock.create.mockRejectedValue(new Error('Recurso no autorizado'));
    fireEvent.click(screen.getByRole('button', { name: 'Cargar capacitación' })); await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Recurso no autorizado'));
    expect(mock.close).not.toHaveBeenCalled(); expect(mock.imported).not.toHaveBeenCalled();
  });
  it('lists the platform resource and closes without writing a lesson', () => {
    show(); fireEvent.click(screen.getByText('Recursos para escenas interactivas (SVG / PNG)'));
    expect(screen.getByText('asset:bodega.svg')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(mock.close).toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled(); expect(mock.upload).not.toHaveBeenCalled();
  });
});
