import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  AUTH_RATE_LIMIT_POLICIES,
  AUTH_SCOPE_KINDS,
  InMemoryRateLimitStore,
  authScope,
  sha256Hex,
} from '@/lib/services/rate-limit';
import { __setAuthRateLimitStoreForTests } from '@/lib/auth/auth-rate-limit';

/**
 * Ola 2 · Paso 2 (2.2.2) — rate limit de auth sobre el limitador
 * compartido (spec `docs/specs/auth-hardening.md` §2.1).
 *
 * - Parte pura: `authScope` hashea SIEMPRE el identificador (nunca email ni
 *   IP en claro) y el mapa de políticas cubre los 6 kinds de la spec.
 * - Integración con store fake real (`InMemoryRateLimitStore` inyectado vía
 *   el seam de tests): el 11º intento de login con la misma email+IP
 *   devuelve `null` (NextAuth v4 no permite 429 en credentials) ANTES de
 *   tocar la BD; el 6º registro del mismo IP responde 429 `rate_limited`
 *   con `Retry-After` y 0 escrituras.
 *
 * La BD es un fake en memoria (mismo patrón que `v1-contract.test.ts`):
 * nunca `db/custom.db` ni Turso.
 */

const loginState = vi.hoisted(() => ({
  loginLookups: 0,
  writes: [] as string[],
}));

/**
 * Credenciales de prueba — hoisted: la factory de `vi.mock` se ejecuta
 * ANTES que cualquier const del módulo (TDZ). NUNCA son reales.
 */
const creds = vi.hoisted(() => ({
  email: 'login@example.invalid',
  password: 'correct-password',
}));

vi.mock('@/lib/db', async () => {
  const bcrypt = await import('bcryptjs');
  // Coste bajo a propósito: la comparación bcrypt del suite no necesita
  // el coste de producción (12) y los tests deben ser rápidos.
  const passwordHash = bcrypt.hashSync(creds.password, 4);

  const tx = {
    user: {
      findUnique: async (args: { where: { email?: string } }) => {
        if (args.where.email === creds.email) {
          loginState.loginLookups += 1;
          return {
            id: 'login-user-1',
            email: creds.email,
            name: 'Login User',
            passwordHash,
          };
        }
        // Registros de prueba: emails nuevos ⇒ sin usuario previo.
        return null;
      },
      create: async (args: { data: { email: string; name: string | null } }) => {
        loginState.writes.push('user.create');
        return { id: 'reg-user-id', email: args.data.email, name: args.data.name };
      },
    },
    category: {
      createMany: async () => {
        loginState.writes.push('category.createMany');
        return { count: 12 };
      },
    },
  };

  return {
    db: {
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
      user: tx.user,
      category: tx.category,
    },
    ensureDb: async () => {},
  };
});

describe('auth rate limit — scopes y políticas (módulo puro)', () => {
  it('authScope forma <kind>:<sha256(identifier)> y NUNCA expone el identificador', () => {
    const scope = authScope('login', `${creds.email}|203.0.113.7`);

    expect(scope).toMatch(/^login:[0-9a-f]{64}$/);
    expect(scope).toBe(`login:${sha256Hex(`${creds.email}|203.0.113.7`)}`);
    // Ni el email ni la IP aparecen en claro en el scope.
    expect(scope).not.toContain(creds.email);
    expect(scope).not.toContain('203.0.113.7');
  });

  it('el mismo identificador ⇒ el mismo scope; identificadores distintos ⇒ scopes distintos', () => {
    const a = authScope('register', '203.0.113.7');
    const aAgain = authScope('register', '203.0.113.7');
    const b = authScope('register', '203.0.113.8');

    expect(a).toBe(aAgain);
    expect(a).not.toBe(b);
  });

  it('sha256Hex coincide con el hash SHA-256 canónico', () => {
    expect(sha256Hex('abc')).toBe(createHash('sha256').update('abc').digest('hex'));
  });

  it('el mapa de políticas cubre EXACTAMENTE los 6 kinds de la spec §2.1', () => {
    expect(Object.keys(AUTH_RATE_LIMIT_POLICIES).sort()).toEqual(
      [...AUTH_SCOPE_KINDS].sort()
    );
    expect(AUTH_RATE_LIMIT_POLICIES.login).toEqual({ limit: 10, windowMs: 600_000 });
    expect(AUTH_RATE_LIMIT_POLICIES['login-ip']).toEqual({ limit: 30, windowMs: 600_000 });
    expect(AUTH_RATE_LIMIT_POLICIES.register).toEqual({ limit: 5, windowMs: 600_000 });
    expect(AUTH_RATE_LIMIT_POLICIES['password-forgot']).toEqual({ limit: 3, windowMs: 600_000 });
    expect(AUTH_RATE_LIMIT_POLICIES['password-forgot-ip']).toEqual({ limit: 10, windowMs: 600_000 });
    expect(AUTH_RATE_LIMIT_POLICIES['password-change']).toEqual({ limit: 5, windowMs: 600_000 });
  });
});

