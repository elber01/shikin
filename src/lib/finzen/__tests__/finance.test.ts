import { describe, expect, it } from 'vitest';
import {
  computeDelta,
  computeMonthlyFlows,
  computeNetWorth,
  computeNetWorthHistory,
  computeNetWorthSeries,
  computePreviousMonthlyFlow,
  computeTotalAssets,
  computeTotalEquity,
  computeTotalLiabilities,
} from '@/lib/finzen/finance';
import { FX_RATES } from '@/lib/finzen/currency';

/**
 * P1 — Dominio financiero (convención 10-U0).
 *
 * `computeMonthlyFlows` es la ÚNICA fuente de verdad de los flujos por mes
 * (gráfico y tarjetas de totales usan el mismo periodo) y el net worth excluye
 * las cuentas virtuales `income`/`expense`.
 */
describe('computeMonthlyFlows', () => {
  const tx = (
    type: string,
    amount: number,
    occurredOn: string,
    currency = 'USD'
  ) => ({ type, amount, currency, occurredOn });

  it('crea un bucket por mes de la ventana, en orden', () => {
    // `endMonth` es 0-11: 10 = noviembre → la ventana de 3 meses es sep-oct-nov.
    const flows = computeMonthlyFlows([], 'USD', 3, 2026, 10);
    expect(flows.map((f) => f.key)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(flows.every((f) => f.income === 0 && f.expenses === 0)).toBe(true);
  });

  it('agrega ingresos y gastos en su mes', () => {
    const flows = computeMonthlyFlows(
      [
        tx('income', 100, '2026-11-02T10:00:00.000Z'),
        tx('income', 50, '2026-11-20T10:00:00.000Z'),
        tx('expense', 30, '2026-11-05T10:00:00.000Z'),
        tx('expense', 20, '2026-12-01T10:00:00.000Z'),
      ],
      'USD',
      2,
      2026,
      11
    );
    const nov = flows.find((f) => f.key === '2026-11');
    const dec = flows.find((f) => f.key === '2026-12');
    expect(nov?.income).toBe(150);
    expect(nov?.expenses).toBe(30);
    expect(nov?.net).toBe(120);
    expect(dec?.income).toBe(0);
    expect(dec?.expenses).toBe(20);
    expect(dec?.net).toBe(-20);
  });

  it('ignora las transacciones fuera de la ventana', () => {
    const flows = computeMonthlyFlows(
      [tx('expense', 999, '2026-01-01T10:00:00.000Z')],
      'USD',
      2,
      2026,
      11
    );
    expect(flows.reduce((sum, f) => sum + f.expenses, 0)).toBe(0);
  });

  it('ignora las transferencias (no alteran el net worth)', () => {
    const flows = computeMonthlyFlows(
      [tx('transfer', 500, '2026-11-05T10:00:00.000Z')],
      'USD',
      1,
      2026,
      10
    );
    expect(flows[0].income).toBe(0);
    expect(flows[0].expenses).toBe(0);
    expect(flows[0].net).toBe(0);
  });

  it('convierte a la moneda base', () => {
    const flows = computeMonthlyFlows(
      [tx('expense', 60.5, '2026-11-05T10:00:00.000Z', 'DOP')],
      'USD',
      1,
      2026,
      10
    );
    expect(flows[0].expenses).toBeCloseTo(1, 10);
  });
});

describe('computePreviousMonthlyFlow', () => {
  const tx = (type: string, amount: number, occurredOn: string) => ({
    type,
    amount,
    currency: 'USD',
    occurredOn,
  });

  it.each([
    {
      name: 'noviembre compara contra octubre',
      viewYear: 2026,
      viewMonth: 10,
      expectedKey: '2026-10',
      olderDate: '2026-09-15T12:00:00.000Z',
      previousDate: '2026-10-15T12:00:00.000Z',
      currentDate: '2026-11-15T12:00:00.000Z',
    },
    {
      name: 'diciembre compara contra noviembre',
      viewYear: 2026,
      viewMonth: 11,
      expectedKey: '2026-11',
      olderDate: '2026-10-15T12:00:00.000Z',
      previousDate: '2026-11-15T12:00:00.000Z',
      currentDate: '2026-12-15T12:00:00.000Z',
    },
    {
      name: 'enero compara contra diciembre del año anterior',
      viewYear: 2027,
      viewMonth: 0,
      expectedKey: '2026-12',
      olderDate: '2026-11-15T12:00:00.000Z',
      previousDate: '2026-12-15T12:00:00.000Z',
      currentDate: '2027-01-15T12:00:00.000Z',
    },
  ])('$name', ({ viewYear, viewMonth, expectedKey, olderDate, previousDate, currentDate }) => {
    const flow = computePreviousMonthlyFlow(
      [
        tx('income', 999, olderDate),
        tx('expense', 999, olderDate),
        tx('income', 100, previousDate),
        tx('expense', 20, previousDate),
        tx('income', 40, currentDate),
        tx('expense', 5, currentDate),
      ],
      'USD',
      viewYear,
      viewMonth
    );

    expect(flow).toMatchObject({ key: expectedKey, income: 100, expenses: 20, net: 80 });
  });
});

describe('computeNetWorth', () => {
  const account = (accountType: string, currentBalance: number, currency = 'USD') => ({
    accountType,
    currentBalance,
    currency,
  });

  it('asset + investment + equity suman', () => {
    expect(
      computeNetWorth(
        [
          account('asset', 1000),
          account('investment', 500),
          account('equity', 250),
        ],
        'USD'
      )
    ).toBe(1750);
  });

  it('liability resta (en valor absoluto)', () => {
    expect(computeNetWorth([account('asset', 1000), account('liability', 300)], 'USD')).toBe(700);
    expect(computeNetWorth([account('liability', -300)], 'USD')).toBe(-300);
  });

  it('las cuentas virtuales income/expense NO cuentan', () => {
    expect(
      computeNetWorth(
        [account('asset', 1000), account('income', 9999), account('expense', 9999)],
        'USD'
      )
    ).toBe(1000);
  });

  it('los totales de activos y pasivos son consistentes', () => {
    const accounts = [account('asset', 1000), account('investment', 200), account('liability', 300)];
    expect(computeTotalAssets(accounts, 'USD')).toBe(1200);
    expect(computeTotalLiabilities(accounts, 'USD')).toBe(300);
  });

  it('convierte a la moneda base', () => {
    expect(computeNetWorth([account('asset', 60.5, 'DOP')], 'USD')).toBeCloseTo(1, 10);
  });
});

describe('computeTotalEquity (Fase 1)', () => {
  const account = (accountType: string, currentBalance: number, currency = 'USD') => ({
    accountType,
    currentBalance,
    currency,
  });

  it('suma SOLO las cuentas `equity`', () => {
    expect(
      computeTotalEquity(
        [
          account('asset', 1000),
          account('equity', 250),
          account('equity', 100),
          account('liability', 300),
        ],
        'USD'
      )
    ).toBe(350);
  });

  it('las cuentas virtuales income/expense NO cuentan', () => {
    expect(
      computeTotalEquity(
        [account('income', 9999), account('expense', 9999)],
        'USD'
      )
    ).toBe(0);
  });

  it('convierte a la moneda base', () => {
    expect(computeTotalEquity([account('equity', 60.5, 'DOP')], 'USD')).toBeCloseTo(1, 10);
  });

  it('el patrimonio = activos + patrimonio − pasivos', () => {
    const accounts = [
      account('asset', 1000),
      account('investment', 500),
      account('equity', 250),
      account('liability', 300),
    ];
    expect(
      computeTotalAssets(accounts, 'USD') +
        computeTotalEquity(accounts, 'USD') -
        computeTotalLiabilities(accounts, 'USD')
    ).toBe(computeNetWorth(accounts, 'USD'));
  });
});

describe('computeNetWorthHistory', () => {
  it('reconstruye la historia hacia atrás restando los flujos netos', () => {
    const history = computeNetWorthHistory(1000, [
      { key: '2026-10', year: 2026, month: 9, income: 100, expenses: 50, net: 50 },
      { key: '2026-11', year: 2026, month: 10, income: 200, expenses: 100, net: 100 },
    ]);
    expect(history).toEqual([900, 1000]);
  });
});

describe('computeDelta', () => {
  it('devuelve undefined sin base de comparación (no hay "+0%" inventado)', () => {
    expect(computeDelta(100, 0)).toBeUndefined();
    expect(computeDelta(0, 0)).toBeUndefined();
  });

  it('calcula la variación porcentual', () => {
    expect(computeDelta(150, 100)).toBeCloseTo(50, 10);
    expect(computeDelta(50, 100)).toBeCloseTo(-50, 10);
  });
});

/**
 * Ola 3 · F6 — serie completa de patrimonio neto (spec
 * `docs/specs/net-worth-chart.md` §8): fixtures conocidos, paridad con
 * `computeNetWorth`, mes parcial, FX inyectada y neutralidad de transfers.
 */
describe('computeNetWorthSeries (Ola 3 · F6)', () => {
  // Fecha FIJA: la serie es determinista en los tests.
  const now = new Date(2026, 11, 26); // 26-dic-2026
  const tx = (
    type: string,
    amount: number,
    occurredOn: string,
    currency = 'USD'
  ) => ({ type, amount, currency, occurredOn });
  const account = (accountType: string, currentBalance: number, currency = 'USD') => ({
    accountType,
    currentBalance,
    currency,
  });

  it('sin transacciones devuelve serie vacía (nunca inventa historia)', () => {
    expect(computeNetWorthSeries([], 5000, 'USD', FX_RATES, now)).toEqual([]);
  });

  it('la ventana empieza en el mes del primer movimiento y termina en el mes actual', () => {
    const series = computeNetWorthSeries(
      [tx('income', 500, '2026-09-10T12:00:00.000Z')],
      500,
      'USD',
      FX_RATES,
      now
    );
    expect(series.map((p) => p.key)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
  });

  it('paridad: el último punto == computeNetWorth de hoy y está marcado como parcial', () => {
    const accounts = [account('asset', 1000), account('liability', 300)];
    const netWorth = computeNetWorth(accounts, 'USD', FX_RATES);
    const series = computeNetWorthSeries(
      [tx('expense', 100, '2026-11-15T12:00:00.000Z')],
      netWorth,
      'USD',
      FX_RATES,
      now
    );
    const last = series[series.length - 1];
    expect(last.value).toBe(netWorth);
    expect(last.partial).toBe(true);
    // Solo el mes en curso es parcial; los cierres anteriores no.
    expect(series.slice(0, -1).every((p) => !p.partial)).toBe(true);
  });

  it('reconstruye hacia atrás: un gasto posterior eleva el punto anterior', () => {
    // Gastos: 100 en octubre (ancla) + 200 en noviembre (evento). Valor
    // actual 1000. history[mes] = actual − Σ(flujos de meses POSTERIORES):
    // octubre = 1000 − (nov −200 + dic 0) = 1200; nov = dic = 1000.
    const series = computeNetWorthSeries(
      [
        tx('expense', 100, '2026-10-15T12:00:00.000Z'),
        tx('expense', 200, '2026-11-15T12:00:00.000Z'),
      ],
      1000,
      'USD',
      FX_RATES,
      now
    );
    expect(series.map((p) => p.key)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(series.find((p) => p.key === '2026-10')?.value).toBe(1200);
    expect(series.find((p) => p.key === '2026-11')?.value).toBe(1000);
    expect(series.find((p) => p.key === '2026-12')?.value).toBe(1000);
  });

  it('los meses sin flujos quedan planos (dato real, no decoración)', () => {
    // Gastos en octubre (100) y diciembre (50); noviembre SIN flujos ⇒
    // octubre (1050) == noviembre (1050): sin movimiento no hay delta.
    const series = computeNetWorthSeries(
      [
        tx('expense', 100, '2026-10-15T12:00:00.000Z'),
        tx('expense', 50, '2026-12-15T12:00:00.000Z'),
      ],
      1000,
      'USD',
      FX_RATES,
      now
    );
    expect(series.find((p) => p.key === '2026-10')?.value).toBe(1050);
    expect(series.find((p) => p.key === '2026-11')?.value).toBe(1050);
    expect(series.find((p) => p.key === '2026-12')?.value).toBe(1000);
  });

  it('las transferencias no alteran la serie (net worth neutral)', () => {
    const series = computeNetWorthSeries(
      [tx('transfer', 500, '2026-11-05T12:00:00.000Z')],
      1000,
      'USD',
      FX_RATES,
      now
    );
    expect(series.length).toBeGreaterThan(0);
    expect(series.every((p) => p.value === 1000)).toBe(true);
  });

  it('valúa los montos multi-moneda con las tasas inyectadas (FX vigente)', () => {
    // Ancla en octubre (100 USD) + evento en noviembre: gasto de 12000 DOP
    // con tasa inyectada de 50 DOP/USD ⇒ 240 USD. octubre = 1000 − (−240) =
    // 1240. Con FX_RATES (DOP 60.5) sería ≈1198.35 — afirmar 1240 exacto
    // prueba que la conversión usó la tasa inyectada, no la estática.
    const rates = { ...FX_RATES, DOP: 50 };
    const series = computeNetWorthSeries(
      [
        tx('expense', 100, '2026-10-15T12:00:00.000Z'),
        tx('expense', 12000, '2026-11-15T12:00:00.000Z', 'DOP'),
      ],
      1000,
      'USD',
      rates,
      now
    );
    expect(series.find((p) => p.key === '2026-10')?.value).toBe(1240);
    expect(series.find((p) => p.key === '2026-11')?.value).toBe(1000);
  });

  it('las transacciones futuras no crean historia (ventana acotada al mes actual)', () => {
    const series = computeNetWorthSeries(
      [tx('expense', 100, '2027-03-15T12:00:00.000Z')],
      1000,
      'USD',
      FX_RATES,
      now
    );
    expect(series.map((p) => p.key)).toEqual(['2026-12']);
    expect(series[0].value).toBe(1000);
    expect(series[0].partial).toBe(true);
  });
});
