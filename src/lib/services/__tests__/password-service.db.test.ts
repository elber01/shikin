import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import {
  PASSWORD_RESET_TTL_MS,
  changePasswordForUser,
  consumePasswordResetToken,
  createPasswordResetTokenForUser,
  hashPasswordResetToken,
  requestPasswordReset,
} from '@/lib/services/password-service';
import type { SendPasswordResetEmailInput } from '@/lib/mailer/email';

/**
 * Ola 2 · Paso 3 — servicio de contraseñas contra el SQLite TEMPORAL del
 * harness (nunca `db/custom.db` ni Turso). Cubre el ciclo de vida del token
 * de restablecimiento (spec `docs/specs/auth-hardening.md` §6.4): creación
 * (solo hash en BD), un solo uso, TTL, revocación de pendientes y cero
 * escrituras en todos los caminos de error — más el cambio de contraseña con
 * sesión y la orquestación anti-enumeración de forgot-password.
 *
 * El mailer se mockea (el fake registra las llamadas): el flujo de reset no
 * depende de la red ni de Resend.
 */

type FakeMailerOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_configured' | 'http_error' | 'network_error' | 'timeout' | 'invalid_request';
    };

const mailerState = vi.hoisted((): {
  calls: Array<{ to: string; resetUrl: string; locale: string }>;
  outcome: FakeMailerOutcome;
} => ({
  calls: [],
  outcome: { ok: true },
}));

vi.mock('@/lib/mailer/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mailer/email')>();
  return {
    ...actual,
    sendPasswordResetEmail: vi.fn(
      async (input: SendPasswordResetEmailInput): Promise<FakeMailerOutcome> => {
        mailerState.calls.push({
          to: input.to,
          resetUrl: input.resetUrl,
          locale: input.locale,
        });
        return mailerState.outcome;
      }
    ),
  };
});

// Un id POR TEST (los tests no se borran entre sí: el id único de `User`
// evitaría colisiones de PK entre casos del mismo fichero).
const USER_CREATE = 'pwd-svc-create';
const USER_LIFECYCLE = 'pwd-svc-lifecycle';
const USER_UNKNOWN_TOKEN = 'pwd-svc-unknown-token';
const USER_EXPIRED = 'pwd-svc-expired';
const USER_WEAK = 'pwd-svc-weak';
const USER_REVOKE = 'pwd-svc-revoke';
const USER_CHANGE_1 = 'pwd-svc-change-1';
const USER_CHANGE_2 = 'pwd-svc-change-2';
const USER_CHANGE_3 = 'pwd-svc-change-3';
const USER_FORGOT_1 = 'pwd-svc-forgot-1';
const USER_FORGOT_2 = 'pwd-svc-forgot-2';
const USER_IDS = [
  USER_CREATE,
  USER_LIFECYCLE,
  USER_UNKNOWN_TOKEN,
  USER_EXPIRED,
  USER_WEAK,
  USER_REVOKE,
  USER_CHANGE_1,
  USER_CHANGE_2,
  USER_CHANGE_3,
  USER_FORGOT_1,
  USER_FORGOT_2,
] as const;

const CHANGE_PASSWORD = 'current-password-1';

async function seedUser(userId: string, email: string, password?: string): Promise<void> {
  await db.user.create({
    data: {
      id: userId,
      email,
      name: 'Password service test',
      // Coste bajo a propósito: los tests no necesitan el coste de producción.
      passwordHash: password ? bcrypt.hashSync(password, 4) : 'not-a-real-hash',
    },
  });
}

async function passwordHashOf(userId: string): Promise<string | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
  return user?.passwordHash ?? null;
}

async function tokenRowByRawToken(rawToken: string) {
  return db.passwordResetToken.findUnique({
    where: { tokenHash: hashPasswordResetToken(rawToken) },
  });
}

beforeEach(() => {
  mailerState.calls.length = 0;
  mailerState.outcome = { ok: true };
});

