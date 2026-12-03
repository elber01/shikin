import { describe, expect, it } from 'vitest';
import {
  CURRENCY_CODES,
  TRANSACTION_TYPES,
  isCurrencyCode,
  isTransactionType,
} from '@/lib/finzen/domain';

/**
 * FASE 2 — guards canónicos del dominio (`src/lib/finzen/domain.ts`).
 *
 * Este módulo es la FUENTE ÚNICA de `CurrencyCode`/`TransactionType` y de sus
 * guards (AGENTS.md §5). Los guards deben ser **totales**: nunca lanzan y
 * nunca aceptan un valor fuera del enum.
 */
describe('domain — `isCurrencyCode`', () => {
  it('acepta las 5 monedas soportadas', () => {
    for (const currency of ['USD', 'DOP', 'EUR', 'USDT', 'BTC'] as const) {
      expect(isCurrencyCode(currency), currency).toBe(true);
    }
  });

  it('el enum exportado tiene exactamente esas 5 monedas', () => {
    expect([...CURRENCY_CODES]).toEqual(['USD', 'DOP', 'EUR', 'USDT', 'BTC']);
  });

  it('rechaza cualquier otra cosa (basura, números, null, undefined, objetos)', () => {
    const rejected: unknown[] = [
      'XXX',
      'usd',
      'dop',
      '',
      ' USD',
      'USD ',
      0,
      1,
      null,
      undefined,
      true,
      false,
      {},
      [],
      ['USD'],
      { currency: 'USD' },
      Number.NaN,
    ];
    for (const value of rejected) {
      expect(isCurrencyCode(value), JSON.stringify(value) ?? String(value)).toBe(false);
    }
  });
});

describe('domain — `isTransactionType`', () => {
  it('acepta los 4 tipos de asiento', () => {
    for (const type of ['income', 'expense', 'transfer', 'adjustment'] as const) {
      expect(isTransactionType(type), type).toBe(true);
    }
  });

  it('el enum exportado tiene exactamente esos 4 tipos', () => {
    expect([...TRANSACTION_TYPES]).toEqual(['income', 'expense', 'transfer', 'adjustment']);
  });

  it('rechaza cualquier otra cosa (basura, números, null, undefined, objetos)', () => {
    const rejected: unknown[] = [
      'other',
      'Income',
      'INCOME',
      '',
      ' income',
      'income ',
      0,
      1,
      null,
      undefined,
      true,
      false,
      {},
      [],
      ['income'],
      { type: 'income' },
      Number.NaN,
    ];
    for (const value of rejected) {
      expect(isTransactionType(value), JSON.stringify(value) ?? String(value)).toBe(false);
    }
  });
});

describe('domain — los guards NO son copias locales', () => {
  it('`currency.ts` re-exporta el MISMO guard (una sola implementación)', async () => {
    const currencyModule = await import('@/lib/finzen/currency');
    expect(currencyModule.isCurrencyCode).toBe(isCurrencyCode);
    expect(currencyModule.CURRENCY_CODES).toBe(CURRENCY_CODES);
  });

  it('ningún servicio redefine los guards (prohibido copiarlos)', async () => {
    const services = await import('@/lib/services/transactions-service');
    // El servicio NO expone guards propios: usa los canónicos.
    expect('isCurrencyCode' in services).toBe(false);
    expect('isTransactionType' in services).toBe(false);
  });
});
