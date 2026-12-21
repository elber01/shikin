import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { availableCategoryWhere } from '@/lib/services/reference-ownership';
import { TELEGRAM_LIMITS } from '@/lib/telegram/contracts';
import {
  buildTelegramDeepLink,
  hashLinkCode,
  isChatAllowed,
  maskTelegramChatIdSuffix,
  readTelegramEnv,
  type TelegramEnv,
} from '@/lib/telegram/security';

/**
 * Servicio de CONEXIÓN del piloto Telegram (Incremento C4).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` — §2.1 rutas internas de
 * sesión, §3.1/§3.2/§3.5 contratos, §6.1 vínculo y allowlist, §2.3 tools
 * read-only del LLM. Los route handlers de `src/app/api/telegram/**` son
 * adaptadores delgados (auth de sesión vía `getSessionUserId`, helper B2 →
 * este servicio → status + body); ninguna regla de negocio vive en ellos.
 *
 * Reglas que este servicio garantiza:
 * - **Config/readiness honesta (§2.2):** `enabled` (kill switch) y
 *   `botConfigured` (token presente) se leen EN CALIENTE con
 *   `readTelegramEnv()` — nunca se exponen el token, el secreto ni la apiKey.
 * - **Estado del vínculo (§3.1):** la conexión ACTIVA del usuario; si no hay,
 *   la última `revoked` (la UI muestra el estado «revocado» con CTA de
 *   re-vínculo, §6.8). Sin tokens, sin hashes y SIN el chatId completo: el
 *   identificador externo se expone solo como SUFIJO ENMASCARADO
 *   (`externalIdSuffix` — últimos 4 chars o hash corto, consistente; §3.1).
 * - **Código de un solo uso (§3.2/§6.1):** ≥ 128 bits de entropía
 *   (`randomBytes(16)` hex), en BD SOLO su SHA-256 (`codeHash`, unique), TTL
 *   10 min (`TELEGRAM_LIMITS.linkCodeTtlMs`) y revocable. El crudo se devuelve
 *   UNA vez y jamás se persiste ni se loguea. Generar un código nuevo revoca
 *   los pendientes anteriores. Con conexión activa ⇒ `telegram_already_linked`.
 * - **Consumo atómico (§6.1):** el código se reclama con un `updateMany`
 *   condicional (mismo patrón que el reclamo del draft, §6.4.1) — dos
 *   consumidores concurrentes producen EXACTAMENTE un vínculo y un
 *   `invalid_link_code` (o `link_code_expired`), sin escrituras parciales.
 * - **Allowlist fail-closed (§6.1):** consumir exige que el chatId esté en
 *   `TELEGRAM_ALLOWED_CHAT_IDS`. Fuera de allowlist el webhook debe IGNORAR en
 *   silencio (§2.2), así que `chat_not_allowed` es un motivo INTERNO que jamás
 *   llega a un cuerpo de respuesta visible — y NO consume el código.
 * - **Conflicto cross-tenant (Incremento B):** `chatId` es `@unique` global;
 *   una fila de OTRO usuario (activa o revocada) NUNCA se sobrescribe ⇒
 *   `telegram_already_linked`.
 * - **Máx. una conexión activa por usuario (§6.1):** el servicio lo garantiza
 *   antes de crear. Re-vínculo: con el MISMO chat se VIVIFICA la fila
 *   existente (la restricción `chatId` unique lo exige y conserva el
 *   historial: drafts/updates cuelgan de esa fila); con un chat nuevo se crea
 *   una fila nueva y la anterior conserva su estado `revoked`.
 * - **Revocación honesta (§3.5):** una transacción marca la conexión
 *   `revoked`, revoca los códigos pendientes y cancela los drafts pendientes
 *   (`cancelled`). Los drafts confirmados conservan su `transactionId` 1:1 y
 *   las `Transaction` JAMÁS se tocan desde aquí: los asientos solo los escribe
 *   el executor compartido de `transactions-service.ts`.
 * - **Tools read-only del LLM (§2.3):** proyecciones mínimas y scoped —
 *   cuentas SIN balances/institution/lastFour; categorías propias o globales
 *   ESTRICTAS vía `availableCategoryWhere` (una `isSystem: true` privada de
 *   otro usuario no autoriza, Incremento B).
 *
 * Este módulo no escribe en consola (mismas garantías de
 * `src/lib/telegram/security.ts`) y no envía nada a Telegram: el Bot API es
 * asunto del webhook (C5).
 */

