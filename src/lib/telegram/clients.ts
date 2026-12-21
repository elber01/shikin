/**
 * Clientes externos inyectables del piloto Telegram (Incremento C3 — base).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` (§2.2 webhook/LLM, §2.3 tools,
 * §6.3 runtime LLM). DOS clientes, el mismo patrón:
 *
 * - **Bot API de Telegram** (`sendTelegramMessage`, `answerTelegramCallbackQuery`):
 *   las respuestas in-band del bot (preview con botones, acuses de callback).
 * - **Endpoint OpenAI-compatible** (`llmChatCompletion`): el runtime LLM del
 *   piloto — `fetch` nativo + `zod`, CERO dependencias nuevas (§1).
 *
 * Garantías transversales:
 * - **Red inyectable:** todo cliente acepta `fetchImpl` — los tests NUNCA
 *   tocan la red (usan fakes que respetan `AbortSignal`).
 * - **Timeout con `AbortController`:** cada llamada aborta sola a los
 *   `timeoutMs`; el resultado clasifica `timeout` (nuestro reloj) distinto
 *   de `network_error` (fallo del transporte).
 * - **Sin streaming:** `stream: false` va clavado en el contrato
 *   (`llmChatCompletionRequestSchema`); la respuesta es one-shot.
 * - **Respuestas validadas con zod:** un cuerpo que no cumple el schema
 *   ⇒ `invalid_response` (nunca se confía en el tercero).
 * - **Errores saneados:** los outcomes SOLO llevan `{ ok, reason, status?,
 *   errorName? }` — jamás el body, la URL ni el mensaje crudo del error
 *   (la URL del Bot API CONTIENE el token: `/bot<token>/<método>`; el
 *   mensaje de un fallo de red puede ecoarla). Este módulo no loguea nada.
 * - **Cuerpos propios validados ANTES de salir:** una petición mal compuesta
 *   lanza `TypeError` (error de programación, mensaje sano) sin abrir red.
 */

import {
  TELEGRAM_LIMITS,
  llmChatCompletionRequestSchema,
  llmChatCompletionResponseSchema,
  telegramAnswerCallbackQueryRequestSchema,
  telegramBotApiResponseSchema,
  telegramEditMessageTextRequestSchema,
  telegramSendMessageRequestSchema,
  type LlmChatCompletionRequest,
  type TelegramAnswerCallbackQueryRequest,
  type TelegramEditMessageTextRequest,
  type TelegramSendMessageRequest,
} from '@/lib/telegram/contracts';

// ─────────────────────────────────────────────────────────────────────────────
// Transporte común
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Firma mínima de `fetch` que los clientes aceptan. `input` es `string`
 * (estos clientes SOLO construyen URLs string); el `fetch` global la cumple.
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Base de la Bot API (el token va en el PATH — nunca en query ni log). */
export const TELEGRAM_BOT_API_BASE = 'https://api.telegram.org';

/**
 * Timeout por defecto de una llamada al Bot API. No es un límite de la spec:
 * es un techo prudencial de transporte (el webhook nunca debe colgar por el
 * Bot API); el presupuesto de 12 s es SOLO del runtime LLM (§6.3).
 */
export const DEFAULT_BOT_API_TIMEOUT_MS = 10_000;

/**
 * Timeout por defecto del LLM: el presupuesto TOTAL de §6.3. El orquestador
 * (C4) pasa el tiempo RESTANTE de su deadline en cada ronda.
 */
export const DEFAULT_LLM_TIMEOUT_MS = TELEGRAM_LIMITS.llmBudgetMs;

/** Motivos de fallo de transporte, agotativos y SANEADOS. */
export type TransportFailureReason =
  | 'http_error' // status fuera de 2xx
  | 'network_error' // fetch rechazó (sin ser nuestro timeout)
  | 'timeout' // NUESTRO AbortController venció
  | 'invalid_response'; // 2xx con cuerpo no parseable / no conforme al schema

/** Outcome de transporte sin nada sensible: seguro de serializar y loguear. */
export interface TransportFailure {
  ok: false;
  reason: TransportFailureReason;
  /** Status HTTP cuando existió respuesta (número — nada de texto del body). */
  status?: number;
  /** `error.name` del rechazo (p. ej. `TypeError`) — jamás su `message`. */
  errorName?: string;
}

interface PostJsonArgs {
  url: string;
  body: unknown;
  headers: Record<string, string>;
  timeoutMs: number;
  fetchImpl: FetchLike;
}

