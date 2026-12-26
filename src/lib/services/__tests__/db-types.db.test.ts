import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import type {
  AccountDto,
  BudgetDto,
  CategoryDto,
  TransactionDto,
} from '@/types/db';
import type { Assert, Equals } from '@/types/db.assert';

/**
 * FASE 2 — anti-drift de la frontera cliente↔servidor.
 *
 * ▸ **T-DMMF (regla R8):** los modelos y campos de `prisma/schema.prisma`
 *   coinciden con `Prisma.dmmf.datamodel.models` (el cliente GENERADO). Si
 *   alguien edita el schema y olvida `bun run db:generate`, este test falla
 *   diciendo exactamente qué ejecutar.
 *
 * ▸ **T-DTO-KEYS (regla R9):** las claves JSON que devuelve cada ruta
 *   interna (`/api/transactions`, `/api/accounts`, `/api/categories`,
 *   `/api/budgets`) son EXACTAMENTE `keyof` del DTO derivado
 *   (`src/types/db.ts`). La lista esperada está hard-codeada **y** verificada
 *   a nivel de COMPILACIÓN contra `keyof Dto` (`Assert<Equals<…>>`): si el
 *   schema cambia, `tsc` falla antes de que el test pueda mentir.
 *
 * La BD es la temporal real (`tests/global-setup.ts`): ni `db/custom.db` ni
 * Turso. La sesión interna se simula (igual que la auth v1 en
 * `route-mocks.ts`).
 */

const USER_ID = 'user-db-types-1';
const ACCOUNT_ID = 'acc-db-types-1';
const CATEGORY_ID = 'cat-db-types-1';
const TRANSACTION_ID = 'tx-db-types-1';
const BUDGET_ID = 'budget-db-types-1';
const BUDGET_ITEM_ID = 'item-db-types-1';

vi.mock('next-auth', () => ({
  getServerSession: async () => ({ user: { id: USER_ID } }),
}));

// La BD sigue siendo la temporal real, pero la inicialización se sustituye por
// un no-op: este suite valida DTOs, no el bootstrap (cubierto por db.test.ts).
vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return { ...actual, ensureDb: async () => {} };
});

const { GET: transactionsRoute } = await import('@/app/api/transactions/route');
const { GET: accountsRoute } = await import('@/app/api/accounts/route');
const { GET: categoriesRoute } = await import('@/app/api/categories/route');
const { GET: budgetsRoute } = await import('@/app/api/budgets/route');

// ─────────────────────────────────────────────────────────────────────────────
// Claves esperadas (hard-codeadas) + su verificación de COMPILACIÓN
// ─────────────────────────────────────────────────────────────────────────────

const ACCOUNT_KEYS = [
  'accountType',
  'createdAt',
  'currency',
  'currentBalance',
  'id',
  'institution',
  'lastFour',
  'name',
  // Ola 3 (schema): saldo de apertura del ledger (reconciliación).
  'openingBalance',
  'subType',
  'updatedAt',
  'userId',
] as const;

const CATEGORY_KEYS = [
  'color',
  'createdAt',
  'direction',
  'icon',
  'id',
  'isSystem',
  'name',
  'nameEn',
  'nameEs',
  'sortOrder',
  'userId',
] as const;

const TRANSACTION_KEYS = [
  'amount',
  'category',
  'categoryId',
  'createdAt',
  'currency',
  'description',
  // T1.3 (ola 1): FITID del OFX — dedup por usuario (SDD.md §4.2).
  'fitid',
  'fromAccountId',
  // Ola 3 (schema): tasa FX guardada al escribir el asiento (fx-rates).
  'fxRateUsd',
  'id',
  'importSource',
  'occurredOn',
  'tags',
  'toAccountId',
  'type',
  'updatedAt',
  'userId',
] as const;

const BUDGET_KEYS = [
  'createdAt',
  'endDate',
  'id',
  'items',
  'name',
  'period',
  'startDate',
  'userId',
] as const;

/**
 * COMPILE-TIME: las claves hard-codeadas son EXACTAMENTE `keyof Dto`.
 * Si el schema de Prisma cambia (y el DTO derivado cambia con él), `tsc`
 * falla aquí ⇒ el test obliga a actualizar la lista, no a mentir.
 */
export type AccountKeysAreExact = Assert<
  Equals<(typeof ACCOUNT_KEYS)[number], keyof AccountDto>
>;
export type CategoryKeysAreExact = Assert<
  Equals<(typeof CATEGORY_KEYS)[number], keyof CategoryDto>
>;
export type TransactionKeysAreExact = Assert<
  Equals<(typeof TRANSACTION_KEYS)[number], keyof TransactionDto>
>;
export type BudgetKeysAreExact = Assert<
  Equals<(typeof BUDGET_KEYS)[number], keyof BudgetDto>
>;

// ─────────────────────────────────────────────────────────────────────────────
// T-DMMF — schema ↔ cliente generado
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parsea `prisma/schema.prisma` por REGEX: devuelve `model → campos`.
 * (No se usa el CLI de Prisma: `prisma migrate diff` no está disponible en
 * todos los entornos y aquí solo hace falta leer el schema.)
 */
