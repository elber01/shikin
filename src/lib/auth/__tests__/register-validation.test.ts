import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Ola 2 · Paso 2 (2.2.1 + 2.2.4) — validación estricta del registro y de
 * `PATCH /api/me` contra un fake de BD que REGISTRA las escrituras.
 *
 * Spec: `docs/specs/auth-hardening.md` §2/§4/§6.1. Regla de oro: un body
 * inválido ⇒ código snake_case + **0 escrituras** (la validación precede a
 * cualquier acceso a datos de negocio).
 *
 * Este suite NO toca la BD real: `src/lib/db.ts` se sustituye por un fake
 * en memoria (mismo patrón que `v1-contract.test.ts`) y el cubeto de auth
 * se inyecta vía `__setAuthRateLimitStoreForTests` (nunca bloquea aquí; el
 * bloqueo se prueba en `auth-rate-limit.test.ts`).
 */

/** Estado compartido del fake (hoisted: lo referencia la factory de `vi.mock`). */
const dbState = vi.hoisted(() => ({
  writes: [] as string[],
  existingEmails: new Set<string>(),
  missingUserIds: new Set<string>(),
}));

const sessionState = vi.hoisted(() => ({ userId: null as string | null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

vi.mock('@/lib/db', () => {
  const tx = {
    user: {
      findUnique: async (args: { where: { email?: string; id?: string } }) => {
        if (args.where.email && dbState.existingEmails.has(args.where.email.toLowerCase())) {
          return { id: 'existing-user-id' };
        }
        if (args.where.id) {
          if (dbState.missingUserIds.has(args.where.id)) return null;
          return { id: args.where.id };
        }
        return null;
      },
      create: async (args: { data: { email: string; name: string | null } }) => {
        dbState.writes.push('user.create');
        return { id: 'new-user-id', email: args.data.email, name: args.data.name };
      },
      update: async (args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        dbState.writes.push('user.update');
        return {
          id: args.where.id,
          email: 'me@example.invalid',
          name: typeof args.data.name === 'string' ? args.data.name : 'Me',
          preferredLang:
            typeof args.data.preferredLang === 'string' ? args.data.preferredLang : 'es',
          baseCurrency:
            typeof args.data.baseCurrency === 'string' ? args.data.baseCurrency : 'USD',
          theme: typeof args.data.theme === 'string' ? args.data.theme : 'system',
        };
      },
    },
    category: {
      createMany: async (args: { data: Array<{ userId: string }> }) => {
        dbState.writes.push('category.createMany');
        return { count: args.data.length };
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

const { POST: registerPOST } = await import('@/app/api/auth/register/route');
const { PATCH: mePATCH } = await import('@/app/api/me/route');
const { __setAuthRateLimitStoreForTests } = await import('@/lib/auth/auth-rate-limit');

/** Store que nunca bloquea (el cubeto de auth se prueba en otro suite). */
const neverBlockingStore = {
  hit: async () => ({
    hits: 1,
    windowStartMs: Date.now(),
    expiresAtMs: Date.now() + 600_000,
  }),
};

function registerRequest(body: unknown): Request {
  return new Request('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function meRequest(body: unknown): Request {
  return new Request('http://localhost/api/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Body de error canónico del repo. */
async function errorBody(response: Response): Promise<{ success: boolean; error: string; message: string }> {
  return (await response.json()) as { success: boolean; error: string; message: string };
}

const VALID_REGISTER_BODY = {
  email: 'New.User@Example.Invalid',
  password: 'password123',
  name: 'Nuevo Usuario',
  consent: true,
};

describe('POST /api/auth/register — validación estricta (Ola 2)', () => {
  beforeEach(() => {
    __setAuthRateLimitStoreForTests(neverBlockingStore);
    dbState.writes.length = 0;
    dbState.existingEmails.clear();
    dbState.missingUserIds.clear();
    sessionState.userId = null;
  });

  afterEach(() => {
    __setAuthRateLimitStoreForTests(null);
  });

  it('input válido ⇒ 201 { success, user } + usuario y seed en la misma transacción', async () => {
    const response = await registerPOST(registerRequest(VALID_REGISTER_BODY));

    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      success: boolean;
      user: { id: string; email: string; name: string | null };
    };
    expect(body.success).toBe(true);
    // El email se normaliza (trim + lowercase) dentro del servicio.
    expect(body.user).toEqual({
      id: 'new-user-id',
      email: 'new.user@example.invalid',
      name: 'Nuevo Usuario',
    });
    expect(dbState.writes).toEqual(['user.create', 'category.createMany']);
  });

  it('consent ausente ⇒ 400 consent_required y 0 escrituras', async () => {
    const withoutConsent = {
      email: VALID_REGISTER_BODY.email,
      password: VALID_REGISTER_BODY.password,
      name: VALID_REGISTER_BODY.name,
    };

    const response = await registerPOST(registerRequest(withoutConsent));

    expect(response.status).toBe(400);
    const body = await errorBody(response);
    expect(body.success).toBe(false);
    expect(body.error).toBe('consent_required');
    expect(body.message.length).toBeGreaterThan(0);
    expect(dbState.writes).toEqual([]);
  });

  it('consent false ⇒ 400 consent_required y 0 escrituras', async () => {
    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, consent: false })
    );

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('consent_required');
    expect(dbState.writes).toEqual([]);
  });

  it('email inválido ⇒ 400 invalid_email y 0 escrituras', async () => {
    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, email: 'not-an-email' })
    );

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_email');
    expect(dbState.writes).toEqual([]);
  });

  it('password de 7 caracteres ⇒ 400 invalid_password y 0 escrituras (mínimo 8)', async () => {
    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, password: 'pass123' })
    );

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_password');
    expect(dbState.writes).toEqual([]);
  });

  it('password de exactamente 8 caracteres ⇒ pasa la validación (201)', async () => {
    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, password: 'pass1234' })
    );

    expect(response.status).toBe(201);
    expect(dbState.writes).toEqual(['user.create', 'category.createMany']);
  });

  it('name vacío ⇒ 400 invalid_name y 0 escrituras', async () => {
    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, name: '' })
    );

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_name');
    expect(dbState.writes).toEqual([]);
  });

  it('name de 101 caracteres ⇒ 400 invalid_name y 0 escrituras', async () => {
    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, name: 'x'.repeat(101) })
    );

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_name');
    expect(dbState.writes).toEqual([]);
  });

  it('email ya registrado (mismas mayúsculas/minúsculas tras normalizar) ⇒ 409 email_taken y 0 escrituras', async () => {
    dbState.existingEmails.add('taken@example.invalid');

    const response = await registerPOST(
      registerRequest({ ...VALID_REGISTER_BODY, email: 'TAKEN@example.invalid' })
    );

    expect(response.status).toBe(409);
    expect((await errorBody(response)).error).toBe('email_taken');
    expect(dbState.writes).toEqual([]);
  });

  it('body que no es JSON ⇒ 400 invalid_json y 0 escrituras', async () => {
    const response = await registerPOST(registerRequest('{invalid json'));

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_json');
    expect(dbState.writes).toEqual([]);
  });

  it('body que no es un objeto JSON (array) ⇒ 400 y 0 escrituras', async () => {
    const response = await registerPOST(registerRequest([1, 2, 3]));

    expect(response.status).toBe(400);
    const body = await errorBody(response);
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/^[a-z0-9_]+$/);
    expect(dbState.writes).toEqual([]);
  });
});

