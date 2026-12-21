import { db } from '@/lib/db';
import type { Locale } from '@/lib/finzen/currency';
import {
  answerTelegramCallbackQuery,
  editTelegramMessage,
  sendTelegramMessage,
  type FetchLike,
  type TelegramBotClientConfig,
} from '@/lib/telegram/clients';
import {
  parseCallbackData,
  type IncomingTelegramUpdate,
  type SanitizedUpdateProjection,
  type TelegramInlineKeyboardMarkup,
} from '@/lib/telegram/contracts';
import {
  draftPreviewKeyboard,
  draftPreviewText,
  botText,
  callbackAnswerText,
  draftActionResultText,
  inBandErrorText,
  linkResultText,
  resolveBotLocale,
} from '@/lib/telegram/bot-messages';
import {
  isChatAllowed,
  readTelegramEnv,
  resolveBotApiBase,
  telegramRateLimitScope,
  type TelegramEnv,
} from '@/lib/telegram/security';
import {
  consumeTelegramLinkCode,
  purgeExpiredTelegramLinkCodes,
} from '@/lib/services/telegram-connection-service';
import {
  cancelTelegramDraft,
  confirmTelegramDraft,
} from '@/lib/services/telegram-confirmation-service';
import {
  interpretTelegramMessageForUpdate,
  purgeExpiredTelegramDrafts,
} from '@/lib/services/telegram-draft-service';
import {
  createTelegramWebhookRateLimiter,
  claimTelegramUpdate,
  finalizeTelegramUpdate,
  purgeExpiredTelegramUpdates,
  resolveActiveTelegramConnectionForChat,
  routeTelegramUpdateBody,
  type ClaimedTelegramUpdate,
} from '@/lib/services/telegram-update-service';
import {
  RateLimitUnavailableError,
  type RateLimitDecision,
  type RateLimitStore,
} from '@/lib/services/rate-limit';
import { createSharedRateLimitStore } from '@/lib/services/rate-limit-store';

/**
 * Orquestación del WEBHOOK del piloto Telegram (Incremento C7).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` — §2.2 (contrato de entrada:
 * secreto, kill switch, tamaño, allowlist, cubeto `telegram:<sha256>`),
 * §3.3/§3.4 (preview con botones, respuesta tras la confirmación), §4 (códigos
 * in-band y statuses), §6.1 (vínculo), §6.2 (dedup/idempotencia), §6.3
 * (runtime LLM — delegado en C5), §6.4 (confirmación atómica — delegada en
 * C6), §6.6 (retención perezosa sampleada).
 *
 * El route handler (`src/app/api/telegram/webhook/route.ts`) es un ADAPTADOR
 * DELGADO: transporte (secreto timingSafeEqual, kill switch, 16 KiB, JSON,
 * 405) → este servicio → status + body. NINGUNA regla de negocio vive ahí.
 *
 * Reglas que este servicio garantiza:
 * - **Allowlist fail-closed ANTES del cubeto (§2.2):** un chat fuera de
 *   `TELEGRAM_ALLOWED_CHAT_IDS` se ignora en silencio SIN persistir nada y
 *   SIN quemar la cuota del dueño (ni siquiera se resuelve la conexión).
 * - **Cubeto `telegram:<sha256(chatId)>` (§2.2):** 30/min, ventana fija,
 *   `failMode: 'strict'` FIJO (fábrica de C5 sobre el almacén compartido).
 *   Cubeto caído ⇒ `rate_limit_unavailable` (503 — Telegram reintenta);
 *   cuota agotada ⇒ `rate_limited` (429 con `Retry-After`/`X-RateLimit-*`).
 *   El chatId crudo JAMÁS entra al cubeto ni a un log.
 * - **Dedup = reclamo (§6.2):** `claimTelegramUpdate` (C5) — un update o
 *   callback se procesa COMO MUCHO una vez; el duplicado responde
 *   `duplicate` sin reprocesar (idempotente, también tras un crash).
 * - **`userId` derivado del servidor:** sale de la conexión activa por
 *   chatId (BD) — jamás del texto, del callback ni de un parámetro.
 * - **Una vía por kind:** callback → C6 (`confirm`/`cancel`); mensaje con
 *   texto → C5 (runtime LLM) o vínculo (`/start <código>`); mensaje sin
 *   texto → in-band `unsupported_content` (§2.2: solo texto, sin llamar al
 *   LLM). El texto del usuario y del modelo se tratan como DATOS.
 * - **El mensaje del bot sale DESPUÉS del commit (§3.4):** el envío
 *   (answer/edit/send con clientes C3) ocurre tras el resultado de C6/C5;
 *   un envío fallido NO deshace la escritura, NO reintenta la confirmación y
 *   NO rompe el 200 (el outcome solo informa `botDelivery: 'failed'`).
 * - **Todo camino termina el lease en estado definido (§6.6):** los caminos
 *   de mensaje los finaliza C5 (processed/failed); el callback se finaliza
 *   aquí (`processed` tras responder, `ignored` si el callback_data es
 *   ilegible); una excepción no esperada intenta `failed`/`internal_error`
 *   (best-effort) y responde 500 saneado — Telegram reintentará y caerá en
 *   `duplicate` (semántica at-most-once, §6.2).
 * - **`unknown` sin reintento ciego (§6.3):** lo garantiza C5; este servicio
 *   solo proyecta el código a texto in-band y no vuelve a invocar nada.
 * - **Retención perezosa sampleada (§6.6):** ~1 de cada 20 updates dispara
 *   la barrida (link codes 24 h, drafts 7 días, updates 30 días), best-effort:
 *   un fallo de purga JAMÁS afecta la respuesta ni deja el lease abierto.
 * - **Sin PII ni secretos en logs:** los únicos logs saneados son
 *   `{ scope, reason, name }` (fallo de retención / excepción interna). El
 *   chatId viaja solo como hash del cubeto; el texto, los ids y los tokens
 *   jamás se registran.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Store compartido (autoridad del cubeto — nunca un Map por lambda)
// ─────────────────────────────────────────────────────────────────────────────

/** Store COMPARTIDO (Turso/libSQL) — el mismo patrón que el MCP. */
const sharedTelegramRateLimitStore: RateLimitStore = createSharedRateLimitStore();

