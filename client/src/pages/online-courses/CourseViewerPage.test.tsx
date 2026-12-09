import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import CourseViewerPage from './CourseViewerPage';
const mock = vi.hoisted(() => ({ data: null as any, save: vi.fn(), evaluate: vi.fn(), refresh: vi.fn() }));
vi.mock('wouter', () => ({ useLocation: () => ['/modulo/7', vi.fn()] }));
vi.mock('./PortalPage', () => ({ CourseNav: () => <nav>Portal de cursos</nav>, Shell: ({children}: any) => <div>{children}</div> }));
vi.mock('@/lib/trpc', () => ({ trpc: { onlineCourses: {
  module: { useQuery: () => ({ data: mock.data, isLoading: false, refetch: mock.refresh }) },
  saveReadingPosition: { useMutation: () => ({ mutateAsync: mock.save }) },
  evaluate: { useMutation: () => ({ mutateAsync: mock.evaluate }) },
} } }));
function fixture() {
  const lesson = { id: 11, number: 1, title: 'Curso visual sintético', objetivo: 'Aplicar controles', intro: '<p>Introducción visible</p>', bloques: [{t:'Primer caso',html:'<p>Primer bloque visible</p>'},{t:'Segundo caso',html:'<p>Segundo bloque visible</p>'}], cierre:'Texto de cierre',ejemplo:'Texto de ejemplo',lecturas:'Texto de lecturas',nota:'Texto de nota', questions:[{q:'Pregunta final',orden:[{id:'a',text:'Respuesta A'},{id:'b',text:'Respuesta B'}]}],result:null,contentVersion:'a'.repeat(64),readingPosition:null };
  return {module:{id:7,name:'Módulo de prueba',field:'Campo'},preview:false,readingIdentity:'usuario-opaco-1',resumeLessonId:null,lessons:[lesson],moduleCertificate:null};
}
beforeEach(() => {
  cleanup(); localStorage.clear(); vi.clearAllMocks(); mock.data=fixture();
  window.HTMLElement.prototype.scrollIntoView=vi.fn();
  mock.save.mockImplementation(async (input: any) => {
    const lesson=mock.data.lessons.find((item:any)=>item.id===input.lessonId);
    const next={contentVersion:input.contentVersion,pageIndex:input.pageIndex,furthestPage:Math.max(lesson.readingPosition?.furthestPage || 0,input.pageIndex)};
    lesson.readingPosition=next; return next;
  });
  mock.evaluate.mockResolvedValue({passed:true,scoreTenths:100,detail:[{correct:'a'}],preview:false});
  mock.refresh.mockResolvedValue({});
});
async function next(label='Siguiente') { fireEvent.click(screen.getByRole('button',{name:label,exact:true})); await waitFor(()=>expect(screen.queryByText('Guardando…')).toBeNull()); }

