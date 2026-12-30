import { deepStrictEqual } from 'node:assert/strict';
import { TRPCError } from '@trpc/server';
import { describe, expect, it } from 'vitest';
import { parseAnnualStoredFodaCategory } from '../annual/fodaJson';

const categories = ['strengths', 'opportunities', 'weaknesses', 'threats'] as const;
const label = 'processFODA.strengths';
const fixture = {
  id: '0007',
  fodaElementId: 'foda-ñ-😀',
  statement: 'Conocimiento ágil: e\u0301 ≠ é; 中文 😀',
  subprocess: 'Contabilidad',
  policyObjectiveId: '150054',
  policyObjective: 'Objetivo histórico',
  objetivoPolitica: 'Etiqueta conservada',
  policyObjectiveDescription: 'Descripción\n\nSegunda línea\tcon tabulación\rfinal',
  selectedObjectiveContent: 'Objetivo histórico\n\nDescripción antigua',
  unknown: { nested: [0, null, false, 'á😀'], properties: { keep: true } },
};
const legacy = (rows: unknown[]) => JSON.stringify(rows).replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r');

function expectInvalid(value: unknown, categoryLabel = label) {
  let error: unknown;
  try {
    parseAnnualStoredFodaCategory(value, categoryLabel);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(TRPCError);
  expect(error).toMatchObject({ code: 'PRECONDITION_FAILED' });
  expect((error as TRPCError).message).toContain('FODA');
  expect((error as TRPCError).message).toContain(categoryLabel);
  expect((error as TRPCError).message).toContain('no se permite una reparación aproximada');
}

describe('annual stored FODA category reader', () => {
  it.each([null, undefined, ''])('returns null for an absent stored category (%s)', value => {
    expect(parseAnnualStoredFodaCategory(value, label)).toBeNull();
  });

  it.each(['[]', ' \n\t[]\r ', []].map(value => ({ value })))('preserves an empty array rather than treating it as absent ($value)', ({ value }) => {
    expect(parseAnnualStoredFodaCategory(value, label)).toEqual([]);
  });

  it.each(categories)('reads valid stored %s with exact Unicode, properties, IDs and escapes', category => {
    const rows = [{ ...fixture, text: 'comillas "texto"; ruta C:\\carpeta; secuencia literal \\n; barra final \\' }];
    const serialized = JSON.stringify(rows);
    const before = serialized;
    expect(parseAnnualStoredFodaCategory(serialized, `processFODA.${category}`)).toStrictEqual(rows);
    expect(serialized).toBe(before);
    expect(JSON.parse(serialized)).toStrictEqual(rows);
  });

  it.each(categories)('reads legacy literal LF/CR/TAB in %s without changing stored content', category => {
    const rows = Array.from({ length: 4 }, (_, index) => ({ ...fixture, id: index + 1 }));
    const serialized = legacy(rows);
    const record = { [category]: serialized };
    const before = structuredClone(record);
    expect(() => JSON.parse(serialized)).toThrow();
    expect(parseAnnualStoredFodaCategory(record[category], `processFODA.${category}`)).toStrictEqual(rows);
    expect(record).toStrictEqual(before);
  });

  it('preserves every literal C0 character inside strings, including property names', () => {
    for (let code = 0; code < 32; code++) {
      const control = String.fromCharCode(code);
      const serialized = '[{"id":7,"policyObjectiveId":"150054","text":"antes' + control + 'después","prop' + control + '":"valor"}]';
      expect(parseAnnualStoredFodaCategory(serialized, label)).toStrictEqual([
        { id: 7, policyObjectiveId: '150054', text: 'antes' + control + 'después', ['prop' + control]: 'valor' },
      ]);
    }
  });

  it('keeps escaped controls, quotes, backslash parity and JSON-like text while reading literal controls', () => {
    const serialized = '[\n {"id":"0007","escaped":"\\n\\t\\r\\u0000\\u00e1","quote":"\\\"texto\\\"","slash":"C:\\\\ruta\\\\\nfin","literal":"A\nB","looksLikeJson":"{\\\"policyObjectiveId\\\":99}"}\n]';
    expect(parseAnnualStoredFodaCategory(serialized, label)).toStrictEqual([{
      id: '0007',
      escaped: '\n\t\r\u0000á',
      quote: '"texto"',
      slash: 'C:\\ruta\\\nfin',
      literal: 'A\nB',
      looksLikeJson: '{"policyObjectiveId":99}',
    }]);
  });

  it('clones compatible non-string arrays without serializing or changing properties', () => {
    const rows = [structuredClone(fixture)];
    const before = structuredClone(rows);
    const parsed = parseAnnualStoredFodaCategory(rows, label);
    expect(parsed).toStrictEqual(rows);
    expect(parsed).not.toBe(rows);
    expect(parsed[0]).not.toBe(rows[0]);
    parsed[0].unknown.properties.keep = false;
    expect(rows).toStrictEqual(before);
  });

  it('does not coerce, discard or validate policy objective IDs; migration owns reference checks', () => {
    const rows = [150054, '00150054', 0, 'invalid', null].map(policyObjectiveId => ({ ...fixture, policyObjectiveId }));
    expect(parseAnnualStoredFodaCategory(JSON.stringify(rows), label)).toStrictEqual(rows);
    expect(parseAnnualStoredFodaCategory(rows, label)).toStrictEqual(rows);
  });

  it.each([
    'Definición histórica\ncon tabulación\t y texto policyObjectiveId:150054',
    '  Texto legado con {"policyObjectiveId":150054}',
    'null', 'true', '1', '"[]"', '   ',
  ])('returns no structured links for plain text without rewriting the original (%s)', value => {
    const record = { strengths: value };
    expect(parseAnnualStoredFodaCategory(record.strengths, label)).toBeNull();
    expect(record.strengths).toBe(value);
  });

  it.each(categories)('identifies FODA and the invalid %s category in a friendly precondition error', category => {
    expectInvalid('[{"statement":"sin cierre"}', `processFODA.${category}`);
  });

  it.each([
    '{}', '{"policyObjectiveId":150054}',
    '[null]', '[1]', '[true]', '["fila"]', '[[]]', '[{},null]', '[{},false]',
    {}, { policyObjectiveId: 150054 }, 1, true, [null], [1], [false], ['fila'], [[]], [{}, undefined], new Array(1),
  ].map(value => ({ value })))('rejects non-array roots and non-object rows rather than converting them to empty ($value)', ({ value }) => {
    expectInvalid(value);
  });

  it.each([
    '[', '[{"text":"A\nB"}', '[{"text":"A\nB",}]',
    '[{"text":"A\nB","x":undefined}]', '[{"text":"A\nB","x":"\\q"}]',
    '[{"text":"A\nB","x":"\\u12"}]', '[{"text":"A\\\nB"}]',
    '[{"text":"A\nB"}] trailing', '[{"text":"A\nB","other":"sin cierre}]',
    '[\u0001{"text":"A\nB"}]', '[{"text":"A\nB"} /* comentario */]',
    '[{"text":"A\nB"},]', '[{text:"A\nB"}]',
  ])('rejects truncated JSON, invalid escapes and defects beyond literal C0 inside strings (%s)', value => {
    expectInvalid(value);
  });

  it('never executes appended JavaScript or treats expression syntax as JSON', () => {
    const sentinel = '__annualFodaInjectionExecuted';
    expect(Object.hasOwn(globalThis, sentinel)).toBe(false);
    expectInvalid('[{"statement":"A\nB"}];globalThis.' + sentinel + '=true');
    expectInvalid('[{"statement":(()=>{globalThis.' + sentinel + '=true})()}]');
    expect(Object.hasOwn(globalThis, sentinel)).toBe(false);
  });

  it('preserves prototype-like properties and code-like text as inert own data', () => {
    const serialized = '[{"__proto__":{"__annualFodaPolluted":true},"constructor":{"prototype":{"policyObjectiveId":"150054"}},"statement":"globalThis.__annualFodaInjectionExecuted=true;\ntexto"}]';
    const expected = [{
      ['__proto__']: { __annualFodaPolluted: true },
      constructor: { prototype: { policyObjectiveId: '150054' } },
      statement: 'globalThis.__annualFodaInjectionExecuted=true;\ntexto',
    }];
    const parsed = parseAnnualStoredFodaCategory(serialized, label);
    // Vitest compares own constructor objects by identity; compare inert data
    // with Node instead, while explicitly checking the actual prototype below.
    deepStrictEqual(parsed, expected);
    expect(Object.hasOwn(parsed[0], '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(parsed[0])).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, '__annualFodaPolluted')).toBe(false);
    expect(Object.hasOwn(globalThis, '__annualFodaInjectionExecuted')).toBe(false);
  });
});
