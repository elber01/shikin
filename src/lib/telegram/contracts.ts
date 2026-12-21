/**
 * Contratos del piloto Telegram (Incremento C3 — base).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md`. Módulo **PURO**: solo `zod`
 * y tipos — cero Next, cero Prisma, cero red, cero BD. Lo consumen los
 * clientes inyectables (`clients.ts`), el webhook (C4) y los tests.
 *
 * Contenido:
 * 1. `TELEGRAM_LIMITS` — los límites EXACTOS del piloto (spec §2.2/§3.3/
 *    §6.1/§6.3/§6.6) en UN solo sitio.
 * 2. Update entrante de Telegram (`telegramUpdateSchema`) — envelope LOOSE
 *    porque es un payload de un TERCERO con campos que no controlamos; su
 *    proyección **canónica persistida** (`sanitizedUpdateBodySchema`) es la
 *    que guarda `TelegramUpdate.body` (§6.6).
 * 3. `DraftProposal` — la unión `draft | clarification | unsupported` que el
 *    modelo entrega por la tool `propose_transaction_draft` (§2.3), y el
 *    **payload canónico persistido** del borrador (`draftProposalDataSchema`,
 *    §3.3) que guarda `TelegramDraft.payload`.
 * 4. `callback_data` seguro de los botones Confirmar/Cancelar (§3.3).
 * 5. Códigos de error snake_case DEFINIDOS por la spec (§4). Los códigos de
 *    otras capas NO se redeclaran: los de transporte (`invalid_json`,
 *    `payload_too_large`, `rate_limited`, `rate_limit_unavailable`,
 *    `internal_error`) y auth (`unauthorized`) viven en sus módulos dueños
 *    (`src/lib/mcp/errors.ts`, `src/lib/services/rate-limit.ts`,
 *    `src/lib/auth/**`); los de negocio que el piloto reutiliza in-band se
 *    PROYECTAN en `TELEGRAM_IN_BAND_CODES` verbatim, sin cambiar de dueño.
 * 6. Wire-schemas del Bot API de Telegram y del endpoint OpenAI-compatible
 *    (§2.2/§2.3) que consumen los clientes de `clients.ts`.
 *
 * Reglas de strictness:
 * - Payloads DE TELEGRAM (tercero): `z.looseObject` — los campos que no
 *   usamos se descartan al proyectar; rechazar el parseo por un campo nuevo
 *   de la Bot API rompería el webhook entero.
 * - Payloads NUESTROS (draft, callback data, cuerpos que enviamos, proyección
 *   persistida): `z.strictObject` — una clave de más es un bug propio y se
 *   rechaza.
 *
 * El texto del modelo y del usuario se trata como DATOS: ningún schema
 * interpola contenido del mensaje en instrucciones y ningún tipo expone
 * `confidence` (§3.3: no se inventa ni se muestra).
 */

import { z } from 'zod';
import type { ApiTransactionErrorCode } from '@/lib/services/transactions-service';

// ─────────────────────────────────────────────────────────────────────────────
// 1. Límites exactos (spec §2.2 · §3.3 · §6.1 · §6.3 · §6.6)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Límites del piloto. Son **contrato de la feature** (constantes propias, no
 * configuración de despliegue) — el mismo criterio que `MCP_RATE_LIMIT_POLICY`.
 */
export const TELEGRAM_LIMITS = {
  /** Body máximo del webhook: 16 KiB (spec §2.2). */
  webhookBodyMaxBytes: 16 * 1024,
  /** Texto máximo del mensaje de usuario: 500 caracteres (spec §2.2). */
  messageTextMaxChars: 500,
  /** Rondas máximas de tool-calls del LLM: 3 (spec §6.3). */
  llmMaxRounds: 3,
  /** Presupuesto TOTAL del runtime LLM: 12 s (spec §6.3). */
  llmBudgetMs: 12_000,
  /** Ventana de confirmación del borrador: 15 min (spec §3.3/§6.6). */
  draftConfirmWindowMs: 15 * 60 * 1000,
  /** TTL del código de vínculo de un solo uso: 10 min (spec §6.1). */
  linkCodeTtlMs: 10 * 60 * 1000,
  /** Cubeto del webhook en el limitador compartido: 30/min (spec §2.2). */
  webhookRateLimitPerMinute: 30,
  /** Retención perezosa — borradores: 7 días (spec §6.6). */
  retentionDraftDays: 7,
  /** Retención perezosa — updates: 30 días (spec §6.6). */
  retentionUpdateDays: 30,
  /** Retención perezosa — link codes: 24 h (spec §6.6). */
  retentionLinkCodeHours: 24,
  /** Descripción máxima del borrador: 200 caracteres (spec §3.3). */
  draftDescriptionMaxChars: 200,
  /** Nombre máximo de una categoría `create`: 80 caracteres (spec §3.3). */
  draftCategoryNameMaxChars: 80,
  /** `callback_data` de la Bot API de Telegram: 64 bytes (límite duro). */
  callbackDataMaxBytes: 64,
} as const;