describe('Course reader pages',()=>{
  it('shows one block at a time and the original section order before the exam',async()=>{
    render(<CourseViewerPage />);
    expect(screen.getByText('Página 1 de 7')).toBeVisible();
    expect(screen.queryByText('Primer bloque visible')).toBeNull();
    expect(screen.queryByText('Pregunta final')).toBeNull();
    await next(); expect(screen.getByText('Primer bloque visible')).toBeVisible();
    expect(screen.queryByText('Introducción visible')).toBeNull();
    fireEvent.click(screen.getByLabelText('Numerar títulos de bloques')); expect(screen.getByRole('heading',{name:'Primer caso',exact:true})).toBeVisible();
    await next(); expect(screen.getByText('Segundo bloque visible')).toBeVisible();
    await next(); expect(screen.getByText('Texto de cierre')).toBeVisible();
    await next(); expect(screen.getByText('Texto de ejemplo')).toBeVisible();
    await next(); expect(screen.getByText('Texto de lecturas')).toBeVisible();
    await next(); expect(screen.getByText('Texto de nota')).toBeVisible();
    expect(screen.queryByText('Pregunta final')).toBeNull();
    await next('Ir a la evaluación'); expect(screen.getByText('1. Pregunta final')).toBeVisible();
    expect(mock.evaluate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Calificar'})); expect(screen.getByRole('alert')).toHaveTextContent('Responde todas');
    fireEvent.click(screen.getByLabelText('Respuesta A')); fireEvent.click(screen.getByRole('button',{name:'Calificar'}));
    await waitFor(()=>expect(mock.evaluate).toHaveBeenCalledWith({lessonId:11,answers:['a']}));
    expect(screen.getByText(/Aprobado con/)).toBeVisible();
  });
  it('waits for persistence, ignores repeated clicks and stays put on a failed save',async()=>{
    let reject!: (error:Error)=>void;mock.save.mockImplementation(()=>new Promise((_,no)=>{reject=no;}));
    render(<CourseViewerPage />);fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));
    expect(screen.getByText('Página 1 de 7')).toBeVisible();expect(screen.getByRole('button',{name:'Guardando…'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'Guardando…'}));expect(mock.save).toHaveBeenCalledTimes(1);
    reject(new Error('Sin conexión. Intenta nuevamente.'));
    await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Sin conexión'));
    expect(screen.getByText('Página 1 de 7')).toBeVisible();expect(mock.evaluate).not.toHaveBeenCalled();
  });
  it('restores server position after reload, allows going back, and does not mix identities',async()=>{
    mock.data.lessons[0].readingPosition={contentVersion:'a'.repeat(64),pageIndex:2,furthestPage:3};
    const view=render(<CourseViewerPage />);expect(screen.getByText('Página 3 de 7')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'Anterior'}));await waitFor(()=>expect(screen.getByText('Página 2 de 7')).toBeVisible());
    view.unmount();render(<CourseViewerPage />);expect(screen.getByText('Página 2 de 7')).toBeVisible();cleanup();
    mock.data=fixture();mock.data.readingIdentity='otro-usuario';render(<CourseViewerPage />);expect(screen.getByText('Página 1 de 7')).toBeVisible();
  });
  it('keeps confirmed position when switching lessons without mutating the query payload',async()=>{
    mock.data.lessons[0].result={passed:true,scoreTenths:100,code:'CAP-PREVIO'};
    mock.data.lessons.push({...mock.data.lessons[0],id:12,number:2,title:'Segunda capacitación',result:null});
    mock.save.mockImplementation(async(input:any)=>({contentVersion:input.contentVersion,pageIndex:input.pageIndex,furthestPage:input.pageIndex}));
    render(<CourseViewerPage />);
    fireEvent.click(screen.getByRole('button',{name:/1\. Curso visual sintético/}));
    await next();expect(screen.getByText('Página 2 de 7')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:/2\. Segunda capacitación/}));expect(screen.getByText('Página 1 de 7')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:/1\. Curso visual sintético/}));expect(screen.getByText('Página 2 de 7')).toBeVisible();
    expect(mock.data.lessons[0].readingPosition).toBeNull();
  });
  it('restores staff preview only in its own browser cache without writing server progress or results',async()=>{
    mock.data.preview=true;const view=render(<CourseViewerPage />);await next();expect(mock.save).not.toHaveBeenCalled();
    view.unmount();render(<CourseViewerPage />);expect(screen.getByText('Página 2 de 7')).toBeVisible();expect(mock.evaluate).not.toHaveBeenCalled();
  });
  it('resets stale content versions and keeps unapproved later lessons disabled',()=>{
    mock.data.lessons[0].readingPosition={contentVersion:'b'.repeat(64),pageIndex:7,furthestPage:7};
    mock.data.lessons.push({...mock.data.lessons[0],id:12,number:2,title:'Capacitación bloqueada'});
    render(<CourseViewerPage />);expect(screen.getByText('Página 1 de 7')).toBeVisible();expect(screen.getByRole('button',{name:/Capacitación bloqueada/})).toBeDisabled();
  });
});
