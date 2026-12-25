import { isCurrencyCode, type CurrencyCode } from './domain';

/**
 * Moneda por fila en importaciones CSV/OFX (T1.2, ola 1 — decisión Q2-A del
 * dueño).
 *
 * Reglas (módulo PURO — cero React/Next/Prisma):
 * - La moneda del ARCHIVO (columna mapeada `currency`, o `CURDEF` en OFX) es
 *   la fuente primaria cuando trae un código válido.
 * - Vacío/ausente/inválido ⇒ el `fallback` del llamador (moneda de la cuenta
 *   destino ?? `baseCurrency` — decisión 8.3 documentada: los estados de
 *   cuenta son por cuenta).
 * - **NUNCA convierte**: la importación no hace FX (la conversión viva es la
 *   ola 3). Una moneda inválida (`XYZ`, `DÓP`, texto libre) cae al fallback
 *   de forma honesta — jamás se inventa ni se interpola.
 *
 * Normalización mínima: trim + mayúsculas (los archivos usan `usd`, `Usd`…).
 * La validación usa el guard CANÓNICO `isCurrencyCode` (`src/lib/finzen/
 * domain.ts`) — prohibido copiar el guard a otro fichero (AGENTS.md §5).
 */
export function resolveRowCurrency(
  rawValue: string | undefined | null,
  fallback: CurrencyCode
): CurrencyCode {
  if (rawValue == null) return fallback;
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) return fallback;
  if (isCurrencyCode(trimmed)) return trimmed;
  const upper = trimmed.toUpperCase();
  if (isCurrencyCode(upper)) return upper;
  return fallback;
}

/**
 * Moneda a nivel de ARCHIVO para el chip/aviso de divergencia del preview:
 * primera celda válida de la columna de moneda. `null` si el archivo no trae
 * ninguna moneda reconocible (⇒ no hay nada que avisar; la importación usa el
 * fallback de la cuenta destino sin chip ni aviso).
 */
export function detectFileCurrency(rawValues: Array<string | undefined | null>): CurrencyCode | null {
  for (const raw of rawValues) {
    if (raw == null) continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (isCurrencyCode(trimmed)) return trimmed;
    const upper = trimmed.toUpperCase();
    if (isCurrencyCode(upper)) return upper;
  }
  return null;
}