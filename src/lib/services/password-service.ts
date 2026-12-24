import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { REGISTER_PASSWORD_MIN_LENGTH } from '@/lib/auth/schemas';
import { sendPasswordResetEmail } from '@/lib/mailer/email';

/**
 * Servicio de CONTRASEÑAS (Ola 2 · Paso 3).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/auth-hardening.md` — §2 (rutas forgot/reset/
 * change), §4 (códigos), §6.4 (tokens: patrón `TelegramLinkCode`) y §6.5
 * (política ≥ 8). Los route handlers de `src/app/api/auth/**` son adaptadores
 * delgados (rate limit → parseo → servicio → status + body); ninguna regla de
 * negocio vive en ellos.
 *
 * Reglas que este servicio garantiza:
 * - **Tokens de reset (§6.4):** 32 bytes de entropía (`randomBytes(32)`
 *   base64url), en BD SOLO su SHA-256 (`tokenHash`, unique); el token en claro
 *   existe UNA vez (la respuesta del servicio → el email) y jamás se persiste
 *   ni se loguea. TTL 30 min, un solo uso (`usedAt`). Pedir uno nuevo revoca
 *   los pendientes del mismo usuario (marcados `usedAt` — el schema aprobado
 *   no tiene `revokedAt`; el efecto es idéntico: el token revocado devuelve
 *   `invalid_token`).
 * - **Consumo atómico:** el token se reclama con un `updateMany` condicional
 *   (mismo patrón que el reclamo de drafts/códigos de Telegram) DENTRO de la
 *   MISMA transacción que escribe la nueva contraseña: dos consumidores
 *   concurrentes producen EXACTAMENTE un reset y un `invalid_token`, sin
 *   escrituras parciales.
 * - **Cero escrituras en los caminos de error:** política de contraseña y
 *   existencia del token se comprueban ANTES de escribir; un token inválido,
 *   caducado o una contraseña débil no modifican nada.
 * - **Anti-enumeración (§2 forgot):** `requestPasswordReset` devuelve la MISMA
 *   forma para un email inexistente que para uno existente (sin email, sin
 *   escrituras, sin señal distinguible en el resultado visible).
 * - **OAuth no equivale a credenciales (§6.2):** la contraseña de un usuario
 *   creado por OAuth es el hash de un secreto aleatorio — el login por
 *   credentials es imposible por construcción (lo cubre
 *   `findOrCreateOAuthUserForProfile` en `user-service.ts`).
 * - **Política (≥ 8, §6.5):** se aplica al ESCRIBIR (reset/cambio); los
 *   usuarios existentes con contraseña más corta no se ven afectados al
 *   iniciar sesión.
 */

/** Coste bcrypt del hash (idéntico al registro — `user-service.ts`). */
const BCRYPT_COST = 12;

/** TTL del token de restablecimiento: 30 min (§6.4 — el email puede tardar). */
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

/** Entropía del token: 32 bytes = 256 bits (base64url ⇒ 43 chars). */
const PASSWORD_RESET_TOKEN_BYTES = 32;

/** Purga de caducados: 24 h (§6.4), perezosa (al crear un token nuevo). */
const PASSWORD_RESET_RETENTION_MS = 24 * 60 * 60 * 1000;

/** SHA-256 hex del token — lo ÚNICO que se persiste (§6.4). */
export function hashPasswordResetToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

// ─────────────────────────────────────────────────────────────────────────────
// Creación del token (§6.4)
// ─────────────────────────────────────────────────────────────────────────────

export type CreatePasswordResetTokenResult =
  | {
      ok: true;
      /** Token en claro — viaja UNA vez (el email); en BD solo su hash. */
      token: string;
      expiresAt: Date;
    }
  | { ok: false; code: 'user_not_found'; message: string };

/**
 * Genera un token de restablecimiento de un solo uso (§6.4). Una transacción
 * revoca los pendientes anteriores del mismo usuario (los marcados `usedAt` —
 * sin columna `revokedAt` en el schema aprobado; efecto idéntico), purga los
 * caducados de hace más de 24 h y crea la fila nueva (solo `tokenHash`). La
 * colisión de hash (unique, improbable en 2^256) reintenta con un token nuevo.
 */