afterAll(async () => {
  // El CASCADE borra los tokens y categorías de prueba junto al usuario.
  await db.user.deleteMany({ where: { id: { in: [...USER_IDS] } } });
  await db.$disconnect();
  Reflect.deleteProperty(globalThis, 'prisma');
});

describe('createPasswordResetTokenForUser (§6.4)', () => {
  it('genera un token de un solo uso y en BD guarda SOLO su hash SHA-256', async () => {
    await seedUser(USER_CREATE, 'pwd-svc-create@example.invalid');

    const created = await createPasswordResetTokenForUser(USER_CREATE);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    // El token crudo tiene 32 bytes de entropía (base64url ⇒ 43 chars).
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const rows = await db.passwordResetToken.findMany({ where: { userId: USER_CREATE } });
    expect(rows).toHaveLength(1);
    // Solo el hash: ni el token crudo ni un substring suyo aparecen en BD.
    expect(rows[0].tokenHash).toBe(hashPasswordResetToken(created.token));
    expect(rows[0].tokenHash).not.toContain(created.token);
    expect(rows[0].usedAt).toBeNull();
    // TTL 30 min sobre el momento de la creación.
    expect(rows[0].expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 60 * 1000);
    expect(rows[0].expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + PASSWORD_RESET_TTL_MS + 5000);
  });

  it('un usuario inexistente devuelve user_not_found y NO crea filas', async () => {
    const before = await db.passwordResetToken.count();
    const result = await createPasswordResetTokenForUser('pwd-svc-inexistente');
    expect(result).toEqual({ ok: false, code: 'user_not_found', message: 'User not found' });
    expect(await db.passwordResetToken.count()).toBe(before);
  });

  it('pedir uno nuevo revoca los pendientes del mismo usuario (§6.4)', async () => {
    await seedUser(USER_REVOKE, 'pwd-svc-revoke@example.invalid');

    const first = await createPasswordResetTokenForUser(USER_REVOKE);
    const second = await createPasswordResetTokenForUser(USER_REVOKE);
    if (!first.ok || !second.ok) throw new Error('token creation failed');

    // Solo queda UN pendiente: el primero quedó revocado (marcado usado).
    const pending = await db.passwordResetToken.count({
      where: { userId: USER_REVOKE, usedAt: null },
    });
    expect(pending).toBe(1);
    const revokedRow = await tokenRowByRawToken(first.token);
    expect(revokedRow?.usedAt).not.toBeNull();

    // El revocado se consume como inválido…
    const revoked = await consumePasswordResetToken(first.token, 'password-after-revoke-1');
    expect(revoked).toEqual({
      ok: false,
      code: 'invalid_token',
      message: 'Reset token is invalid or already used',
    });

    // …y el vigente sigue funcionando (un solo reset real).
    const valid = await consumePasswordResetToken(second.token, 'password-after-revoke-2');
    expect(valid).toEqual({ ok: true });
  });
});