// ─────────────────────────────────────────────────────────────────────────────
// Contratos del servicio
// ─────────────────────────────────────────────────────────────────────────────

/** Resultado del envío al bot (agregado de los clientes C3). */
export type TelegramBotDelivery = 'none' | 'sent' | 'failed';

/**
 * Resultado de procesar un update del webhook. El route lo mapea a HTTP:
 * - `ignored` / `duplicate` / `completed` ⇒ 200 (`{"ok":true,...}`).
 * - `rate_limited` ⇒ 429; `rate_limit_unavailable` ⇒ 503;
 *   `internal_error` ⇒ 500 — todos con el shape de error del repo.
 */
export type TelegramWebhookResult =
  | { kind: 'ignored' }
  | { kind: 'duplicate' }
  | { kind: 'completed'; botDelivery: TelegramBotDelivery }
  | { kind: 'rate_limited'; headers: Record<string, string> }
  | { kind: 'rate_limit_unavailable' }
  | { kind: 'internal_error' };

/** Update ya validado (envelope) + su proyección canónica. */
export interface TelegramWebhookUpdateInput {
  /** Envelope validado por `telegramUpdateSchema` (para `message_id` del edit). */
  update: IncomingTelegramUpdate | null;
  /** Proyección de `projectSanitizedUpdate` (C3). */
  projection: SanitizedUpdateProjection;
}

