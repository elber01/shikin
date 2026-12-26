import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';

/**
 * Ola 3 · F3 — `openingBalance` SOLO desde la superficie interna (spec
 * `docs/specs/reconciliation.md` §2/§4, Q-OLA3-REC-3). Contra la BD REAL
 * (SQLite TEMPORAL; nunca `db/custom.db`, nunca Turso).
 *
 * Locks:
 * - `PATCH /api/accounts/[id]` (interna) acepta `openingBalance` finito con
 *   cualquier signo; no finito ⇒ 422 `invalid_amount` y CERO escrituras.
 * - **El PATCH v1 NO cambia**: `PATCH /api/v1/accounts/[id]` IGNORA
 *   `openingBalance` (contrato congelado) — el campo no cambia en BD y el
 *   wire (`AccountPublic`) no gana la clave.
 * - El guard vive en el servicio (`parseOpeningBalance`,
 *   `updateAccountForUser` con `surface: 'internal'`), no en el handler.
 */

const sessionState = vi.hoisted((): { userId: string | null } => ({ userId: null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

const authState = vi.hoisted(() => ({
  userId: 'user-ob-v1',
  email: 'ob-v1@example.invalid',
  name: 'OB V1',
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

const { PATCH: internalPatchRoute } = await import('@/app/api/accounts/[id]/route');
const { PATCH: v1PatchRoute } = await import('@/app/api/v1/accounts/[id]/route');
const { updateAccountForUser } = await import('@/lib/services/accounts-service');

const USER = 'user-ob-internal';
const ACC = 'acc-ob-internal';

async function patchInternal(id: string, body: unknown): Promise<Response> {
  const req = new Request(`http://localhost/api/accounts/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return internalPatchRoute(req, { params: Promise.resolve({ id }) });
}

async function patchV1(id: string, body: unknown): Promise<Response> {
  const req = new Request(`http://localhost/api/v1/accounts/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-api-key': 'fz_test_key_de_prueba' },
    body: JSON.stringify(body),
  });
  return v1PatchRoute(req, { params: Promise.resolve({ id }) });
}

async function openingOf(id: string): Promise<number> {
  const row = await db.account.findUniqueOrThrow({ where: { id }, select: { openingBalance: true, currentBalance: true } });
  return row.openingBalance;
}

describe('openingBalance — solo superficie interna (BD temporal)', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER, email: 'ob-internal@example.invalid', name: 'OB Internal', passwordHash: 'not-a-real-hash' },
        { id: authState.userId, email: authState.email, name: authState.name, passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.account.createMany({
      data: [
        { id: ACC, userId: USER, name: 'Cuenta interna', accountType: 'asset', currency: 'USD', currentBalance: 250, openingBalance: 100 },
        { id: 'acc-ob-v1', userId: authState.userId, name: 'Cuenta v1', accountType: 'asset', currency: 'USD', currentBalance: 500, openingBalance: 300 },
      ],
    });
  });

  beforeEach(() => {
    sessionState.userId = USER;
  });

  afterAll(async () => {
    await db.account.deleteMany({ where: { id: { in: [ACC, 'acc-ob-v1'] } } });
    await db.user.deleteMany({ where: { id: { in: [USER, authState.userId] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ── Superficie INTERNA ───────────────────────────────────────────────────

  it('PATCH interna: openingBalance finito se aplica (cualquier signo) y la respuesta trae la fila completa', async () => {
    const positive = await patchInternal(ACC, { openingBalance: 150 });
    expect(positive.status).toBe(200);
    const row = (await positive.json()) as Record<string, unknown>;
    expect(row.openingBalance).toBe(150);
    expect(await openingOf(ACC)).toBe(150);

    const negative = await patchInternal(ACC, { openingBalance: -25 });
    expect(negative.status).toBe(200);
    expect(await openingOf(ACC)).toBe(-25);
  });

  it('PATCH interna: openingBalance no finito ⇒ 422 invalid_amount y CERO escrituras', async () => {
    for (const invalid of ['abc', null, '', Number.POSITIVE_INFINITY]) {
      const res = await patchInternal(ACC, { openingBalance: invalid });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { code?: string; error?: string };
      expect(body.code).toBe('invalid_amount');
    }
    // Ningún intento tocó la BD.
    expect(await openingOf(ACC)).toBe(-25);
  });

  it('PATCH interna: sin openingBalance el campo no se toca (PATCH intacto para los demás campos)', async () => {
    const res = await patchInternal(ACC, { name: 'Renombrada' });
    expect(res.status).toBe(200);
    const row = (await res.json()) as { name: string; openingBalance: number };
    expect(row.name).toBe('Renombrada');
    expect(row.openingBalance).toBe(-25);
  });

  it('servicio: surface internal acepta openingBalance; surface v1 (default) lo IGNORA', async () => {
    // Internal: se aplica.
    const internal = await updateAccountForUser(USER, ACC, { openingBalance: 42 }, { surface: 'internal' });
    expect(internal.ok).toBe(true);
    expect(await openingOf(ACC)).toBe(42);

    // Default (v1): se ignora — el campo NO cambia (contrato congelado).
    const viaV1 = await updateAccountForUser(USER, ACC, { openingBalance: 999 });
    expect(viaV1.ok).toBe(true);
    expect(await openingOf(ACC)).toBe(42);
    // Y el wire público no gana la clave nueva.
    if (viaV1.ok) {
      expect(Object.keys(viaV1.account)).not.toContain('openingBalance');
    }
  });

  // ── Superficie V1 (congelada) ────────────────────────────────────────────

  it('PATCH v1: openingBalance en el body se IGNORA — currentBalance sí se aplica, opening NO cambia', async () => {
    const res = await patchV1('acc-ob-v1', { currentBalance: 480, openingBalance: 999 });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; account: Record<string, unknown> };
    expect(body.success).toBe(true);
    // El wire v1 sigue siendo la proyección curada: SIN la clave nueva.
    expect(Object.keys(body.account)).not.toContain('openingBalance');
    expect(body.account.currentBalance).toBe(480);

    const row = await db.account.findUniqueOrThrow({ where: { id: 'acc-ob-v1' } });
    expect(row.currentBalance).toBe(480);
    expect(row.openingBalance).toBe(300); // IGNORADO — 0 escrituras en el campo
  });

  it('PATCH v1 SOLO con openingBalance ⇒ 200 idempotente (no-op) y el campo no cambia', async () => {
    const res = await patchV1('acc-ob-v1', { openingBalance: 777 });
    expect(res.status).toBe(200);
    expect(await openingOf('acc-ob-v1')).toBe(300);
    // ensureDb sigue siendo infra del handler (nunca del servicio).
    expect(ensureDbCalls.length).toBeGreaterThan(0);
  });
});
