import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { __setAuthRateLimitStoreForTests } from '@/lib/auth/auth-rate-limit';
import { InMemoryRateLimitStore } from '@/lib/services/rate-limit';
import { hashPasswordResetToken } from '@/lib/services/password-service';

/**
 * Ola 2 · Paso 3 — contrato de `POST /api/auth/reset-password`
 * (spec `docs/specs/auth-hardening.md` §2/§4). BD temporal real del harness
 * con `ensureDb` no-op; cubeto con store en memoria inyectado.
 *
 * Códigos del contrato: 200 `{ success: true }` · 400 `invalid_token` |
 * `expired_token` | `invalid_password` | `invalid_json` · 429 `rate_limited`
 * (cubeto `password-forgot-ip`, compartido con forgot-password).
 */

// La BD sigue siendo la temporal real; solo se sustituye el bootstrap.
vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return { ...actual, ensureDb: async () => {} };
});

const { POST } = await import('@/app/api/auth/reset-password/route');

const USER_VALID = 'reset-route-user-valid';
const USER_EXPIRED = 'reset-route-user-expired';
const USER_WEAK = 'reset-route-user-weak';
const USER_WEAK_TOKEN = 'reset-route-user-weak-token';
const ALL_USER_IDS = [USER_VALID, USER_EXPIRED, USER_WEAK, USER_WEAK_TOKEN] as const;

const VALID_TOKEN = 'reset-route-token-abc';
const EXPIRED_TOKEN = 'reset-route-token-expired';

function request(body: unknown): Request {
  return new Request('http://localhost/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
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

beforeEach(() => {
  __setAuthRateLimitStoreForTests(new InMemoryRateLimitStore());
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

describe('POST /api/auth/reset-password — contrato', () => {
  it('token válido + contraseña válida ⇒ 200, hash nuevo y token usado', async () => {
    await db.user.create({
      data: { id: USER_VALID, email: 'reset-route-valid@example.invalid', passwordHash: 'not-a-real-hash' },
    });
    await db.passwordResetToken.create({
      data: {
        userId: USER_VALID,
        tokenHash: hashPasswordResetToken(VALID_TOKEN),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    const hashBefore = await passwordHashOf(USER_VALID);

    const res = await POST(request({ token: VALID_TOKEN, password: 'new-password-123' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    const hashAfter = await passwordHashOf(USER_VALID);
    expect(hashAfter).not.toBe(hashBefore);
    expect(await bcrypt.compare('new-password-123', hashAfter ?? '')).toBe(true);

    const row = await db.passwordResetToken.findUnique({
      where: { tokenHash: hashPasswordResetToken(VALID_TOKEN) },
    });
    expect(row?.usedAt).not.toBeNull();

    // Un segundo consumo del mismo token ⇒ invalid_token (un solo uso).
    const second = await POST(request({ token: VALID_TOKEN, password: 'another-password-1' }));
    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ success: false, error: 'invalid_token' });
  });

  it('token desconocido ⇒ 400 invalid_token y cero escrituras', async () => {
    await db.user.create({
      data: { id: USER_WEAK, email: 'reset-route-weak@example.invalid', passwordHash: 'not-a-real-hash' },
    });
    const hashBefore = await passwordHashOf(USER_WEAK);

    const res = await POST(request({ token: 'token-inexistente', password: 'valid-password-1' }));

    expect(res.status).toBe(400);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body).toMatchObject({ success: false, error: 'invalid_token' });
    expect(await passwordHashOf(USER_WEAK)).toBe(hashBefore);
  });

  it('token caducado ⇒ 400 expired_token y cero escrituras', async () => {
    await db.user.create({
      data: { id: USER_EXPIRED, email: 'reset-route-expired@example.invalid', passwordHash: 'not-a-real-hash' },
    });
    await db.passwordResetToken.create({
      data: {
        userId: USER_EXPIRED,
        tokenHash: hashPasswordResetToken(EXPIRED_TOKEN),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const hashBefore = await passwordHashOf(USER_EXPIRED);

    const res = await POST(request({ token: EXPIRED_TOKEN, password: 'valid-password-1' }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, error: 'expired_token' });
    expect(await passwordHashOf(USER_EXPIRED)).toBe(hashBefore);
    const row = await db.passwordResetToken.findUnique({
      where: { tokenHash: hashPasswordResetToken(EXPIRED_TOKEN) },
    });
    expect(row?.usedAt).toBeNull();
  });

  it('contraseña débil ⇒ 400 invalid_password y el token NO se consume', async () => {
    await db.user.create({
      data: { id: USER_WEAK_TOKEN, email: 'reset-route-weak-token@example.invalid', passwordHash: 'not-a-real-hash' },
    });
    const weakToken = 'reset-route-token-weak';
    await db.passwordResetToken.create({
      data: {
        userId: USER_WEAK_TOKEN,
        tokenHash: hashPasswordResetToken(weakToken),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });
    const hashBefore = await passwordHashOf(USER_WEAK_TOKEN);

    const res = await POST(request({ token: weakToken, password: 'corta' }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, error: 'invalid_password' });
    // Cero escrituras: la contraseña no cambió y el token sigue vigente.
    expect(await passwordHashOf(USER_WEAK_TOKEN)).toBe(hashBefore);
    const row = await db.passwordResetToken.findUnique({
      where: { tokenHash: hashPasswordResetToken(weakToken) },
    });
    expect(row?.usedAt).toBeNull();
  });

  it('body inválido ⇒ 400 con el código snake_case correspondiente', async () => {
    // Sin token.
    const noToken = await POST(request({ password: 'valid-password-1' }));
    expect(noToken.status).toBe(400);
    expect(await noToken.json()).toMatchObject({ success: false, error: 'invalid_token' });

    // Sin contraseña.
    const noPassword = await POST(request({ token: 'cualquier-cosa' }));
    expect(noPassword.status).toBe(400);
    expect(await noPassword.json()).toMatchObject({ success: false, error: 'invalid_password' });

    // Contraseña por debajo de la política.
    const weak = await POST(request({ token: 'cualquier-cosa', password: 'corta' }));
    expect(weak.status).toBe(400);
    expect(await weak.json()).toMatchObject({ success: false, error: 'invalid_password' });

    // Body que no es JSON.
    const notJson = await POST(request('no-es-json'));
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toMatchObject({ success: false, error: 'invalid_json' });
  });

  it('cubeto password-forgot-ip: 10 peticiones y la 11ª ⇒ 429 rate_limited', async () => {
    // Tokens inexistentes: cada petición responde 400 invalid_token PERO el
    // cubeto de IP se consume igual (el rate limit precede al servicio).
    for (let i = 0; i < 10; i++) {
      const res = await POST(request({ token: `token-${i}`, password: 'valid-password-1' }));
      expect(res.status).toBe(400);
    }

    const eleventh = await POST(request({ token: 'token-11', password: 'valid-password-1' }));
    expect(eleventh.status).toBe(429);
    const body = (await eleventh.json()) as { success: boolean; error: string };
    expect(body).toMatchObject({ success: false, error: 'rate_limited' });
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(eleventh.headers.get('x-ratelimit-limit')).toBe('10');
  });
});