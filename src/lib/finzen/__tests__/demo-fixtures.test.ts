import { describe, expect, it } from 'vitest';
import { buildDemoFixtures } from '@/lib/finzen/demo-fixtures';
import { isCurrencyCode, isTransactionType } from '@/lib/finzen/domain';
import { isVirtualAccountId } from '@/lib/services/reference-ownership-core';

/**
 * T2.3 (ola 2, Q3 opción A) — validez de las fixtures de la demo.
 *
 * Las fixtures son datos de mentIRA declarados: su validez ESTRUCTURAL es
 * innegociable porque alimentan el shell real (doble entrada, guards
 * canónicos, fechas coherentes). Un fixture roto = vista rota o NaN en
 * `formatMoney`.
 */

const NOW = new Date('2026-12-24T10:00:00.000Z');
const fixtures = buildDemoFixtures(NOW);

const realAccountIds = new Set(fixtures.accounts.map((a) => a.id));
const categoryIds = new Set(fixtures.categories.map((c) => c.id));

describe('demo-fixtures — estructura y volúmenes', () => {
  it('2-3 cuentas, ~8 categorías, ~20 transacciones y 1 presupuesto', () => {
    expect(fixtures.accounts.length).toBeGreaterThanOrEqual(2);
    expect(fixtures.accounts.length).toBeLessThanOrEqual(3);
    expect(fixtures.categories.length).toBeGreaterThanOrEqual(6);
    expect(fixtures.categories.length).toBeLessThanOrEqual(12);
    expect(fixtures.transactions.length).toBeGreaterThanOrEqual(15);
    expect(fixtures.transactions.length).toBeLessThanOrEqual(30);
    expect(fixtures.budget).not.toBeNull();
  });

  it('ids únicos por colección', () => {
    const unique = (ids: string[]) => new Set(ids).size === ids.length;
    expect(unique(fixtures.accounts.map((a) => a.id))).toBe(true);
    expect(unique(fixtures.categories.map((c) => c.id))).toBe(true);
    expect(unique(fixtures.transactions.map((t) => t.id))).toBe(true);
    expect(unique(fixtures.budget!.items.map((i) => i.id))).toBe(true);
  });

  it('determinista: el mismo `now` produce el mismo dataset', () => {
    expect(buildDemoFixtures(NOW)).toEqual(fixtures);
  });
});

describe('demo-fixtures — doble entrada por construcción', () => {
  it('cada gasto es real → x_<catId> y cada ingreso x_<catId> → real', () => {
    for (const tx of fixtures.transactions) {
      expect(tx.categoryId, tx.id).not.toBeNull();
      expect(categoryIds.has(tx.categoryId!), tx.id).toBe(true);
      const virtual = `x_${tx.categoryId}`;
      if (tx.type === 'expense') {
        // Gasto: la cuenta REAL es el origen; el virtual, el destino.
        expect(realAccountIds.has(tx.fromAccountId), tx.id).toBe(true);
        expect(tx.toAccountId, tx.id).toBe(virtual);
      } else if (tx.type === 'income') {
        // Ingreso: el virtual es el origen; la cuenta REAL, el destino.
        expect(isVirtualAccountId(tx.fromAccountId), tx.id).toBe(true);
        expect(tx.fromAccountId, tx.id).toBe(virtual);
        expect(realAccountIds.has(tx.toAccountId), tx.id).toBe(true);
      } else {
        throw new Error(`fixture con type inesperado: ${tx.type}`);
      }
    }
  });

  it('la moneda de cada fila es la de su cuenta real (decisión 8.3)', () => {
    const currencyByAccount = new Map(
      fixtures.accounts.map((a) => [a.id, a.currency])
    );
    for (const tx of fixtures.transactions) {
      const realAccountId =
        tx.type === 'income' ? tx.toAccountId : tx.fromAccountId;
      expect(tx.currency, tx.id).toBe(currencyByAccount.get(realAccountId));
    }
  });
});

