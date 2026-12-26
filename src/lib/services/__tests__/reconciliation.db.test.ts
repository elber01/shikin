import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';

/**
 * Ola 3 · F3 — servicio de reconciliación + ruta interna contra la BD REAL
 * (SQLite TEMPORAL; nunca `db/custom.db`, nunca Turso). Spec:
 * `docs/specs/reconciliation.md`.
 *
 * Locks:
 * - Derivación del ledger con dataset CONOCIDO: opening + ingresos/gastos,
 *   transferencias entre dos cuentas, cuenta sin historial (derived ===
 *   opening, `lastTransactionAt: null` — no se inventa actividad) y
 *   conversión de un movimiento en otra moneda con tasas INYECTADAS (la
 *   caché FX se simula: la lectura jamás fetchea).
 * - SCOPING cross-tenant (Incremento B): las cuentas de otro usuario NO
 *   aparecen — ni en el servicio ni en la ruta.
 * - Cuentas virtuales (`income`/`expense`) FUERA de la proyección (spec §5).
 * - Ruta: 401 `unauthorized` sin sesión (shape snake_case) y 200 con
 *   `Cache-Control: no-store`.
 */

const sessionState = vi.hoisted((): { userId: string | null } => ({ userId: null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

/** Tasas FX simuladas (unidades por 1 USD): deterministas, sin red. */
vi.mock('@/lib/services/fx-service', () => ({
  getLatestCachedRates: vi.fn(() =>
    Promise.resolve({
      USD: 1,
      DOP: 10,
      EUR: 0.5,
      USDT: 1,
      BTC: 0.00001,
    })
  ),
}));

const { getReconciliationForUser } = await import('@/lib/services/reconciliation-service');
const { GET: reconciliationRoute } = await import('@/app/api/reconciliation/route');

const USER_A = 'user-recon-a';
const USER_B = 'user-recon-b';

const ACC_A1 = 'acc-recon-a1';
const ACC_A2 = 'acc-recon-a2';
const ACC_A3 = 'acc-recon-a3';
const ACC_A4 = 'acc-recon-a4';
const ACC_A5 = 'acc-recon-a5';
const ACC_A_VIRTUAL = 'acc-recon-a-virtual';
const ACC_B1 = 'acc-recon-b1';

const d = (day: number) => new Date(Date.UTC(2026, 11, day, 15, 0, 0));

describe('reconciliación — servicio y ruta (BD temporal)', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER_A, email: 'recon-a@example.invalid', name: 'Recon A', passwordHash: 'not-a-real-hash' },
        { id: USER_B, email: 'recon-b@example.invalid', name: 'Recon B', passwordHash: 'not-a-real-hash' },
      ],
    });

    await db.account.createMany({
      data: [
        // derived 100 + 200 − 50 = 250 ⇒ delta 0 (conciliada).
        { id: ACC_A1, userId: USER_A, name: 'Cuenta principal', accountType: 'asset', currency: 'USD', currentBalance: 250, openingBalance: 100 },
        // Sin historial ⇒ derived 0 (la apertura), delta 66.52 (desviada).
        { id: ACC_A2, userId: USER_A, name: 'Sin movimientos', accountType: 'asset', currency: 'USD', currentBalance: 66.52, openingBalance: 0 },
        // Transferencia de salida ⇒ derived 400, delta 0.
        { id: ACC_A3, userId: USER_A, name: 'Origen transfer', accountType: 'asset', currency: 'USD', currentBalance: 400, openingBalance: 500 },
        // Transferencia de entrada ⇒ derived 100, delta 0.
        { id: ACC_A4, userId: USER_A, name: 'Destino transfer', accountType: 'asset', currency: 'USD', currentBalance: 100, openingBalance: 0 },
        // Movimiento en USD sobre cuenta EUR ⇒ 10 + 10×0.5 = 15, delta 6.
        { id: ACC_A5, userId: USER_A, name: 'Cuenta EUR', accountType: 'asset', currency: 'EUR', currentBalance: 21, openingBalance: 10 },
        // Virtual (income): FUERA de la reconciliación (spec §5).
        { id: ACC_A_VIRTUAL, userId: USER_A, name: 'Virtual ingreso', accountType: 'income', currency: 'USD', currentBalance: 999, openingBalance: 0 },
        // Cuenta de OTRO usuario: jamás en la proyección de A.
        { id: ACC_B1, userId: USER_B, name: 'Cuenta ajena', accountType: 'asset', currency: 'USD', currentBalance: 500, openingBalance: 1000 },
      ],
    });

    await db.transaction.createMany({
      data: [
        { id: 'tx-recon-1', userId: USER_A, type: 'income', amount: 200, currency: 'USD', fromAccountId: `x_cat-a`, toAccountId: ACC_A1, occurredOn: d(5), tags: '', importSource: 'manual' },
        { id: 'tx-recon-2', userId: USER_A, type: 'expense', amount: 50, currency: 'USD', fromAccountId: ACC_A1, toAccountId: `x_cat-a`, occurredOn: d(6), tags: '', importSource: 'manual' },
        { id: 'tx-recon-3', userId: USER_A, type: 'transfer', amount: 100, currency: 'USD', fromAccountId: ACC_A3, toAccountId: ACC_A4, occurredOn: d(7), tags: '', importSource: 'manual' },
        { id: 'tx-recon-4', userId: USER_A, type: 'income', amount: 10, currency: 'USD', fromAccountId: `x_cat-a`, toAccountId: ACC_A5, occurredOn: d(8), tags: '', importSource: 'manual' },
        { id: 'tx-recon-b', userId: USER_B, type: 'income', amount: 500, currency: 'USD', fromAccountId: `x_cat-b`, toAccountId: ACC_B1, occurredOn: d(9), tags: '', importSource: 'manual' },
      ],
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('deriva el ledger con dataset conocido (income/expense, transfer, sin historial, conversión)', async () => {
    const result = await getReconciliationForUser(USER_A);

    const byId = new Map(result.accounts.map((a) => [a.accountId, a]));

    // Principal: opening 100 + income 200 − expense 50 = 250 (conciliada).
    const a1 = byId.get(ACC_A1);
    expect(a1).toBeDefined();
    expect(a1!.derivedBalance).toBe(250);
    expect(a1!.delta).toBe(0);
    expect(a1!.movementCount).toBe(2);
    expect(a1!.lastTransactionAt).toBe(d(6).toISOString());
    expect(a1!.currency).toBe('USD');
    expect(a1!.currentBalance).toBe(250);

    // Sin historial: derived === opening honestamente; delta = todo el manual.
    const a2 = byId.get(ACC_A2);
    expect(a2).toBeDefined();
    expect(a2!.derivedBalance).toBe(0);
    expect(a2!.delta).toBe(66.52);
    expect(a2!.movementCount).toBe(0);
    expect(a2!.lastTransactionAt).toBeNull();

    // Transferencia: −100 en el origen…
    expect(byId.get(ACC_A3)).toMatchObject({ derivedBalance: 400, delta: 0, movementCount: 1 });
    // …y +100 en el destino (mueve saldos, no el patrimonio).
    expect(byId.get(ACC_A4)).toMatchObject({ derivedBalance: 100, delta: 0, movementCount: 1 });

    // Conversión inyectada: 10 USD → 5 EUR (tasa simulada 0.5) ⇒ 15.
    const a5 = byId.get(ACC_A5);
    expect(a5).toBeDefined();
    expect(a5!.currency).toBe('EUR');
    expect(a5!.derivedBalance).toBeCloseTo(15, 10);
    expect(a5!.delta).toBeCloseTo(6, 10);
  });

  it('excluye las cuentas virtuales income/expense (spec §5)', async () => {
    const result = await getReconciliationForUser(USER_A);
    expect(result.accounts.map((a) => a.accountId)).not.toContain(ACC_A_VIRTUAL);
  });

  it('SCOPING cross-tenant: las cuentas de otro usuario NO aparecen (servicio)', async () => {
    const resultA = await getReconciliationForUser(USER_A);
    expect(resultA.accounts.map((a) => a.accountId)).not.toContain(ACC_B1);

    const resultB = await getReconciliationForUser(USER_B);
    expect(resultB.accounts.map((a) => a.accountId)).toEqual([ACC_B1]);
    expect(resultB.accounts[0]!.derivedBalance).toBe(1500); // opening 1000 + income 500
  });

  it('ruta: 401 unauthorized sin sesión (shape snake_case)', async () => {
    sessionState.userId = null;
    const response = await reconciliationRoute();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      success: false,
      error: 'unauthorized',
      message: 'Authentication required',
    });
  });

  it('ruta: 200 con la proyección propia, no-store y sin cuentas ajenas', async () => {
    sessionState.userId = USER_A;
    const response = await reconciliationRoute();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as {
      success: boolean;
      generatedAt: string;
      accounts: Array<{ accountId: string; delta: number }>;
    };
    expect(body.success).toBe(true);
    expect(typeof body.generatedAt).toBe('string');
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);

    const ids = body.accounts.map((a) => a.accountId);
    expect(ids).toContain(ACC_A1);
    expect(ids).not.toContain(ACC_B1);
    expect(ids).not.toContain(ACC_A_VIRTUAL);
  });
});
