import { TRPCError } from '@trpc/server';
import { parseStoredFodaArray } from '../../shared/fodaStoredJson';

/**
 * Inspect stored strengths/opportunities/weaknesses/threats without rewriting
 * their definitions. Plain-text legacy categories have no structured links;
 * the caller must retain their original value. Never use for matrixData or
 * incoming payloads. Policy objective references remain migration's concern.
 */
export function parseAnnualStoredFodaCategory(value: unknown, label: string): any | null {
  if (value === null || value === undefined || value === '') return null;

  try {
    if (typeof value === 'string') {
      if (!/^\s*[\[{]/.test(value)) return null;
      // Only literal C0 controls in JSON strings are recoverable by this reader.
      return parseStoredFodaArray(value);
    }

    if (!Array.isArray(value) || Array.from(value).some(item =>
      item === null || typeof item !== 'object' || Array.isArray(item)
    )) {
      throw new Error('La categoría FODA almacenada no es un arreglo de objetos.');
    }
    return structuredClone(value);
  } catch {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: `La categoría FODA ${label} no tiene un formato válido. Revisa el FODA almacenado antes de incorporar el nuevo año; no se permite una reparación aproximada.`,
    });
  }
}
