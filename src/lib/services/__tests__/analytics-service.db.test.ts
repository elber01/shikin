import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import {
  getBudgetProgressForUser,
  getMonthlySummaryForUser,
  getNetWorthForUser,
  getV1MonthlySummaryForUser,
} from '@/lib/services/analytics-service';

/**
 * Fase 1 — `analytics-service` contra la BD REAL (SQLite TEMPORAL).
 *
 * Locks de las correcciones documentadas en SDD §2 (nota Fase 1):
 * - el patrimonio CONVIERTE a la `baseCurrency` e INCLUYE `equity`,
 * - las cuentas virtuales `income`/`expense` NO cuentan,
 * - el resumen legacy CONVIERTE a la `baseCurrency`,
 * - el resumen v1 (`/api/v1/summary`) NO convierte (contrato CONGELADO) y su
 *   `currency` es la moneda MÁS FRECUENTE (estadística, no conversión),
 * - el progreso de presupuesto usa el periodo PROPIO del presupuesto,
 * - TODO lo que se lee está SCOPEADO por `userId`.
 *
 * Ola 3 · F2 — `convertPlanned` (opt-in): el wire v1 sigue devolviendo
 * `planned` TAL CUAL; la conversión sólo se prueba con el flag encendido. El
 * lector de tasas FX es un stub controlado (cero red real y cero interferencia
 * con la BD temporal compartida — `transactions-service.db.test.ts` hace
 * `deleteMany({})` sobre `FxRateSnapshot`).
 */
const fxStub = vi.hoisted(() => ({
  latestRates: null as Record<string, number> | null,
}));

vi.mock('@/lib/services/fx-service', () => ({
  getLatestCachedRates: async () => fxStub.latestRates,
}));

const USER_C = 'user-an-c';
const USER_D = 'user-an-d';
const USER_E = 'user-an-e';

const CAT_EXPENSE = 'cat-an-expense';
const CAT_INCOME = 'cat-an-income';
const CAT_FOREIGN = 'cat-an-foreign-private';
const CAT_GLOBAL = 'cat-an-global';
const ACCOUNT_E = 'acc-an-e';
const TX_E_FOREIGN = 'tx-an-e-foreign-category';
const TX_E_GLOBAL = 'tx-an-e-global-category';
const TX_E_UNCATEGORIZED = 'tx-an-e-uncategorized';

