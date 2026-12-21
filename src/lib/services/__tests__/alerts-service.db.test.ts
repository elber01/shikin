import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { getAlertsForUser } from '@/lib/services/alerts-service';
import { computeAlerts, type AlertEngineInput } from '@/lib/finzen/alerts';

/**
 * Fase 1 — `alerts-service` contra la BD REAL (SQLite TEMPORAL).
 *
 * El servicio NO implementa reglas: carga los datos del usuario y se los
 * pasa al motor PURO (`src/lib/finzen/alerts.ts`), que es el MISMO que
 * consume el cliente. Este suite comprueba:
 * - la PARIDAD servidor ↔ motor puro (mismos ids, tipos, severidades y datos),
 * - que las categorías de SISTEMA también se cargan (paridad con el store del
 *   cliente: si no, el título de una alerta sería `—`),
 * - que `budgetScope` es un PARÁMETRO (D6), no dos implementaciones,
 * - el SCOPING por `userId` (un usuario NO ve alertas de otro).
 */

const USER_E = 'user-al-e';
const USER_F = 'user-al-f';
const USER_G = 'user-al-g'; // sin datos: no debe recibir alertas

const CAT_FOOD = 'cat-al-food';
const CAT_SYSTEM = 'cat-al-sys'; // categoría de SISTEMA (`userId: null`)
const CAT_INCOME = 'cat-al-income';

const REFERENCE_DATE = new Date(2026, 10, 20); // 20-nov-2026

