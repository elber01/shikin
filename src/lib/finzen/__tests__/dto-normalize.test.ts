import { describe, expect, it } from 'vitest';
import {
  normalizeAccount,
  normalizeAccounts,
  normalizeBudget,
  normalizeBudgets,
  normalizeCategories,
  normalizeCategory,
  normalizeFxRates,
  normalizeTransaction,
  normalizeTransactions,
} from '@/lib/finzen/dto-normalize';

/**
 * FASE 2 — normalización de la frontera cliente↔servidor.
 *
 * `loadData` (store) NO castea a ciegas: normaliza el JSON de las rutas
 * internas con los guards canónicos (`src/lib/finzen/domain.ts`).
 *
 * Reglas verificadas aquí:
 * 1. Una `currency` inválida en BD cae a `'USD'` (nunca `undefined` ⇒ nunca
 *    `NaN`/`undefined` en `formatMoney`).
 * 2. Un `type` inválida ⇒ la fila se DESCARTA (no se inventa un tipo).
 * 3. Cualquier otro campo mal tipado ⇒ la fila se descarta.
 */
describe('dto-normalize — cuentas', () => {
  const ACCOUNT = {
    id: 'acc-1',
    userId: 'user-1',
    name: 'Cuenta corriente',
    accountType: 'asset',
    subType: 'checking',
    currency: 'DOP',
    currentBalance: 1247.02,
    // Ola 3 (schema): saldo de apertura del ledger.
    openingBalance: 0,
    institution: null,
    lastFour: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
  };

  it('normaliza una cuenta válida', () => {
    expect(normalizeAccount(ACCOUNT)).toEqual(ACCOUNT);
  });

  it('Ola 3: `openingBalance` ausente o inválido cae al default del schema (0)', () => {
    const { openingBalance: _ignored, ...legacy } = ACCOUNT;
    expect(normalizeAccount(legacy)!.openingBalance).toBe(0);
    expect(normalizeAccount({ ...ACCOUNT, openingBalance: 'mucho' })!.openingBalance).toBe(0);
    expect(normalizeAccount({ ...ACCOUNT, openingBalance: 250.5 })!.openingBalance).toBe(250.5);
  });

  it('una `currency` INVÁLIDA cae a USD (nunca undefined)', () => {
    const result = normalizeAccount({ ...ACCOUNT, currency: 'XYZ' });
    expect(result).not.toBeNull();
    expect(result!.currency).toBe('USD');
  });

  it('una `currency` ausente cae a USD', () => {
    const { currency: _ignored, ...withoutCurrency } = ACCOUNT;
    const result = normalizeAccount(withoutCurrency);
    expect(result!.currency).toBe('USD');
  });

  it('descarta una cuenta sin id o con un saldo no numérico', () => {
    expect(normalizeAccount({ ...ACCOUNT, id: 42 })).toBeNull();
    expect(normalizeAccount({ ...ACCOUNT, currentBalance: 'mucho' })).toBeNull();
    expect(normalizeAccount(null)).toBeNull();
    expect(normalizeAccount('nope')).toBeNull();
  });

  it('cuenta las filas descartadas', () => {
    const result = normalizeAccounts([ACCOUNT, { nope: true }, ACCOUNT]);
    expect(result.items).toHaveLength(2);
    expect(result.discarded).toBe(1);
  });
});

describe('dto-normalize — categorías', () => {
  const CATEGORY = {
    id: 'cat-1',
    userId: 'user-1',
    name: 'Food',
    nameEs: 'Comida',
    nameEn: 'Food',
    icon: '🍔',
    color: 'cat-3',
    direction: 'expense',
    isSystem: false,
    sortOrder: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
  };

  it('normaliza una categoría válida', () => {
    expect(normalizeCategory(CATEGORY)).toEqual(CATEGORY);
  });

  it('descarta una categoría con `isSystem` no booleano', () => {
    expect(normalizeCategory({ ...CATEGORY, isSystem: 'true' })).toBeNull();
  });

  it('cuenta las filas descartadas', () => {
    const result = normalizeCategories([CATEGORY, {}]);
    expect(result.items).toHaveLength(1);
    expect(result.discarded).toBe(1);
  });
});