/** Inyectables (los tests SIEMPRE inyectan env, fetch y store). */
export interface TelegramWebhookServiceDeps {
  /** Default: `readTelegramEnv()` en caliente. */
  env?: TelegramEnv;
  /** Red inyectable (Bot API y LLM); default `fetch` global. */
  fetchImpl?: FetchLike;
  /** Reloj en epoch-ms; default `Date.now`. */
  now?: () => number;
  /** Store del cubeto; default el compartido (Turso/libSQL). */
  rateLimitStore?: RateLimitStore;
  /** Decisión de barrido de retención; default: cada 20 updates. */
  purgeDecision?: () => boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Retención perezosa (§6.6) — barrida sampleada
// ─────────────────────────────────────────────────────────────────────────────

/** ~1 de cada 20 updates dispara la barrida (purga perezosa, §6.6). */
const TELEGRAM_PURGE_SAMPLE_EVERY = 20;
let purgeCounter = 0;

function defaultPurgeDecision(): boolean {
  purgeCounter += 1;
  return purgeCounter % TELEGRAM_PURGE_SAMPLE_EVERY === 0;
}

export interface TelegramRetentionCounts {
  linkCodes: number;
  drafts: number;
  updates: number;
}

/** Log saneado (solo ámbito/motivo/nombre — sin chatId, texto ni tokens). */
function logSanitized(scope: string, reason: string, error: unknown): void {
  console.error('[shikin:telegram-webhook]', {
    scope,
    reason,
    name: error instanceof Error ? error.name : 'UnknownError',
  });
}

/**
 * Barrida de retención (§6.6): link codes (24 h) + drafts (7 días) + updates
 * (30 días). Cada purga es best-effort: un fallo se registra SANEADO y NO
 * propaga — la retención jamás rompe el webhook ni deja un lease abierto.
 * Borrar estas filas no elimina objetos con datos: códigos (solo hash),
 * borradores (metadatos) y updates (JSON saneado) — las `Transaction` jamás
 * se tocan desde aquí.
 */
export async function purgeTelegramRetention(now?: Date): Promise<TelegramRetentionCounts> {
  const counts: TelegramRetentionCounts = { linkCodes: 0, drafts: 0, updates: 0 };
  try {
    counts.linkCodes = await purgeExpiredTelegramLinkCodes(now);
  } catch (error) {
    logSanitized('retention', 'link_codes_failed', error);
  }
  try {
    counts.drafts = await purgeExpiredTelegramDrafts(now);
  } catch (error) {
    logSanitized('retention', 'drafts_failed', error);
  }
  try {
    counts.updates = await purgeExpiredTelegramUpdates(now);
  } catch (error) {
    logSanitized('retention', 'updates_failed', error);
  }
  return counts;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cliente del bot (C3) — con seguimiento de entrega, sin logging de cuerpos
// ─────────────────────────────────────────────────────────────────────────────

/** Envoltura del Bot API que registra la entrega SIN loguear nada. */
interface BotSender {
  sendMessage(chatId: string, text: string, replyMarkup?: TelegramInlineKeyboardMarkup): Promise<boolean>;
  editMessage(chatId: string, messageId: number, text: string): Promise<boolean>;
  answerCallback(callbackId: string, text?: string): Promise<boolean>;
}

/** Envía y registra el fallo sin detalles. Sin bot ⇒ sin intento (delivery `none`). */
async function sendOrTrack(
  sender: BotSender | null,
  tracker: DeliveryTracker,
  chatId: string,
  text: string,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<void> {
  if (!sender) return;
  tracker.attempted += 1;
  const sent = await sender.sendMessage(chatId, text, replyMarkup);
  if (!sent) tracker.failed += 1;
}

/** Tracking de entrega: intentos y fallos (el resultado no lleva detalles). */
class DeliveryTracker {
  attempted = 0;
  failed = 0;
  outcome(): TelegramBotDelivery {
    if (this.attempted === 0) return 'none';
    return this.failed === 0 ? 'sent' : 'failed';
  }
}

/**
 * Crea el envoltorio del Bot API. `null` si no hay token o la costura de base
 * (`TELEGRAM_BOT_API_BASE`) es inválida (fail-closed de `resolveBotApiBase`:
 * una costura mal configurada JAMÁS degrada a la API real).
 */
function createBotSender(env: TelegramEnv, fetchImpl: FetchLike | undefined): BotSender | null {
  if (!env.botToken) return null;
  const base = resolveBotApiBase(env);
  if (base.mode === 'disabled') return null;

  const config: TelegramBotClientConfig = {
    botToken: env.botToken,
    ...(base.mode === 'custom' ? { apiBase: base.base } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  };

  return {
    async sendMessage(chatId, text, replyMarkup) {
      const outcome = await sendTelegramMessage(config, {
        chat_id: chatId,
        text,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return outcome.ok;
    },
    async editMessage(chatId, messageId, text) {
      // Sin `reply_markup`: los botones del preview desaparecen (el draft ya
      // está usado; un tap viejo responde `draft_already_used`, §6.2).
      const outcome = await editTelegramMessage(config, {
        chat_id: chatId,
        message_id: messageId,
        text,
      });
      return outcome.ok;
    },
    async answerCallback(callbackId, text) {
      const outcome = await answerTelegramCallbackQuery(config, {
        callback_query_id: callbackId,
        ...(text !== undefined ? { text } : {}),
      });
      return outcome.ok;
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers privados
// ─────────────────────────────────────────────────────────────────────────────

/** `preferredLang` del usuario → locale del bot (§6.9). Default `es`. */
async function resolveUserLocale(userId: string): Promise<Locale> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { preferredLang: true },
  });
  return resolveBotLocale(user?.preferredLang ?? null);
}

/** `/start <código>` (con o sin `@bot`); `null` si el texto no es un /start. */
export function parseTelegramStartCommand(
  text: string | null | undefined
): { rawCode: string | null } | null {
  if (typeof text !== 'string') return null;
  const match = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S{1,128}))?\s*$/.exec(text.trim());
  if (!match) return null;
  return { rawCode: match[1] ?? null };
}

/** Resultado de consumir el cubeto del chat (§2.2). */
type BucketOutcome =
  | { ok: true }
  | { ok: false; kind: 'rate_limited'; headers: Record<string, string> }
  | { ok: false; kind: 'rate_limit_unavailable' };

/** Cabeceras X-RateLimit-* de una decisión (mismo patrón que el MCP). */
function rateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  return {
    'Retry-After': String(decision.retryAfterSeconds),
    'X-RateLimit-Limit': String(decision.limit),
    'X-RateLimit-Window': `${Math.round(decision.windowMs / 1000)}s`,
    'X-RateLimit-Remaining': String(decision.remaining),
    'X-RateLimit-Reset': String(Math.floor(decision.resetAt / 1000)),
  };
}

/**
 * Consume UN hit del cubeto `telegram:<sha256(chatId)>` (§2.2) — 30/min,
 * ventana fija, `failMode: 'strict'` FIJO. Cubeto caído ⇒ 503; cuota agotada
 * ⇒ 429. El chatId JAMÁS aparece (solo su hash en el scope).
 */
async function consumeChatBucket(
  chatId: string,
  deps: TelegramWebhookServiceDeps
): Promise<BucketOutcome> {
  const limiter = createTelegramWebhookRateLimiter({
    store: deps.rateLimitStore ?? sharedTelegramRateLimitStore,
    ...(deps.now ? { now: deps.now } : {}),
  });
  let decision: RateLimitDecision;
  try {
    decision = await limiter.consume(telegramRateLimitScope(chatId));
  } catch (error) {
    if (error instanceof RateLimitUnavailableError) {
      return { ok: false, kind: 'rate_limit_unavailable' };
    }
    throw error;
  }
  if (!decision.ok) {
    return { ok: false, kind: 'rate_limited', headers: rateLimitHeaders(decision) };
  }
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Caminos de procesamiento (post-allowlist/post-cubeto)
// ─────────────────────────────────────────────────────────────────────────────

/** Mensaje sin texto utilizable (foto/audio/sticker/vacío): solo texto (§2.2). */
async function handleNonTextMessage(
  claimed: ClaimedTelegramUpdate,
  sender: BotSender | null,
  tracker: DeliveryTracker
): Promise<void> {
  await finalizeTelegramUpdate({
    updateId: claimed.id,
    connectionId: claimed.connectionId,
    status: 'ignored',
    ignoreReason: 'unsupported_content',
  });
  // El texto proveniente de un chat sin conexión no puede localizarse por
  // usuario (no hay userId) — el aviso sale en el idioma por defecto (§6.9).
  await sendOrTrack(
    sender,
    tracker,
    claimed.chatId,
    inBandErrorText(resolveBotLocale(null), 'unsupported_content')
  );
}

/** Mensaje de texto: vínculo (`/start`) o runtime LLM (C5). */
async function handleTextMessage(
  claimed: ClaimedTelegramUpdate,
  text: string,
  env: TelegramEnv,
  deps: TelegramWebhookServiceDeps,
  sender: BotSender | null,
  tracker: DeliveryTracker
): Promise<void> {
  // ── Vínculo con conexión ACTIVA (§6.1): informativo, sin consumir código.
  const startCommand = parseTelegramStartCommand(text);
  if (startCommand) {
    await finalizeTelegramUpdate({
      updateId: claimed.id,
      connectionId: claimed.connectionId,
      status: 'processed',
    });
    const locale = await resolveUserLocale(claimed.userId);
    await sendOrTrack(
      sender,
      tracker,
      claimed.chatId,
      linkResultText(locale, 'telegram_already_linked')
    );
    return;
  }

  // ── Runtime LLM (C5): interpreta, valida y persiste COMO MUCHO un draft.
  //    C5 finaliza el lease del MENSAJE en todos sus caminos (§6.6) y aplica
  //    «unknown sin reintento ciego» (§6.3); aquí solo proyectamos el
  //    resultado a texto in-band.
  const interpret = await interpretTelegramMessageForUpdate(
    {
      userId: claimed.userId,
      connectionId: claimed.connectionId,
      updateId: claimed.id,
      text,
    },
    { env, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), ...(deps.now ? { now: deps.now } : {}) }
  );

  if (!sender) return;
  tracker.attempted += 1;
  const locale = await resolveUserLocale(claimed.userId);

  let sent: boolean;
  if (interpret.ok) {
    switch (interpret.outcome) {
      case 'draft_created':
        sent = await sender.sendMessage(
          claimed.chatId,
          draftPreviewText(locale, interpret.draft),
          draftPreviewKeyboard(locale, interpret.draft.draftId)
        );
        break;
      case 'draft_already_exists':
        // Un draft por update (§6.2): se ofrecen de nuevo los botones del
        // borrador existente — JAMÁS se re-interpreta el mensaje.
        sent = await sender.sendMessage(
          claimed.chatId,
          botText(locale, 'draft_pending'),
          draftPreviewKeyboard(locale, interpret.draft.draftId)
        );
        break;
      case 'clarification':
        // Texto del modelo (≤ 500, validado por schema C3): el bot pregunta.
        sent = await sender.sendMessage(claimed.chatId, interpret.question);
        break;
      case 'unsupported':
        // Fuera del piloto (§1): se informa sin simulacros.
        sent = await sender.sendMessage(claimed.chatId, interpret.reason);
        break;
    }
  } else {
    // `update_not_found` (interno, imposible tras el reclamo) se proyecta a
    // un texto SANEADO — jamás verbatim (mismo criterio que C5).
    sent = await sender.sendMessage(claimed.chatId, inBandErrorText(locale, interpret.code));
  }
  if (!sent) tracker.failed += 1;
}

/** Callback del bot: confirmación/cancelación (C6) + acuse + edición (§3.4). */
async function handleCallbackQuery(
  claimed: ClaimedTelegramUpdate,
  update: IncomingTelegramUpdate | null,
  deps: TelegramWebhookServiceDeps,
  sender: BotSender | null,
  tracker: DeliveryTracker
): Promise<void> {
  const callbackId = claimed.callbackId ?? '';
  const parsed = parseCallbackData(update?.callback_query?.data ?? null);

  if (!parsed.ok || callbackId.length === 0) {
    // callback_data ilegible (botón viejo/ajeno): nada accionable — se acusa
    // sin texto (quita el «cargando») y el lease termina `ignored`.
    await finalizeTelegramUpdate({
      updateId: claimed.id,
      connectionId: claimed.connectionId,
      status: 'ignored',
      ignoreReason: 'invalid_callback',
    });
    if (sender && callbackId.length > 0) {
      tracker.attempted += 1;
      const answered = await sender.answerCallback(callbackId);
      if (!answered) tracker.failed += 1;
    }
    return;
  }

  // ── C6: confirmación atómica o cancelación idempotente (§6.4/§6.2). El
  //    resultado solo llega DESPUÉS del commit; cualquier fallo es rollback
  //    completo con cero escrituras.
  const actionInput = {
    userId: claimed.userId,
    connectionId: claimed.connectionId,
    draftId: parsed.draftId,
  };
  const result =
    parsed.action === 'confirm'
      ? await confirmTelegramDraft(actionInput, deps.now ? { now: deps.now } : {})
      : await cancelTelegramDraft(actionInput);

  // ── El lease del CALLBACK termina `processed`: el callback fue respondido
  //    (con resultado o con el código in-band del fallo).
  await finalizeTelegramUpdate({
    updateId: claimed.id,
    connectionId: claimed.connectionId,
    status: 'processed',
  });

  if (!sender) return;
  const locale = await resolveUserLocale(claimed.userId);

  // Acuse corto (quita el «cargando» del cliente de Telegram).
  tracker.attempted += 1;
  const answered = await sender.answerCallback(callbackId, callbackAnswerText(locale, result));
  if (!answered) tracker.failed += 1;

  // Resultado completo: EDITA el mensaje del preview (quita los botones);
  // si la edición no fue posible, ENVÍA el resultado como mensaje nuevo. Un
  // fallo de entrega NO deshace la escritura ni reintenta la confirmación
  // (§3.4): el usuario siempre ve el resultado por alguna de las dos vías.
  const resultText = draftActionResultText(locale, result);
  const messageId = update?.callback_query?.message?.message_id;
  if (typeof messageId === 'number') {
    tracker.attempted += 1;
    const edited = await sender.editMessage(claimed.chatId, messageId, resultText);
    if (edited) return;
    tracker.failed += 1;
  }
  await sendOrTrack(sender, tracker, claimed.chatId, resultText);
}

// ─────────────────────────────────────────────────────────────────────────────
// Entrada principal
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Procesa UN update del webhook (§2.2). El route YA validó secreto, kill
 * switch, tamaño y JSON; aquí empieza la lógica: allowlist → cubeto →
 * conexión → dedup → ruta (callback / texto / sin texto) → entrega del bot.
 */
export async function processTelegramWebhookUpdate(
  input: TelegramWebhookUpdateInput,
  deps: TelegramWebhookServiceDeps = {}
): Promise<TelegramWebhookResult> {
  const env = deps.env ?? readTelegramEnv();

  // ── 1. Kinds no procesables / sin chat (§2.2): ignorar sin cubeto.
  if (!input.projection.ok) {
    if (input.projection.reason === 'text_too_long' && input.update?.message) {
      return handleTextTooLong(input.update, env, deps);
    }
    return { kind: 'ignored' };
  }
  const body = input.projection.body;
  const chatId = body.chatId;

  // ── 2. Allowlist fail-closed ANTES del cubeto (§2.2): un atacante no puede
  //    quemar la cuota del dueño; nada se persiste ni se resuelve.
  if (!isChatAllowed(chatId, env.allowedChatIds)) {
    return { kind: 'ignored' };
  }

  // ── 3. Cubeto `telegram:<sha256(chatId)>` (§2.2).
  const bucket = await consumeChatBucket(chatId, deps);
  if (!bucket.ok) {
    return bucket.kind === 'rate_limited'
      ? { kind: 'rate_limited', headers: bucket.headers }
      : { kind: 'rate_limit_unavailable' };
  }

  const tracker = new DeliveryTracker();
  const sender = createBotSender(env, deps.fetchImpl);

  // ── 4. Sin conexión activa: vínculo (`/start <código>`) o aviso in-band.
  const connection = await resolveActiveTelegramConnectionForChat(chatId);
  if (!connection) {
    const startCommand =
      body.kind === 'message' ? parseTelegramStartCommand(body.text ?? null) : null;

    if (!startCommand || startCommand.rawCode === null) {
      // Chat allowlisted sin vínculo (§4) o `/start` sin código: in-band,
      // sin persistir nada (la fila de update no puede existir sin conexión).
      await sendOrTrack(
        sender,
        tracker,
        chatId,
        linkResultText(resolveBotLocale(null), 'telegram_not_linked')
      );
      return { kind: 'completed', botDelivery: tracker.outcome() };
    }

    // Consumo atómico del código (C4): allowlist re-verificada dentro; el
    // `userId` sale SIEMPRE de la fila del código — jamás del mensaje.
    const consumed = await consumeTelegramLinkCode({
      rawCode: startCommand.rawCode,
      chatId,
      env,
    });
    if (!consumed.ok) {
      if (consumed.code === 'chat_not_allowed') {
        // Inalcanzable tras el check 2 (defensa en profundidad de §2.2): el
        // código NO se consume y el remitente se ignora en silencio.
        return { kind: 'ignored' };
      }
      await sendOrTrack(
        sender,
        tracker,
        chatId,
        linkResultText(resolveBotLocale(null), consumed.code)
      );
      return { kind: 'completed', botDelivery: tracker.outcome() };
    }
    await sendOrTrack(
      sender,
      tracker,
      chatId,
      linkResultText(await resolveUserLocale(consumed.userId), 'link_success')
    );
    return { kind: 'completed', botDelivery: tracker.outcome() };
  }

  // ── 5. Dedup por reclamo (§6.2): la CREACIÓN de la fila es el derecho a
  //    procesar; el duplicado responde sin reprocesar (idempotente).
  const claim = await claimTelegramUpdate({
    connectionId: connection.connectionId,
    body,
  });
  if (!claim.ok) {
    if (claim.code === 'duplicate') {
      return { kind: 'duplicate' };
    }
    if (claim.code === 'connection_not_found') {
      // Revocada entre resolución y reclamo (carrera): aviso in-band honesto,
      // sin persistir nada (la fila no llegó a crearse).
      const locale = await resolveUserLocale(connection.userId);
      await sendOrTrack(
        sender,
        tracker,
        chatId,
        linkResultText(locale, 'telegram_not_linked')
      );
      return { kind: 'completed', botDelivery: tracker.outcome() };
    }
    // `invalid_body` es un bug de orquestación (defensa de C5): 500 saneado.
    return { kind: 'internal_error' };
  }

  const claimed = claim.update;

  // ── 6. Ruta por kind. Toda excepción intenta cerrar el lease `failed`
  //    (best-effort) y responde 500 saneado — sin reintentos ciegos.
  try {
    const route = routeTelegramUpdateBody(body);
    if (route === 'callback_query') {
      await handleCallbackQuery(claimed, input.update, deps, sender, tracker);
    } else if (route === 'message_text') {
      await handleTextMessage(
        claimed,
        body.text ?? '',
        env,
        deps,
        sender,
        tracker
      );
    } else {
      await handleNonTextMessage(claimed, sender, tracker);
    }
  } catch (error) {
    try {
      await finalizeTelegramUpdate({
        updateId: claimed.id,
        connectionId: claimed.connectionId,
        status: 'failed',
        ignoreReason: 'internal_error',
      });
    } catch (finalizeError) {
      logSanitized('lease', 'finalize_failed', finalizeError);
    }
    logSanitized('processing', 'internal_error', error);
    return { kind: 'internal_error' };
  }

  // ── 7. Retención perezosa sampleada (§6.6) — best-effort, tras procesar.
  const shouldPurge = deps.purgeDecision ?? defaultPurgeDecision;
  if (shouldPurge()) {
    await purgeTelegramRetention();
  }

  return { kind: 'completed', botDelivery: tracker.outcome() };
}

// ─────────────────────────────────────────────────────────────────────────────
// `text_too_long` (§2.2/§4) — in-band SIN persistir el texto (§6.6)
// ─────────────────────────────────────────────────────────────────────────────

async function handleTextTooLong(
  update: IncomingTelegramUpdate,
  env: TelegramEnv,
  deps: TelegramWebhookServiceDeps
): Promise<TelegramWebhookResult> {
  const chat = update.message?.chat;
  if (typeof chat?.id !== 'number') {
    return { kind: 'ignored' };
  }
  const chatId = String(chat.id);
  // Allowlist primero (fail-closed, §2.2): fuera ⇒ ignorar sin cubeto.
  if (!isChatAllowed(chatId, env.allowedChatIds)) {
    return { kind: 'ignored' };
  }
  const bucket = await consumeChatBucket(chatId, deps);
  if (!bucket.ok) {
    return bucket.kind === 'rate_limited'
      ? { kind: 'rate_limited', headers: bucket.headers }
      : { kind: 'rate_limit_unavailable' };
  }

  const tracker = new DeliveryTracker();
  const sender = createBotSender(env, deps.fetchImpl);
  if (sender) {
    tracker.attempted += 1;
    // Locale: de la conexión activa si existe (default `es` — el texto NO se
    // persiste, §6.6; el aviso es honesto y sin el contenido).
    const connection = await resolveActiveTelegramConnectionForChat(chatId);
    const locale = connection ? await resolveUserLocale(connection.userId) : resolveBotLocale(null);
    const sent = await sender.sendMessage(chatId, inBandErrorText(locale, 'text_too_long'));
    if (!sent) tracker.failed += 1;
  }
  return { kind: 'completed', botDelivery: tracker.outcome() };
}