/** Header del secreto del webhook (spec §2.2). Comparar SIEMPRE en minúsculas. */
export const TELEGRAM_WEBHOOK_SECRET_HEADER = 'x-telegram-bot-api-secret-token';

// ─────────────────────────────────────────────────────────────────────────────
// 5. Códigos de error snake_case (spec §4) — solo los PROPIOS del piloto
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Códigos con status HTTP propio (§4). Los códigos de TRANSPORTE
 * (`unauthorized`, `invalid_json`, `payload_too_large`, `rate_limited`,
 * `rate_limit_unavailable`, `internal_error`) NO se declaran aquí: sus dueños
 * son `src/lib/auth/**`, `src/lib/mcp/errors.ts` y
 * `src/lib/services/rate-limit.ts` y este piloto los reutiliza verbatim.
 */
export const TELEGRAM_HTTP_ERROR_CODES = [
  'telegram_already_linked',
  'connection_not_found',
] as const;

/**
 * Códigos PROPIOS del piloto que se responden IN-BAND (HTTP 200 + texto del
 * bot, §4) o que el servicio de confirmación traduce desde las excepciones
 * internas del executor C2 (`account_not_found` / `category_not_found`).
 */
export const TELEGRAM_OWNED_IN_BAND_CODES = [
  // Vínculo y conexión (§4)
  'invalid_link_code',
  'link_code_expired',
  'telegram_not_linked',
  // Contenido admitido: solo texto, una operación por mensaje (§2.2)
  'unsupported_content',
  'text_too_long',
  'multiple_operations',
  // Validación determinista del DraftProposal (§3.3)
  'invalid_direction',
  'invalid_description',
  // Runtime LLM (§6.3)
  'llm_not_configured',
  'llm_unavailable',
  'llm_timeout',
  'llm_invalid_tool',
  // Borradores (§3.4/§6.4)
  'draft_not_found',
  'draft_expired',
  'draft_already_used',
  // Mapeo in-band de `ResolvedReferenceMissingError` (§6.5, C2)
  'category_not_found',
] as const;

/** Todos los códigos DEFINIDOS por la spec para este piloto (§4). */
export const TELEGRAM_ERROR_CODES = [
  ...TELEGRAM_HTTP_ERROR_CODES,
  ...TELEGRAM_OWNED_IN_BAND_CODES,
] as const;

export type TelegramErrorCode = (typeof TELEGRAM_ERROR_CODES)[number];

/**
 * Códigos de negocio de OTROS módulos que el webhook responde in-band (§4).
 * Son los MISMOS strings del executor v1 (`ApiTransactionErrorCode`) — aquí
 * solo se proyectan; su definición canónica sigue en
 * `src/lib/services/transactions-service.ts`.
 */
export const TELEGRAM_SHARED_IN_BAND_CODES = [
  'invalid_amount',
  'invalid_currency',
  'invalid_date',
  'account_not_found',
] as const;

export type TelegramSharedInBandCode = (typeof TELEGRAM_SHARED_IN_BAND_CODES)[number];

/**
 * Aserción de compilación: los códigos compartidos son EXACTAMENTE códigos
 * del executor v1 — si el servicio renombra uno, `tsc` falla aquí y obliga a
 * alinear spec + piloto (mismo patrón que `src/types/db.assert.ts`).
 */
const sharedInBandAreServiceCodes: readonly ApiTransactionErrorCode[] =
  TELEGRAM_SHARED_IN_BAND_CODES;