describe('dto-normalize — transacciones', () => {
  const TRANSACTION = {
    id: 'tx-1',
    userId: 'user-1',
    type: 'expense',
    amount: 300,
    currency: 'USD',
    fromAccountId: 'acc-1',
    toAccountId: 'x_cat-1',
    categoryId: 'cat-1',
    category: null,
    description: 'Comida',
    occurredOn: '2026-11-05T12:00:00.000Z',
    tags: 'manual',
    importSource: 'manual',
    // T1.3: la ruta interna devuelve la columna `fitid` (null en filas no-OFX).
    fitid: null,
    // Ola 3 (schema): la ruta interna devuelve `fxRateUsd` (null en filas USD
    // o previas a la Ola 3).
    fxRateUsd: null,
    createdAt: '2026-11-05T12:00:00.000Z',
    updatedAt: '2026-11-05T12:00:00.000Z',
  };

  it('normaliza una transacción válida', () => {
    expect(normalizeTransaction(TRANSACTION)).toEqual(TRANSACTION);
  });

  it('Ola 3: preserva `fxRateUsd` cuando viene y lo normaliza a null si no', () => {
    expect(normalizeTransaction({ ...TRANSACTION, fxRateUsd: 62.35 })?.fxRateUsd).toBe(62.35);
    // Fila previa a la Ola 3 (sin la clave) ⇒ null, nunca undefined.
    const { fxRateUsd: _ignored, ...legacy } = TRANSACTION;
    expect(normalizeTransaction(legacy)?.fxRateUsd).toBeNull();
    // fxRateUsd mal tipado ⇒ null (optNumber), la fila NO se descarta.
    expect(normalizeTransaction({ ...TRANSACTION, fxRateUsd: 'cara' })?.fxRateUsd).toBeNull();
  });

  it('T1.3: preserva el `fitid` cuando viene (OFX) y lo normaliza a null si no', () => {
    expect(normalizeTransaction({ ...TRANSACTION, fitid: 'FITID-1' })?.fitid).toBe('FITID-1');
    // Fila legacy sin la clave (pre-T1.3) ⇒ null, nunca undefined.
    const { fitid: _ignored, ...legacy } = TRANSACTION;
    expect(normalizeTransaction(legacy)?.fitid).toBeNull();
    // fitid mal tipado ⇒ null (optString), la fila NO se descarta.
    expect(normalizeTransaction({ ...TRANSACTION, fitid: 42 })?.fitid).toBeNull();
  });

  it('una `currency` INVÁLIDA cae a USD (nunca undefined)', () => {
    const result = normalizeTransaction({ ...TRANSACTION, currency: 'BTCX' });
    expect(result).not.toBeNull();
    expect(result!.currency).toBe('USD');
  });

  it('un `type` INVÁLIDO descarta la fila (no se inventa un tipo)', () => {
    expect(normalizeTransaction({ ...TRANSACTION, type: 'other' })).toBeNull();
    expect(normalizeTransaction({ ...TRANSACTION, type: undefined })).toBeNull();
  });

  it('un `amount` no numérico descarta la fila', () => {
    expect(normalizeTransaction({ ...TRANSACTION, amount: '300' })).toBeNull();
    expect(normalizeTransaction({ ...TRANSACTION, amount: Number.NaN })).toBeNull();
  });

  it('cuenta las filas descartadas', () => {
    const result = normalizeTransactions([TRANSACTION, { ...TRANSACTION, type: 'x' }]);
    expect(result.items).toHaveLength(1);
    expect(result.discarded).toBe(1);
  });
});

