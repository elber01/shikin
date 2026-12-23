import { afterAll, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { createUserWithDefaults } from '@/lib/services/user-service';
import { DEFAULT_CATEGORIES } from '@/lib/finzen/default-categories';

/**
 * Ola 2 · Paso 2 (2.2.1) — `createUserWithDefaults` contra el SQLite
 * TEMPORAL del harness (nunca `db/custom.db` ni Turso). Spec:
 * `docs/specs/auth-hardening.md` §6.1 — registro ATÓMICO: usuario + seed de
 * categorías en UNA transacción; un fallo a mitad revierte todo.
 *
 * El fallo a mitad se provoca con un trigger REAL sobre `Category` (mismo
 * patrón que `user-service.db.test.ts`), acotado con `WHEN` al usuario de
 * la prueba para no interferir con otras suites que siembren categorías.
 */

const EMAIL_SUFFIX = '@create-user.example.invalid';
const ROLLBACK_TRIGGER = 'create_user_force_category_failure';
const ROLLBACK_EMAIL = `rollback${EMAIL_SUFFIX}`;

afterAll(async () => {
  // Red de seguridad: el test de rollback ya elimina su trigger en `finally`.
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${ROLLBACK_TRIGGER}"`);
  await db.user.deleteMany({ where: { email: { endsWith: EMAIL_SUFFIX } } });
  await db.$disconnect();
  Reflect.deleteProperty(globalThis, 'prisma');
});

describe('user-service — createUserWithDefaults (registro atómico)', () => {
  it('crea el usuario con email normalizado + las 12 categorías por defecto', async () => {
    const result = await createUserWithDefaults({
      email: `  Nuevo.Usuario@Create-User.Example.Invalid  `,
      password: 'password123',
      name: 'Nuevo Usuario',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Normalización: trim + lowercase dentro del servicio.
    expect(result.user.email).toBe(`nuevo.usuario${EMAIL_SUFFIX}`);
    expect(result.user.name).toBe('Nuevo Usuario');
    expect(result.user.id).toBeTruthy();

    const user = await db.user.findUnique({
      where: { email: result.user.email },
      select: { id: true, passwordHash: true },
    });
    expect(user).not.toBeNull();
    if (!user) return;

    // La contraseña se guarda HASHEADA (bcrypt) y verifica contra la original.
    expect(user.passwordHash).not.toBe('password123');
    expect(await bcrypt.compare('password123', user.passwordHash)).toBe(true);

    // Seed completo: las 12 categorías del usuario, todas `isSystem`.
    const categories = await db.category.findMany({
      where: { userId: user.id },
      select: { isSystem: true, sortOrder: true },
    });
    expect(categories).toHaveLength(DEFAULT_CATEGORIES.length);
    expect(categories.every((c) => c.isSystem)).toBe(true);
    expect(categories.map((c) => c.sortOrder).sort((a, b) => a - b)).toEqual(
      DEFAULT_CATEGORIES.map((_, i) => i)
    );
  });

  it('email ya registrado (distintas mayúsculas) ⇒ email_taken y 0 escrituras', async () => {
    await db.user.create({
      data: {
        email: `taken${EMAIL_SUFFIX}`,
        name: 'Taken',
        passwordHash: 'not-a-real-hash',
      },
    });

    const result = await createUserWithDefaults({
      email: `TAKEN${EMAIL_SUFFIX}`,
      password: 'password123',
      name: null,
    });

    expect(result).toEqual({
      ok: false,
      code: 'email_taken',
      message: 'An account with this email already exists',
    });

    // Cero escrituras: el usuario existente no ganó categorías ni duplicados.
    const taken = await db.user.findUnique({
      where: { email: `taken${EMAIL_SUFFIX}` },
      select: { id: true },
    });
    expect(taken).not.toBeNull();
    if (!taken) return;
    expect(await db.category.count({ where: { userId: taken.id } })).toBe(0);
    expect(
      await db.user.count({ where: { email: `taken${EMAIL_SUFFIX}` } })
    ).toBe(1);
  });

  it('fallo a mitad (trigger en Category) ⇒ rollback: el usuario NO existe', async () => {
    // Trigger acotado al usuario de esta prueba (WHEN con subconsulta):
    // solo aborta el seed de ESTE registro, no el de otras suites.
    await db.$executeRawUnsafe(`
      CREATE TRIGGER "${ROLLBACK_TRIGGER}"
      BEFORE INSERT ON "Category"
      WHEN NEW."userId" IN (
        SELECT "id" FROM "User" WHERE "email" = '${ROLLBACK_EMAIL}'
      )
      BEGIN
        SELECT RAISE(ABORT, 'forced create-user test failure');
      END
    `);

    let thrown = false;
    try {
      await createUserWithDefaults({
        email: ROLLBACK_EMAIL,
        password: 'password123',
        name: 'Rollback',
      });
    } catch {
      thrown = true;
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${ROLLBACK_TRIGGER}"`);
    }

    // El seed falló a mitad (trigger) y la transacción revirtió TODO:
    // el usuario no existe (ni huérfano de categorías).
    expect(thrown).toBe(true);
    expect(
      await db.user.count({ where: { email: ROLLBACK_EMAIL } })
    ).toBe(0);
  });
});