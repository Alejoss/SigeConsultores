import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import CertificatePage from './CertificatePage';
const mock = vi.hoisted(() => ({ path: '/certificado/capacitacion/13', data: null as any, error: null as any, loading: false, query: vi.fn() }));
vi.mock('wouter', () => ({ useLocation: () => [mock.path, vi.fn()] }));
vi.mock('@/lib/trpc', () => ({ trpc: { onlineCourses: { certificate: { useQuery: (...args: unknown[]) => { mock.query(...args); return { data: mock.data, error: mock.error, isLoading: mock.loading }; } } } } }));
vi.mock('./PortalPage', () => ({ Shell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>, CourseNav: () => <nav>Portal</nav> }));
const previous = () => ({ kind: 'capacitacion', companyName: 'Empresa ficticia', workerName: 'Trabajadora de prueba', cedula: '0000000000', title: 'Curso anterior', subtitle: 'Módulo vigente', lines: [], hours: 1, scoreLabel: '8.0/10', issuedOn: '24/12/2026', code: 'OFICIAL-1234' });
beforeEach(() => { cleanup(); vi.clearAllMocks(); mock.path = '/certificado/capacitacion/13'; mock.data = previous(); mock.error = null; mock.loading = false; });
describe('Official course certificate', () => {
  it('preserves official legacy identity, date, code and hours', () => {
    render(<CertificatePage />); expect(screen.getByText('Trabajadora de prueba')).toBeInTheDocument(); expect(screen.getByText(/1 hora/)).toBeInTheDocument();
    expect(screen.getByText(/Emitido el 24\/12\/2026. Código: OFICIAL-1234/)).toBeInTheDocument(); expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
  it('shows v2 minutes, stages, correct count, approved mark and two configured signatures', () => {
    mock.data = { ...previous(), durationMin: 15, stages: ['Identifico', 'Actúo'], signatures: ['Responsable de SST', 'Representante legal'], correct: 4, total: 5 };
    render(<CertificatePage />); expect(screen.getByText(/15 minutos/)).toBeInTheDocument(); expect(screen.queryByText(/1 hora/)).not.toBeInTheDocument();
    expect(screen.getByText('Etapas recorridas')).toBeInTheDocument(); expect(screen.getByText('Actúo')).toBeInTheDocument(); expect(screen.getByText('Aciertos: 4 de 5.')).toBeInTheDocument();
    expect(screen.getByText('Responsable de SST')).toBeInTheDocument(); expect(screen.getByText('Representante legal')).toBeInTheDocument(); expect(screen.getByText('APROBADO')).toBeInTheDocument();
  });
  it('does not invent a company logo and uses only the authorized URL when present', () => {
    const view = render(<CertificatePage />); expect(screen.queryByRole('img')).not.toBeInTheDocument();
    mock.data = { ...previous(), logoUrl: '/authorized/logo.png' }; view.rerender(<CertificatePage />);
    expect(screen.getByRole('img', { name: 'Logo de Empresa ficticia' })).toHaveAttribute('src', '/authorized/logo.png');
  });
  it('does not render a certificate when the server rejects it', () => {
    mock.data = null; mock.error = { message: 'Debe aprobar primero' }; render(<CertificatePage />);
    expect(screen.getByText('Debe aprobar primero')).toBeInTheDocument(); expect(screen.queryByText('Certificado de aprobación')).not.toBeInTheDocument();
  });
  it('uses the existing official query and delegates printing to the browser', () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {}); render(<CertificatePage />);
    expect(mock.query).toHaveBeenCalledWith({ kind: 'capacitacion', id: 13 }, expect.objectContaining({ enabled: true, retry: false }));
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir o guardar en PDF' })); expect(print).toHaveBeenCalledOnce(); print.mockRestore();
  });
});
