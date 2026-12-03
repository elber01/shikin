/**
 * Dominio canónico de Shikin — enumeraciones y guards (Fase 2, convención 13).
 *
 * Este módulo es la **FUENTE ÚNICA** de:
 * - `CurrencyCode` (monedas soportadas) + su guard `isCurrencyCode`.
 * - `TransactionType` (tipos de asiento) + su guard `isTransactionType`.
 *
 * Reglas:
 * - **Runtime puro**: cero React, cero Next, cero Prisma ⇒ se puede importar
 *   desde el cliente, del servidor y de los tests sin arrastrar dependencias.
 * - **Prohibido copiar los guards** a otro fichero: `src/lib/finzen/currency.ts`
 *   los RE-EXPORTA (para no romper los ~15 ficheros que ya importan desde
 *   ahí), y los servicios los importan desde aquí.
 * - Los guards son **totales**: nunca lanzan y nunca devuelven `true` para un
 *   valor fuera del enum. `isCurrencyCode('XXX') === false`.
 *
 * Verificación: `src/lib/finzen/__tests__/domain.test.ts` (Fase 2).
 */

/** Monedas soportadas por la app (orden de presentación estable). */
export const CURRENCY_CODES = ['USD', 'DOP', 'EUR', 'USDT', 'BTC'] as const;

/** Tipo de moneda canónico (derivado de `CURRENCY_CODES`). */
export type CurrencyCode = (typeof CURRENCY_CODES)[number];

/** Tipos de asiento admitidos por el modelo contable. */
export const TRANSACTION_TYPES = ['income', 'expense', 'transfer', 'adjustment'] as const;

/** Tipo de transacción canónico (derivado de `TRANSACTION_TYPES`). */
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

/** ¿El valor es una moneda soportada? (guard total, `unknown` → `false`). */
export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return (
    typeof value === 'string' &&
    (CURRENCY_CODES as readonly string[]).includes(value)
  );
}

/** ¿El valor es un tipo de transacción válido? (guard total). */
export function isTransactionType(value: unknown): value is TransactionType {
  return (
    typeof value === 'string' &&
    (TRANSACTION_TYPES as readonly string[]).includes(value)
  );
}