describe('demo-fixtures — guards canónicos y fechas', () => {
  it('todas las monedas pasan el guard canónico (nunca NaN en formatMoney)', () => {
    for (const tx of fixtures.transactions) {
      expect(isCurrencyCode(tx.currency), `${tx.id}: ${tx.currency}`).toBe(true);
    }
    for (const account of fixtures.accounts) {
      expect(isCurrencyCode(account.currency), account.id).toBe(true);
    }
  });

  it('todos los tipos pasan el guard canónico y son solo gasto/ingreso', () => {
    for (const tx of fixtures.transactions) {
      expect(isTransactionType(tx.type), tx.id).toBe(true);
      expect(['expense', 'income']).toContain(tx.type);
    }
  });

  it('importes positivos y finitos', () => {
    for (const tx of fixtures.transactions) {
      expect(Number.isFinite(tx.amount), tx.id).toBe(true);
      expect(tx.amount, tx.id).toBeGreaterThan(0);
    }
  });

  it('fechas válidas en los últimos 3 meses y nunca en el futuro', () => {
    // Comparación a granularidad de DÍA (las filas son mediodía UTC: una
    // fila de HOY a las 12:00Z no es "futura" — lo es a nivel de fecha).
    const nowDay = NOW.toISOString().split('T')[0];
    const threeMonthsAgo = new Date(NOW);
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 2);
    threeMonthsAgo.setDate(1);
    const fromDay = threeMonthsAgo.toISOString().split('T')[0];

    for (const tx of fixtures.transactions) {
      const parsed = new Date(tx.occurredOn);
      expect(Number.isNaN(parsed.getTime()), tx.id).toBe(false);
      const txDay = tx.occurredOn.split('T')[0];
      // Comparación lexicográfica: válida para fechas ISO `YYYY-MM-DD`.
      expect(txDay >= fromDay, tx.id).toBe(true);
      expect(txDay <= nowDay, tx.id).toBe(true);
    }
  });

  it('los colores de categoría son claves de token (nunca HEX)', () => {
    for (const cat of fixtures.categories) {
      expect(cat.color, cat.id).toMatch(/^cat-(1[0-2]|[1-9])$/);
    }
  });
});

describe('demo-fixtures — presupuesto', () => {
  it('partidas referencian categorías existentes y el periodo es el mes actual', () => {
    const budget = fixtures.budget!;
    expect(budget.period).toBe('monthly');
    for (const item of budget.items) {
      expect(categoryIds.has(item.categoryId), item.id).toBe(true);
      expect(item.plannedAmount).toBeGreaterThan(0);
      expect(item.alertThresholdPct).toBe(80);
    }
    const start = new Date(budget.startDate);
    const end = new Date(budget.endDate);
    expect(start.getTime()).toBeLessThan(end.getTime());
    // El budget cubre el mes de `NOW` (inicio = día 1, fin = último día).
    expect(start.getUTCMonth()).toBe(NOW.getUTCMonth());
    expect(start.getUTCDate()).toBe(1);
    expect(end.getUTCMonth()).toBe(NOW.getUTCMonth());
  });
});

describe('demo-fixtures — clamp del mes actual (sin datos futuros)', () => {
  it('con `now` temprano (día 2), las filas del mes actual caen en día ≤ 2', () => {
    const early = new Date('2026-03-02T08:00:00.000Z');
    const earlyDay = early.toISOString().split('T')[0];
    const earlyFixtures = buildDemoFixtures(early);
    for (const tx of earlyFixtures.transactions) {
      const parsed = new Date(tx.occurredOn);
      const txDay = tx.occurredOn.split('T')[0];
      const isCurrentMonth =
        parsed.getUTCFullYear() === early.getUTCFullYear() &&
        parsed.getUTCMonth() === early.getUTCMonth();
      if (isCurrentMonth) {
        expect(parsed.getUTCDate(), tx.id).toBeLessThanOrEqual(2);
      }
      // Nunca futura (a nivel de día), incluso con `now` temprano.
      expect(txDay <= earlyDay, tx.id).toBe(true);
    }
  });
});