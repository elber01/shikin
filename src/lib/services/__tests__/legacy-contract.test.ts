import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';

/**
 * Fase 1 — CONTRATO de las rutas LEGACY `/api/agent/*` (nivel HTTP).
 *
 * Estas rutas están CONGELADAS: la Fase 1 las convirtió en adaptadores
 * delgados SIN cambiar su shape de éxito. Este suite es el LOCK de ese
 * shape (el conjunto EXACTO de claves) y de los headers de deprecación.
 *
 * La auth se simula (`route-mocks.ts`) y la BD es la temporal real
 * (`tests/global-setup.ts`): ni `db/custom.db` ni Turso.
 */

const authState = vi.hoisted(() => ({
  userId: 'user-legacy-1',
  email: 'legacy@example.invalid',
  name: 'Legacy User',
  permissions: ['read', 'write'] as string[],
}));

const ensureDbCalls = vi.hoisted<string[]>(() => []);

vi.mock('@/lib/auth/v1-api', async () => {
  const { createV1AuthMock } = await import('./route-mocks');
  return createV1AuthMock(authState);
});

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    ensureDb: async () => {
      ensureDbCalls.push('ensureDb');
    },
  };
});

const { requestWithKey } = await import('./route-mocks');

const { GET: legacySummary } = await import('@/app/api/agent/summary/route');
const { GET: legacyCategories } = await import('@/app/api/agent/categories/route');
const { GET: legacyTransactions, POST: legacyPostTransaction } = await import(
  '@/app/api/agent/transactions/route'
);
const { LEGACY_API_SUNSET } = await import('@/lib/http/deprecation');

const USER_ID = authState.userId;
const ACCOUNT_ID = 'acc-legacy-1';
const CATEGORY_ID = 'cat-legacy-food';
const FOREIGN_USER_ID = 'user-legacy-foreign';
const FOREIGN_ACCOUNT_ID = 'acc-legacy-foreign';
const FOREIGN_CATEGORY_ID = 'cat-legacy-foreign';
const FOREIGN_PRIVATE_SYSTEM_CATEGORY_ID = 'cat-legacy-foreign-system';

