import { describe, expect, it } from 'vitest';
import {
  computeDerivedBalance,
  computeReconciliationDelta,
  isVirtualAccountId,
  lastMovementAt,
  ledgerMovementsForAccount,
  ledgerSideForAccount,
  type LedgerMovement,
} from '@/lib/finzen/reconcile';
import { FX_RATES } from '@/lib/finzen/currency';
import { convertAmountWithRates } from '@/lib/finzen/currency';
import type { CurrencyCode } from '@/lib/finzen/domain';

/**
 * Ola 3 · F3 — módulo PURO de reconciliación (spec
 * `docs/specs/reconciliation.md` §5/§6): saldo derivado del ledger a partir
 * de `openingBalance` + los asientos de doble entrada real ↔ `x_<categoryId>`.
 */

/** Conversión inyectada de los tests: tasas estáticas del repo vía USD. */
const convert = (amount: number, from: CurrencyCode, to: CurrencyCode) =>
  convertAmountWithRates(amount, from, to, FX_RATES);

function movement(
  side: 'in' | 'out',
  amount: number,
  currency: CurrencyCode = 'USD',
  type: LedgerMovement['type'] = 'expense',
  occurredOn = '2026-12-01T12:00:00.000Z'
): LedgerMovement {
  return { side, amount, currency, type, occurredOn };
}

describe('reconcile — computeDerivedBalance', () => {
  it('1. solo openingBalance (sin movimientos) ⇒ el saldo derivado es la apertura', () => {
    expect(computeDerivedBalance(1234.56, [], 'USD', convert)).toBe(1234.56);
    // Sin apertura ni historial ⇒ 0 honesto (no se inventa actividad).
    expect(computeDerivedBalance(0, [], 'USD', convert)).toBe(0);
  });

  it('2. ingresos y gastos sobre la cuenta: +income, −expense', () => {
    const movements = [
      movement('in', 200, 'USD', 'income', '2026-12-05T12:00:00.000Z'),
      movement('out', 50, 'USD', 'expense', '2026-12-06T12:00:00.000Z'),
    ];
    expect(computeDerivedBalance(100, movements, 'USD', convert)).toBe(250);
  });

  it('3. transferencia entre dos cuentas: − en el origen, + en el destino', () => {
    const out = movement('out', 100, 'USD', 'transfer');
    const inc = movement('in', 100, 'USD', 'transfer');
    // El patrimonio no cambia, pero los saldos por cuenta SÍ se mueven.
    expect(computeDerivedBalance(500, [out], 'USD', convert)).toBe(400);
    expect(computeDerivedBalance(0, [inc], 'USD', convert)).toBe(100);
  });

  it('4. ajuste: − en la cuenta from real, + en la cuenta to real', () => {
    const out = movement('out', 30, 'USD', 'adjustment');
    const inc = movement('in', 30, 'USD', 'adjustment');
    expect(computeDerivedBalance(100, [out], 'USD', convert)).toBe(70);
    expect(computeDerivedBalance(0, [inc], 'USD', convert)).toBe(30);
  });

  it('5. movimiento en OTRA moneda se convierte a la moneda de la cuenta (tasas inyectadas)', () => {
    // 10 USD entrando a una cuenta EUR: 10 × (0.92 EUR/USD) = 9.2 EUR.
    const movements = [movement('in', 10, 'USD', 'income')];
    const expected = 10 + 10 * FX_RATES.EUR;
    expect(computeDerivedBalance(10, movements, 'EUR', convert)).toBeCloseTo(expected, 10);
    // Misma moneda ⇒ sin conversión (la reconciliación exacta es por moneda).
    expect(computeDerivedBalance(0, [movement('in', 10, 'EUR', 'income')], 'EUR', convert)).toBe(10);
  });
});

