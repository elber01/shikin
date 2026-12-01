import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  computeAlerts,
  toLegacyAlerts,
  type AlertEngineInput,
} from '@/lib/finzen/alerts';

/**
 * Fase 1 — Motor de alertas (puro).
 *
 * Este suite es el LOCK del contrato VISIBLE del motor: los ids, tipos,
 * severidades y textos son lo que la UI muestra (y lo que la API v1
 * devuelve). Cualquier cambio aquí es un cambio de contrato.
 *
 * La fixture es FIJA: activa las 5 reglas a la vez y permite afirmar los
 * valores EXACTOS (port del motor histórico que vivía en `use-alerts.ts`).
 */

// ─────────────────────────────────────────────────────────────
// Fixture
// ─────────────────────────────────────────────────────────────

const CATEGORIES = [
  { id: 'cat-food', name: 'Food', nameEs: 'Comida' },
  { id: 'cat-rent', name: 'Rent', nameEs: 'Renta' },
  { id: 'cat-travel', name: 'Travel', nameEs: 'Viajes' },
  { id: 'cat-fun', name: 'Fun', nameEs: 'Ocio' },
  { id: 'cat-salary', name: 'Salary', nameEs: 'Salario' },
];

const BUDGET = {
  id: 'budget-1',
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  items: [
    { id: 'item-food', categoryId: 'cat-food', plannedAmount: 100, alertThresholdPct: 80 },
    { id: 'item-rent', categoryId: 'cat-rent', plannedAmount: 400, alertThresholdPct: 70 },
  ],
};

const TRANSACTIONS = [
  // Histórico de Food (2 meses ⇒ puede disparar el pico).
  { id: 'tx-food-sep', type: 'expense', amount: 200, currency: 'USD', categoryId: 'cat-food', description: 'Groceries Sep', occurredOn: '2026-09-10T12:00:00.000Z' },
  { id: 'tx-food-oct', type: 'expense', amount: 200, currency: 'USD', categoryId: 'cat-food', description: 'Groceries Oct', occurredOn: '2026-10-10T12:00:00.000Z' },
  { id: 'tx-food-nov', type: 'expense', amount: 100, currency: 'USD', categoryId: 'cat-food', description: 'Groceries Nov', occurredOn: '2026-11-05T12:00:00.000Z' },
  // Travel: 2 meses de historial (promedio 100) + mes actual 400 ⇒ pico.
  { id: 'tx-travel-sep', type: 'expense', amount: 100, currency: 'USD', categoryId: 'cat-travel', description: 'Train', occurredOn: '2026-09-15T12:00:00.000Z' },
  { id: 'tx-travel-oct', type: 'expense', amount: 100, currency: 'USD', categoryId: 'cat-travel', description: 'Train', occurredOn: '2026-10-15T12:00:00.000Z' },
  { id: 'tx-travel-nov', type: 'expense', amount: 400, currency: 'USD', categoryId: 'cat-travel', description: 'Flight', occurredOn: '2026-11-20T12:00:00.000Z' },
  // Fun: 3 meses pequeños (60) + un gasto grande (600) ⇒ transaction inusual.
  { id: 'tx-fun-aug', type: 'expense', amount: 60, currency: 'USD', categoryId: 'cat-fun', description: 'Cinema Aug', occurredOn: '2026-08-05T12:00:00.000Z' },
  { id: 'tx-fun-sep', type: 'expense', amount: 60, currency: 'USD', categoryId: 'cat-fun', description: 'Cinema Sep', occurredOn: '2026-09-05T12:00:00.000Z' },
  { id: 'tx-fun-oct', type: 'expense', amount: 60, currency: 'USD', categoryId: 'cat-fun', description: 'Cinema Oct', occurredOn: '2026-10-05T12:00:00.000Z' },
  { id: 'tx-concert', type: 'expense', amount: 600, currency: 'USD', categoryId: 'cat-fun', description: 'Concert', occurredOn: '2026-11-12T12:00:00.000Z' },
  // Rent del mes de referencia ⇒ 75 % del planificado (umbral 70 ⇒ warning).
  { id: 'tx-rent-nov', type: 'expense', amount: 300, currency: 'USD', categoryId: 'cat-rent', description: 'Rent', occurredOn: '2026-11-03T12:00:00.000Z' },
  // Ingreso del mes ⇒ ratio de ahorro 4 % (< 10 %).
  { id: 'tx-salary-nov', type: 'income', amount: 1500, currency: 'USD', categoryId: 'cat-salary', description: 'Salary', occurredOn: '2026-11-01T12:00:00.000Z' },
];