function parseSchemaModels(src: string): Map<string, string[]> {
  const models = new Map<string, string[]>();
  let current: string | null = null;

  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('//')) continue;

    const modelMatch = /^model\s+([A-Za-z0-9_]+)\s*\{/.exec(line);
    if (modelMatch) {
      current = modelMatch[1];
      models.set(current, []);
      continue;
    }
    if (current && line.startsWith('}')) {
      current = null;
      continue;
    }
    if (!current) continue;

    // Campo: `name Type @atributos`. Los `@@index(...)` NO son campos.
    const fieldMatch = /^([A-Za-z][A-Za-z0-9_]*)\s+[A-Za-z]/.exec(line);
    if (fieldMatch) {
      models.get(current)!.push(fieldMatch[1]);
    }
  }

  return models;
}

describe('T-DMMF — `prisma/schema.prisma` ↔ cliente generado (regla R8)', () => {
  const schemaSrc = readFileSync(resolve(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');
  const schemaModels = parseSchemaModels(schemaSrc);
  const dmmfModels = Prisma.dmmf.datamodel.models;

  it('el schema tiene los 17 modelos esperados (9 base + 4 del piloto Telegram, C1 + 1 de reset de contraseña, Ola 2 + 3 de la Ola 3)', () => {
    expect([...schemaModels.keys()].sort()).toEqual([
      'Account',
      'ApiKey',
      'Budget',
      'BudgetItem',
      'Category',
      'FxRateSnapshot',
      'PasswordResetToken',
      'RateLimitBucket',
      'RecurringRule',
      'RecurringRun',
      'Session',
      'TelegramConnection',
      'TelegramDraft',
      'TelegramLinkCode',
      'TelegramUpdate',
      'Transaction',
      'User',
    ]);
  });

  it('los modelos del schema coinciden con `Prisma.dmmf.datamodel.models`', () => {
    const dmmfNames = dmmfModels.map((m) => m.name).sort();
    expect([...schemaModels.keys()].sort()).toEqual(dmmfNames);
  });

  it('los CAMPOS de cada modelo coinciden con el DMMF', () => {
    const offenders: string[] = [];
    for (const model of dmmfModels) {
      const schemaFields = (schemaModels.get(model.name) ?? []).slice().sort();
      const dmmfFields = model.fields.map((f) => f.name).sort();
      if (schemaFields.join(',') !== dmmfFields.join(',')) {
        offenders.push(
          `${model.name}: schema=[${schemaFields.join(',')}] dmmf=[${dmmfFields.join(',')}]`
        );
      }
    }
    expect(
      offenders,
      offenders.length > 0
        ? 'El schema y el cliente generado divergen. Ejecuta `bun run db:generate` y vuelve a hacer commit del cliente generado.'
        : ''
    ).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// T-DTO-KEYS — ruta interna ↔ DTO derivado (regla R9)
// ─────────────────────────────────────────────────────────────────────────────

describe('T-DTO-KEYS — rutas internas ↔ DTO derivados (regla R9)', () => {
  beforeAll(async () => {
    await db.user.create({
      data: {
        id: USER_ID,
        email: 'db-types@example.invalid',
        name: 'DB Types',
        passwordHash: 'not-a-real-hash',
        baseCurrency: 'USD',
        preferredLang: 'es',
      },
    });

    await db.account.create({
      data: {
        id: ACCOUNT_ID,
        userId: USER_ID,
        name: 'Cuenta corriente',
        accountType: 'asset',
        subType: 'checking',
        currency: 'DOP',
        currentBalance: 1247.02,
      },
    });

    await db.category.create({
      data: {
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
    });

    await db.transaction.create({
      data: {
        id: TRANSACTION_ID,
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
    });

    await db.budget.create({
      data: {
        id: BUDGET_ID,
        userId: USER_ID,
        name: 'Presupuesto',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: {
            id: BUDGET_ITEM_ID,
            categoryId: CATEGORY_ID,
            plannedAmount: 400,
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

  it('`GET /api/accounts` devuelve exactamente `keyof AccountDto`', async () => {
    const res = await accountsRoute();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    expect(Object.keys(body[0]).sort()).toEqual([...ACCOUNT_KEYS].sort());
  });

  it('`GET /api/categories` devuelve exactamente `keyof CategoryDto`', async () => {
    const res = await categoriesRoute();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body.length).toBeGreaterThan(0);
    expect(Object.keys(body[0]).sort()).toEqual([...CATEGORY_KEYS].sort());
  });

  it('`GET /api/transactions` devuelve exactamente `keyof TransactionDto`', async () => {
    const res = await transactionsRoute(
      new Request('http://localhost/api/transactions')
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    expect(Object.keys(body[0]).sort()).toEqual([...TRANSACTION_KEYS].sort());
    // La categoría viene INCLUIDA (relación `category: true`).
    expect(body[0].category).toMatchObject({ id: CATEGORY_ID });
  });

  it('`GET /api/budgets` devuelve exactamente `keyof BudgetDto`', async () => {
    const res = await budgetsRoute();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    expect(Object.keys(body[0]).sort()).toEqual([...BUDGET_KEYS].sort());
    const items = body[0].items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0]).sort()).toEqual([
      'alertThresholdPct',
      'budgetId',
      'category',
      'categoryId',
      'createdAt',
      // Ola 3 (schema): moneda del planificado de la partida.
      'currency',
      'id',
      'plannedAmount',
    ]);
  });
});
