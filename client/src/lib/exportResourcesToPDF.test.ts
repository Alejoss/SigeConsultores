import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({text:vi.fn(),save:vi.fn(),addPage:vi.fn()}));
vi.mock('jspdf',()=>({default:class {
 internal={pageSize:{getWidth:()=>210,getHeight:()=>297}};
 text=mocks.text;save=mocks.save;addPage=mocks.addPage;
 setFontSize=vi.fn();setTextColor=vi.fn();setDrawColor=vi.fn();line=vi.fn();
 splitTextToSize=(text:string)=>text.split('\n');
}}));
import { exportResourcesToPDF } from './exportResourcesToPDF';
const active={participant:{id:1,position:'Puesto vigente',processCharacterizationId:11},resources:[{id:2,resourceName:'Equipo vigente',resourceElements:'Texto activo\nSin cambios'}]};
const written=()=>mocks.text.mock.calls.map(call=>Array.isArray(call[0])?call[0].join('\n'):call[0]);
beforeEach(()=>vi.clearAllMocks());
describe('Resources PDF preserves separate historical references',()=> {
 it('preserves the original two-argument export with current participants',()=> {
  const before=JSON.stringify(active);exportResourcesToPDF([active],'Proceso correcto');
  expect(written()).toContain('Proceso: Proceso correcto');expect(written()).toContain('Texto activo\nSin cambios');
  expect(written().some(text=>text.includes('NO DISPONIBLE'))).toBe(false);expect(JSON.stringify(active)).toBe(before);expect(mocks.save).toHaveBeenCalledOnce();
 });
 it('includes literal historical labels and multiline content without inventing an active participant',()=> {
  const historical={id:3,participantId:900,participant:'Etiqueta antigua',resourceName:'EPP histórico',resourceElements:'Uno\nDos\nTres'};
  const before=JSON.stringify(historical);exportResourcesToPDF([active],'Proceso correcto',[historical]);
  expect(written()).toContain('RECURSOS CON PUESTO NO DISPONIBLE');expect(written()).toContain('Etiqueta antigua');
  expect(written()).toContain('Uno\nDos\nTres');expect(written()).toContain('900');expect(written()).toContain('Texto activo\nSin cambios');
  expect(written().some(text=>text.includes('no crea un puesto activo'))).toBe(true);expect(JSON.stringify(historical)).toBe(before);
 });
 it('exports a resource with no participant ID as an unassigned reference, not a fabricated ID',()=> {
  exportResourcesToPDF([],'Proceso correcto',[{id:3,participantId:null,resourceName:'Recurso sin puesto',resourceElements:'Íntegro'}]);
  expect(written()).toContain('Sin identificador');expect(written()).toContain('Íntegro');expect(mocks.save).toHaveBeenCalledOnce();
 });
});