describe('analytics-service — patrimonio, resumen y presupuesto', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        {
          id: USER_C,
          email: 'an-c@example.invalid',
          name: 'AN C',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'DOP',
          preferredLang: 'es',
        },
        {
          id: USER_D,
          email: 'an-d@example.invalid',
          name: 'AN D',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'DOP',
          preferredLang: 'es',
        },
      ],
    });

    await db.account.createMany({
      data: [
        { id: 'acc-an-asset', userId: USER_C, name: 'Activo', accountType: 'asset', currency: 'USD', currentBalance: 1000 },
        { id: 'acc-an-invest', userId: USER_C, name: 'Inversión', accountType: 'investment', currency: 'USD', currentBalance: 500 },
        { id: 'acc-an-equity', userId: USER_C, name: 'Patrimonio', accountType: 'equity', currency: 'USD', currentBalance: 200 },
        { id: 'acc-an-liability', userId: USER_C, name: 'Deuda', accountType: 'liability', currency: 'USD', currentBalance: 300 },
        // Cuentas VIRTUALES: no cuentan en el patrimonio.
        { id: 'acc-an-income', userId: USER_C, name: 'Ingresos', accountType: 'income', currency: 'USD', currentBalance: 9999 },
        { id: 'acc-an-expense', userId: USER_C, name: 'Gastos', accountType: 'expense', currency: 'USD', currentBalance: 9999 },
      ],
    });

    await db.category.createMany({
      data: [
        { id: CAT_EXPENSE, userId: USER_C, name: 'Food', nameEs: 'Comida', direction: 'expense' },
        { id: CAT_INCOME, userId: USER_C, name: 'Salary', nameEs: 'Salario', direction: 'income' },
      ],
    });

    await db.transaction.createMany({
      data: [
        {
          id: 'tx-an-nov-expense',
          userId: USER_C,
          type: 'expense',
          amount: 100,
          currency: 'USD',
          fromAccountId: 'acc-an-asset',
          toAccountId: `x_${CAT_EXPENSE}`,
          categoryId: CAT_EXPENSE,
          description: 'Comida de noviembre',
          occurredOn: new Date(2026, 10, 5, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          id: 'tx-an-nov-income',
          userId: USER_C,
          type: 'income',
          amount: 500,
          currency: 'USD',
          fromAccountId: `x_${CAT_INCOME}`,
          toAccountId: 'acc-an-asset',
          categoryId: CAT_INCOME,
          description: 'Salario de noviembre',
          occurredOn: new Date(2026, 10, 7, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          id: 'tx-an-oct-expense',
          userId: USER_C,
          type: 'expense',
          amount: 200,
          currency: 'USD',
          fromAccountId: 'acc-an-asset',
          toAccountId: `x_${CAT_EXPENSE}`,
          categoryId: CAT_EXPENSE,
          description: 'Comida de octubre',
          occurredOn: new Date(2026, 9, 20, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          // De OTRO usuario: nunca debe entrar en las cuentas de USER_C.
          id: 'tx-an-other-user',
          userId: USER_D,
          type: 'expense',
          amount: 9999,
          currency: 'USD',
          fromAccountId: 'acc-an-asset',
          toAccountId: `x_${CAT_EXPENSE}`,
          categoryId: CAT_EXPENSE,
          description: 'Gasto ajeno',
          occurredOn: new Date(2026, 10, 6, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
      ],
    });

    await db.budget.create({
      data: {
        id: 'budget-an',
        userId: USER_C,
        name: 'Presupuesto de prueba',
        period: 'monthly',
        startDate: new Date(2026, 9, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: {
            id: 'budget-an-item',
            categoryId: CAT_EXPENSE,
            plannedAmount: 400,
            alertThresholdPct: 80,
          },
        },
      },
    });

    // Fixtures aislados para proyecciones históricas: E es dueño de las
    // transacciones/presupuesto, pero una referencia apunta a la privada de D.
    await db.user.create({
      data: {
        id: USER_E,
        email: 'an-e@example.invalid',
        name: 'AN E',
        passwordHash: 'not-a-real-hash',
        baseCurrency: 'USD',
        preferredLang: 'es',
      },
    });
    await db.account.create({
      data: {
        id: ACCOUNT_E,
        userId: USER_E,
        name: 'Cuenta propia E',
        accountType: 'asset',
        currency: 'USD',
        currentBalance: 0,
      },
    });
    await db.category.createMany({
      data: [
        {
          id: CAT_FOREIGN,
          userId: USER_D,
          name: 'Nombre privado de D',
          nameEs: 'Categoría privada de D',
          icon: '🔒',
          direction: 'expense',
        },
        {
          id: CAT_GLOBAL,
          userId: null,
          name: 'Global utilities',
          nameEs: 'Servicios globales',
          icon: '🌐',
          direction: 'expense',
          isSystem: true,
        },
      ],
    });
    await db.transaction.createMany({
      data: [
        {
          id: TX_E_FOREIGN,
          userId: USER_E,
          type: 'expense',
          amount: 25,
          currency: 'USD',
          fromAccountId: ACCOUNT_E,
          toAccountId: `x_${CAT_FOREIGN}`,
          categoryId: CAT_FOREIGN,
          description: 'Gasto histórico con categoría no disponible',
          occurredOn: new Date(2026, 10, 9, 12, 0, 0),
          tags: 'legacy',
          importSource: 'manual',
        },
        {
          id: TX_E_GLOBAL,
          userId: USER_E,
          type: 'expense',
          amount: 75,
          currency: 'USD',
          fromAccountId: ACCOUNT_E,
          toAccountId: `x_${CAT_GLOBAL}`,
          categoryId: CAT_GLOBAL,
          description: 'Gasto con categoría global válida',
          occurredOn: new Date(2026, 10, 8, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          id: TX_E_UNCATEGORIZED,
          userId: USER_E,
          type: 'expense',
          amount: 5,
          currency: 'USD',
          fromAccountId: ACCOUNT_E,
          toAccountId: 'x_uncategorized',
          categoryId: null,
          description: 'Gasto sin categoría',
          occurredOn: new Date(2026, 10, 7, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
      ],
    });
    await db.budget.create({
      data: {
        id: 'budget-an-e',
        userId: USER_E,
        name: 'Presupuesto histórico E',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: [
            {
              id: 'budget-an-e-item-foreign',
              categoryId: CAT_FOREIGN,
              plannedAmount: 100,
              alertThresholdPct: 80,
            },
            {
              id: 'budget-an-e-item-global',
              categoryId: CAT_GLOBAL,
              plannedAmount: 200,
              alertThresholdPct: 80,
            },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_C, USER_D, USER_E] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Patrimonio
  // ───────────────────────────────────────────────────────────────────────────

  it('el patrimonio incluye `equity` y excluye las cuentas virtuales', async () => {
    const result = await getNetWorthForUser(USER_C, 'USD');

    expect(result.currency).toBe('USD');
    expect(result.assets).toBe(1500); // 1000 (asset) + 500 (investment)
    expect(result.equity).toBe(200);
    expect(result.liabilities).toBe(300);
    expect(result.netWorth).toBe(1400); // 1500 + 200 − 300
  });

  it('el patrimonio CONVIERTE a la baseCurrency del usuario', async () => {
    const result = await getNetWorthForUser(USER_C); // baseCurrency del usuario = DOP

    expect(result.currency).toBe('DOP');
    expect(result.assets).toBe(90750); // 1500 USD × 60.5
    expect(result.equity).toBe(12100); // 200 USD × 60.5
    expect(result.liabilities).toBe(18150); // 300 USD × 60.5
    expect(result.netWorth).toBe(84700); // 90750 + 12100 − 18150
  });

  it('el patrimonio NO lee las cuentas de otro usuario', async () => {
    const mine = await getNetWorthForUser(USER_C, 'USD');
    const other = await getNetWorthForUser(USER_D, 'USD');

    expect(other.assets).toBe(0);
    expect(other.netWorth).toBe(0);
    expect(mine.netWorth).toBe(1400);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Resumen mensual legacy (convierte) y v1 (NO convierte)
  // ───────────────────────────────────────────────────────────────────────────

  it('el resumen legacy CONVIERTE a la baseCurrency y excluye a otros usuarios', async () => {
    const result = await getMonthlySummaryForUser(USER_C, '2026-11');

    expect(result.month).toBe('2026-11');
    expect(result.currency).toBe('DOP');
    expect(result.income).toBe(30250); // 500 USD × 60.5
    expect(result.expenses).toBe(6050); // 100 USD × 60.5
    expect(result.savings).toBe(24200);
    expect(result.savingsRatio).toBe(80);
    // Solo las 2 transacciones de noviembre del usuario (no la de otro usuario).
    expect(result.transactionCount).toBe(2);
    expect(result.recentTransactions).toHaveLength(3);
    expect(result.recentTransactions.every((tx) => tx.id !== 'tx-an-other-user')).toBe(true);
  });

  it('las recientes legacy ocultan una categoría histórica no disponible y conservan una global', async () => {
    const result = await getMonthlySummaryForUser(USER_E, '2026-11', 'USD');
    const foreign = result.recentTransactions.find((tx) => tx.id === TX_E_FOREIGN);
    const global = result.recentTransactions.find((tx) => tx.id === TX_E_GLOBAL);
    const uncategorized = result.recentTransactions.find(
      (tx) => tx.id === TX_E_UNCATEGORIZED
    );

    expect(result.recentTransactions).toHaveLength(3);
    expect(foreign).toMatchObject({ category: null, categoryEs: null });
    expect(global).toMatchObject({
      category: 'Global utilities',
      categoryEs: 'Servicios globales',
    });
    expect(uncategorized).toMatchObject({ category: null, categoryEs: null });
    expect(JSON.stringify(result.recentTransactions)).not.toContain('Nombre privado de D');
    expect(JSON.stringify(result.recentTransactions)).not.toContain('Categoría privada de D');
  });

  it('el resumen v1 NO convierte (contrato congelado) y usa la moneda MÁS FRECUENTE', async () => {
    const result = await getV1MonthlySummaryForUser(USER_C, '2026-11');

    expect(result.month).toBe('2026-11');
    expect(result.currency).toBe('USD'); // estadística, NO conversión
    expect(result.expenses.total).toBe(100); // importe CRUDO (sin convertir)
    expect(result.expenses.count).toBe(1);
    expect(result.income.total).toBe(500);
    expect(result.income.count).toBe(1);
    expect(result.net).toBe(400);
    expect(result.expenses.byCategory).toEqual([
      { category: 'Comida', total: 100, count: 1 },
    ]);
  });

  it('el resumen v1 excluye las transacciones de otro usuario', async () => {
    const result = await getV1MonthlySummaryForUser(USER_C, '2026-11');
    expect(result.expenses.total).toBe(100);
  });

  it('el resumen v1 agrega lo no disponible en Sin categoría sin filtrar el nombre ajeno', async () => {
    const result = await getV1MonthlySummaryForUser(USER_E, '2026-11');

    expect(result.expenses.total).toBe(105);
    expect(result.expenses.count).toBe(3);
    expect(result.expenses.byCategory).toEqual([
      { category: 'Servicios globales', total: 75, count: 1 },
      // 25 con categoría privada histórica + 5 realmente sin categoría.
      { category: 'Sin categoría', total: 30, count: 2 },
    ]);
    expect(JSON.stringify(result)).not.toContain('Nombre privado de D');
    expect(JSON.stringify(result)).not.toContain('Categoría privada de D');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Progreso del presupuesto (D6: el periodo es un parámetro)
  // ───────────────────────────────────────────────────────────────────────────

  it('con scope `month` el gasto se limita al mes natural', async () => {
    const result = await getBudgetProgressForUser(USER_C, { kind: 'month', month: '2026-11' }, 'USD');

    expect(result.period.scope).toBe('month');
    expect(result.period.from).toBe('2026-11-01');
    expect(result.period.to).toBe('2026-11-30');
    expect(result.items).toHaveLength(1);
    expect(result.items[0].spent).toBe(100); // solo noviembre
    expect(result.items[0].planned).toBe(400);
    expect(result.items[0].remaining).toBe(300);
    expect(result.items[0].pct).toBe(25);
    expect(result.items[0].category).toBe('Food');
    expect(result.items[0].categoryEs).toBe('Comida');
    expect(result.items[0].threshold).toBe(80);
  });

  it('con scope `budget_period` el gasto usa el periodo PROPIO del presupuesto', async () => {
    const result = await getBudgetProgressForUser(
      USER_C,
      { kind: 'budget_period', now: new Date(2026, 10, 20) },
      'USD'
    );

    expect(result.period.scope).toBe('budget_period');
    expect(result.period.from).toBe('2026-10-01');
    expect(result.period.to).toBe('2026-11-30');
    expect(result.items[0].spent).toBe(300); // 200 (oct) + 100 (nov)
    expect(result.items[0].pct).toBe(75);
  });

  it('budget-progress excluye la partida no disponible y conserva la global con su gasto', async () => {
    const result = await getBudgetProgressForUser(
      USER_E,
      { kind: 'month', month: '2026-11' },
      'USD'
    );

    expect(result.items).toEqual([
      {
        category: 'Global utilities',
        categoryEs: 'Servicios globales',
        icon: '🌐',
        planned: 200,
        spent: 75,
        remaining: 125,
        pct: 37.5,
        threshold: 80,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Nombre privado de D');
    expect(JSON.stringify(result)).not.toContain('Categoría privada de D');

    // Control A/B: la exclusión es de lectura; las dos partidas persisten.
    expect(await db.budgetItem.count({ where: { budgetId: 'budget-an-e' } })).toBe(2);
  });

  it('sin presupuesto la lista de partidas está vacía (sin inventar datos)', async () => {
    const result = await getBudgetProgressForUser(USER_D, { kind: 'month', month: '2026-11' }, 'USD');
    expect(result.items).toEqual([]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Ola 3 · F2 — progreso multi-moneda (`convertPlanned` opt-in) y F7 —
  // periodo multi-mes del presupuesto.
  // ───────────────────────────────────────────────────────────────────────────

  describe('presupuestos multi-moneda y multi-mes (Ola 3 · F2/F7)', () => {
    const USER_F = 'user-an-f';
    const ACC_F = 'acc-an-f';
    const CAT_F = 'cat-an-f';
    const BUDGET_F = 'budget-an-f';
    const ITEM_F_DOP = 'budget-an-f-item-dop';

    const USER_G = 'user-an-g';
    const ACC_G = 'acc-an-g';
    const CAT_G = 'cat-an-g';
    const BUDGET_G = 'budget-an-g';
    const ITEM_G = 'budget-an-g-item';

    /** Tasas de prueba: 1 USD = 62 DOP (mapa completo, como exige el parser). */
    const RATES_62: Record<string, number> = {
      USD: 1,
      DOP: 62,
      EUR: 0.9,
      USDT: 1,
      BTC: 0.00001,
    };

    beforeAll(async () => {
      // Usuario F: presupuesto con una partida planificada en DOP.
      await db.user.create({
        data: {
          id: USER_F,
          email: 'an-f@example.invalid',
          name: 'AN F',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'USD',
          preferredLang: 'es',
        },
      });
      await db.account.create({
        data: { id: ACC_F, userId: USER_F, name: 'Cuenta F', accountType: 'asset', currency: 'USD', currentBalance: 0 },
      });
      await db.category.create({
        data: { id: CAT_F, userId: USER_F, name: 'F Food', nameEs: 'Comida F', direction: 'expense' },
      });
      await db.budget.create({
        data: {
          id: BUDGET_F,
          userId: USER_F,
          name: 'Presupuesto F',
          period: 'monthly',
          startDate: new Date(2026, 10, 1, 12, 0, 0),
          endDate: new Date(2026, 10, 30, 12, 0, 0),
          items: {
            create: {
              id: ITEM_F_DOP,
              categoryId: CAT_F,
              plannedAmount: 6200,
              currency: 'DOP',
              alertThresholdPct: 80,
            },
          },
        },
      });
      // Gasto de noviembre en USD (doble entrada: real → x_<categoryId>).
      await db.transaction.create({
        data: {
          id: 'tx-an-f-nov',
          userId: USER_F,
          type: 'expense',
          amount: 62,
          currency: 'USD',
          fromAccountId: ACC_F,
          toAccountId: `x_${CAT_F}`,
          categoryId: CAT_F,
          description: 'Comida F de noviembre',
          occurredOn: new Date(2026, 10, 15, 12, 0, 0),
        },
      });

      // Usuario G: presupuesto MULTI-MES (octubre → diciembre) con gasto en
      // los tres meses (F7: el scope `budget_period` mide TODO el rango).
      await db.user.create({
        data: {
          id: USER_G,
          email: 'an-g@example.invalid',
          name: 'AN G',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'USD',
          preferredLang: 'es',
        },
      });
      await db.account.create({
        data: { id: ACC_G, userId: USER_G, name: 'Cuenta G', accountType: 'asset', currency: 'USD', currentBalance: 0 },
      });
      await db.category.create({
        data: { id: CAT_G, userId: USER_G, name: 'G Food', nameEs: 'Comida G', direction: 'expense' },
      });
      await db.budget.create({
        data: {
          id: BUDGET_G,
          userId: USER_G,
          name: 'Presupuesto G (trimestre)',
          period: 'quarterly',
          startDate: new Date(2026, 9, 1, 12, 0, 0),
          endDate: new Date(2026, 11, 31, 12, 0, 0),
          items: {
            create: {
              id: ITEM_G,
              categoryId: CAT_G,
              plannedAmount: 300,
              currency: 'USD',
              alertThresholdPct: 80,
            },
          },
        },
      });
      await db.transaction.createMany({
        data: [
          {
            id: 'tx-an-g-oct',
            userId: USER_G,
            type: 'expense',
            amount: 100,
            currency: 'USD',
            fromAccountId: ACC_G,
            toAccountId: `x_${CAT_G}`,
            categoryId: CAT_G,
            occurredOn: new Date(2026, 9, 10, 12, 0, 0),
          },
          {
            id: 'tx-an-g-nov',
            userId: USER_G,
            type: 'expense',
            amount: 100,
            currency: 'USD',
            fromAccountId: ACC_G,
            toAccountId: `x_${CAT_G}`,
            categoryId: CAT_G,
            occurredOn: new Date(2026, 10, 10, 12, 0, 0),
          },
          {
            id: 'tx-an-g-dic',
            userId: USER_G,
            type: 'expense',
            amount: 100,
            currency: 'USD',
            fromAccountId: ACC_G,
            toAccountId: `x_${CAT_G}`,
            categoryId: CAT_G,
            occurredOn: new Date(2026, 11, 10, 12, 0, 0),
          },
        ],
      });
    });

    afterAll(async () => {
      await db.user.deleteMany({ where: { id: { in: [USER_F, USER_G] } } });
    });

    beforeEach(() => {
      fxStub.latestRates = null;
    });

    it('POR DEFECTO `planned` se devuelve TAL CUAL (wire v1 congelado)', async () => {
      // Aunque haya tasas vivas disponibles, sin opt-in no se convierte.
      fxStub.latestRates = RATES_62;

      const result = await getBudgetProgressForUser(
        USER_F,
        { kind: 'month', month: '2026-11' },
        'USD'
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0].planned).toBe(6200); // DOP crudo, sin convertir
      expect(result.items[0].spent).toBe(62);
    });

    it('con `convertPlanned: true` el planned se convierte de item.currency a baseCurrency', async () => {
      fxStub.latestRates = RATES_62; // 1 USD = 62 DOP

      const result = await getBudgetProgressForUser(
        USER_F,
        { kind: 'month', month: '2026-11' },
        'USD',
        { convertPlanned: true }
      );

      // 6200 DOP / 62 = 100 USD ⇒ magnitudes homogéneas con `spent`.
      expect(result.items[0].planned).toBe(100);
      expect(result.items[0].spent).toBe(62);
      expect(result.items[0].remaining).toBe(38);
      expect(result.items[0].pct).toBe(62);
    });

    it('sin caché FX el planned convertido degrada a las tasas estáticas FX_RATES', async () => {
      fxStub.latestRates = null; // sin snapshot ⇒ fallback estático (DOP: 60.5)

      const result = await getBudgetProgressForUser(
        USER_F,
        { kind: 'month', month: '2026-11' },
        'USD',
        { convertPlanned: true }
      );

      expect(result.items[0].planned).toBeCloseTo(6200 / 60.5, 6);
    });

    it('el scope `budget_period` de un presupuesto MULTI-MES mide el gasto de TODO el rango (F7)', async () => {
      const result = await getBudgetProgressForUser(
        USER_G,
        { kind: 'budget_period', now: new Date(2026, 11, 15) },
        'USD'
      );

      expect(result.period).toEqual({
        from: '2026-10-01',
        to: '2026-12-31',
        scope: 'budget_period',
      });
      // 100 (oct) + 100 (nov) + 100 (dic) = 300 ⇒ el rango completo, no un mes.
      expect(result.items[0].spent).toBe(300);
      expect(result.items[0].planned).toBe(300);
      expect(result.items[0].pct).toBe(100);
    });
  });
});