// ─────────────────────────────────────────────────────────────────────────────
// Config / readiness (§2.2) — sin secretos en la proyección
// ─────────────────────────────────────────────────────────────────────────────

export interface TelegramPilotConfigState {
  /** Kill switch del webhook (§2.2): `TELEGRAM_AGENT_ENABLED === '1'`. */
  enabled: boolean;
  /** Token del bot configurado — solo un booleano; el valor JAMÁS se expone. */
  botConfigured: boolean;
}

/** Estado de configuración del piloto, leído en caliente (env inyectable). */
export function getTelegramPilotConfigState(env?: TelegramEnv): TelegramPilotConfigState {
  const effective = env ?? readTelegramEnv();
  return {
    enabled: effective.enabled,
    botConfigured: effective.botToken !== null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Estado del vínculo (§3.1) — sin metadata sensible
// ─────────────────────────────────────────────────────────────────────────────

export interface TelegramConnectionView {
  /** Sufijo ENMASCARADO del chatId — JAMÁS el identificador completo (§3.1). */
  externalIdSuffix: string;
  status: 'connected' | 'revoked';
  linkedAt: string;
  revokedAt: string | null;
  botConfigured: boolean;
  enabled: boolean;
}

export interface TelegramConnectionState {
  connection: TelegramConnectionView | null;
}

/**
 * Estado del vínculo del usuario para `GET /api/telegram/connection` (§3.1).
 * Activa primero; si no hay, la última revocada (estado «revocado» de la UI,
 * §6.8); si nunca hubo, `null`. Las fechas viajan como ISO strings (wire).
 * El chatId real queda en la BD: la proyección solo lleva su sufijo
 * enmascarado (`maskTelegramChatIdSuffix`), nunca el valor completo.
 */
export async function getTelegramConnectionForUser(
  userId: string
): Promise<TelegramConnectionState> {
  const env = readTelegramEnv();
  const config = getTelegramPilotConfigState(env);

  const active = await db.telegramConnection.findFirst({
    where: { userId, status: 'connected' },
  });
  const row =
    active ??
    (await db.telegramConnection.findFirst({
      where: { userId, status: 'revoked' },
      orderBy: [{ revokedAt: 'desc' }, { linkedAt: 'desc' }],
    }));

  if (!row) {
    return { connection: null };
  }

  return {
    connection: {
      externalIdSuffix: maskTelegramChatIdSuffix(row.chatId),
      status: row.status === 'connected' ? 'connected' : 'revoked',
      linkedAt: row.linkedAt.toISOString(),
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      botConfigured: config.botConfigured,
      enabled: config.enabled,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Código de vínculo de un solo uso (§3.2/§6.1)
// ─────────────────────────────────────────────────────────────────────────────

/** 16 bytes = 128 bits de entropía (mínimo de la feature; hex ⇒ 32 chars). */
const LINK_CODE_RANDOM_BYTES = 16;

/** Código crudo aleatorio — el llamador lo muestra UNA vez y jamás lo persiste. */
export function generateLinkCodeRaw(): string {
  return randomBytes(LINK_CODE_RANDOM_BYTES).toString('hex');
}

export type CreateTelegramLinkCodeResult =
  | {
      ok: true;
      /** Código crudo — viaja UNA vez en la respuesta 201; en BD solo el hash. */
      code: string;
      expiresAt: Date;
      ttlSeconds: number;
      /** Username del bot si está configurado en el servidor (C4, §6.1). */
      botUsername: string | null;
      /** `https://t.me/<bot>?start=<code>` — solo con username configurado. */
      deepLink: string | null;
    }
  | { ok: false; code: 'telegram_already_linked' };

/**
 * Genera un código de vínculo de un solo uso (§3.2). Una transacción revoca
 * los pendientes anteriores y crea la fila nueva (solo `codeHash`); la colisión
 * de hash (unique, improbable en 2^128) reintenta con un código nuevo.
 */
export async function createTelegramLinkCodeForUser(
  userId: string
): Promise<CreateTelegramLinkCodeResult> {
  const env = readTelegramEnv();

  const active = await db.telegramConnection.findFirst({
    where: { userId, status: 'connected' },
    select: { id: true },
  });
  if (active) {
    return { ok: false, code: 'telegram_already_linked' };
  }

  const ttlSeconds = TELEGRAM_LIMITS.linkCodeTtlMs / 1000;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + TELEGRAM_LIMITS.linkCodeTtlMs);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = generateLinkCodeRaw();
    const codeHash = hashLinkCode(code);
    try {
      const row = await db.$transaction(async (tx) => {
        // Un código nuevo revoca los pendientes anteriores (§3.2): los usados
        // conservan su `usedAt` (historial de un solo uso) y los ya revocados
        // no se tocan.
        await tx.telegramLinkCode.updateMany({
          where: { userId, usedAt: null, revokedAt: null },
          data: { revokedAt: now },
        });
        return tx.telegramLinkCode.create({
          data: { userId, codeHash, expiresAt },
        });
      });

      return {
        ok: true,
        code,
        expiresAt: row.expiresAt,
        ttlSeconds,
        botUsername: env.botUsername,
        deepLink: buildTelegramDeepLink(env.botUsername, code),
      };
    } catch (error) {
      const isHashCollision =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (!isHashCollision || attempt === 2) {
        throw error;
      }
    }
  }
  throw new Error('Link code generation exhausted');
}

// ─────────────────────────────────────────────────────────────────────────────
// Consumo del código (§6.1) — atómico, allowlist fail-closed
// ─────────────────────────────────────────────────────────────────────────────

export interface ConsumeTelegramLinkCodeInput {
  /** Código crudo (p. ej. el parámetro de `/start <código>`). Nunca se persiste. */
  rawCode: string;
  /** ChatId de Telegram como string (el formato de `TelegramConnection.chatId`). */
  chatId: string;
  /** Entorno inyectable (tests); default: `readTelegramEnv()` en caliente. */
  env?: TelegramEnv;
}

/**
 * Motivos del consumo. `chat_not_allowed` es INTERNO (el webhook §2.2 ignora
 * en silencio a los chats fuera de allowlist y NUNCA le responde): jamás debe
 * proyectarse a un cuerpo HTTP o in-band. Los demás son códigos de §4.
 */
export type ConsumeTelegramLinkCodeErrorCode =
  | 'invalid_link_code'
  | 'link_code_expired'
  | 'telegram_already_linked'
  | 'chat_not_allowed';

export type ConsumeTelegramLinkCodeResult =
  | { ok: true; connectionId: string; userId: string; relinked: boolean }
  | { ok: false; code: ConsumeTelegramLinkCodeErrorCode };

/**
 * Consume un código de vínculo y crea (o vivifica) la conexión (§6.1). El
 * `userId` sale SIEMPRE de la fila del código en BD — jamás del texto del
 * mensaje. Orden determinista: inputs → allowlist → hash → reclamo
 * condicional → conflictos → vínculo, todo dentro de UNA transacción.
 */
export async function consumeTelegramLinkCode(
  input: ConsumeTelegramLinkCodeInput
): Promise<ConsumeTelegramLinkCodeResult> {
  const rawCode = typeof input.rawCode === 'string' ? input.rawCode.trim() : '';
  const chatId = typeof input.chatId === 'string' ? input.chatId.trim() : '';
  if (rawCode.length === 0 || chatId.length === 0) {
    return { ok: false, code: 'invalid_link_code' };
  }

  const env = input.env ?? readTelegramEnv();
  // Allowlist fail-closed (§6.1). Fuera de allowlist NO se consume el código:
  // el webhook ignora en silencio (§2.2) y el código queda usable para el
  // chat legítimo.
  if (!isChatAllowed(chatId, env.allowedChatIds)) {
    return { ok: false, code: 'chat_not_allowed' };
  }

  const codeHash = hashLinkCode(rawCode);

  return db.$transaction(
    async (tx): Promise<ConsumeTelegramLinkCodeResult> => {
      const linkCode = await tx.telegramLinkCode.findUnique({ where: { codeHash } });
      if (!linkCode || linkCode.usedAt !== null || linkCode.revokedAt !== null) {
        return { ok: false, code: 'invalid_link_code' };
      }

      const now = new Date();
      if (linkCode.expiresAt.getTime() <= now.getTime()) {
        return { ok: false, code: 'link_code_expired' };
      }

      // Reclamo condicional (§6.4.1): dos consumidores concurrentes ⇒
      // exactamente un ganador; el perdedor reclasifica sin escribir nada más.
      const claim = await tx.telegramLinkCode.updateMany({
        where: { id: linkCode.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claim.count === 0) {
        const fresh = await tx.telegramLinkCode.findUnique({ where: { codeHash } });
        if (!fresh || fresh.usedAt !== null || fresh.revokedAt !== null) {
          return { ok: false, code: 'invalid_link_code' };
        }
        return { ok: false, code: 'link_code_expired' };
      }

      const ownerUserId = linkCode.userId;

      // Conflicto de chat: `chatId` es unique GLOBAL — una fila de OTRO
      // usuario (activa o revocada) nunca se sobrescribe (Incremento B).
      const existingByChat = await tx.telegramConnection.findUnique({
        where: { chatId },
      });
      if (existingByChat && existingByChat.userId !== ownerUserId) {
        return { ok: false, code: 'telegram_already_linked' };
      }

      if (existingByChat && existingByChat.userId === ownerUserId) {
        if (existingByChat.status === 'connected') {
          // El usuario ya está vinculado a este chat.
          return { ok: false, code: 'telegram_already_linked' };
        }
        // Re-vínculo del MISMO chat: `chatId` unique ⇒ se vivifica la fila
        // existente conservando el historial (drafts/updates cuelgan de ella).
        const revived = await tx.telegramConnection.update({
          where: { id: existingByChat.id },
          data: { status: 'connected', linkedAt: now, revokedAt: null },
        });
        return { ok: true, connectionId: revived.id, userId: ownerUserId, relinked: true };
      }

      // Chat libre: máx. UNA conexión activa por usuario (§6.1).
      const activeOther = await tx.telegramConnection.findFirst({
        where: { userId: ownerUserId, status: 'connected' },
        select: { id: true },
      });
      if (activeOther) {
        return { ok: false, code: 'telegram_already_linked' };
      }

      const created = await tx.telegramConnection.create({
        data: { userId: ownerUserId, chatId, status: 'connected' },
      });
      return { ok: true, connectionId: created.id, userId: ownerUserId, relinked: false };
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Revocación (§3.5) — conexión + códigos pendientes + drafts pendientes
// ─────────────────────────────────────────────────────────────────────────────

export type RevokeTelegramConnectionResult =
  | { ok: true; revoked: true }
  | { ok: false; code: 'connection_not_found' };

/**
 * Revoca el vínculo activo del usuario (§3.5) en UNA transacción: conexión →
 * `revoked` + `revokedAt`, códigos pendientes → `revokedAt`, drafts
 * pendientes → `cancelled`. IDEMPOTENTE en estado: repetirla no re-aplica
 * efectos (la ruta responde 404 `connection_not_found` cuando ya no hay
 * conexión activa, contrato §3.5). JAMÁS toca `Transaction`.
 */
export async function revokeTelegramConnectionForUser(
  userId: string
): Promise<RevokeTelegramConnectionResult> {
  return db.$transaction(
    async (tx): Promise<RevokeTelegramConnectionResult> => {
      const active = await tx.telegramConnection.findFirst({
        where: { userId, status: 'connected' },
        select: { id: true },
      });
      if (!active) {
        return { ok: false, code: 'connection_not_found' };
      }

      const now = new Date();
      await tx.telegramConnection.update({
        where: { id: active.id },
        data: { status: 'revoked', revokedAt: now },
      });

      // Códigos pendientes revocados (§3.5): los usados conservan su `usedAt`
      // y los ya revocados no se tocan.
      await tx.telegramLinkCode.updateMany({
        where: { userId, usedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });

      // Drafts pendientes cancelados (§3.5). Confirmados/expirados/fallidos NO
      // se tocan — un confirmado conserva su `transactionId` 1:1 y la
      // `Transaction` referida queda intacta (los asientos solo los escribe el
      // executor compartido).
      await tx.telegramDraft.updateMany({
        where: { userId, status: 'pending' },
        data: { status: 'cancelled' },
      });

      return { ok: true, revoked: true };
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Tools read-only del LLM (§2.3) — proyecciones mínimas, sin metadata sensible
// ─────────────────────────────────────────────────────────────────────────────

/** Proyección de cuenta para `list_accounts` (§2.3): SIN saldo ni emisor. */
export interface TelegramLlmAccount {
  id: string;
  name: string;
  currency: string;
  accountType: string;
  subType: string | null;
}

/**
 * Cuentas reales del usuario (§2.3) para la tool `list_accounts` del LLM:
 * SOLO `{ id, name, currency, accountType, subType }` — jamás
 * `currentBalance`, `institution` ni `lastFour` (no salen por este canal).
 * `asset` + `liability` son las cuentas reales accionables del modelo de doble
 * entrada (los tipos `income`/`expense`/`equity` son artefactos contables, no
 * cuentas de gasto/ingreso del usuario).
 */
export async function listTelegramAccountsForUser(
  userId: string
): Promise<TelegramLlmAccount[]> {
  return db.account.findMany({
    where: { userId, accountType: { in: ['asset', 'liability'] } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      currency: true,
      accountType: true,
      subType: true,
    },
  });
}

/** Proyección de categoría para `list_categories` (§2.3). */
export interface TelegramLlmCategory {
  id: string;
  name: string;
  nameEs: string | null;
  nameEn: string | null;
  direction: string;
}

/**
 * Categorías propias o globales ESTRICTAS (§2.3) para la tool
 * `list_categories`: la MISMA regla canónica del Incremento B
 * (`availableCategoryWhere` — una `isSystem: true` PRIVADA de otro usuario no
 * autoriza). Sin iconos, colores ni metadatos que el canal no necesita.
 */
export async function listTelegramCategoriesForUser(
  userId: string
): Promise<TelegramLlmCategory[]> {
  return db.category.findMany({
    where: availableCategoryWhere(userId),
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      nameEs: true,
      nameEn: true,
      direction: true,
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Retención perezosa (§6.6) — link codes a 24 h (Incremento C7)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Purga códigos de vínculo con `expiresAt` anterior a `ahora − 24 h`
 * (`TELEGRAM_LIMITS.retentionLinkCodeHours`, índice `@@index([expiresAt])`).
 * A las 24 h todo código está IrRECUPERABLE por diseño (TTL 10 min ⇒ ya no es
 * consumible ni revocable de forma útil): borrar la fila SOLO elimina el hash
 * (nunca un objeto con datos — el código crudo jamás se persistió, §6.1).
 * La samplea el webhook (C7) junto con las purgas de drafts (7 días) y
 * updates (30 días). Devuelve el número de filas borradas.
 */
export async function purgeExpiredTelegramLinkCodes(now?: Date): Promise<number> {
  const reference = now ?? new Date();
  const cutoffMs = reference.getTime() - TELEGRAM_LIMITS.retentionLinkCodeHours * 60 * 60 * 1000;
  const result = await db.telegramLinkCode.deleteMany({
    where: { expiresAt: { lt: new Date(cutoffMs) } },
  });
  return result.count;
}
