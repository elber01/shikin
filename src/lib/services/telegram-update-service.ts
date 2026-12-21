import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import {
  createRateLimiter,
  type RateLimitStore,
  type RateLimiter,
} from '@/lib/services/rate-limit';
import {
  TELEGRAM_LIMITS,
  sanitizedUpdateBodySchema,
  type SanitizedUpdateBody,
} from '@/lib/telegram/contracts';
import { TELEGRAM_RATE_LIMIT_POLICY, telegramRateLimitScope } from '@/lib/telegram/security';

/**
 * Servicio de UPDATES del piloto Telegram (Incremento C5).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` — §2.2 (cubeto del webhook),
 * §6.2 (dedup/idempotencia), §6.6 (modelo `TelegramUpdate` y retención 30
 * días). El webhook (C7) es un adaptador delgado: resuelve la conexión por
 * chatId, reclama el update AQUÍ (dedup) y delega el mensaje en
 * `telegram-draft-service.ts`. Este servicio NO autentica (el secreto del
 * webhook y la allowlist son del webhook, §2.2) y NO envía nada a Telegram.
 *
 * Reglas que este servicio garantiza:
 * - **Dedup = reclamo (lease) por CREATE:** `telegramUpdateId` y `callbackId`
 *   son `@unique` (§6.2) — la CREACIÓN de la fila ES el derecho a procesar.
 *   Dos entregas concurrentes del mismo update producen EXACTAMENTE un
 *   ganador; el perdedor recibe `duplicate` y el webhook responde
 *   `200 {"ok":true,"duplicate":true}` (§6.2) sin reprocesar nada. Un update
 *   se procesa COMO MUCHO una vez: un reintento tras un crash a mitad de
 *   camino también cae en `duplicate` (semántica at-most-once de la spec).
 * - **Estados:** la fila nace `received` (reclamada, procesamiento no
 *   finalizado — el estado de lease) y se FINALIZA UNA sola vez hacia
 *   `processed` | `ignored` | `failed` (los 3 estados de §6.6) mediante un
 *   `updateMany` condicional `{ id, connectionId, status: 'received' }` — el
 *   mismo patrón de reclamo condicional del draft (§6.4.1) y del código de
 *   vínculo (§6.1). La finalización es idempotente y scoped a la conexión.
 * - **Sin texto crudo ni PII:** en `body` SOLO se persiste la proyección
 *   canónica validada (`sanitizedUpdateBodySchema` — updateId, kind, chatId,
 *   text ≤ 500, callbackId). El envelope crudo de Telegram (from, first_name,
 *   entities, …) JAMÁS llega a la BD: el llamador proyecta con
 *   `projectSanitizedUpdate` (C3) y aquí se re-valida el shape antes de
 *   escribir (defensa en profundidad; body inválido ⇒ `invalid_body`, error
 *   interno de programación).
 * - **`userId` derivado del servidor:** sale de la fila de la conexión
 *   (activa) dentro de la MISMA transacción del reclamo — jamás de un
 *   parámetro del llamador ni del texto del mensaje (§6.1).
 * - **Retención perezosa indexada (§6.6):** `purgeExpiredTelegramUpdates`
 *   borra updates con `receivedAt` > 30 días (índice `@@index([receivedAt])`);
 *   el webhook la samplea (C7). Los drafts (7 días) purgan en su servicio.
 * - **Rate limit sin duplicar auth (§2.2):** el cubeto es
 *   `telegram:<sha256(chatId)>` (hash de `telegramRateLimitScope`, C3) con la
 *   política propia `TELEGRAM_RATE_LIMIT_POLICY` (30/min) y
 *   `failMode: 'strict'` FIJO (como el MCP: en serverless degradar a memoria
 *   sería inútil; Telegram reintenta ante 503). La fábrica solo compone
 *   `createRateLimiter` — la decisión de consumir el cubeto es del webhook.
 *
 * Este módulo no escribe en consola (mismas garantías de
 * `src/lib/telegram/security.ts`): los outcomes solo llevan códigos.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Cubeto del webhook (§2.2) — fábrica para el webhook (C7)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Limitador del webhook del piloto sobre un almacén enchufable (default en
 * producción: el store compartido de `rate-limit-store.ts`). Política
 * `TELEGRAM_RATE_LIMIT_POLICY` (30/min) y `failMode: 'strict'` FIJO (§2.2):
 * almacén caído ⇒ `RateLimitUnavailableError` ⇒ el webhook responde
 * `503 rate_limit_unavailable` (nunca un contador en memoria por lambda).
 * El scope lo construye el llamador con `telegramRateLimitScope(chatId)` —
 * el chatId crudo JAMÁS entra al cubeto ni a los logs.
 */
