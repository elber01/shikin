import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { __setAuthRateLimitStoreForTests } from '@/lib/auth/auth-rate-limit';
import { InMemoryRateLimitStore } from '@/lib/services/rate-limit';

/**
 * Ola 2 · Paso 3 — OAuth con Google (spec
 * `docs/specs/auth-hardening.md` §2.2/§6.2). Integración contra el SQLite
 * TEMPORAL del harness (nunca `db/custom.db` ni Turso), con `ensureDb` como
 * no-op y el cubeto de login con store en memoria inyectado.
 *
 * Invariantes cubiertos:
 * - **Vínculo por email verificado:** un perfil Google cuyo email ya existe
 *   inicia sesión en ESA cuenta; si no, se crea el usuario (con las 12
 *   categorías por defecto, mismo seed que el registro).
 * - **OAuth no equivale a credenciales (§6.2):** el `passwordHash` del usuario
 *   OAuth es el hash de un secreto aleatorio ⇒ `authorizeCredentials` devuelve
 *   `null` con cualquier contraseña escrita (login por credentials imposible
 *   por construcción).
 * - El callback `signIn` reescribe `user.id` con el id de Shikin (lo que el
 *   callback `jwt` propaga a token/sesión); un perfil sin email se rechaza y
 *   los providers no-Google pasan sin cambios.
 */

// La BD sigue siendo la temporal real; solo se sustituye el bootstrap.
vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return { ...actual, ensureDb: async () => {} };
});

const { authorizeCredentials, linkOAuthUserToAccount } = await import('@/lib/auth/auth-options');
const { findOrCreateOAuthUserForProfile } = await import('@/lib/services/user-service');
const { DEFAULT_CATEGORIES } = await import('@/lib/finzen/default-categories');

const USER_LINK = 'oauth-google-user-link';
const USER_NO_EMAIL = 'oauth-google-user-no-email';
const ALL_USER_IDS = [USER_LINK, USER_NO_EMAIL] as const;

const OAUTH_EMAIL = 'oauth-google@example.invalid';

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

describe('findOrCreateOAuthUserForProfile (§2.2 — vínculo por email)', () => {
  it('un email nuevo crea el usuario con hash bcrypt aleatorio + 12 categorías', async () => {
    const user = await findOrCreateOAuthUserForProfile({ email: OAUTH_EMAIL, name: 'OAuth User' });

    expect(user.email).toBe(OAUTH_EMAIL);
    expect(user.name).toBe('OAuth User');

    const row = await db.user.findUnique({ where: { id: user.id } });
    expect(row).not.toBeNull();
    // Hash bcrypt válido (coste de producción) de un secreto aleatorio.
    expect(row?.passwordHash).toMatch(/^\$2[aby]\$/);

    // Mismo seed de onboarding que el registro con contraseña (4 income + 9 expense = 13;
    // los docs dicen «12 categorías» por los 12 tokens de color `cat-1..cat-12`,
    // pero la última categoría "Other" reutiliza `cat-12`).
    const categories = await db.category.count({ where: { userId: user.id } });
    expect(categories).toBe(13);
  });

  it('un email existente VINCULA (mismo id, sin duplicar usuario ni categorías)', async () => {
    const first = await findOrCreateOAuthUserForProfile({ email: OAUTH_EMAIL, name: 'OAuth User' });
    const usersBefore = await db.user.count({ where: { email: OAUTH_EMAIL } });
    const categoriesBefore = await db.category.count({ where: { userId: first.id } });

    const second = await findOrCreateOAuthUserForProfile({
      email: OAUTH_EMAIL.toUpperCase(), // se normaliza: mismo usuario
      name: 'Other Name',
    });

    expect(second.id).toBe(first.id);
    expect(await db.user.count({ where: { email: OAUTH_EMAIL } })).toBe(usersBefore);
    expect(await db.category.count({ where: { userId: first.id } })).toBe(categoriesBefore);
    // El nombre NO se pisa en el vínculo (la identidad la fija el registro).
    const row = await db.user.findUnique({ where: { id: first.id }, select: { name: true } });
    expect(row?.name).toBe('OAuth User');
  });
});

describe('linkOAuthUserToAccount — callback signIn (§2.2)', () => {
  it('un usuario OAuth puede iniciar sesión: user.id se reescribe con el id de Shikin', async () => {
    await findOrCreateOAuthUserForProfile({ email: OAUTH_EMAIL, name: 'OAuth User' });

    // El `user` que trae Google llega SIN el id de Shikin (es el id del
    // proveedor); el callback lo reescribe con el id de la BD.
    const user = { id: undefined, email: OAUTH_EMAIL, name: 'OAuth User' };
    const allowed = await linkOAuthUserToAccount({ provider: 'google' }, user);

    expect(allowed).toBe(true);
    const row = await db.user.findUnique({ where: { email: OAUTH_EMAIL }, select: { id: true } });
    expect(user.id).toBe(row?.id);
  });

  it('un segundo inicio OAuth vincula a la MISMA cuenta (idempotente)', async () => {
    const userA = { id: undefined, email: OAUTH_EMAIL, name: 'OAuth User' };
    const userB = { id: undefined, email: OAUTH_EMAIL, name: 'OAuth User' };

    await linkOAuthUserToAccount({ provider: 'google' }, userA);
    await linkOAuthUserToAccount({ provider: 'google' }, userB);

    expect(userA.id).toBe(userB.id);
    expect(await db.user.count({ where: { email: OAUTH_EMAIL } })).toBe(1);
  });

  it('un perfil Google sin email se rechaza (no hay con qué vincular)', async () => {
    const user = { id: undefined, email: null, name: null };
    const allowed = await linkOAuthUserToAccount({ provider: 'google' }, user);
    expect(allowed).toBe(false);
    expect(user.id).toBeUndefined();
  });

  it('los providers que no son Google pasan sin cambios (credentials intacto)', async () => {
    const user = { id: 'credentials-user-id', email: OAUTH_EMAIL, name: 'Credentials User' };
    const allowed = await linkOAuthUserToAccount({ provider: 'credentials' }, user);
    expect(allowed).toBe(true);
    // El id NO se reescribe: el login por credentials ya trae el id de Shikin.
    expect(user.id).toBe('credentials-user-id');
  });
});

describe('OAuth no equivale a credenciales (§6.2)', () => {
  it('un usuario OAuth NO puede iniciar sesión por credentials (hash aleatorio)', async () => {
    await findOrCreateOAuthUserForProfile({ email: OAUTH_EMAIL, name: 'OAuth User' });

    // Cualquier contraseña escrita falla: el hash es de `randomBytes(32)`.
    for (const guess of ['password123', 'OAuth User', '']) {
      const result = await authorizeCredentials(
        { email: OAUTH_EMAIL, password: guess },
        { headers: { 'x-forwarded-for': '203.0.113.7' } }
      );
      expect(result).toBeNull();
    }
  });

  it('un usuario de credentials SÍ puede (el flujo histórico no se rompe)', async () => {
    const bcrypt = await import('bcryptjs');
    await db.user.create({
      data: {
        id: USER_NO_EMAIL,
        email: 'oauth-google-credentials@example.invalid',
        passwordHash: bcrypt.hashSync('real-password-1', 4),
      },
    });

    const result = await authorizeCredentials(
      { email: 'oauth-google-credentials@example.invalid', password: 'real-password-1' },
      { headers: { 'x-forwarded-for': '203.0.113.9' } }
    );

    expect(result).not.toBeNull();
    expect(result?.id).toBe(USER_NO_EMAIL);
  });
});