void sharedInBandAreServiceCodes;

/** Vocabulario in-band completo del webhook (propios + compartidos, §4). */
export const TELEGRAM_IN_BAND_CODES = [
  ...TELEGRAM_OWNED_IN_BAND_CODES,
  ...TELEGRAM_SHARED_IN_BAND_CODES,
] as const;

export type TelegramInBandCode = (typeof TELEGRAM_IN_BAND_CODES)[number];

// ─────────────────────────────────────────────────────────────────────────────
// 2. Update entrante (payload de TERCERO → loose) y proyección canónica
// ─────────────────────────────────────────────────────────────────────────────

/** Chat de Telegram — mínimo para el allowlist (§2.2). */
export const telegramChatSchema = z.looseObject({
  id: z.number().int(),
  type: z.string().optional(),
});

/**
 * Mensaje admitido: SOLO texto (≤ 500 se verifica al proyectar, §2.2).
 * `message_id` es opcional y SOLO se usa en memoria (C7 lo necesita para
 * editar el mensaje del preview tras la confirmación); JAMÁS se persiste —
 * la proyección canónica (`sanitizedUpdateBodySchema`) no lo incluye.
 */
export const telegramMessageSchema = z.looseObject({
  chat: telegramChatSchema,
  text: z.string().optional(),
  message_id: z.number().int().optional(),
});

/** `callback_query` de los botones Confirmar/Cancelar (§3.4). */
export const telegramCallbackQuerySchema = z.looseObject({
  id: z.string().min(1),
  message: telegramMessageSchema.optional(),
  data: z.string().optional(),
});

/**
 * Envelope de update (§2.2): `update_id` para dedup + `message`/`callback_query`.
 * Otros kinds (`edited_message`, `channel_post`, …) simplemente no aparecen
 * aquí: la proyección los clasifica como `empty_update` y el webhook los
 * ignora sin persistir nada.
 */
export const telegramUpdateSchema = z.looseObject({
  update_id: z.number().int().nonnegative(),
  message: telegramMessageSchema.optional(),
  callback_query: telegramCallbackQuerySchema.optional(),
});

export type IncomingTelegramUpdate = z.infer<typeof telegramUpdateSchema>;
export type IncomingTelegramMessage = z.infer<typeof telegramMessageSchema>;
export type IncomingTelegramCallbackQuery = z.infer<typeof telegramCallbackQuerySchema>;
export type IncomingTelegramChat = z.infer<typeof telegramChatSchema>;

/**
 * **Payload canónico persistido** del update: el JSON saneado que guarda
 * `TelegramUpdate.body` (§6.6 — texto ≤ 500, sin metadata sensible: nada de
 * nombres de usuario, first_name ni ids de Telegram que no sean el chatId
 * allowlisted ya hasheado en el cubeto).
 */
export const sanitizedUpdateBodySchema = z.strictObject({
  updateId: z.number().int().nonnegative(),
  kind: z.enum(['message', 'callback_query']),
  chatId: z.string().min(1),
  text: z.string().max(TELEGRAM_LIMITS.messageTextMaxChars).optional(),
  callbackId: z.string().min(1).optional(),
});

export type SanitizedUpdateBody = z.infer<typeof sanitizedUpdateBodySchema>;

/**
 * Proyección total del update validado a su payload canónico. Siempre
 * termina: los motivos son agotativos y el webhook los mapea a su camino
 * in-band (`text_too_long` es además un código propio de §4).
 *
 * - `empty_update`: sin `message` ni `callback_query` (kinds no admitidos).
 * - `missing_chat`: no hay chat del que verificar allowlist.
 * - `text_too_long`: el texto excede 500 — se responde in-band y NO se
 *   persiste el texto (§6.6 guarda texto ≤ 500).
 */
export type SanitizedUpdateProjection =
  | { ok: true; body: SanitizedUpdateBody }
  | { ok: false; reason: 'empty_update' | 'missing_chat' | 'text_too_long' };

/**
 * Proyecta un update YA VALIDADO por `telegramUpdateSchema`. Si llegaran
 * `message` y `callback_query` juntos (Telegram no lo hace), gana el
 * callback: es el camino accionable y la decisión es determinista.
 */