async function responseBody(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/** Claves del shape de éxito del legacy summary (CONGELADO: 16 claves). */
const LEGACY_SUMMARY_KEYS = [
  'success',
  'user',
  'baseCurrency',
  'language',
  'period',
  'netWorth',
  'totalAssets',
  'totalLiabilities',
  'monthIncome',
  'monthExpenses',
  'savings',
  'savingsRatio',
  'transactionCount',
  'budgetProgress',
  'alerts',
  'recentTransactions',
].sort();

describe('legacy `/api/agent/*` — contrato congelado (Fase 1)', () => {
  beforeAll(async () => {
    await db.user.create({
      data: {
        id: USER_ID,
        email: authState.email,
        name: authState.name,
        passwordHash: 'not-a-real-hash',
        baseCurrency: 'USD',
        preferredLang: 'es',
      },
    });
    await db.user.create({
      data: {
        id: FOREIGN_USER_ID,
        email: 'legacy-foreign@example.invalid',
        name: 'Legacy Foreign',
        passwordHash: 'not-a-real-hash',
      },
    });

    await db.account.createMany({
      data: [
        { id: ACCOUNT_ID, userId: USER_ID, name: 'Activo', accountType: 'asset', currency: 'USD', currentBalance: 1000 },
        { id: 'acc-legacy-equity', userId: USER_ID, name: 'Patrimonio', accountType: 'equity', currency: 'USD', currentBalance: 500 },
        { id: 'acc-legacy-liability', userId: USER_ID, name: 'Deuda', accountType: 'liability', currency: 'USD', currentBalance: 200 },
        { id: FOREIGN_ACCOUNT_ID, userId: FOREIGN_USER_ID, name: 'Cuenta ajena secreta', accountType: 'asset', currency: 'USD' },
      ],
    });

    await db.category.createMany({
      data: [
        {
          id: CATEGORY_ID,
          userId: USER_ID,
          name: 'Food',
          nameEs: 'Comida',
          nameEn: 'Food',
          icon: '🍔',
          color: 'cat-3',
          direction: 'expense',
          sortOrder: 1,
        },
        {
          id: FOREIGN_CATEGORY_ID,
          userId: FOREIGN_USER_ID,
          name: 'Foreign secret',
          nameEs: 'Categoría ajena secreta',
          direction: 'expense',
        },
        {
          id: FOREIGN_PRIVATE_SYSTEM_CATEGORY_ID,
          userId: FOREIGN_USER_ID,
          name: 'Foreign private system',
          nameEs: 'Sistema privado ajeno',
          direction: 'expense',
          isSystem: true,
        },
        {
          // Categoría de SISTEMA: la legacy NO la lista (solo las propias).
          id: 'cat-legacy-system',
          userId: null,
          name: 'Utilities',
          nameEs: 'Servicios',
          icon: '💡',
          color: 'cat-5',
          direction: 'expense',
          isSystem: true,
          sortOrder: 0,
        },
      ],
    });

    await db.transaction.createMany({
      data: [
        {
          id: 'tx-legacy-expense',
          userId: USER_ID,
          type: 'expense',
          amount: 300,
          currency: 'USD',
          fromAccountId: ACCOUNT_ID,
          toAccountId: `x_${CATEGORY_ID}`,
          categoryId: CATEGORY_ID,
          description: 'Comida',
          occurredOn: new Date(2026, 10, 5, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          id: 'tx-legacy-income',
          userId: USER_ID,
          type: 'income',
          amount: 1000,
          currency: 'USD',
          fromAccountId: `x_${CATEGORY_ID}`,
          toAccountId: ACCOUNT_ID,
          categoryId: CATEGORY_ID,
          description: 'Salario',
          occurredOn: new Date(2026, 10, 6, 12, 0, 0),
          tags: 'manual',
          importSource: 'manual',
        },
      ],
    });

    await db.budget.create({
      data: {
        id: 'budget-legacy',
        userId: USER_ID,
        name: 'Presupuesto legacy',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: {
            id: 'item-legacy-food',
            categoryId: CATEGORY_ID,
            plannedAmount: 250,
            alertThresholdPct: 80,
          },
        },
      },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_ID, FOREIGN_USER_ID] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET /api/agent/summary
  // ───────────────────────────────────────────────────────────────────────────

  it('el summary conserva EXACTAMENTE sus 16 claves (shape congelado)', async () => {
    const res = await legacySummary(
      requestWithKey('http://localhost/api/agent/summary?month=2026-11')
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body as Record<string, unknown>).sort()).toEqual(LEGACY_SUMMARY_KEYS);
  });

  it('el summary conserva las cifras (patrimonio con `equity`, mes y ahorro)', async () => {
    const res = await legacySummary(
      requestWithKey('http://localhost/api/agent/summary?month=2026-11')
    );
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.netWorth).toBe(1300); // 1000 + 500 (equity) − 200
    expect(body.totalAssets).toBe(1000);
    expect(body.totalLiabilities).toBe(200);
    // `equity` entra en el VALOR de `netWorth`, pero NO es una clave del
    // shape legacy (congelado): no puede existir `body.equity`.
    expect('equity' in (body as Record<string, unknown>)).toBe(false);
    expect(body.monthIncome).toBe(1000);
    expect(body.monthExpenses).toBe(300);
    expect(body.savings).toBe(700);
    expect(body.savingsRatio).toBe(70);
    expect(body.transactionCount).toBe(2);
    expect(body.baseCurrency).toBe('USD');
    expect(body.language).toBe('es');
    expect(Object.keys(body.period as Record<string, unknown>).sort()).toEqual([
      'label',
      'month',
      'year',
    ]);
    expect(body.period.month).toBe(11);
    expect(body.period.year).toBe(2026);
  });

  it('`alerts[0]` conserva sus 2 claves (`severity` + `message`) y el texto histórico', async () => {
    const res = await legacySummary(
      requestWithKey('http://localhost/api/agent/summary?month=2026-11')
    );
    const body = await res.json();
    const alerts = body.alerts as Array<Record<string, unknown>>;

    expect(alerts.length).toBeGreaterThan(0);
    expect(Object.keys(alerts[0]).sort()).toEqual(['message', 'severity']);
    expect(alerts[0]).toEqual({
      severity: 'critical',
      message: 'Food: budget exceeded (120%)',
    });
  });

  it('`budgetProgress[0]` conserva sus 8 claves', async () => {
    const res = await legacySummary(
      requestWithKey('http://localhost/api/agent/summary?month=2026-11')
    );
    const body = await res.json();
    const progress = body.budgetProgress as Array<Record<string, unknown>>;

    expect(progress).toHaveLength(1);
    expect(Object.keys(progress[0]).sort()).toEqual([
      'category',
      'categoryEs',
      'icon',
      'pct',
      'planned',
      'remaining',
      'spent',
      'threshold',
    ]);
    expect(progress[0].category).toBe('Food');
    expect(progress[0].categoryEs).toBe('Comida');
    expect(progress[0].icon).toBe('🍔');
    expect(progress[0].planned).toBe(250);
    expect(progress[0].spent).toBe(300);
    expect(progress[0].remaining).toBe(-50);
    expect(progress[0].pct).toBe(120);
    expect(progress[0].threshold).toBe(80);
  });

  it('`recentTransactions[0]` conserva sus 8 claves', async () => {
    const res = await legacySummary(
      requestWithKey('http://localhost/api/agent/summary?month=2026-11')
    );
    const body = await res.json();
    const recent = body.recentTransactions as Array<Record<string, unknown>>;

    expect(recent.length).toBeGreaterThan(0);
    expect(Object.keys(recent[0]).sort()).toEqual([
      'amount',
      'category',
      'categoryEs',
      'currency',
      'date',
      'description',
      'id',
      'type',
    ]);
    expect(recent[0].id).toBe('tx-legacy-income');
    expect(recent[0].date).toBe('2026-11-06');
  });

  it('un `month` inválido → 400 invalid_month (corrección de Fase 1) CON headers de deprecación', async () => {
    const res = await legacySummary(
      requestWithKey('http://localhost/api/agent/summary?month=2026-13')
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('invalid_month');
    expect(typeof body.message).toBe('string');

    expect(res.headers.get('deprecation')).toBe('true');
    expect(res.headers.get('sunset')).toBe(LEGACY_API_SUNSET);
    expect(res.headers.get('link')).toContain('/api/v1/summary');
  });

  it('toda respuesta del legacy lleva los 3 headers de deprecación', async () => {
    const res = await legacySummary(requestWithKey('http://localhost/api/agent/summary'));

    expect(res.headers.get('deprecation')).toBe('true');
    expect(res.headers.get('sunset')).toBe(LEGACY_API_SUNSET);
    const link = res.headers.get('link');
    expect(link).toContain('/api/v1/summary');
    expect(link).toContain('/api/v1/net-worth');
    expect(link).toContain('/api/v1/budget-progress');
    expect(link).toContain('/api/v1/alerts');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET /api/agent/categories
  // ───────────────────────────────────────────────────────────────────────────

  it('las categorías legacy conservan `count` + 8 claves por categoría', async () => {
    const res = await legacyCategories(requestWithKey('http://localhost/api/agent/categories'));

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.count).toBe(1); // solo las PROPIAS (las de sistema no se listan)
    expect(Object.keys(body.categories[0]).sort()).toEqual([
      'color',
      'direction',
      'icon',
      'id',
      'isSystem',
      'name',
      'nameEn',
      'nameEs',
    ]);
    expect(body.categories[0].id).toBe(CATEGORY_ID);
    expect(body.categories[0].color).toBe('cat-3');

    expect(res.headers.get('deprecation')).toBe('true');
    expect(res.headers.get('link')).toContain('/api/v1/categories');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET/POST /api/agent/transactions
  // ───────────────────────────────────────────────────────────────────────────

  it('el listado legacy conserva `count` + `transactions`', async () => {
    const res = await legacyTransactions(
      requestWithKey('http://localhost/api/agent/transactions')
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.count).toBe(2);
    expect(body.transactions).toHaveLength(2);
    expect(Object.keys(body.transactions[0]).sort()).toEqual([
      'amount',
      'category',
      'categoryId',
      'currency',
      'date',
      'description',
      'id',
      'importSource',
      'tags',
      'type',
    ]);
    expect(res.headers.get('deprecation')).toBe('true');
  });

  it('el POST legacy respeta la doble entrada (x_<categoryId>) y conserva su shape', async () => {
    const res = await legacyPostTransaction(
      new Request('http://localhost/api/agent/transactions', {
        method: 'POST',
        headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'expense',
          amount: 42,
          currency: 'USD',
          fromAccountId: ACCOUNT_ID,
          categoryId: CATEGORY_ID,
          description: 'Legacy POST',
          date: '2026-11-21',
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body as Record<string, unknown>).sort()).toEqual([
      'amount',
      'category',
      'currency',
      'date',
      'description',
      'id',
      'success',
      'type',
    ]);

    const row = await db.transaction.findUnique({ where: { id: body.id } });
    expect(row!.fromAccountId).toBe(ACCOUNT_ID);
    expect(row!.toAccountId).toBe(`x_${CATEGORY_ID}`);
  });

  it('el POST legacy rechaza origen y destino vacíos con 0 escrituras y headers intactos', async () => {
    const before = await db.transaction.count({ where: { userId: USER_ID } });
    const emptySource = await legacyPostTransaction(
      new Request('http://localhost/api/agent/transactions', {
        method: 'POST',
        headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'expense',
          amount: 42,
          fromAccountId: '',
          categoryId: CATEGORY_ID,
        }),
      })
    );

    expect(emptySource.status).toBe(400);
    expect(await responseBody(emptySource)).toMatchObject({
      success: false,
      error: 'invalid_payload',
    });
    expect(emptySource.headers.get('deprecation')).toBe('true');
    expect(await db.transaction.count({ where: { userId: USER_ID } })).toBe(before);

    // Un destino vacío sigue la resolución histórica de gasto: se materializa
    // la cuenta virtual de la categoría, nunca una referencia real vacía.
    const emptyDestination = await legacyPostTransaction(
      new Request('http://localhost/api/agent/transactions', {
        method: 'POST',
        headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'expense',
          amount: 42,
          fromAccountId: ACCOUNT_ID,
          toAccountId: '',
          categoryId: CATEGORY_ID,
        }),
      })
    );

    expect(emptyDestination.status).toBe(200);
    const body = await responseBody(emptyDestination);
    const row = await db.transaction.findUnique({ where: { id: String(body.id) } });
    expect(row?.fromAccountId).toBe(ACCOUNT_ID);
    expect(row?.toAccountId).toBe(`x_${CATEGORY_ID}`);
    expect(row?.toAccountId).not.toBe('');
    expect(await db.transaction.count({ where: { userId: USER_ID } })).toBe(before + 1);
  });

  it('el POST legacy con doble entrada inválida → 400 invalid_transaction (0 escrituras)', async () => {
    const before = await db.transaction.count({ where: { userId: USER_ID } });

    const res = await legacyPostTransaction(
      new Request('http://localhost/api/agent/transactions', {
        method: 'POST',
        headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'expense',
          amount: 42,
          fromAccountId: ACCOUNT_ID,
          toAccountId: ACCOUNT_ID,
          categoryId: CATEGORY_ID,
        }),
      })
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('invalid_transaction');
    expect(res.headers.get('deprecation')).toBe('true');

    expect(await db.transaction.count({ where: { userId: USER_ID } })).toBe(before);
  });

  it('el POST legacy rechaza origen y destino reales ajenos con 0 escrituras y headers intactos', async () => {
    const before = await db.transaction.count({ where: { userId: USER_ID } });
    const payloads: Array<Record<string, unknown>> = [
      {
        type: 'expense',
        amount: 42,
        fromAccountId: FOREIGN_ACCOUNT_ID,
        categoryId: CATEGORY_ID,
      },
      {
        type: 'income',
        amount: 42,
        fromAccountId: `x_${CATEGORY_ID}`,
        toAccountId: FOREIGN_ACCOUNT_ID,
        categoryId: CATEGORY_ID,
      },
    ];

    for (const payload of payloads) {
      const res = await legacyPostTransaction(
        new Request('http://localhost/api/agent/transactions', {
          method: 'POST',
          headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      );

      expect(res.status).toBe(400);
      const body = await responseBody(res);
      expect(body).toMatchObject({ success: false, error: 'invalid_transaction' });
      expect(JSON.stringify(body)).not.toContain('Cuenta ajena secreta');
      expect(res.headers.get('deprecation')).toBe('true');
      expect(res.headers.get('sunset')).toBe(LEGACY_API_SUNSET);
      expect(res.headers.get('link')).toContain('/api/v1/expenses');
      expect(res.headers.get('link')).toContain('/api/v1/incomes');
    }

    expect(await db.transaction.count({ where: { userId: USER_ID } })).toBe(before);
  });

  it('el POST legacy rechaza categoría ajena aunque tenga isSystem:true, con 0 escrituras', async () => {
    const before = await db.transaction.count({ where: { userId: USER_ID } });

    for (const categoryId of [FOREIGN_CATEGORY_ID, FOREIGN_PRIVATE_SYSTEM_CATEGORY_ID]) {
      const res = await legacyPostTransaction(
        new Request('http://localhost/api/agent/transactions', {
          method: 'POST',
          headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
          body: JSON.stringify({
            type: 'expense',
            amount: 42,
            fromAccountId: ACCOUNT_ID,
            categoryId,
          }),
        })
      );

      expect(res.status).toBe(400);
      const body = await responseBody(res);
      expect(body).toMatchObject({ success: false, error: 'invalid_transaction' });
      expect(JSON.stringify(body)).not.toContain('Foreign');
      expect(res.headers.get('deprecation')).toBe('true');
      expect(res.headers.get('sunset')).toBe(LEGACY_API_SUNSET);
      expect(res.headers.get('link')).toContain('/api/v1/expenses');
    }

    expect(await db.transaction.count({ where: { userId: USER_ID } })).toBe(before);
  });

  it('el POST legacy admite una categoría global legítima sin cambiar su shape', async () => {
    const res = await legacyPostTransaction(
      new Request('http://localhost/api/agent/transactions', {
        method: 'POST',
        headers: { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'expense',
          amount: 42,
          fromAccountId: ACCOUNT_ID,
          categoryId: 'cat-legacy-system',
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = await responseBody(res);
    expect(Object.keys(body).sort()).toEqual([
      'amount',
      'category',
      'currency',
      'date',
      'description',
      'id',
      'success',
      'type',
    ]);
    const row = await db.transaction.findUnique({ where: { id: String(body.id) } });
    expect(row?.fromAccountId).toBe(ACCOUNT_ID);
    expect(row?.toAccountId).toBe('x_cat-legacy-system');
  });

  it('sin API key → 401 missing_api_key (y los headers de deprecación siguen)', async () => {
    const res = await legacySummary(new Request('http://localhost/api/agent/summary'));

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('missing_api_key');
    expect(res.headers.get('deprecation')).toBe('true');
  });
});
