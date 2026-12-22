import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';

/**
 * Fase 1 — ENDPOINTS v1 NUEVOS (nivel HTTP) contra la BD temporal real.
 *
 * Sucesores v1 de las rutas legacy:
 * - `GET /api/v1/net-worth`       → `/api/agent/summary`
 * - `GET /api/v1/budget-progress` → `/api/agent/summary`
 * - `GET /api/v1/alerts`          → `/api/agent/summary`
 * - `GET /api/v1/categories`      → `/api/agent/categories`
 *
 * La auth se simula (`route-mocks.ts`); `ensureDb()` se sustituye por un
 * no-op que REGISTRA la llamada (el adaptador la mantiene: es infra del
 * handler, no lógica de negocio).
 */

const authState = vi.hoisted(() => ({
  userId: 'user-v1-new-1',
  email: 'v1-new@example.invalid',
  name: 'V1 New',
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

const { GET: netWorthRoute } = await import('@/app/api/v1/net-worth/route');
const { GET: budgetProgressRoute } = await import('@/app/api/v1/budget-progress/route');
const { GET: alertsRoute } = await import('@/app/api/v1/alerts/route');
const { GET: categoriesRoute, POST: categoriesPostRoute } = await import('@/app/api/v1/categories/route');

const USER_ID = authState.userId;
const ACCOUNT_ID = 'acc-v1-new';
const CATEGORY_ID = 'cat-v1-new-food';
const SYSTEM_CATEGORY_ID = 'cat-v1-new-system';

describe('API v1 — endpoints nuevos de la Fase 1', () => {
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

    await db.account.createMany({
      data: [
        { id: ACCOUNT_ID, userId: USER_ID, name: 'Activo', accountType: 'asset', currency: 'USD', currentBalance: 1000 },
        { id: 'acc-v1-new-equity', userId: USER_ID, name: 'Patrimonio', accountType: 'equity', currency: 'USD', currentBalance: 250 },
        { id: 'acc-v1-new-liability', userId: USER_ID, name: 'Deuda', accountType: 'liability', currency: 'USD', currentBalance: 100 },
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
          id: SYSTEM_CATEGORY_ID,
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
          id: 'tx-v1-new-expense',
          userId: USER_ID,
          type: 'expense',
          amount: 120,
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
          id: 'tx-v1-new-income',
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
        id: 'budget-v1-new',
        userId: USER_ID,
        name: 'Presupuesto v1',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: {
            id: 'item-v1-new-food',
            categoryId: CATEGORY_ID,
            plannedAmount: 100,
            alertThresholdPct: 80,
          },
        },
      },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: USER_ID } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET /api/v1/net-worth
  // ───────────────────────────────────────────────────────────────────────────

  it('net-worth devuelve el patrimonio con `equity` incluido', async () => {
    const res = await netWorthRoute(requestWithKey('http://localhost/api/v1/net-worth'));

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(Object.keys(body as Record<string, unknown>).sort()).toEqual([
      'assets',
      'currency',
      'equity',
      'liabilities',
      'netWorth',
      'success',
    ]);
    expect(body.currency).toBe('USD');
    expect(body.assets).toBe(1000);
    expect(body.equity).toBe(250);
    expect(body.liabilities).toBe(100);
    expect(body.netWorth).toBe(1150); // 1000 + 250 − 100
  });

  it('net-worth llama a `ensureDb()` (infra del handler, no del servicio)', async () => {
    ensureDbCalls.length = 0;
    await netWorthRoute(requestWithKey('http://localhost/api/v1/net-worth'));
    expect(ensureDbCalls).toEqual(['ensureDb']);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET /api/v1/budget-progress
  // ───────────────────────────────────────────────────────────────────────────

  it('budget-progress usa el periodo PROPIO del presupuesto por defecto', async () => {
    const res = await budgetProgressRoute(
      requestWithKey('http://localhost/api/v1/budget-progress')
    );

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.currency).toBe('USD');
    expect(body.period.scope).toBe('budget_period');
    expect(body.period.from).toBe('2026-11-01');
    expect(body.period.to).toBe('2026-11-30');
    expect(body.count).toBe(1);
    expect(Object.keys(body.budgetProgress[0]).sort()).toEqual([
      'category',
      'categoryEs',
      'icon',
      'pct',
      'planned',
      'remaining',
      'spent',
      'threshold',
    ]);
    expect(body.budgetProgress[0].spent).toBe(120);
    expect(body.budgetProgress[0].planned).toBe(100);
    expect(body.budgetProgress[0].pct).toBe(120);
  });

  it('budget-progress con `month` válido usa el mes natural', async () => {
    const res = await budgetProgressRoute(
      requestWithKey('http://localhost/api/v1/budget-progress?month=2026-11')
    );

    const body = await res.json();
    expect(body.period.scope).toBe('month');
    expect(body.period.from).toBe('2026-11-01');
    expect(body.period.to).toBe('2026-11-30');
  });

  it('budget-progress con `month` inválido → 400 invalid_month', async () => {
    const res = await budgetProgressRoute(
      requestWithKey('http://localhost/api/v1/budget-progress?month=2026-13')
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('invalid_month');
    expect(typeof body.message).toBe('string');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET /api/v1/alerts
  // ───────────────────────────────────────────────────────────────────────────

  it('alerts devuelve las alertas del motor unificado', async () => {
    const res = await alertsRoute(requestWithKey('http://localhost/api/v1/alerts?month=2026-11'));

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.month).toBe('2026-11');
    expect(body.currency).toBe('USD');
    expect(body.count).toBe(body.alerts.length);
    expect(body.count).toBeGreaterThan(0);

    const budgetAlert = body.alerts.find((a: { id: string }) => a.id === 'budget_over_item-v1-new-food');
    expect(budgetAlert).toBeDefined();
    expect(Object.keys(budgetAlert).sort()).toEqual([
      'data',
      'id',
      'messageEn',
      'messageEs',
      'severity',
      'titleEn',
      'titleEs',
      'type',
    ]);
    expect(budgetAlert.type).toBe('budget_threshold');
    expect(budgetAlert.severity).toBe('critical');
    expect(budgetAlert.titleEs).toBe('Comida: presupuesto excedido');
  });

  it('alerts con `month` inválido → 400 invalid_month', async () => {
    const res = await alertsRoute(requestWithKey('http://localhost/api/v1/alerts?month=noviembre'));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('invalid_month');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // GET /api/v1/categories
  // ───────────────────────────────────────────────────────────────────────────

  it('categories lista SOLO las propias y normaliza el color a una clave de token', async () => {
    const res = await categoriesRoute(requestWithKey('http://localhost/api/v1/categories'));

    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.count).toBe(1);
    expect(body.categories[0].id).toBe(CATEGORY_ID);
    expect(body.categories[0].color).toBe('cat-3');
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
    // Las de sistema NO se listan (la resolución v1 solo usa las propias).
    expect(body.categories.some((c: { id: string }) => c.id === SYSTEM_CATEGORY_ID)).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // POST /api/v1/categories
  // ───────────────────────────────────────────────────────────────────────────

  const postCategories = (body: unknown, withKey = true) =>
    categoriesPostRoute(
      new Request('http://localhost/api/v1/categories', {
        method: 'POST',
        headers: withKey
          ? { 'x-api-key': 'fz_test_key_de_prueba', 'content-type': 'application/json' }
          : { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    );

  it('POST válido con `name` → 201, categoría creada con color normalizado', async () => {
    const before = await db.category.count({ where: { userId: USER_ID } });
    const res = await postCategories({ name: 'Compras' });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.category.name).toBe('Compras');
    expect(body.category.nameEs).toBe('Compras');
    expect(body.category.nameEn).toBe('Compras');
    expect(body.category.icon).toBe('📦');
    expect(body.category.color).toBe('cat-12'); // fallback al no enviar color
    expect(body.category.direction).toBe('expense'); // default
    expect(body.category.isSystem).toBe(false);
    expect(Object.keys(body.category).sort()).toEqual([
      'color',
      'direction',
      'icon',
      'id',
      'isSystem',
      'name',
      'nameEn',
      'nameEs',
    ]);
    const after = await db.category.count({ where: { userId: USER_ID } });
    expect(after).toBe(before + 1);
  });

  it('POST con `color` HEX heredado → normaliza a clave de token', async () => {
    const res = await postCategories({ name: 'Ocio', color: '#FF5733' });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(/^cat-(1[0-2]|[1-9])$/.test(body.category.color)).toBe(true);
  });

  it('POST sin `name` → 422 name_required, 0 escrituras en BD', async () => {
    const before = await db.category.count({ where: { userId: USER_ID } });
    const res = await postCategories({ color: 'cat-3' }); // sin name

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('name_required');
    expect(typeof body.message).toBe('string');
    const after = await db.category.count({ where: { userId: USER_ID } });
    expect(after).toBe(before); // 0 escrituras
  });

  it('POST sin API key → 401 missing_api_key', async () => {
    const res = await postCategories({ name: 'Compras' }, false);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('missing_api_key');
  });

  it('POST key sin permiso write → 403 forbidden', async () => {
    const prev = authState.permissions;
    authState.permissions = ['read'];
    try {
      const res = await postCategories({ name: 'Compras' });
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe('forbidden');
    } finally {
      authState.permissions = prev;
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Auth
  // ───────────────────────────────────────────────────────────────────────────

  it('sin API key las 5 rutas responden 401 missing_api_key', async () => {
    const routes = [
      netWorthRoute,
      budgetProgressRoute,
      alertsRoute,
      categoriesRoute,
      categoriesPostRoute,
    ];

    for (const route of routes) {
      const res = await route(new Request('http://localhost/api/v1/net-worth'));
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe('missing_api_key');
    }
  });
});