export function projectSanitizedUpdate(
  update: IncomingTelegramUpdate
): SanitizedUpdateProjection {
  const callback = update.callback_query;
  if (callback) {
    const chatId = callback.message?.chat.id;
    if (typeof chatId !== 'number') {
      return { ok: false, reason: 'missing_chat' };
    }
    return {
      ok: true,
      body: {
        updateId: update.update_id,
        kind: 'callback_query',
        chatId: String(chatId),
        callbackId: callback.id,
      },
    };
  }

  const message = update.message;
  if (message) {
    const text = message.text;
    if (text !== undefined && text.length > TELEGRAM_LIMITS.messageTextMaxChars) {
      return { ok: false, reason: 'text_too_long' };
    }
    return {
      ok: true,
      body: {
        updateId: update.update_id,
        kind: 'message',
        chatId: String(message.chat.id),
        ...(text !== undefined ? { text } : {}),
      },
    };
  }

  return { ok: false, reason: 'empty_update' };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. DraftProposal (§2.3/§3.3) — unión draft | clarification | unsupported
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `occurredOn` con FORMA `YYYY-MM-DD` (§3.3). La validez de CALENDARIO real
 * (p. ej. `2026-02-30`) es una regla determinista del validador del draft
 * (C4) — aquí solo se fija la forma del wire.
 */
const OCCURRED_ON_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Categoría del borrador (§3.3). `existing` es un id de categoría propia o
 * global estricta (la disponibilidad la verifica el validador determinista y
 * el executor re-lee estrictamente con el client, §6.5).
 */
export const draftCategoryRefSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('existing'),
    categoryId: z.string().min(1),
  }),
  z.strictObject({
    mode: z.literal('create'),
    name: z.string().min(1).max(TELEGRAM_LIMITS.draftCategoryNameMaxChars),
  }),
]);

export type DraftCategoryRef = z.infer<typeof draftCategoryRefSchema>;

/**
 * **Payload canónico persistido** del borrador (§3.3): el JSON validado que
 * guarda `TelegramDraft.payload` (§6.6). Sin `kind` — la fila ya implica que
 * es un draft.
 *
 * Reglas de FORMA aquí; reglas DETERMINISTAS en el validador (C4):
 * - `amount` es número (zod rechaza NaN; JSON no transporta ±Infinity).
 *   El `> 0 finito` es regla determinista (`invalid_amount`), igual que la
 *   capa MCP — los schemas validan forma, no negocio.
 * - `currency` es el par del piloto (§1: solo DOP/USD, subconjunto del
 *   `CurrencyCode` canónico de `src/lib/finzen/domain.ts` — no se copia el
 *   guard).
 * - `direction` fija la doble entrada en el executor (expense/income).
 * - Calendario real de `occurredOn` ⇒ `invalid_date` (C4).
 * - Dirección ↔ `direction` de la categoría existente ⇒ `category_not_found`
 *   (C4); el executor NUNCA fuerza el direction (§6.5).
 */
export const draftProposalDataSchema = z.strictObject({
  direction: z.enum(['expense', 'income']),
  amount: z.number(),
  currency: z.enum(['DOP', 'USD']),
  accountId: z.string().min(1),
  category: draftCategoryRefSchema,
  occurredOn: z.string().regex(OCCURRED_ON_PATTERN),
  description: z.string().max(TELEGRAM_LIMITS.draftDescriptionMaxChars),
});

export type DraftProposalData = z.infer<typeof draftProposalDataSchema>;

/**
 * Unión que el modelo entrega por `propose_transaction_draft` (§2.3):
 * - `draft`: propuesta estructurada (se valida determinista y, si pasa, se
 *   persiste `DraftProposalData` — §3.3). NUNCA escribe por sí misma.
 * - `clarification`: falta un dato — el bot pregunta, no persiste nada.
 * - `unsupported`: la petición cae fuera del piloto (transferencias,
 *   consultas, borrados…, §1) — el bot lo informa sin ofrecer simulacros.
 *
 * Sin `confidence`: ni el modelo la emite ni la app la inventa (§6.3).
 */
