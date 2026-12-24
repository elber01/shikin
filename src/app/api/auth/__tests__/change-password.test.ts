import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { __setAuthRateLimitStoreForTests } from '@/lib/auth/auth-rate-limit';
import { InMemoryRateLimitStore } from '@/lib/services/rate-limit';

/**
 * Ola 2 · Paso 3 — contrato de `POST /api/auth/change-password`
 * (spec `docs/specs/auth-hardening.md` §2/§4). BD temporal real del harness;
 * la sesión interna se simula (mismo patrón que `user-service.db.test.ts`:
 * `getSessionUserId` mockeado ⇒ `ensureDb` nunca corre y el `userId` sale del
 * mock, igual que sale de la sesión real).
 *
 * Códigos del contrato: 200 `{ success: true }` · 401 `unauthorized` |
 * `invalid_credentials` (status 401 — spec §4) · 400 `invalid_password` |
 * `invalid_json` · 429 `rate_limited` (cubeto `password-change:<userId>`).
 */

const sessionState = vi.hoisted((): { userId: string | null } => ({ userId: null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

const { POST } = await import('@/app/api/auth/change-password/route');

// Un id POR TEST (los tests no se borran entre sí: el id único de `User`
// evitaría colisiones de PK entre casos del mismo fichero).
const USER_CHANGE_OK = 'change-route-user-ok';
const USER_CHANGE_WRONG = 'change-route-user-wrong';
const USER_CHANGE_WEAK = 'change-route-user-weak';
const USER_CHANGE_MISSING = 'change-route-user-missing';
const USER_RATE = 'change-route-rate-user';
const ALL_USER_IDS = [
  USER_CHANGE_OK,
  USER_CHANGE_WRONG,
  USER_CHANGE_WEAK,
  USER_CHANGE_MISSING,
  USER_RATE,
] as const;

const CURRENT_PASSWORD = 'current-password-1';

function request(body: unknown): Request {
  return new Request('http://localhost/api/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function passwordHashOf(userId: string): Promise<string | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
  return user?.passwordHash ?? null;
}

async function seedUser(userId: string, email: string): Promise<void> {
  await db.user.create({
    data: {
      id: userId,
      email,
      passwordHash: bcrypt.hashSync(CURRENT_PASSWORD, 4),
    },
  });
}

beforeEach(async () => {
  // Limpiar usuarios de tests anteriores para evitar colisiones de PK
  await db.user.deleteMany({ where: { id: { in: [...ALL_USER_IDS] } } });
  __setAuthRateLimitStoreForTests(new InMemoryRateLimitStore());
  sessionState.userId = null;
});

afterEach(() => {
  __setAuthRateLimitStoreForTests(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: [...ALL_USER_IDS] } } });
  await db.$disconnect();
  Reflect.deleteProperty(globalThis, 'prisma');
});

describe('POST /api/auth/change-password — contrato', () => {
  it('sin sesión ⇒ 401 unauthorized', async () => {
    const res = await POST(
      request({ currentPassword: CURRENT_PASSWORD, newPassword: 'new-password-123' })
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ success: false, error: 'unauthorized' });
  });

  it('actual correcta + nueva válida ⇒ 200 y hash bcrypt nuevo', async () => {
    await seedUser(USER_CHANGE_OK, 'change-route@example.invalid');
    sessionState.userId = USER_CHANGE_OK;
    const hashBefore = await passwordHashOf(USER_CHANGE_OK);

    const res = await POST(
      request({ currentPassword: CURRENT_PASSWORD, newPassword: 'new-password-123' })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    const hashAfter = await passwordHashOf(USER_CHANGE_OK);
    expect(hashAfter).not.toBe(hashBefore);
    expect(await bcrypt.compare('new-password-123', hashAfter ?? '')).toBe(true);
  });

  it('actual incorrecta ⇒ 401 invalid_credentials y cero escrituras', async () => {
    await seedUser(USER_CHANGE_WRONG, 'change-route-2@example.invalid');
    sessionState.userId = USER_CHANGE_WRONG;
    const hashBefore = await passwordHashOf(USER_CHANGE_WRONG);

    const res = await POST(
      request({ currentPassword: 'wrong-password-1', newPassword: 'new-password-123' })
    );

    expect(res.status).toBe(401);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body).toMatchObject({ success: false, error: 'invalid_credentials' });
    expect(body.error).toMatch(/^[a-z0-9_]+$/);
    expect(await passwordHashOf(USER_CHANGE_WRONG)).toBe(hashBefore);
  });

  it('nueva contraseña débil ⇒ 400 invalid_password y cero escrituras', async () => {
    await seedUser(USER_CHANGE_WEAK, 'change-route-3@example.invalid');
    sessionState.userId = USER_CHANGE_WEAK;
    const hashBefore = await passwordHashOf(USER_CHANGE_WEAK);

    const res = await POST(
      request({ currentPassword: CURRENT_PASSWORD, newPassword: 'corta' })
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, error: 'invalid_password' });
    expect(await passwordHashOf(USER_CHANGE_WEAK)).toBe(hashBefore);
  });

  it('currentPassword ausente ⇒ 401 invalid_credentials (mensaje único)', async () => {
    await seedUser(USER_CHANGE_MISSING, 'change-route-4@example.invalid');
    sessionState.userId = USER_CHANGE_MISSING;

    const res = await POST(request({ newPassword: 'new-password-123' }));

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      success: false,
      error: 'invalid_credentials',
    });
  });

  it('body que no es JSON ⇒ 400 invalid_json', async () => {
    // El parseo falla ANTES del servicio: no se necesita usuario sembrado.
    sessionState.userId = USER_CHANGE_MISSING;
    const res = await POST(request('no-es-json'));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, error: 'invalid_json' });
  });

  it('cubeto password-change: 5 cambios y el 6º ⇒ 429 rate_limited', async () => {
    await seedUser(USER_RATE, 'change-route-rate@example.invalid');
    sessionState.userId = USER_RATE;

    // La contraseña actual es incorrecta a propósito: el cubeto se consume
    // ANTES de la verificación, así que las 5 primeras responden 401 y la
    // sexta 429 (el cubeto manda).
    for (let i = 0; i < 5; i++) {
      const res = await POST(
        request({ currentPassword: 'wrong-password-1', newPassword: 'new-password-123' })
      );
      expect(res.status).toBe(401);
    }

    const sixth = await POST(
      request({ currentPassword: 'wrong-password-1', newPassword: 'new-password-123' })
    );
    expect(sixth.status).toBe(429);
    const body = (await sixth.json()) as { success: boolean; error: string };
    expect(body).toMatchObject({ success: false, error: 'rate_limited' });
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(sixth.headers.get('x-ratelimit-limit')).toBe('5');
  });
});