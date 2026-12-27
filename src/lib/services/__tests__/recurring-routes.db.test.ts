import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';

/**
 * Ola 3 · F6 — RUTAS internas de recurrencias contra SQLite TEMPORAL (nunca
 * `db/custom.db`, nunca Turso). La sesión se simula en la frontera HTTP
 * (patrón `reconciliation.db.test.ts`); las reglas viven en el servicio
 * (cubierto por `recurring-service.db.test.ts`). Aquí se lockean el ADAPTADOR:
 * 401 sin sesión, mapeo de status (201/200/404/422) y el envelope de
 * `run-due`. Ruta interna — NO toca el contrato v1.
 */

const sessionState = vi.hoisted((): { userId: string | null } => ({ userId: null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

const { GET: listRoute, POST: createRoute } = await import('@/app/api/recurring/route');
const { PATCH: patchRoute, DELETE: deleteRoute } = await import('@/app/api/recurring/[id]/route');
const { POST: runDueRoute } = await import('@/app/api/recurring/run-due/route');

const USER = 'user-rec-route';
const ACC = 'acc-rec-route';
const CAT = 'cat-rec-route';

function jsonRequest(method: string, body: unknown, id?: string): Request {
  const suffix = id ? `/${id}` : '';
  return new Request(`http://localhost/api/recurring${suffix}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

describe('recurrentes — rutas internas (BD temporal)', () => {
  beforeAll(async () => {
    sessionState.userId = USER;
    await db.user.create({
      data: { id: USER, email: 'rec-route@example.invalid', name: 'Rec Route', passwordHash: 'not-a-real-hash' },
    });
    await db.account.create({
      data: { id: ACC, userId: USER, name: 'Cuenta', accountType: 'asset', currency: 'USD', currentBalance: 100 },
    });
    await db.category.create({
      data: { id: CAT, userId: USER, name: 'Subs', nameEs: 'Suscripciones', direction: 'expense', isSystem: false, sortOrder: 1 },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('GET sin sesión ⇒ 401 unauthorized (shape interno snake_case)', async () => {
    sessionState.userId = null;
    const res = await listRoute();
    expect(res.status).toBe(401);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(false);
    expect(body.error).toBe('unauthorized');
    sessionState.userId = USER;
  });

  it('GET con sesión ⇒ 200 y array plano', async () => {
    const res = await listRoute();
    expect(res.status).toBe(200);
    const body = (await res.json()) as unknown;
    expect(Array.isArray(body)).toBe(true);
  });

  it('POST válido ⇒ 201 con la regla creada', async () => {
    const res = await createRoute(
      jsonRequest('POST', {
        name: 'Netflix',
        type: 'expense',
        amount: 14.99,
        currency: 'USD',
        categoryId: CAT,
        fromAccountId: ACC,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      })
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('Netflix');
    expect(body.status).toBe('active');
    expect(typeof body.id).toBe('string');
  });

  it('POST inválido (amount <= 0) ⇒ 422 invalid_amount', async () => {
    const res = await createRoute(
      jsonRequest('POST', {
        name: 'X',
        type: 'expense',
        amount: 0,
        categoryId: CAT,
        fromAccountId: ACC,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      })
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(false);
    expect(body.error).toBe('invalid_amount');
  });

  it('PATCH inexistente ⇒ 404 not_found', async () => {
    const res = await patchRoute(
      jsonRequest('PATCH', { name: 'X' }, 'no-existe'),
      params('no-existe')
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('not_found');
  });

  it('DELETE inexistente ⇒ 404 not_found', async () => {
    const res = await deleteRoute(jsonRequest('DELETE', {}, 'no-existe'), params('no-existe'));
    expect(res.status).toBe(404);
  });

  it('run-due sin sesión ⇒ 401', async () => {
    sessionState.userId = null;
    const res = await runDueRoute();
    expect(res.status).toBe(401);
    sessionState.userId = USER;
  });

  it('run-due con sesión ⇒ 200 { success, created, skipped, rulesProcessed, capped }', async () => {
    const res = await runDueRoute();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(true);
    expect(typeof body.created).toBe('number');
    expect(typeof body.skipped).toBe('number');
    expect(typeof body.rulesProcessed).toBe('number');
    expect(typeof body.capped).toBe('number');
  });
});