describe('dto-normalize — presupuestos', () => {
  const BUDGET = {
    id: 'budget-1',
    userId: 'user-1',
    name: 'Presupuesto',
    period: 'monthly',
    startDate: '2026-11-01T12:00:00.000Z',
    endDate: '2026-11-30T12:00:00.000Z',
    createdAt: '2026-11-01T00:00:00.000Z',
    items: [
      {
        id: 'item-1',
        budgetId: 'budget-1',
        categoryId: 'cat-1',
        plannedAmount: 400,
        // Ola 3 (schema): moneda del planificado de la partida.
        currency: 'USD',
        alertThresholdPct: 80,
        createdAt: '2026-11-01T00:00:00.000Z',
        category: null,
      },
    ],
  };

  it('normaliza un presupuesto con sus partidas', () => {
    const result = normalizeBudget(BUDGET);
    expect(result).not.toBeNull();
    expect(result!.items).toHaveLength(1);
    expect(result!.items[0].id).toBe('item-1');
  });

  it('Ola 3: la moneda de la partida cae a USD si es inválida o está ausente', () => {
    const { currency: _ignored, ...itemWithoutCurrency } = BUDGET.items[0];
    const without = normalizeBudget({ ...BUDGET, items: [itemWithoutCurrency] });
    expect(without!.items[0].currency).toBe('USD');
    const invalid = normalizeBudget({ ...BUDGET, items: [{ ...BUDGET.items[0], currency: 'XYZ' }] });
    expect(invalid!.items[0].currency).toBe('USD');
    const valid = normalizeBudget(BUDGET);
    expect(valid!.items[0].currency).toBe('USD');
  });

  it('una partida SIN `createdAt` se acepta (la ruta de partidas no lo devuelve)', () => {
    const { createdAt: _ignored, ...itemWithoutCreatedAt } = BUDGET.items[0];
    const result = normalizeBudget({ ...BUDGET, items: [itemWithoutCreatedAt] });
    expect(result).not.toBeNull();
    expect(result!.items[0].createdAt).toBeUndefined();
  });

  it('descarta un presupuesto sin nombre o sin periodo', () => {
    expect(normalizeBudget({ ...BUDGET, name: undefined })).toBeNull();
    expect(normalizeBudget({ ...BUDGET, period: 1 })).toBeNull();
  });

  it('cuenta las filas descartadas', () => {
    const result = normalizeBudgets([BUDGET, {}]);
    expect(result.items).toHaveLength(1);
    expect(result.discarded).toBe(1);
  });
});

describe('dto-normalize — tasas FX (Ola 3)', () => {
  const FX_PAYLOAD = {
    date: '2026-12-26',
    rates: { USD: 1, DOP: 62.35, EUR: 0.92, USDT: 1, BTC: 0.0000092 },
    fetchedAt: '2026-12-26T00:00:00.000Z',
    source: 'er_api',
    stale: false,
    cached: true,
  };

  it('normaliza un payload FX válido (mapa completo + procedencia)', () => {
    const result = normalizeFxRates(FX_PAYLOAD);
    expect(result).not.toBeNull();
    expect(result!.date).toBe('2026-12-26');
    expect(result!.rates.DOP).toBe(62.35);
    expect(result!.source).toBe('er_api');
    expect(result!.stale).toBe(false);
    expect(result!.cached).toBe(true);
  });

  it('rechaza un payload que no es un objeto', () => {
    expect(normalizeFxRates(null)).toBeNull();
    expect(normalizeFxRates('nope')).toBeNull();
    expect(normalizeFxRates([])).toBeNull();
  });

  it('rechaza un payload sin campos de procedencia', () => {
    expect(normalizeFxRates({ ...FX_PAYLOAD, date: undefined })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, fetchedAt: 123 })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, source: undefined })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, stale: 'no' })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, cached: undefined })).toBeNull();
  });

  it('EXIGE el mapa completo: una moneda faltante o inválida ⇒ null', () => {
    const { DOP: _ignored, ...ratesWithoutDop } = FX_PAYLOAD.rates;
    expect(normalizeFxRates({ ...FX_PAYLOAD, rates: ratesWithoutDop })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, rates: { ...FX_PAYLOAD.rates, BTC: -1 } })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, rates: { ...FX_PAYLOAD.rates, EUR: 'mucho' } })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, rates: 'nope' })).toBeNull();
    expect(normalizeFxRates({ ...FX_PAYLOAD, rates: undefined })).toBeNull();
  });
});