describe('PATCH /api/me — validación estricta (Ola 2)', () => {
  beforeEach(() => {
    __setAuthRateLimitStoreForTests(neverBlockingStore);
    dbState.writes.length = 0;
    dbState.existingEmails.clear();
    dbState.missingUserIds.clear();
    sessionState.userId = 'me-user-1';
  });

  afterEach(() => {
    __setAuthRateLimitStoreForTests(null);
    sessionState.userId = null;
  });

  it('baseCurrency fuera del guard canónico ⇒ 400 invalid_currency y 0 escrituras', async () => {
    const response = await mePATCH(meRequest({ baseCurrency: 'XYZ' }));

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_currency');
    expect(dbState.writes).toEqual([]);
  });

  it('preferredLang fuera de es|en ⇒ 400 invalid_language y 0 escrituras', async () => {
    const response = await mePATCH(meRequest({ preferredLang: 'fr' }));

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_language');
    expect(dbState.writes).toEqual([]);
  });

  it('theme fuera de light|dark|system ⇒ 400 invalid_theme y 0 escrituras', async () => {
    const response = await mePATCH(meRequest({ theme: 'neon' }));

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_theme');
    expect(dbState.writes).toEqual([]);
  });

  it('name vacío ⇒ 400 invalid_name y 0 escrituras', async () => {
    const response = await mePATCH(meRequest({ name: '' }));

    expect(response.status).toBe(400);
    expect((await errorBody(response)).error).toBe('invalid_name');
    expect(dbState.writes).toEqual([]);
  });

  it('update válido parcial ⇒ 200 { success, user } y solo user.update', async () => {
    const response = await mePATCH(
      meRequest({ baseCurrency: 'EUR', preferredLang: 'en' })
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      success: boolean;
      user: { id: string; baseCurrency: string; preferredLang: string };
    };
    expect(body.success).toBe(true);
    expect(body.user.baseCurrency).toBe('EUR');
    expect(body.user.preferredLang).toBe('en');
    expect(dbState.writes).toEqual(['user.update']);
  });

  it('sin sesión ⇒ 401 unauthorized y 0 escrituras', async () => {
    sessionState.userId = null;

    const response = await mePATCH(meRequest({ baseCurrency: 'EUR' }));

    expect(response.status).toBe(401);
    expect((await errorBody(response)).error).toBe('unauthorized');
    expect(dbState.writes).toEqual([]);
  });

  it('sesión rancia (usuario borrado) ⇒ 404 not_found y 0 escrituras', async () => {
    dbState.missingUserIds.add('me-user-1');

    const response = await mePATCH(meRequest({ baseCurrency: 'EUR' }));

    expect(response.status).toBe(404);
    expect((await errorBody(response)).error).toBe('not_found');
    expect(dbState.writes).toEqual([]);
  });

  it('body que no es JSON ⇒ 400 invalid_json y 0 escrituras', async () => {
    const broken = await mePATCH(
      new Request('http://localhost/api/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-json',
      })
    );
    expect(broken.status).toBe(400);
    expect((await errorBody(broken)).error).toBe('invalid_json');
    expect(dbState.writes).toEqual([]);
  });
});

describe('auth-form — errores traducidos, nunca crudos (Ola 2)', () => {
  it('no pinta data.error crudo: mapea códigos snake_case a claves i18n', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src', 'components', 'auth', 'auth-form.tsx'),
      'utf8'
    );

    // El patrón viejo (pintar el error crudo del servidor) ya no existe.
    expect(source).not.toContain('setAuthError(data.error');
    expect(source).not.toContain('data.error ||');

    // El mapeo código→i18n existe y cubre los códigos del registro.
    expect(source).toContain('REGISTER_ERROR_I18N');
    expect(source).toContain('auth.error.invalidEmail');
    expect(source).toContain('auth.error.invalidPassword');
    expect(source).toContain('auth.error.invalidName');
    expect(source).toContain('auth.error.emailTaken');
    expect(source).toContain('auth.error.consentRequired');
    expect(source).toContain('auth.error.rateLimited');

    // El consentimiento se envía en el body y bloquea el envío sin toast i18n.
    expect(source).toContain('consent: true');
    expect(source).toContain("t['auth.consentRequiredToast']");
    // La política de contraseña mínima 8 es la constante compartida.
    expect(source).toContain('REGISTER_PASSWORD_MIN_LENGTH');
  });
});