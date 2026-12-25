import { afterAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';

/**
 * T2.2 (ola 2) — el callback `session` de auth-options lee el nombre FRESCO
 * de la BD.
 *
 * Por qué: el token JWT conserva el `name` del inicio de sesión y el callback
 * `jwt` no lo refresca solo. Sin esta lectura, un cambio de nombre vía
 * `PATCH /api/me` (sección Perfil de Ajustes) no se reflejaría ni en
 * `useSession().update()` ni tras recargar la página. La lectura va en
 * try/catch: si la BD falla, la sesión sobrevive con el nombre del token
 * (mejor nombre stálido que sesión rota).
 *
 * BD: la temporal real del harness (nunca `db/custom.db` ni Turso), con
 * `ensureDb` como no-op (mismo patrón que `oauth-google.test.ts`).
 */

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return { ...actual, ensureDb: async () => {} };
});

const { authOptions } = await import('@/lib/auth/auth-options');

const USER_ID = 'session-freshness-user';
const EMAIL = 'session-freshness@example.invalid';

/**
 * Sesión con el nombre VIEJO (el del inicio de sesión). FACTORY por test: el
 * callback `session` de NextAuth MUTA el objeto en sitio, así que compartir
 * la referencia entre tests contaminaría aserciones (bug del primer draft).
 */
function staleSession() {
  return {
    // `id` viaja en el user por la augmentación de `src/types/next-auth.d.ts`
    // (`Session.user = { id: string } & DefaultSession['user']`).
    user: { id: USER_ID, name: 'Nombre en el token', email: EMAIL },
    expires: '2027-01-01T00:00:00.000Z',
  };
}
const STALE_TOKEN = { id: USER_ID, name: 'Nombre en el token' };

function sessionCallback(): NonNullable<
  NonNullable<(typeof authOptions)['callbacks']>['session']
> {
  // OJO: `authOptions.session` (raíz) es la CONFIG de estrategia
  // (`{ strategy, maxAge }`); el callback vive en `authOptions.callbacks`.
  const callback = authOptions?.callbacks?.session;
  if (!callback) throw new Error('el callback session de authOptions debe existir');
  return callback;
}

/**
 * Invoca el callback con el tipo DECLARADO de next-auth (la firma exige
 * `user`/`newSession`/`trigger` por la variante de estrategia "database";
 * el callback de Shikin solo lee `session` y `token`). Sin casts: se pasan
 * los campos que la firma declara.
 */
async function callSession(token: { id?: string; name?: string }) {
  return sessionCallback()({
    session: staleSession(),
    token,
    user: {
      id: USER_ID,
      name: 'Nombre en el token',
      email: EMAIL,
      emailVerified: null,
    },
    newSession: undefined,
    trigger: 'update',
  });
}

describe('T2.2 — session callback: frescura del nombre desde la BD', () => {
  afterAll(async () => {
    await db.user.deleteMany({ where: { id: USER_ID } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('refleja el nombre FRESCO de la BD (el token lleva el viejo)', async () => {
    await db.user.create({
      data: {
        id: USER_ID,
        email: EMAIL,
        name: 'Nombre nuevo en BD',
        passwordHash: 'not-a-real-hash',
      },
    });

    const result = await callSession(STALE_TOKEN);

    expect(result?.user?.name).toBe('Nombre nuevo en BD');
    // El id de sesión se propaga como siempre (no se rompe lo existente).
    // `toMatchObject` (no acceso `.id` directo): el tipo resuelto de `user`
    // es una unión por la augmentación de next-auth.
    expect(result?.user).toMatchObject({ id: USER_ID });
  });

  it('usuario inexistente ⇒ la sesión sobrevive con el nombre del token', async () => {
    const result = await callSession({
      id: 'session-freshness-ghost',
      name: 'Nombre en el token',
    });

    expect(result?.user?.name).toBe('Nombre en el token');
    expect(result?.user).toMatchObject({ id: 'session-freshness-ghost' });
  });

  it('un nombre NULL en BD se propaga como null (sin inventar nombres)', async () => {
    await db.user.create({
      data: {
        id: `${USER_ID}-null`,
        email: 'session-freshness-null@example.invalid',
        name: null,
        passwordHash: 'not-a-real-hash',
      },
    });

    try {
      const result = await callSession({
        id: `${USER_ID}-null`,
        name: 'Nombre en el token',
      });
      expect(result?.user?.name).toBeNull();
    } finally {
      await db.user.deleteMany({ where: { id: `${USER_ID}-null` } });
    }
  });
});