export const draftProposalSchema = z.discriminatedUnion('kind', [
  draftProposalDataSchema.extend({ kind: z.literal('draft') }),
  z.strictObject({
    kind: z.literal('clarification'),
    question: z.string().min(1).max(TELEGRAM_LIMITS.messageTextMaxChars),
  }),
  z.strictObject({
    kind: z.literal('unsupported'),
    reason: z.string().min(1).max(TELEGRAM_LIMITS.messageTextMaxChars),
  }),
]);

export type DraftProposal = z.infer<typeof draftProposalSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 4. callback_data seguro (§3.3)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Prefijo del `callback_data` (§3.3). La spec literaliza el de CONFIRMACIÓN;
 * el de CANCELACIÓN comparte prefijo con un verbo explícito — dos botones no
 * pueden enviar el mismo `callback_data` (la Bot API no permitiría
 * distinguirlos):
 * - Confirmar: `draft:<draftId>`
 * - Cancelar:  `draft:cancel:<draftId>`
 */
export const DRAFT_CALLBACK_PREFIX = 'draft:';

/** Id de draft propio (cuid de Prisma: minúsculas + dígitos). */
export const DRAFT_ID_PATTERN = /^[a-z0-9]{6,40}$/;

export type DraftCallbackAction = 'confirm' | 'cancel';

export type CallbackDataParseResult =
  | { ok: true; action: DraftCallbackAction; draftId: string }
  | { ok: false; reason: 'invalid_format' | 'too_long' };

/**
 * Construye el `callback_data` de un botón. Lanza (error de programación,
 * mensaje sano sin el id) si el draftId no cumple el patrón propio: el
 * resultado SIEMPRE cabe en los 64 bytes de la Bot API.
 */
export function buildDraftCallbackData(
  draftId: string,
  action: DraftCallbackAction
): string {
  if (!DRAFT_ID_PATTERN.test(draftId)) {
    throw new TypeError('Invalid draft id for callback data');
  }
  return action === 'confirm'
    ? `${DRAFT_CALLBACK_PREFIX}${draftId}`
    : `${DRAFT_CALLBACK_PREFIX}cancel:${draftId}`;
}

/**
 * Valida `callback_data` entrante. El orden es determinista: primero el
 * límite de 64 BYTES (`too_long`), luego el formato. Cualquier dato que no
 * sea exactamente `draft:<id>` o `draft:cancel:<id>` se rechaza — el charset
 * acotado impide inyectar verbos o payloads arbitrarios.
 */
export function parseCallbackData(data: string | null | undefined): CallbackDataParseResult {
  if (typeof data !== 'string' || data.length === 0) {
    return { ok: false, reason: 'invalid_format' };
  }
  if (Buffer.byteLength(data, 'utf8') > TELEGRAM_LIMITS.callbackDataMaxBytes) {
    return { ok: false, reason: 'too_long' };
  }
  if (!data.startsWith(DRAFT_CALLBACK_PREFIX)) {
    return { ok: false, reason: 'invalid_format' };
  }
  const rest = data.slice(DRAFT_CALLBACK_PREFIX.length);
  const isCancel = rest.startsWith('cancel:');
  const draftId = isCancel ? rest.slice('cancel:'.length) : rest;
  if (!DRAFT_ID_PATTERN.test(draftId)) {
    return { ok: false, reason: 'invalid_format' };
  }
  return { ok: true, action: isCancel ? 'cancel' : 'confirm', draftId };
}

// ─────────────────────────────────────────────────────────────────────────────
// 6a. Bot API de Telegram (§2.2) — cuerpos que enviamos (strict) y respuesta
// ─────────────────────────────────────────────────────────────────────────────

/** Botón de teclado inline: solo texto + callback_data (≤ 64 bytes, Bot API). */
export const telegramInlineKeyboardButtonSchema = z.strictObject({
  text: z.string().min(1),
  callback_data: z.string().min(1).max(TELEGRAM_LIMITS.callbackDataMaxBytes),
});

export type TelegramInlineKeyboardButton = z.infer<typeof telegramInlineKeyboardButtonSchema>;

/**
 * Teclado inline mínimo para el preview (§3.3). Más estricto que la Bot API
 * (que admite 100 filas): el piloto solo necesita una fila de dos botones.
 */
export const telegramInlineKeyboardMarkupSchema = z.strictObject({
  inline_keyboard: z.array(z.array(telegramInlineKeyboardButtonSchema).min(1).max(8)).min(1),
});