describe('alerts-service — carga de datos + motor puro', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        {
          id: USER_E,
          email: 'al-e@example.invalid',
          name: 'AL E',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'USD',
        },
        {
          id: USER_F,
          email: 'al-f@example.invalid',
          name: 'AL F',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'USD',
        },
        {
          id: USER_G,
          email: 'al-g@example.invalid',
          name: 'AL G',
          passwordHash: 'not-a-real-hash',
          baseCurrency: 'USD',
        },
      ],
    });

    await db.category.createMany({
      data: [
        { id: CAT_FOOD, userId: USER_E, name: 'Food', nameEs: 'Comida', direction: 'expense' },
        { id: CAT_INCOME, userId: USER_E, name: 'Salary', nameEs: 'Salario', direction: 'income' },
        // Categoría de SISTEMA (global): la usan los usuarios por defecto.
        { id: CAT_SYSTEM, userId: null, name: 'Utilities', nameEs: 'Servicios', direction: 'expense', isSystem: true },
      ],
    });

    await db.transaction.createMany({
      data: [
        {
          id: 'tx-al-food',
          userId: USER_E,
          type: 'expense',
          amount: 120,
          currency: 'USD',
          fromAccountId: 'acc-al',
          toAccountId: `x_${CAT_FOOD}`,
          categoryId: CAT_FOOD,
          description: 'Comida',
          occurredOn: new Date(2026, 10, 5, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          // OCTUBRE: gasto del mes ANTERIOR al de referencia. Solo lo ve el
          // scope `budget_period` (el presupuesto abarca oct-nov); el scope
          // `reference_month` (noviembre) NO lo cuenta.
          id: 'tx-al-food-oct',
          userId: USER_E,
          type: 'expense',
          amount: 60,
          currency: 'USD',
          fromAccountId: 'acc-al',
          toAccountId: `x_${CAT_FOOD}`,
          categoryId: CAT_FOOD,
          description: 'Comida de octubre',
          occurredOn: new Date(2026, 9, 12, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          id: 'tx-al-sys',
          userId: USER_E,
          type: 'expense',
          amount: 900,
          currency: 'USD',
          fromAccountId: 'acc-al',
          toAccountId: `x_${CAT_SYSTEM}`,
          categoryId: CAT_SYSTEM,
          description: 'Servicios',
          occurredOn: new Date(2026, 10, 6, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          id: 'tx-al-income',
          userId: USER_E,
          type: 'income',
          amount: 1000,
          currency: 'USD',
          fromAccountId: `x_${CAT_INCOME}`,
          toAccountId: 'acc-al',
          categoryId: CAT_INCOME,
          description: 'Salario',
          occurredOn: new Date(2026, 10, 1, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          // De OTRO usuario: no debe generar alertas para USER_E.
          id: 'tx-al-other',
          userId: USER_F,
          type: 'expense',
          amount: 9999,
          currency: 'USD',
          fromAccountId: 'acc-al',
          toAccountId: `x_${CAT_FOOD}`,
          categoryId: CAT_FOOD,
          description: 'Ajeno',
          occurredOn: new Date(2026, 10, 7, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
      ],
    });

    await db.budget.create({
      data: {
        id: 'budget-al',
        userId: USER_E,
        name: 'Presupuesto de alertas',
        period: 'monthly',
        // Presupuesto MULTI-MES (octubre–noviembre): los dos scopes de
        // presupuesto DIFIEREN (120 en noviembre vs 180 en el periodo).
        startDate: new Date(2026, 9, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: [
            { id: 'item-al-food', categoryId: CAT_FOOD, plannedAmount: 100, alertThresholdPct: 80 },
            { id: 'item-al-sys', categoryId: CAT_SYSTEM, plannedAmount: 1000, alertThresholdPct: 80 },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_E, USER_F, USER_G] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('calcula las alertas del usuario con el motor puro (paridad total)', async () => {
    const result = await getAlertsForUser(USER_E, { referenceDate: REFERENCE_DATE });

    expect(result.currency).toBe('USD');
    expect(result.budgetScope).toBe('reference_month');
    expect(result.alerts.map((a) => a.id)).toEqual([
      'budget_over_item-al-food',
      'budget_warn_item-al-sys',
      'savings_low',
      'forecast_negative',
    ]);
    expect(result.alerts.map((a) => a.severity)).toEqual([
      'critical',
      'warning',
      'critical',
      'critical',
    ]);
  });

  it('el servicio produce EXACTAMENTE lo que produce el motor puro con los MISMOS datos', async () => {
    // Se reconstruye la entrada del motor leyendo la BD (como hace el
    // servicio) y se compara el resultado completo: si el servicio cambiara
    // una regla o un dato, este test fallaría.
    const budget = await db.budget.findFirst({
      where: { userId: USER_E },
      include: { items: { include: { category: true } } },
    });
    const categories = await db.category.findMany({
      where: { OR: [{ userId: USER_E }, { userId: null }] },
      select: { id: true, name: true, nameEs: true },
    });
    const transactions = await db.transaction.findMany({
      where: { userId: USER_E },
      select: {
        id: true,
        type: true,
        amount: true,
        currency: true,
        categoryId: true,
        description: true,
        occurredOn: true,
      },
    });

    const input: AlertEngineInput = {
      transactions,
      budget: budget
        ? {
            id: budget.id,
            startDate: budget.startDate,
            endDate: budget.endDate,
            items: budget.items.map((item) => ({
              id: item.id,
              categoryId: item.categoryId,
              plannedAmount: item.plannedAmount,
              alertThresholdPct: item.alertThresholdPct,
            })),
          }
        : null,
      categories,
      baseCurrency: 'USD',
      referenceDate: REFERENCE_DATE,
    };

    const expected = computeAlerts(input);
    const actual = await getAlertsForUser(USER_E, { referenceDate: REFERENCE_DATE });

    expect(actual.alerts).toEqual(expected);
  });

  it('las categorías de SISTEMA también se cargan (el título NO es `—`)', async () => {
    const result = await getAlertsForUser(USER_E, { referenceDate: REFERENCE_DATE });
    const sysAlert = result.alerts.find((a) => a.id === 'budget_warn_item-al-sys');

    expect(sysAlert).toBeDefined();
    expect(sysAlert!.titleEs).toBe('Servicios: 90% del presupuesto');
    expect(sysAlert!.titleEn).toBe('Servicios: 90% of budget');
    expect(sysAlert!.data.kind).toBe('budget_threshold');
    if (sysAlert!.data.kind !== 'budget_threshold') throw new Error('kind inesperado');
    expect(sysAlert!.data.categoryLabel).toBe('Servicios');
    expect(sysAlert!.data.categoryName).toBe('Utilities');
  });

  it('una categoría userId:null no global nunca filtra su nombre a una alerta', async () => {
    const orphan = await db.category.create({
      data: {
        id: 'cat-al-orphan-unavailable',
        userId: null,
        name: 'Secret orphan category',
        nameEs: 'Categoría huérfana secreta',
        direction: 'expense',
        isSystem: false,
      },
    });
    const budget = await db.budget.create({
      data: {
        id: 'budget-al-orphan-unavailable',
        userId: USER_F,
        name: 'Presupuesto histórico no disponible',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: {
            id: 'item-al-orphan-unavailable',
            categoryId: orphan.id,
            plannedAmount: 100,
            alertThresholdPct: 80,
          },
        },
      },
    });
    const transaction = await db.transaction.create({
      data: {
        id: 'tx-al-orphan-unavailable',
        userId: USER_F,
        type: 'expense',
        amount: 120,
        currency: 'USD',
        fromAccountId: 'acc-al-f',
        toAccountId: `x_${orphan.id}`,
        categoryId: orphan.id,
        description: 'Gasto histórico',
        occurredOn: new Date(2026, 10, 8, 12, 0, 0),
      },
    });

    try {
      const result = await getAlertsForUser(USER_F, { referenceDate: REFERENCE_DATE });
      const alert = result.alerts.find((row) => row.id === 'budget_over_item-al-orphan-unavailable');

      expect(alert).toBeDefined();
      expect(JSON.stringify(result.alerts)).not.toContain('Secret orphan category');
      expect(JSON.stringify(result.alerts)).not.toContain('Categoría huérfana secreta');
      expect(alert?.data.kind).toBe('budget_threshold');
      if (alert?.data.kind !== 'budget_threshold') throw new Error('kind inesperado');
      expect(alert.data.categoryName).toBe('Unknown');
      expect(alert.data.categoryLabel).toBe('—');
    } finally {
      await db.transaction.delete({ where: { id: transaction.id } });
      await db.budget.delete({ where: { id: budget.id } });
      await db.category.delete({ where: { id: orphan.id } });
    }
  });

  it('`budgetScope` es un PARÁMETRO: `budget_period` usa el periodo del presupuesto', async () => {
    // El presupuesto abarca octubre–noviembre:
    // - `reference_month` (noviembre) → 120 gastados,
    // - `budget_period` (oct–nov)      → 180 gastados (120 + 60 de octubre).
    // Si el motor ignorase `budgetScope`, ambos darían 120 ⇒ el test falla.
    const reference = await getAlertsForUser(USER_E, {
      referenceDate: REFERENCE_DATE,
      budgetScope: 'reference_month',
    });
    const period = await getAlertsForUser(USER_E, {
      referenceDate: REFERENCE_DATE,
      budgetScope: 'budget_period',
    });

    expect(period.budgetScope).toBe('budget_period');
    expect(reference.budgetScope).toBe('reference_month');

    const refFood = reference.alerts.find((a) => a.id === 'budget_over_item-al-food');
    const perFood = period.alerts.find((a) => a.id === 'budget_over_item-al-food');

    expect(refFood).toBeDefined();
    expect(perFood).toBeDefined();
    if (refFood!.data.kind !== 'budget_threshold') throw new Error('kind inesperado');
    if (perFood!.data.kind !== 'budget_threshold') throw new Error('kind inesperado');

    expect(refFood!.data.spent).toBe(120);
    expect(refFood!.data.pct).toBe(120);
    expect(perFood!.data.spent).toBe(180);
    expect(perFood!.data.pct).toBe(180);
  });

  it('un usuario SIN presupuesto ni transacciones no recibe alertas', async () => {
    const result = await getAlertsForUser(USER_G, { referenceDate: REFERENCE_DATE });

    expect(result.alerts).toEqual([]);
  });

  it('un usuario NO ve las alertas de otro usuario', async () => {
    // USER_F solo tiene su propia transacción: ninguna alerta de USER_E.
    const result = await getAlertsForUser(USER_F, { referenceDate: REFERENCE_DATE });

    expect(result.alerts.every((a) => !a.id.includes('item-al'))).toBe(true);
  });
});