const REFERENCE_DATE = new Date(2026, 10, 20); // 20-nov-2026 (día > 5 ⇒ pronóstico)

function input(overrides: Partial<AlertEngineInput> = {}): AlertEngineInput {
  return {
    transactions: TRANSACTIONS,
    budget: BUDGET,
    categories: CATEGORIES,
    baseCurrency: 'USD',
    referenceDate: REFERENCE_DATE,
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────
// Paridad exacta de las 5 reglas
// ─────────────────────────────────────────────────────────────

describe('motor de alertas — paridad exacta (contrato visible)', () => {
  it('produce las 5 reglas con ids, tipos, severidades y textos EXACTOS', () => {
    const alerts = computeAlerts(input());

    expect(alerts.map((a) => a.id)).toEqual([
      'budget_over_item-food',
      'budget_warn_item-rent',
      'spike_cat-travel',
      'savings_low',
      'forecast_negative',
      'unusual_tx-concert',
    ]);

    expect(alerts.map((a) => a.type)).toEqual([
      'budget_threshold',
      'budget_threshold',
      'expense_spike',
      'savings_suggestion',
      'cash_flow_forecast',
      'unusual_transaction',
    ]);

    expect(alerts.map((a) => a.severity)).toEqual([
      'critical',
      'warning',
      'warning',
      'warning',
      'critical',
      'info',
    ]);

    // Títulos: el nombre visible es `nameEs || name` en ES **y** EN.
    expect(alerts[0].titleEs).toBe('Comida: presupuesto excedido');
    expect(alerts[0].titleEn).toBe('Comida: budget exceeded');
    expect(alerts[1].titleEs).toBe('Renta: 75% del presupuesto');
    expect(alerts[1].titleEn).toBe('Renta: 75% of budget');
    expect(alerts[2].titleEs).toBe('Pico de gasto en Viajes');
    expect(alerts[2].titleEn).toBe('Spending spike in Viajes');
    expect(alerts[3].titleEs).toBe('Ratio de ahorro bajo');
    expect(alerts[3].titleEn).toBe('Low savings ratio');
    expect(alerts[4].titleEs).toBe('Pronóstico: saldo negativo a fin de mes');
    expect(alerts[4].titleEn).toBe('Forecast: negative balance by month-end');
    expect(alerts[5].titleEs).toBe('Transacción inusual en Ocio');
    expect(alerts[5].titleEn).toBe('Unusual transaction in Ocio');

    // Mensajes (byte a byte).
    expect(alerts[0].messageEs).toBe('Has gastado 100% del presupuesto (100 de 100).');
    expect(alerts[0].messageEn).toBe("You've spent 100% of budget (100 of 100).");
    expect(alerts[1].messageEs).toBe('Te queda 100 para este mes.');
    expect(alerts[1].messageEn).toBe('You have 100 left this month.');
    expect(alerts[2].messageEs).toBe(
      'Gastaste 300% más que el promedio de los últimos 3 meses (promedio: 100, actual: 400).'
    );
    expect(alerts[2].messageEn).toBe(
      'You spent 300% more than the 3-month average (avg: 100, current: 400).'
    );
    expect(alerts[3].messageEs).toBe(
      'Tu ratio de ahorro es 6.7%. Considera reducir gastos para ahorrar al menos 10%.'
    );
    expect(alerts[3].messageEn).toBe(
      'Your savings ratio is 6.7%. Consider reducing spending to save at least 10%.'
    );
    expect(alerts[4].messageEs).toBe(
      'Al ritmo actual, proyectas gastar 2100 y ganar 1500, con un déficit de 600.'
    );
    expect(alerts[4].messageEn).toBe(
      "At current rate, you'll spend 2100 and earn 1500, with a deficit of 600."
    );
    expect(alerts[5].messageEs).toBe(
      '"Concert" (600) es 3.1x el promedio de la categoría (195).'
    );
    expect(alerts[5].messageEn).toBe(
      '"Concert" (600) is 3.1x the category average (195).'
    );
  });

  it('el `data` discriminado lleva los datos REALES de cada regla', () => {
    const alerts = computeAlerts(input());

    const budget = alerts[0].data;
    expect(budget.kind).toBe('budget_threshold');
    if (budget.kind !== 'budget_threshold') throw new Error('kind inesperado');
    expect(budget.itemId).toBe('item-food');
    expect(budget.categoryId).toBe('cat-food');
    expect(budget.categoryName).toBe('Food');
    expect(budget.categoryLabel).toBe('Comida');
    expect(budget.pct).toBe(100);
    expect(budget.spent).toBe(100);
    expect(budget.planned).toBe(100);
    expect(budget.threshold).toBe(80);

    const savings = alerts[3].data;
    expect(savings.kind).toBe('savings_suggestion');
    if (savings.kind !== 'savings_suggestion') throw new Error('kind inesperado');
    expect(savings.income).toBe(1500);
    expect(savings.expenses).toBe(1400);
    expect(savings.savingsRatio).toBeCloseTo(6.67, 2);

    const unusual = alerts[5].data;
    expect(unusual.kind).toBe('unusual_transaction');
    if (unusual.kind !== 'unusual_transaction') throw new Error('kind inesperado');
    expect(unusual.transactionId).toBe('tx-concert');
    expect(unusual.amount).toBe(600);
    expect(unusual.avg).toBe(195);
  });

  it('sin presupuesto no hay alerta de presupuesto', () => {
    const alerts = computeAlerts(input({ budget: null }));
    expect(alerts.some((a) => a.type === 'budget_threshold')).toBe(false);
    // Las demás reglas siguen igual.
    expect(alerts.map((a) => a.id)).toEqual([
      'spike_cat-travel',
      'savings_low',
      'forecast_negative',
      'unusual_tx-concert',
    ]);
  });

  it('una categoría sin nombre localizado usa `name`; sin categoría usa `—`', () => {
    const alerts = computeAlerts(
      input({
        categories: [{ id: 'cat-food', name: 'Food', nameEs: null }],
        budget: {
          ...BUDGET,
          items: [{ id: 'item-x', categoryId: 'cat-missing', plannedAmount: 10, alertThresholdPct: 1 }],
        },
        transactions: [
          {
            id: 'tx-x',
            type: 'expense',
            amount: 100,
            currency: 'USD',
            categoryId: 'cat-missing',
            description: 'X',
            occurredOn: '2026-11-05T12:00:00.000Z',
          },
        ],
      })
    );

    const budget = alerts[0];
    expect(budget.titleEs).toBe('—: presupuesto excedido');
    expect(budget.titleEn).toBe('—: budget exceeded');
  });
});

// ─────────────────────────────────────────────────────────────
// `budgetScope` (D6): un parámetro, no dos implementaciones
// ─────────────────────────────────────────────────────────────

describe('motor de alertas — budgetScope', () => {
  it('`reference_month` (por defecto) usa el mes de referencia', () => {
    const alerts = computeAlerts(input());
    const budget = alerts[0].data;
    if (budget.kind !== 'budget_threshold') throw new Error('kind inesperado');
    expect(budget.spent).toBe(100);
    expect(budget.pct).toBe(100);
  });

  it('`budget_period` usa el periodo PROPIO del presupuesto', () => {
    const alerts = computeAlerts(
      input({
        budgetScope: 'budget_period',
        budget: { ...BUDGET, startDate: '2026-10-01', endDate: '2026-11-30' },
      })
    );
    const budget = alerts[0].data;
    if (budget.kind !== 'budget_threshold') throw new Error('kind inesperado');
    // Oct (200) + Nov (100) = 300 ⇒ 300 % del planificado (100).
    expect(budget.spent).toBe(300);
    expect(budget.pct).toBe(300);
    expect(alerts[0].messageEs).toBe('Has gastado 300% del presupuesto (300 de 100).');
  });
});

// ─────────────────────────────────────────────────────────────
// Proyección legacy (`{ severity, message }`, 2 tipos)
// ─────────────────────────────────────────────────────────────

describe('motor de alertas — proyección legacy', () => {
  it('solo proyecta `budget_threshold` y `savings_suggestion`', () => {
    const legacy = toLegacyAlerts(computeAlerts(input()));

    expect(legacy).toEqual([
      { severity: 'critical', message: 'Food: budget exceeded (100%)' },
      { severity: 'warning', message: 'Rent: approaching limit (75%)' },
      { severity: 'warning', message: 'Savings ratio is 6.7% (below 10%)' },
    ]);
  });

  it('la severidad legacy NUNCA es `info`', () => {
    const legacy = toLegacyAlerts(computeAlerts(input()));
    for (const alert of legacy) {
      expect(['critical', 'warning']).toContain(alert.severity);
    }
  });

  it('usa el nombre CANÓNICO (`name`), no `nameEs`', () => {
    const legacy = toLegacyAlerts(computeAlerts(input()));
    expect(legacy[0].message).toBe('Food: budget exceeded (100%)');
    expect(legacy[0].message).not.toContain('Comida');
  });

  it('el ahorro se proyecta SIEMPRE como `warning`', () => {
    // Gastos ≥ ingresos ⇒ el motor dice `critical`, la legacy dice `warning`.
    const alerts = computeAlerts(
      input({
        transactions: [
          {
            id: 'tx-salary',
            type: 'income',
            amount: 100,
            currency: 'USD',
            categoryId: 'cat-salary',
            description: 'Salary',
            occurredOn: '2026-11-01T12:00:00.000Z',
          },
          {
            id: 'tx-big',
            type: 'expense',
            amount: 200,
            currency: 'USD',
            categoryId: 'cat-food',
            description: 'Big',
            occurredOn: '2026-11-05T12:00:00.000Z',
          },
        ],
        budget: null,
      })
    );

    const savings = alerts.find((a) => a.id === 'savings_low');
    expect(savings?.severity).toBe('critical');

    const legacy = toLegacyAlerts(alerts);
    expect(legacy).toEqual([
      { severity: 'warning', message: 'Savings ratio is -100.0% (below 10%)' },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────
// Pureza del módulo (sin React / Next / Prisma / BD)
// ─────────────────────────────────────────────────────────────

describe('motor de alertas — pureza', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'src', 'lib', 'finzen', 'alerts.ts'),
    'utf8'
  );

  it('no importa react, next, @/lib/db ni @prisma/client', () => {
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);

    expect(imports).not.toContain('react');
    expect(imports.some((i) => i === 'next' || i.startsWith('next/'))).toBe(false);
    expect(imports).not.toContain('@/lib/db');
    expect(imports).not.toContain('@prisma/client');

    // Además, el código no menciona ni la BD ni Prisma.
    expect(source).not.toContain('@/lib/db');
    expect(source).not.toContain('@prisma/client');
    expect(source).not.toContain('prisma.');
  });

  it('los imports del motor son solo módulos puros de `src/lib/finzen`', () => {
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const specifier of imports) {
      expect(specifier.startsWith('@/lib/finzen/')).toBe(true);
    }
  });
});