export type TelegramInlineKeyboardMarkup = z.infer<typeof telegramInlineKeyboardMarkupSchema>;

/** `sendMessage` — chatId como string (así vive en `TelegramConnection`). */
export const telegramSendMessageRequestSchema = z.strictObject({
  chat_id: z.string().min(1),
  text: z.string().min(1),
  reply_markup: telegramInlineKeyboardMarkupSchema.optional(),
});

export type TelegramSendMessageRequest = z.infer<typeof telegramSendMessageRequestSchema>;

/**
 * `editMessageText` (C7 — aditivo): tras la confirmación/cancelación (§3.4)
 * el webhook EDITA el mensaje del preview para reemplazarlo por el resultado.
 * Sin `reply_markup` el mensaje queda sin botones (el borrador ya está usado:
 * re-tocar el botón viejo responde `draft_already_used`, §6.2 — la seguridad
 * NUNCA depende de que la edición llegue).
 */
export const telegramEditMessageTextRequestSchema = z.strictObject({
  chat_id: z.string().min(1),
  message_id: z.number().int(),
  text: z.string().min(1),
  reply_markup: telegramInlineKeyboardMarkupSchema.optional(),
});

export type TelegramEditMessageTextRequest = z.infer<typeof telegramEditMessageTextRequestSchema>;

/** `answerCallbackQuery` — acuse del botón (quita el "cargando" del cliente). */
export const telegramAnswerCallbackQueryRequestSchema = z.strictObject({
  callback_query_id: z.string().min(1),
  text: z.string().min(1).optional(),
});

export type TelegramAnswerCallbackQueryRequest = z.infer<
  typeof telegramAnswerCallbackQueryRequestSchema
>;

/** Respuesta de la Bot API (tercero → loose): solo nos interesa `ok`. */
export const telegramBotApiResponseSchema = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.number().optional(),
  description: z.string().optional(),
});

export type TelegramBotApiResponse = z.infer<typeof telegramBotApiResponseSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 6b. Runtime LLM OpenAI-compatible (§2.2/§2.3)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Las ÚNICAS 3 tools expuestas al modelo — todas READ-ONLY (§2.3). Cualquier
 * otro nombre (tool desconocida O de escritura, p. ej. `record_expense`) es
 * `unknown_tool` ⇒ el webhook responde in-band `llm_invalid_tool`.
 */
export const LLM_TOOL_NAMES = [
  'list_accounts',
  'list_categories',
  'propose_transaction_draft',
] as const;

export type LlmToolName = (typeof LLM_TOOL_NAMES)[number];

/** Guard total: ¿es una de las 3 tools read-only del piloto? */
export function isLlmToolName(value: unknown): value is LlmToolName {
  return (
    typeof value === 'string' &&
    (LLM_TOOL_NAMES as readonly string[]).includes(value)
  );
}

/** Definición de tool (JSON Schema) que se envía en `tools`. */
export const llmToolDefinitionSchema = z.strictObject({
  type: z.literal('function'),
  function: z.strictObject({
    name: z.string().min(1),
    description: z.string().min(1),
    parameters: z.record(z.string(), z.unknown()),
  }),
});

export type LlmToolDefinition = z.infer<typeof llmToolDefinitionSchema>;

/**
 * Tool-call que NOSOTROS devolvemos al LLM en el historial (strict: es un
 * cuerpo propio).
 */
export const llmToolCallRequestSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.strictObject({
    name: z.string().min(1),
    arguments: z.string(),
  }),
});

export type LlmToolCallRequest = z.infer<typeof llmToolCallRequestSchema>;

/** Mensaje del historial que NOSOTROS enviamos (strict). */
export const llmChatMessageSchema = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('system'), content: z.string() }),
  z.strictObject({ role: z.literal('user'), content: z.string() }),
  z.strictObject({
    role: z.literal('assistant'),
    content: z.string().nullable().optional(),
    tool_calls: z.array(llmToolCallRequestSchema).optional(),
  }),
  z.strictObject({
    role: z.literal('tool'),
    content: z.string(),
    tool_call_id: z.string().min(1),
  }),
]);

export type LlmChatMessage = z.infer<typeof llmChatMessageSchema>;