describe('reconcile — semántica de doble entrada', () => {
  const tx = {
    type: 'expense',
    amount: 20,
    currency: 'USD',
    fromAccountId: 'acc-real',
    toAccountId: 'x_cat-1',
    occurredOn: '2026-12-01T12:00:00.000Z',
  };

  it('las cuentas virtuales x_<categoryId> NUNCA se reconcilian', () => {
    expect(isVirtualAccountId('x_cat-1')).toBe(true);
    expect(isVirtualAccountId('acc-real')).toBe(false);
    expect(ledgerSideForAccount(tx, 'x_cat-1')).toBeNull();
    // Sin movimientos para la virtual ⇒ su "saldo derivado" jamás se calcula.
    expect(ledgerMovementsForAccount([tx], 'x_cat-1')).toEqual([]);
  });

  it('expense: la cuenta REAL (from) sale; income: la cuenta REAL (to) entra', () => {
    expect(ledgerSideForAccount(tx, 'acc-real')).toBe('out');
    const income = { ...tx, type: 'income', fromAccountId: 'x_cat-1', toAccountId: 'acc-real' };
    expect(ledgerSideForAccount(income, 'acc-real')).toBe('in');
  });

  it('una cuenta ajena no participa; una auto-transferencia netea a cero', () => {
    expect(ledgerSideForAccount(tx, 'acc-otra')).toBeNull();
    const self = { ...tx, type: 'transfer', fromAccountId: 'acc-real', toAccountId: 'acc-real' };
    expect(ledgerSideForAccount(self, 'acc-real')).toBeNull();
    expect(ledgerMovementsForAccount([self], 'acc-real')).toEqual([]);
  });

  it('ledgerMovementsForAccount arma los movimientos completos de la cuenta', () => {
    const income = { ...tx, type: 'income', fromAccountId: 'x_cat-1', toAccountId: 'acc-real', amount: 200 };
    const transfer = { ...tx, type: 'transfer', fromAccountId: 'acc-real', toAccountId: 'acc-otro' };
    const movements = ledgerMovementsForAccount([tx, income, transfer], 'acc-real');
    expect(movements).toHaveLength(3);
    expect(movements.map((m) => `${m.type}:${m.side}`)).toEqual([
      'expense:out',
      'income:in',
      'transfer:out',
    ]);
  });

  it('filas corruptas (monto no finito, tipo o moneda fuera del dominio) NO entran al ledger', () => {
    const nan = { ...tx, amount: Number.NaN };
    const badType = { ...tx, type: 'rebate' };
    const badCurrency = { ...tx, currency: 'XXX' };
    expect(ledgerMovementsForAccount([nan, badType, badCurrency], 'acc-real')).toEqual([]);
  });
});

describe('reconcile — delta y último movimiento', () => {
  it('computeReconciliationDelta redondea al ruido binario de la moneda', () => {
    // 0.1 + 0.2 − 0.3 deja residuo binario: el delta NO debe pintarlo.
    const derived = computeDerivedBalance(
      0,
      [
        movement('in', 0.1, 'USD', 'income'),
        movement('in', 0.2, 'USD', 'income'),
        movement('out', 0.3, 'USD', 'expense'),
      ],
      'USD',
      convert
    );
    expect(derived).not.toBe(0); // el float crudo SÍ tiene residuo…
    expect(computeReconciliationDelta(0, derived, 'USD')).toBe(0); // …el delta no
    // Signo: manual por delante ⇒ positivo; por detrás ⇒ negativo.
    expect(computeReconciliationDelta(66.52, 0, 'USD')).toBe(66.52);
    expect(computeReconciliationDelta(-5, 0, 'USD')).toBe(-5);
  });

  it('lastMovementAt devuelve el máximo y null sin movimientos', () => {
    expect(lastMovementAt([])).toBeNull();
    const movements = [
      movement('in', 1, 'USD', 'income', '2026-12-05T12:00:00.000Z'),
      movement('out', 1, 'USD', 'expense', '2026-12-08T12:00:00.000Z'),
      movement('in', 1, 'USD', 'income', '2026-12-06T12:00:00.000Z'),
    ];
    expect(lastMovementAt(movements)).toBe('2026-12-08T12:00:00.000Z');
  });
});