export function createTelegramWebhookRateLimiter(opts: {
  store: RateLimitStore;
  now?: () => number;
}): RateLimiter {
  return createRateLimiter({
    store: opts.store,
    policy: TELEGRAM_RATE_LIMIT_POLICY,
    failMode: 'strict',
    ...(opts.now ? { now: opts.now } : {}),
  });
}

export { telegramRateLimitScope };

// ─────────────────────────────────────────────────────────────────────────────
// Resolución de la conexión por chat (orquestación del webhook, §2.2/§6.1)
// ─────────────────────────────────────────────────────────────────────────────

/** Conexión activa mínima para operar (el `userId` es la verdad del servidor). */
export interface ResolvedTelegramConnection {
  connectionId: string;
  userId: string;
}

/**
 * Conexión ACTIVA del chat (`status: 'connected'`). `null` si el chat no
 * está vinculado o su conexión está revocada ⇒ el webhook responde in-band
 * `telegram_not_linked` (§4) sin persistir nada. El chatId viaja exactamente
 * como lo guarda el servicio de conexión (string decimal).
 */
export async function resolveActiveTelegramConnectionForChat(
  chatId: string
): Promise<ResolvedTelegramConnection | null> {
  const row = await db.telegramConnection.findFirst({
    where: { chatId, status: 'connected' },
    select: { id: true, userId: true },
  });
  return row ? { connectionId: row.id, userId: row.userId } : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Reclamo (lease) del update — dedup §6.2
// ─────────────────────────────────────────────────────────────────────────────

/** Estado de lease: reclamado, procesamiento aún sin finalizar. */
export type TelegramUpdateLeaseStatus = 'received';

/** Estados finales de §6.6 (`status` del modelo `TelegramUpdate`). */
export type TelegramUpdateFinalStatus = 'processed' | 'ignored' | 'failed';

export type TelegramUpdateStatus = TelegramUpdateLeaseStatus | TelegramUpdateFinalStatus;

export interface ClaimedTelegramUpdate {
  /** Id de la FILA `TelegramUpdate` (el draft la referencia por este id). */
  id: string;
  connectionId: string;
  /** Derivado de la conexión activa — jamás del llamador ni del texto. */
  userId: string;
  kind: 'message' | 'callback_query';
  /** Id de update de Telegram (BigInt del schema — no cabe en Int32). */
  telegramUpdateId: bigint;
  chatId: string;
  /** Texto del mensaje (≤ 500) — solo para `kind: 'message'`. */
  text: string | null;
  /** `callback_query.id` — solo para callbacks (dedup por `@unique`). */
  callbackId: string | null;
  receivedAt: Date;
}

export type ClaimTelegramUpdateErrorCode =
  /** Reintento/entrega duplicada (§6.2): el webhook responde 200 duplicate. */
  | 'duplicate'
  /** Interno: la conexión se revocó (o no existe) entre resolución y reclamo. */
  | 'connection_not_found'
  /** Interno: el body no cumple la proyección canónica (bug de programación). */
  | 'invalid_body';

export type ClaimTelegramUpdateResult =
  | { ok: true; update: ClaimedTelegramUpdate; duplicate: false }
  | { ok: false; code: ClaimTelegramUpdateErrorCode };

export interface ClaimTelegramUpdateInput {
  connectionId: string;
  /** Proyección canónica de `projectSanitizedUpdate` (C3). */
  body: SanitizedUpdateBody;
  now?: Date;
}

/**
 * Reclama un update entrante: crea la fila con `status: 'received'` dentro de
 * UNA transacción que re-verifica la conexión activa y deriva el `userId` de
 * ella. La violación de cualquiera de las dos constraints únicas
 * (`telegramUpdateId`, `callbackId`) ⇒ `duplicate` — el perdedor NO escribe
 * nada (la transacción del create fallido no deja rastro).
 */
export async function claimTelegramUpdate(
  input: ClaimTelegramUpdateInput
): Promise<ClaimTelegramUpdateResult> {
  const parsedBody = sanitizedUpdateBodySchema.safeParse(input.body);
  if (!parsedBody.success) {
    return { ok: false, code: 'invalid_body' };
  }
  const body = parsedBody.data;
  const receivedAt = input.now ?? new Date();

  return db.$transaction(
    async (tx): Promise<ClaimTelegramUpdateResult> => {
      const connection = await tx.telegramConnection.findFirst({
        where: { id: input.connectionId, status: 'connected' },
        select: { id: true, userId: true, chatId: true },
      });
      if (!connection) {
        return { ok: false, code: 'connection_not_found' };
      }
      // Integridad: el chatId de la proyección debe ser EL de esta conexión —
      // el webhook lo resuelve desde el chatId, así que un desajuste es un
      // error de orquestación (jamás se atribuye un mensaje a otra conexión).
      if (connection.chatId !== body.chatId) {
        return { ok: false, code: 'invalid_body' };
      }

      try {
        const row = await tx.telegramUpdate.create({
          data: {
            connectionId: connection.id,
            telegramUpdateId: BigInt(body.updateId),
            kind: body.kind,
            callbackId: body.callbackId ?? null,
            body: JSON.stringify(body),
            status: 'received',
            receivedAt,
          },
        });
        return {
          ok: true,
          duplicate: false,
          update: {
            id: row.id,
            connectionId: connection.id,
            userId: connection.userId,
            kind: body.kind,
            telegramUpdateId: row.telegramUpdateId,
            chatId: body.chatId,
            text: body.text ?? null,
            callbackId: body.callbackId ?? null,
            receivedAt: row.receivedAt,
          },
        };
      } catch (error) {
        // `telegramUpdateId` y `callbackId` son `@unique`: cualquiera de las
        // dos violaciones es un duplicado de Telegram (§6.2).
        const isUniqueViolation =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
        if (isUniqueViolation) {
          return { ok: false, code: 'duplicate' };
        }
        throw error;
      }
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Finalización del lease — hacia los estados de §6.6
// ─────────────────────────────────────────────────────────────────────────────

export interface FinalizeTelegramUpdateInput {
  /** Id de la FILA `TelegramUpdate`. */
  updateId: string;
  /** Scope obligatorio: la fila solo se finaliza desde su propia conexión. */
  connectionId: string;
  status: TelegramUpdateFinalStatus;
  /**
   * Motivo snake_case SOLO para `ignored`/`failed` (códigos §4 o motivos
   * internos agotativos). En `processed` no aplica.
   */
  ignoreReason?: string | null;
}

export interface FinalizeTelegramUpdateResult {
  ok: true;
  /** `false` ⇒ ya estaba finalizado (idempotente; no se re-escribe). */
  finalized: boolean;
}

/**
 * Finaliza el lease UNA vez: `received` → `processed` | `ignored` | `failed`
 * con `updateMany` condicional (mismo patrón que el reclamo del draft,
 * §6.4.1). Scoped por `{ id, connectionId, status: 'received' }`: una segunda
 * llamada (o una llamada desde otra conexión) no escribe nada.
 */
export async function finalizeTelegramUpdate(
  input: FinalizeTelegramUpdateInput
): Promise<FinalizeTelegramUpdateResult> {
  const result = await db.telegramUpdate.updateMany({
    where: { id: input.updateId, connectionId: input.connectionId, status: 'received' },
    data: {
      status: input.status,
      ignoreReason: input.status === 'processed' ? null : (input.ignoreReason ?? null),
    },
  });
  return { ok: true, finalized: result.count > 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Enrutado del update ya proyectado (orquestación del webhook, §2.2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ruta del update para el webhook: callback accionable, mensaje con texto
 * utilizable (va al runtime LLM) o mensaje sin texto utilizable (foto/audio/
 * sticker/texto vacío ⇒ in-band `unsupported_content`, §2.2 — solo texto).
 * PURO y determinista: el webhook (C7) solo mapea cada ruta a su camino.
 */
export type TelegramUpdateRoute = 'callback_query' | 'message_text' | 'message_without_text';

export function routeTelegramUpdateBody(body: SanitizedUpdateBody): TelegramUpdateRoute {
  if (body.kind === 'callback_query') return 'callback_query';
  const text = body.text;
  return typeof text === 'string' && text.trim().length > 0
    ? 'message_text'
    : 'message_without_text';
}

// ─────────────────────────────────────────────────────────────────────────────
// Retención perezosa (§6.6) — updates a 30 días
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Purga updates con `receivedAt` anterior a `ahora − 30 días`
 * (`TELEGRAM_LIMITS.retentionUpdateDays`, índice `@@index([receivedAt])`).
 * Los drafts que cuelguen de un update purgado se eliminan en cascada (FK) —
 * a los 30 días ya fueron purgados por su propia ventana de 7 días. Devuelve
 * el número de filas borradas (para el `--verify` del script de migración).
 */
export async function purgeExpiredTelegramUpdates(now?: Date): Promise<number> {
  const reference = now ?? new Date();
  const cutoffMs = reference.getTime() - TELEGRAM_LIMITS.retentionUpdateDays * 24 * 60 * 60 * 1000;
  const result = await db.telegramUpdate.deleteMany({
    where: { receivedAt: { lt: new Date(cutoffMs) } },
  });
  return result.count;
}