/**
 * Petición de chat completions (cuerpo PROPIO → strict). `stream` está
 * clavado a `false`: el piloto no consume streaming (spec §2.2 — `fetch` +
 * `zod`, respuesta one-shot).
 */
export const llmChatCompletionRequestSchema = z.strictObject({
  model: z.string().min(1),
  messages: z.array(llmChatMessageSchema).min(1),
  tools: z.array(llmToolDefinitionSchema).optional(),
  tool_choice: z.literal('auto').optional(),
  stream: z.literal(false),
});

export type LlmChatCompletionRequest = z.infer<typeof llmChatCompletionRequestSchema>;

/** Tool-call DENTRO de la respuesta del LLM (tercero → loose). */
export const llmToolCallResponseSchema = z.looseObject({
  id: z.string().min(1),
  type: z.string().optional(),
  function: z.looseObject({
    name: z.string().min(1),
    arguments: z.string().optional(),
  }),
});

export type LlmToolCallResponse = z.infer<typeof llmToolCallResponseSchema>;

/** Respuesta del endpoint OpenAI-compatible (tercero → loose). */
export const llmChatCompletionResponseSchema = z.looseObject({
  id: z.string().optional(),
  model: z.string().optional(),
  // Sin `.min(1)`: un 2xx con `choices: []` se clasifica como `empty_choices`
  // en el cliente (motivo más preciso que un `invalid_response` genérico).
  choices: z.array(
    z.looseObject({
      index: z.number().optional(),
      finish_reason: z.string().nullable().optional(),
      message: z.looseObject({
        role: z.string().optional(),
        content: z.string().nullable().optional(),
        tool_calls: z.array(llmToolCallResponseSchema).optional(),
      }),
    })
  ),
  usage: z
    .looseObject({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .optional(),
});

export type LlmChatCompletionResponse = z.infer<typeof llmChatCompletionResponseSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// Tool-calls del LLM: parseo y guard read-only (§2.3/§6.3)
// ─────────────────────────────────────────────────────────────────────────────

/** Resultado de validar una tool-call del modelo. */
export type ParsedLlmToolCall =
  | { ok: true; tool: 'list_accounts' | 'list_categories' }
  | { ok: true; tool: 'propose_transaction_draft'; proposal: DraftProposal }
  | {
      ok: false;
      reason: 'unknown_tool' | 'unparseable_arguments' | 'invalid_arguments';
    };

/**
 * Normaliza el campo `arguments` de la tool-call: varios endpoints
 * OpenAI-compatible lo omiten o lo envían vacío para tools sin argumentos.
 * Vacío ⇒ `'{}'` (objeto vacío canónico).
 */
function normalizeArgsJson(argumentsJson: string | null | undefined): string {
  if (typeof argumentsJson !== 'string' || argumentsJson.trim().length === 0) {
    return '{}';
  }
  return argumentsJson;
}

/**
 * Valida una tool-call del modelo contra el contrato (§2.3):
 * - nombre fuera de las 3 read-only (desconocida O de escritura) ⇒
 *   `unknown_tool` — el webhook lo traduce a `llm_invalid_tool`;
 * - `arguments` que no es JSON ⇒ `unparseable_arguments`;
 * - JSON que no cumple el schema del draft / forma vacía ⇒ `invalid_arguments`.
 *
 * El TEXTO del modelo es DATOS: los motivos no incluyen el contenido.
 */
export function parseLlmToolCall(
  name: string,
  argumentsJson: string | null | undefined
): ParsedLlmToolCall {
  if (!isLlmToolName(name)) {
    return { ok: false, reason: 'unknown_tool' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(normalizeArgsJson(argumentsJson));
  } catch {
    return { ok: false, reason: 'unparseable_arguments' };
  }

  if (name === 'propose_transaction_draft') {
    const result = draftProposalSchema.safeParse(parsed);
    if (!result.success) {
      return { ok: false, reason: 'invalid_arguments' };
    }
    return { ok: true, tool: name, proposal: result.data };
  }

  // list_accounts / list_categories: sin argumentos — cualquier campo extra
  // se rechaza (strictObject vacío).
  const result = z.strictObject({}).safeParse(parsed);
  if (!result.success) {
    return { ok: false, reason: 'invalid_arguments' };
  }
  return { ok: true, tool: name };
}