describe('auth rate limit — cubetos con store inyectado', () => {
  beforeEach(() => {
    __setAuthRateLimitStoreForTests(new InMemoryRateLimitStore());
    loginState.loginLookups = 0;
    loginState.writes.length = 0;
  });

  afterEach(() => {
    __setAuthRateLimitStoreForTests(null);
  });

  it('login: los 10 primeros intentos validan credenciales; el 11º devuelve null SIN tocar la BD', async () => {
    const { authorizeCredentials } = await import('@/lib/auth/auth-options');
    const req = { headers: { 'x-forwarded-for': '203.0.113.7, proxy-interno' } };
    const credentials = { email: 'Login@Example.Invalid', password: creds.password };

    for (let i = 0; i < 10; i++) {
      const user = await authorizeCredentials(credentials, req);
      expect(user).not.toBeNull();
      expect(user?.email).toBe(creds.email);
    }
    // 10 lookups reales (uno por intento permitido).
    expect(loginState.loginLookups).toBe(10);

    // El 11º intento con la misma email+IP excede el cubeto `login`
    // (10/10min): NextAuth v4 no permite 429 en credentials ⇒ `null`,
    // decidido ANTES de consultar la BD (cero lookups nuevos).
    const blocked = await authorizeCredentials(credentials, req);
    expect(blocked).toBeNull();
    expect(loginState.loginLookups).toBe(10);
  });

  it('login: un IP distinto NO comparte el cubeto `login:<email|ip>`', async () => {
    const { authorizeCredentials } = await import('@/lib/auth/auth-options');
    const credentials = { email: creds.email, password: creds.password };

    // Agotar el cubeto de un IP…
    for (let i = 0; i < 11; i++) {
      await authorizeCredentials(credentials, {
        headers: { 'x-forwarded-for': '203.0.113.7' },
      });
    }
    // …mismo email desde OTRA IP: el cubeto `login` es por email|ip ⇒ pasa.
    const otherIp = await authorizeCredentials(credentials, {
      headers: { 'x-forwarded-for': '198.51.100.4' },
    });
    expect(otherIp).not.toBeNull();
  });

  it('register: 5 OK y el 6º responde 429 rate_limited con Retry-After (0 escrituras extra)', async () => {
    const { POST } = await import('@/app/api/auth/register/route');
    const request = (i: number) =>
      new Request('http://localhost/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.9' },
        body: JSON.stringify({
          email: `reg${i}@example.invalid`,
          password: 'password123',
          consent: true,
        }),
      });

    for (let i = 1; i <= 5; i++) {
      const response = await POST(request(i));
      expect(response.status).toBe(201);
    }
    expect(loginState.writes.filter((w) => w === 'user.create')).toHaveLength(5);

    // El 6º intento del mismo IP: cubeto agotado ⇒ 429 ANTES del servicio.
    const writesBefore = loginState.writes.length;
    const sixth = await POST(request(6));

    expect(sixth.status).toBe(429);
    const body = (await sixth.json()) as { success: boolean; error: string; message: string };
    expect(body.success).toBe(false);
    expect(body.error).toBe('rate_limited');
    expect(body.error).toMatch(/^[a-z0-9_]+$/);

    // Headers obligatorios del 429 (mismo shape que v1).
    const retryAfter = sixth.headers.get('retry-after');
    expect(retryAfter).not.toBeNull();
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    expect(sixth.headers.get('x-ratelimit-limit')).toBe('5');

    // El 6º intento NO escribió nada (el cubeto bloquea antes del servicio).
    expect(loginState.writes.length).toBe(writesBefore);
  });
});