type PostJsonOutcome =
  | { ok: true; status: number; body: unknown }
  | TransportFailure;

/**
 * POST JSON único con timeout propio. Jamás registra nada: la URL del Bot API
 * lleva el token y el body del LLM lleva el texto del usuario — ambos viven
 * solo dentro de la llamada.
 */
async function postJson(args: PostJsonArgs): Promise<PostJsonOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, args.timeoutMs);

  try {
    const response = await args.fetchImpl(args.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...args.headers },
      body: JSON.stringify(args.body),
      signal: controller.signal,
    });

    const status = response.status;
    if (status < 200 || status > 299) {
      return { ok: false, reason: 'http_error', status };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { ok: false, reason: 'invalid_response', status };
    }
    return { ok: true, status, body };
  } catch (error) {
    if (timedOut) {
      return { ok: false, reason: 'timeout' };
    }
    return {
      ok: false,
      reason: 'network_error',
      errorName: error instanceof Error ? error.name : 'UnknownError',
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Lanza `TypeError` con mensaje SANO si el cuerpo propio no cumple su schema. */
function assertValidRequest(
  schema: { safeParse(value: unknown): { success: boolean } },
  value: unknown,
  what: string
): void {
  if (!schema.safeParse(value).success) {
    throw new TypeError(`Invalid ${what} request`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cliente del Bot API de Telegram (§2.2 — respuestas in-band del bot)
// ─────────────────────────────────────────────────────────────────────────────

export interface TelegramBotClientConfig {
  /** Token del bot — va SOLO en el path de la URL; jamás en outcomes/logs. */
  botToken: string;
  /** Base de la Bot API (default `TELEGRAM_BOT_API_BASE`). */
  apiBase?: string;
  /** Red inyectable; default `fetch` global (los tests SIEMPRE la inyectan). */
  fetchImpl?: FetchLike;
  /** Timeout en ms (default `DEFAULT_BOT_API_TIMEOUT_MS`). */
  timeoutMs?: number;
}

/** Motivos del Bot API: los de transporte + `api_error` (2xx con `ok:false`). */
export type TelegramBotApiFailureReason = TransportFailureReason | 'api_error';

export type TelegramBotApiOutcome =
  | { ok: true; status: number }
  | {
      ok: false;
      reason: TelegramBotApiFailureReason;
      status?: number;
      errorName?: string;
      /** `error_code` numérico del protocolo Telegram (nada de su texto). */
      apiErrorCode?: number;
    };

function botApiUrl(config: TelegramBotClientConfig, method: string): string {
  const base = (config.apiBase ?? TELEGRAM_BOT_API_BASE).replace(/\/+$/, '');
  return `${base}/bot${config.botToken}/${method}`;
}

/**
 * Envía el POST al Bot API y clasifica el resultado. La validación del
 * cuerpo (schema de la Bot API) se decide AQUÍ dentro para que ambos métodos
 * compartan la clasificación.
 */
async function callBotApi(
  config: TelegramBotClientConfig,
  method: string,
  body: unknown
): Promise<TelegramBotApiOutcome> {
  const outcome = await postJson({
    url: botApiUrl(config, method),
    body,
    headers: {},
    timeoutMs: config.timeoutMs ?? DEFAULT_BOT_API_TIMEOUT_MS,
    fetchImpl: config.fetchImpl ?? fetch,
  });

  if (!outcome.ok) {
    return outcome;
  }

  const parsed = telegramBotApiResponseSchema.safeParse(outcome.body);
  if (!parsed.success) {
    return { ok: false, reason: 'invalid_response', status: outcome.status };
  }
  if (!parsed.data.ok) {
    return {
      ok: false,
      reason: 'api_error',
      status: outcome.status,
      apiErrorCode: parsed.data.error_code,
    };
  }
  return { ok: true, status: outcome.status };
}

/**
 * `sendMessage` — el texto del bot (preview, errores in-band, preguntas de
 * clarificación). El body se valida con el contrato ANTES de abrir red.
 */
export async function sendTelegramMessage(
  config: TelegramBotClientConfig,
  request: TelegramSendMessageRequest
): Promise<TelegramBotApiOutcome> {
  assertValidRequest(telegramSendMessageRequestSchema, request, 'sendMessage');
  return callBotApi(config, 'sendMessage', request);
}

/**
 * `editMessageText` (C7 — aditivo, §3.4): reemplaza el texto del mensaje del
 * preview tras la confirmación/cancelación. Mismo contrato de saneo que
 * `sendMessage`: body validado ANTES de abrir red; el outcome no lleva URL ni
 * body (la URL contiene el token).
 */
export async function editTelegramMessage(
  config: TelegramBotClientConfig,
  request: TelegramEditMessageTextRequest
): Promise<TelegramBotApiOutcome> {
  assertValidRequest(telegramEditMessageTextRequestSchema, request, 'editMessageText');
  return callBotApi(config, 'editMessageText', request);
}

/**
 * `answerCallbackQuery` — acusa el tap de Confirmar/Cancelar para que el
 * cliente de Telegram deje de mostrar "cargando".
 */
export async function answerTelegramCallbackQuery(
  config: TelegramBotClientConfig,
  request: TelegramAnswerCallbackQueryRequest
): Promise<TelegramBotApiOutcome> {
  assertValidRequest(telegramAnswerCallbackQueryRequestSchema, request, 'answerCallbackQuery');
  return callBotApi(config, 'answerCallbackQuery', request);
}

// ─────────────────────────────────────────────────────────────────────────────
// Cliente LLM OpenAI-compatible (§2.2/§6.3)
// ─────────────────────────────────────────────────────────────────────────────

export interface LlmClientConfig {
  /** Base del endpoint (incluye la versión del provider, p. ej. `/v1`). */
  baseUrl: string;
  /** API key — va SOLO en el header `Authorization`; jamás en outcomes/logs. */
  apiKey: string;
  model: string;
  /** Red inyectable; default `fetch` global (los tests SIEMPRE la inyectan). */
  fetchImpl?: FetchLike;
  /** Timeout en ms (default `DEFAULT_LLM_TIMEOUT_MS` = presupuesto §6.3). */
  timeoutMs?: number;
}

/** Tool-call normalizada para el orquestador (raw `arguments` sin parsear). */
export interface LlmNormalizedToolCall {
  id: string;
  name: string;
  /** JSON en crudo — se valida con `parseLlmToolCall` (contratos). */
  argumentsJson: string;
}

/** Mensaje assistant normalizado: lo único que el orquestador necesita. */
export interface LlmAssistantMessage {
  content: string | null;
  toolCalls: LlmNormalizedToolCall[];
  finishReason: string | null;
}

/** Motivos del cliente LLM: los de transporte + `empty_choices`. */
export type LlmChatCompletionFailureReason = TransportFailureReason | 'empty_choices';

export type LlmChatCompletionOutcome =
  | { ok: true; status: number; message: LlmAssistantMessage }
  | {
      ok: false;
      reason: LlmChatCompletionFailureReason;
      status?: number;
      errorName?: string;
    };

/**
 * POST `/chat/completions` (una ronda del orquestador, §6.3).
 *
 * - `stream: false` clavado por contrato (sin streaming).
 * - La respuesta se valida con zod y se NORMALIZA: `choices[0].message` →
 *   `{ content, toolCalls, finishReason }` — el `arguments` ausente/vacío de
 *   algunos endpoints se normaliza a `'{}'` (convención OpenAI para tools
 *   sin argumentos).
 * - `empty_choices`: 2xx sin choices utilizables — motivo propio, sin body.
 */
export async function llmChatCompletion(
  config: LlmClientConfig,
  request: LlmChatCompletionRequest
): Promise<LlmChatCompletionOutcome> {
  assertValidRequest(llmChatCompletionRequestSchema, request, 'chat completions');

  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const outcome = await postJson({
    url,
    body: request,
    headers: { authorization: `Bearer ${config.apiKey}` },
    timeoutMs: config.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS,
    fetchImpl: config.fetchImpl ?? fetch,
  });

  if (!outcome.ok) {
    return outcome;
  }

  const parsed = llmChatCompletionResponseSchema.safeParse(outcome.body);
  if (!parsed.success) {
    return { ok: false, reason: 'invalid_response', status: outcome.status };
  }

  const choice = parsed.data.choices[0];
  if (!choice) {
    return { ok: false, reason: 'empty_choices', status: outcome.status };
  }

  const rawMessage = choice.message;
  const toolCalls = (rawMessage.tool_calls ?? []).map((call) => ({
    id: call.id,
    name: call.function.name,
    argumentsJson:
      typeof call.function.arguments === 'string' && call.function.arguments.trim().length > 0
        ? call.function.arguments
        : '{}',
  }));

  return {
    ok: true,
    status: outcome.status,
    message: {
      content: typeof rawMessage.content === 'string' ? rawMessage.content : null,
      toolCalls,
      finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    },
  };
}