describe('consumePasswordResetToken (§2 reset-password / §6.4)', () => {
  it('ciclo de vida: consumir ⇒ éxito + token usado; un segundo consumo ⇒ invalid_token', async () => {
    await seedUser(USER_LIFECYCLE, 'pwd-svc-lifecycle-2@example.invalid');
    const created = await createPasswordResetTokenForUser(USER_LIFECYCLE);
    if (!created.ok) throw new Error('token creation failed');
    const hashBefore = await passwordHashOf(USER_LIFECYCLE);

    const consumed = await consumePasswordResetToken(created.token, 'new-password-123');
    expect(consumed).toEqual({ ok: true });

    // El token quedó marcado usado…
    const row = await tokenRowByRawToken(created.token);
    expect(row?.usedAt).not.toBeNull();
    // …y la contraseña se escribió (hash bcrypt verificable con la nueva).
    const hashAfter = await passwordHashOf(USER_LIFECYCLE);
    expect(hashAfter).not.toBe(hashBefore);
    expect(hashAfter).toMatch(/^\$2[aby]\$/);
    expect(await bcrypt.compare('new-password-123', hashAfter ?? '')).toBe(true);

    // Un segundo consumo del mismo token ⇒ invalid_token (un solo uso).
    const second = await consumePasswordResetToken(created.token, 'another-password-1');
    expect(second).toEqual({
      ok: false,
      code: 'invalid_token',
      message: 'Reset token is invalid or already used',
    });
  });

  it('un token desconocido ⇒ invalid_token y cero escrituras', async () => {
    await seedUser(USER_UNKNOWN_TOKEN, 'pwd-svc-unknown-token@example.invalid');
    const hashBefore = await passwordHashOf(USER_UNKNOWN_TOKEN);
    // Filtrar por usuario para evitar interferencia de tests paralelos
    const tokensBefore = await db.passwordResetToken.count({ where: { userId: USER_UNKNOWN_TOKEN } });

    const result = await consumePasswordResetToken('token-que-no-existe', 'valid-password-1');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid_token');
    expect(await passwordHashOf(USER_UNKNOWN_TOKEN)).toBe(hashBefore);
    // Verificar que no se crearon tokens para este usuario
    expect(await db.passwordResetToken.count({ where: { userId: USER_UNKNOWN_TOKEN } })).toBe(tokensBefore);
  });

  it('un token caducado ⇒ expired_token y cero escrituras', async () => {
    await seedUser(USER_EXPIRED, 'pwd-svc-expired@example.invalid');
    const hashBefore = await passwordHashOf(USER_EXPIRED);

    // Fila caducada directamente (expiresAt en el pasado).
    await db.passwordResetToken.create({
      data: {
        userId: USER_EXPIRED,
        tokenHash: hashPasswordResetToken('expired-token-abc'),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    const result = await consumePasswordResetToken('expired-token-abc', 'valid-password-1');
    expect(result).toEqual({ ok: false, code: 'expired_token', message: 'Reset token has expired' });

    // Cero escrituras: el token NO se marcó usado y la contraseña no cambió.
    const row = await tokenRowByRawToken('expired-token-abc');
    expect(row?.usedAt).toBeNull();
    expect(await passwordHashOf(USER_EXPIRED)).toBe(hashBefore);
  });

  it('una contraseña débil ⇒ invalid_password y CERO escrituras (token intacto)', async () => {
    await seedUser(USER_WEAK, 'pwd-svc-weak@example.invalid');
    const created = await createPasswordResetTokenForUser(USER_WEAK);
    if (!created.ok) throw new Error('token creation failed');
    const hashBefore = await passwordHashOf(USER_WEAK);

    const result = await consumePasswordResetToken(created.token, 'corta');
    expect(result).toEqual({
      ok: false,
      code: 'invalid_password',
      message: 'Password must be at least 8 characters',
    });

    // El token sigue vigente (no se consumió) y la contraseña no cambió.
    const row = await tokenRowByRawToken(created.token);
    expect(row?.usedAt).toBeNull();
    expect(await passwordHashOf(USER_WEAK)).toBe(hashBefore);
  });
});

describe('changePasswordForUser (§2 change-password)', () => {
  it('contraseña actual incorrecta ⇒ invalid_credentials y cero escrituras', async () => {
    await seedUser(USER_CHANGE_1, 'pwd-svc-change-1@example.invalid', CHANGE_PASSWORD);
    const hashBefore = await passwordHashOf(USER_CHANGE_1);

    const result = await changePasswordForUser(USER_CHANGE_1, 'wrong-password-1', 'new-password-123');
    expect(result).toEqual({
      ok: false,
      code: 'invalid_credentials',
      message: 'Current password is incorrect',
    });
    expect(await passwordHashOf(USER_CHANGE_1)).toBe(hashBefore);
  });

  it('nueva contraseña débil ⇒ invalid_password y cero escrituras', async () => {
    await seedUser(USER_CHANGE_2, 'pwd-svc-change-2@example.invalid', CHANGE_PASSWORD);
    const hashBefore = await passwordHashOf(USER_CHANGE_2);

    const result = await changePasswordForUser(USER_CHANGE_2, CHANGE_PASSWORD, 'corta');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid_password');
    expect(await passwordHashOf(USER_CHANGE_2)).toBe(hashBefore);
  });

  it('actual correcta + nueva válida ⇒ ok, hash bcrypt nuevo y la nueva verifica', async () => {
    await seedUser(USER_CHANGE_3, 'pwd-svc-change-3@example.invalid', CHANGE_PASSWORD);
    const hashBefore = await passwordHashOf(USER_CHANGE_3);

    const result = await changePasswordForUser(USER_CHANGE_3, CHANGE_PASSWORD, 'new-password-123');
    expect(result).toEqual({ ok: true });

    const hashAfter = await passwordHashOf(USER_CHANGE_3);
    expect(hashAfter).not.toBe(hashBefore);
    expect(hashAfter).toMatch(/^\$2[aby]\$/);
    expect(await bcrypt.compare('new-password-123', hashAfter ?? '')).toBe(true);
    // La anterior dejó de valer.
    expect(await bcrypt.compare(CHANGE_PASSWORD, hashAfter ?? '')).toBe(false);
  });

  it('usuario inexistente ⇒ invalid_credentials (mensaje único, sin revelar)', async () => {
    const result = await changePasswordForUser(
      'pwd-svc-usuario-inexistente',
      'whatever-password-1',
      'new-password-123'
    );
    expect(result).toEqual({
      ok: false,
      code: 'invalid_credentials',
      message: 'Current password is incorrect',
    });
  });
});

describe('requestPasswordReset — orquestación anti-enumeración (§2)', () => {
  it('un email inexistente responde la MISMA forma sin email ni escrituras', async () => {
    const result = await requestPasswordReset({
      email: 'no-existe@example.invalid',
      baseUrl: 'https://shikin.test',
    });

    expect(result).toEqual({ ok: true, emailed: false });
    expect(mailerState.calls).toHaveLength(0);
    // Sin usuario no puede haber token asociado (FK).
    expect(
      await db.passwordResetToken.count({
        where: { user: { email: 'no-existe@example.invalid' } },
      })
    ).toBe(0);
  });

  it('un email existente crea el token y envía el enlace normalizado', async () => {
    await seedUser(USER_FORGOT_1, 'pwd-svc-forgot-1@example.invalid');
    // Conteo SCOPED por userId (los ficheros comparten la BD temporal).
    const tokensBefore = await db.passwordResetToken.count({ where: { userId: USER_FORGOT_1 } });

    // El email llega en crudo (mezcla de mayúsculas): se normaliza al buscar.
    const result = await requestPasswordReset({
      email: '  PWD-SVC-FORGOT-1@Example.Invalid  ',
      baseUrl: 'https://shikin.test/',
    });

    expect(result).toEqual({ ok: true, emailed: true });
    expect(await db.passwordResetToken.count({ where: { userId: USER_FORGOT_1 } })).toBe(
      tokensBefore + 1
    );

    expect(mailerState.calls).toHaveLength(1);
    const call = mailerState.calls[0];
    expect(call.to).toBe('pwd-svc-forgot-1@example.invalid');
    // La base con slash final se normaliza; el token viaja SOLO en el enlace.
    expect(call.resetUrl).toMatch(/^https:\/\/shikin\.test\/reset-password\?token=[A-Za-z0-9_-]{43}$/);
    expect(call.locale).toBe('es'); // preferredLang default del seed
  });

  it('un fallo de entrega ⇒ emailed:false + motivo saneado (la ruta responde 200 igual)', async () => {
    await seedUser(USER_FORGOT_2, 'pwd-svc-forgot-2@example.invalid');
    mailerState.outcome = { ok: false, reason: 'http_error' };

    const result = await requestPasswordReset({
      email: 'pwd-svc-forgot-2@example.invalid',
      baseUrl: 'https://shikin.test',
    });

    expect(result).toEqual({ ok: true, emailed: false, emailFailure: 'send_failed' });
  });
});