export async function createPasswordResetTokenForUser(
  userId: string
): Promise<CreatePasswordResetTokenResult> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (!user) {
    return { ok: false, code: 'user_not_found', message: 'User not found' };
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
  const purgeCutoff = new Date(now.getTime() - PASSWORD_RESET_RETENTION_MS);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const token = randomBytes(PASSWORD_RESET_TOKEN_BYTES).toString('base64url');
    const tokenHash = hashPasswordResetToken(token);
    try {
      await db.$transaction(async (tx) => {
        // Pedir uno nuevo revoca los pendientes (§6.4): los YA usados
        // conservan su `usedAt` (historial de un solo uso) y los caducados no
        // se tocan (la purga los elimina).
        await tx.passwordResetToken.updateMany({
          where: { userId, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        });
        // Purga perezosa de caducados (> 24 h): solo elimina hashes muertos.
        await tx.passwordResetToken.deleteMany({
          where: { expiresAt: { lt: purgeCutoff } },
        });
        await tx.passwordResetToken.create({
          data: { userId, tokenHash, expiresAt },
        });
      });
      return { ok: true, token, expiresAt };
    } catch (error) {
      const isHashCollision =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (!isHashCollision || attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error('Password reset token generation exhausted');
}

// ─────────────────────────────────────────────────────────────────────────────
// Forgot-password — orquestación anti-enumeración (§2)
// ─────────────────────────────────────────────────────────────────────────────

export interface RequestPasswordResetInput {
  /** Email en crudo (el servicio normaliza `trim().toLowerCase()`). */
  email: string;
  /** Base pública del enlace (NEXTAUTH_URL o el origin de la petición). */
  baseUrl: string;
}

export interface RequestPasswordResetResult {
  ok: true;
  /** `true` ⇒ el email se envió. Solo para el log saneado de la ruta: la
   *  respuesta HTTP es SIEMPRE 200 (anti-enumeración, §2/§3). */
  emailed: boolean;
  /** Motivo saneado del fallo de entrega (nunca el email, la URL ni el
   *  token). Ausente cuando no hubo intento o el envío fue bien. */
  emailFailure?: 'not_configured' | 'send_failed';
}

/**
 * Flujo completo de `POST /api/auth/forgot-password`: normaliza el email,
 * busca el usuario y — solo si existe — crea el token y envía el enlace. Un
 * email inexistente, vacío o mal formado produce la MISMA forma
 * (`{ ok: true, emailed: false }`): la respuesta de la ruta no puede revelar
 * si el email está registrado (§2). Los fallos de entrega se devuelven como
 * motivo saneado; la ruta sigue respondiendo 200.
 */
export async function requestPasswordReset(
  input: RequestPasswordResetInput
): Promise<RequestPasswordResetResult> {
  const email = input.email.trim().toLowerCase();
  if (!email) {
    return { ok: true, emailed: false };
  }

  const user = await db.user.findUnique({
    where: { email },
    select: { id: true, email: true, preferredLang: true },
  });
  // Anti-enumeración (§2): sin usuario no hay token, no hay email y la forma
  // del resultado es idéntica a la del camino «enviado».
  if (!user) {
    return { ok: true, emailed: false };
  }

  const created = await createPasswordResetTokenForUser(user.id);
  if (!created.ok) {
    // El usuario existía un instante antes y ya no (cascade): misma respuesta.
    return { ok: true, emailed: false };
  }

  const resetUrl = `${input.baseUrl.replace(/\/+$/, '')}/reset-password?token=${created.token}`;
  const sent = await sendPasswordResetEmail({
    to: user.email,
    resetUrl,
    locale: user.preferredLang,
  });
  if (!sent.ok) {
    return {
      ok: true,
      emailed: false,
      emailFailure: sent.reason === 'not_configured' ? 'not_configured' : 'send_failed',
    };
  }
  return { ok: true, emailed: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Consumo del token (§2 reset-password / §6.4) — atómico
// ─────────────────────────────────────────────────────────────────────────────

export type ConsumePasswordResetTokenErrorCode =
  | 'invalid_token'
  | 'expired_token'
  | 'invalid_password';

export type ConsumePasswordResetTokenResult =
  | { ok: true }
  | { ok: false; code: ConsumePasswordResetTokenErrorCode; message: string };

/**
 * Consume un token de restablecimiento y escribe la nueva contraseña. Orden
 * determinista: política → hash del token → lookup → reclamo condicional →
 * escritura, todo dentro de UNA transacción (marcar `usedAt` y actualizar
 * `passwordHash` son atómicos: un fallo a mitad revierte ambos). Cero
 * escrituras en todos los caminos de error.
 *
 * El `userId` sale SIEMPRE de la fila del token en BD — jamás del body.
 */
export async function consumePasswordResetToken(
  token: string,
  newPassword: string
): Promise<ConsumePasswordResetTokenResult> {
  // 1. Política de contraseña (§6.5) — comprobación pura, cero escrituras.
  if (typeof newPassword !== 'string' || newPassword.length < REGISTER_PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      code: 'invalid_password',
      message: `Password must be at least ${REGISTER_PASSWORD_MIN_LENGTH} characters`,
    };
  }
  const normalizedToken = typeof token === 'string' ? token.trim() : '';
  if (!normalizedToken) {
    return { ok: false, code: 'invalid_token', message: 'Reset token is required' };
  }
  const tokenHash = hashPasswordResetToken(normalizedToken);

  // 2. Hash FUERA de la transacción (bcrypt es caro; no se sostiene abierta
  //    durante el hash — la escritura misma sigue siendo atómica).
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);

  // 3. Reclamo condicional + escritura en UNA transacción.
  return db.$transaction(
    async (tx): Promise<ConsumePasswordResetTokenResult> => {
      const row = await tx.passwordResetToken.findUnique({ where: { tokenHash } });
      if (!row || row.usedAt !== null) {
        return {
          ok: false,
          code: 'invalid_token',
          message: 'Reset token is invalid or already used',
        };
      }

      const now = new Date();
      if (row.expiresAt.getTime() <= now.getTime()) {
        return { ok: false, code: 'expired_token', message: 'Reset token has expired' };
      }

      // Reclamo condicional (patrón Telegram §6.4.1): dos consumidores
      // concurrentes ⇒ exactamente un ganador; el perdedor reclasifica sin
      // escribir nada más.
      const claim = await tx.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claim.count === 0) {
        const fresh = await tx.passwordResetToken.findUnique({ where: { tokenHash } });
        if (!fresh || fresh.usedAt !== null) {
          return {
            ok: false,
            code: 'invalid_token',
            message: 'Reset token is invalid or already used',
          };
        }
        return { ok: false, code: 'expired_token', message: 'Reset token has expired' };
      }

      await tx.user.update({
        where: { id: row.userId },
        data: { passwordHash },
      });
      return { ok: true };
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Cambio de contraseña con sesión (§2 change-password)
// ─────────────────────────────────────────────────────────────────────────────

export type ChangePasswordErrorCode = 'invalid_credentials' | 'invalid_password';

export type ChangePasswordResult =
  | { ok: true }
  | { ok: false; code: ChangePasswordErrorCode; message: string };

/**
 * Cambia la contraseña de un usuario autenticado: verifica la actual con
 * bcrypt y escribe la nueva. El mensaje de `invalid_credentials` es ÚNICO —
 * no revela si el usuario existe (§4). La política (≥ 8) se aplica a la
 * nueva (§6.5) antes de tocar la BD.
 */
export async function changePasswordForUser(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<ChangePasswordResult> {
  // 1. Política — comprobación pura, cero escrituras.
  if (typeof newPassword !== 'string' || newPassword.length < REGISTER_PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      code: 'invalid_password',
      message: `Password must be at least ${REGISTER_PASSWORD_MIN_LENGTH} characters`,
    };
  }

  // 2. Verificación de la actual. Usuario inexistente y contraseña incorrecta
  //    comparten código y mensaje (§4: sin revelar cuál de los dos falló).
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
  const currentIsValid =
    !!user &&
    typeof currentPassword === 'string' &&
    (await bcrypt.compare(currentPassword, user.passwordHash));
  if (!currentIsValid) {
    return {
      ok: false,
      code: 'invalid_credentials',
      message: 'Current password is incorrect',
    };
  }

  // 3. Escritura de la nueva.
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
  await db.user.update({
    where: { id: userId },
    data: { passwordHash },
  });
  return { ok: true };
}