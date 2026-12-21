import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BOT_API_TIMEOUT_MS,
  DEFAULT_LLM_TIMEOUT_MS,
  TELEGRAM_BOT_API_BASE,
  answerTelegramCallbackQuery,
  llmChatCompletion,
  sendTelegramMessage,
  type FetchLike,
} from '@/lib/telegram/clients';
import {
  TELEGRAM_LIMITS,
  parseLlmToolCall,
  type DraftProposal,
  type LlmChatCompletionRequest,
  type TelegramSendMessageRequest,
} from '@/lib/telegram/contracts';

/**
 * Incremento C3 — clientes inyectables del piloto Telegram con `fetch`
 * FALSO: NINGÚN test toca la red. Cubre respuesta válida/inválida, error
 * HTTP, fallo de red, timeout (AbortController) y SANEO de errores (ni el
 * token, ni la API key, ni el texto financiero aparecen en los outcomes).
 * Spec: `docs/specs/telegram-agent.md` (§2.2/§2.3/§6.3).
 */

const BOT_TOKEN = '123456:BOT-TOKEN-TEST';
const LLM_KEY = 'sk-test-key-not-real';
const USER_TEXT = 'gasto 250 DOP comida';

interface RecordedCall {
  url: string;
  init?: RequestInit;
}

type FetchHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

/** Fetch falso que registra las llamadas y devuelve lo que dicte el handler. */
function fakeFetch(
  handler: FetchHandler,
  calls: RecordedCall[] = []
): FetchLike {
  return async (url, init) => {
    calls.push({ url, init });
    return await handler(url, init);
  };
}

/** Respuesta JSON canónica. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Fetch que NUNCA resuelve: solo se rinde cuando el AbortController aborta. */
function hangingFetch(): FetchLike {
  return (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    });
}

/** Fetch que rechaza en seco (fallo de red / DNS). */
function rejectingFetch(error: Error): FetchLike {
  return async () => {
    throw error;
  };
}

const BOT_CONFIG = { botToken: BOT_TOKEN };
const LLM_CONFIG = {
  baseUrl: 'https://llm.example.invalid/v1',
  apiKey: LLM_KEY,
  model: 'test-model',
};

const VALID_SEND: TelegramSendMessageRequest = {
  chat_id: '42',
  text: 'Gasto registrado: 250,00 DOP',
};

// ─────────────────────────────────────────────────────────────────────────────
// Bot API — sendMessage
// ─────────────────────────────────────────────────────────────────────────────

describe('sendTelegramMessage (Bot API)', () => {
  it('respuesta ok:true ⇒ ok con status; POST a /bot<token>/sendMessage', async () => {
    const calls: RecordedCall[] = [];
    const outcome = await sendTelegramMessage(
      { ...BOT_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ ok: true, result: {} }), calls) },
      VALID_SEND
    );

    expect(outcome).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('la llamada debió registrarse');
    expect(call.url).toBe(`${TELEGRAM_BOT_API_BASE}/bot${BOT_TOKEN}/sendMessage`);
    expect(call.init?.method).toBe('POST');
    expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(call.init?.body)) as Record<string, unknown>;
    expect(body).toEqual({ chat_id: '42', text: VALID_SEND.text });
  });

  it('apiBase personalizado respeta el formato /bot<token>/<método>', async () => {
    const calls: RecordedCall[] = [];
    await sendTelegramMessage(
      {
        ...BOT_CONFIG,
        apiBase: 'https://bot-proxy.example.invalid/',
        fetchImpl: fakeFetch(() => jsonResponse({ ok: true }), calls),
      },
      VALID_SEND
    );
    const call = calls[0];
    if (!call) throw new Error('la llamada debió registrarse');
    expect(call.url).toBe(`https://bot-proxy.example.invalid/bot${BOT_TOKEN}/sendMessage`);
  });

  it('2xx con ok:false ⇒ api_error con error_code numérico (sin el description)', async () => {
    const outcome = await sendTelegramMessage(
      {
        ...BOT_CONFIG,
        fetchImpl: fakeFetch(() =>
          jsonResponse({ ok: false, error_code: 429, description: 'Too Many Requests: súper detalle' })
        ),
      },
      VALID_SEND
    );
    expect(outcome).toEqual({
      ok: false,
      reason: 'api_error',
      status: 200,
      apiErrorCode: 429,
    });
    expect(JSON.stringify(outcome)).not.toContain('Too Many Requests');
  });

  it('status no-2xx ⇒ http_error (solo status, sin body)', async () => {
    const outcome = await sendTelegramMessage(
      { ...BOT_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ ok: false }, 502)) },
      VALID_SEND
    );
    expect(outcome).toEqual({ ok: false, reason: 'http_error', status: 502 });
  });

  it('2xx con cuerpo no-JSON ⇒ invalid_response', async () => {
    const outcome = await sendTelegramMessage(
      {
        ...BOT_CONFIG,
        fetchImpl: fakeFetch(() => new Response('esto no es json', { status: 200 })),
      },
      VALID_SEND
    );
    expect(outcome).toEqual({ ok: false, reason: 'invalid_response', status: 200 });
  });

  it('2xx con JSON que incumple el schema (sin ok) ⇒ invalid_response', async () => {
    const outcome = await sendTelegramMessage(
      { ...BOT_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ raro: true })) },
      VALID_SEND
    );
    expect(outcome).toEqual({ ok: false, reason: 'invalid_response', status: 200 });
  });

  it('fallo de red ⇒ network_error con SOLO error.name (sin el message)', async () => {
    const outcome = await sendTelegramMessage(
      { ...BOT_CONFIG, fetchImpl: rejectingFetch(new TypeError('getaddrinfo EAI_AGALL fishy')) },
      VALID_SEND
    );
    expect(outcome).toEqual({ ok: false, reason: 'network_error', errorName: 'TypeError' });
  });

  it('timeout ⇒ AbortController aborta y clasifica timeout (no network_error)', async () => {
    const outcome = await sendTelegramMessage(
      { ...BOT_CONFIG, fetchImpl: hangingFetch(), timeoutMs: 25 },
      VALID_SEND
    );
    expect(outcome).toEqual({ ok: false, reason: 'timeout' });
  });

  it('petición mal compuesta ⇒ TypeError ANTES de abrir red (mensaje sano)', async () => {
    const calls: RecordedCall[] = [];
    const malformed = { chat_id: 42, text: USER_TEXT } as unknown as TelegramSendMessageRequest;
    await expect(
      sendTelegramMessage({ ...BOT_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ ok: true }), calls) }, malformed)
    ).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('el outcome jamás contiene el token ni el texto del bot', async () => {
    const outcome = await sendTelegramMessage(
      { ...BOT_CONFIG, fetchImpl: rejectingFetch(new TypeError('boom')) },
      VALID_SEND
    );
    const serialized = JSON.stringify(outcome);
    expect(serialized).not.toContain(BOT_TOKEN);
    expect(serialized).not.toContain(VALID_SEND.text);
  });

  it('timeout por defecto del Bot API: 10 s (techo de transporte, no de la spec)', () => {
    expect(DEFAULT_BOT_API_TIMEOUT_MS).toBe(10_000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Bot API — answerCallbackQuery
// ─────────────────────────────────────────────────────────────────────────────

describe('answerTelegramCallbackQuery (Bot API)', () => {
  it('acusa el callback con callback_query_id', async () => {
    const calls: RecordedCall[] = [];
    const outcome = await answerTelegramCallbackQuery(
      { ...BOT_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ ok: true, result: true }), calls) },
      { callback_query_id: 'cb-1' }
    );
    expect(outcome).toEqual({ ok: true, status: 200 });
    const call = calls[0];
    if (!call) throw new Error('la llamada debió registrarse');
    expect(call.url).toBe(`${TELEGRAM_BOT_API_BASE}/bot${BOT_TOKEN}/answerCallbackQuery`);
    const body = JSON.parse(String(call.init?.body)) as Record<string, unknown>;
    expect(body).toEqual({ callback_query_id: 'cb-1' });
  });

  it('petición sin callback_query_id ⇒ TypeError sin abrir red', async () => {
    const calls: RecordedCall[] = [];
    const malformed = { text: 'hola' } as unknown as Parameters<
      typeof answerTelegramCallbackQuery
    >[1];
    await expect(
      answerTelegramCallbackQuery(
        { ...BOT_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ ok: true }), calls) },
        malformed
      )
    ).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LLM OpenAI-compatible — chat/completions
// ─────────────────────────────────────────────────────────────────────────────

const VALID_LLM_REQUEST: LlmChatCompletionRequest = {
  model: 'test-model',
  stream: false,
  messages: [
    { role: 'system', content: 'Eres un asistente de gastos.' },
    { role: 'user', content: USER_TEXT },
  ],
};

describe('llmChatCompletion (OpenAI-compatible)', () => {
  it('respuesta con contenido ⇒ mensaje normalizado; POST a <base>/chat/completions', async () => {
    const calls: RecordedCall[] = [];
    const outcome = await llmChatCompletion(
      { ...LLM_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({
          id: 'cmpl-1',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: '¿En qué cuenta?' },
            },
          ],
        }), calls) },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.status).toBe(200);
      expect(outcome.message).toEqual({
        content: '¿En qué cuenta?',
        toolCalls: [],
        finishReason: 'stop',
      });
    }
    const call = calls[0];
    if (!call) throw new Error('la llamada debió registrarse');
    expect(call.url).toBe('https://llm.example.invalid/v1/chat/completions');
    expect(call.init?.method).toBe('POST');
    const headers = new Headers(call.init?.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('authorization')).toBe(`Bearer ${LLM_KEY}`);
    const body = JSON.parse(String(call.init?.body)) as Record<string, unknown>;
    expect(body).toEqual(VALID_LLM_REQUEST);
  });

  it('baseUrl con slash final no duplica la barra del path', async () => {
    const calls: RecordedCall[] = [];
    await llmChatCompletion(
      {
        ...LLM_CONFIG,
        baseUrl: 'https://llm.example.invalid/v1/',
        fetchImpl: fakeFetch(() => jsonResponse({ choices: [{ message: {} }] }), calls),
      },
      VALID_LLM_REQUEST
    );
    const call = calls[0];
    if (!call) throw new Error('la llamada debió registrarse');
    expect(call.url).toBe('https://llm.example.invalid/v1/chat/completions');
  });

  it('tool_calls se normalizan (id, name, argumentsJson en crudo)', async () => {
    const rawArgs = JSON.stringify({ kind: 'draft', direction: 'expense', amount: 250 });
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  { id: 'call-1', type: 'function', function: { name: 'propose_transaction_draft', arguments: rawArgs } },
                ],
              },
            },
          ],
        })),
      },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.message.finishReason).toBe('tool_calls');
      expect(outcome.message.content).toBeNull();
      expect(outcome.message.toolCalls).toEqual([
        { id: 'call-1', name: 'propose_transaction_draft', argumentsJson: rawArgs },
      ]);
    }
  });

  it('arguments ausente o vacío se normaliza a "{}" (tools sin argumentos)', async () => {
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [
            {
              message: {
                tool_calls: [
                  { id: 'call-1', function: { name: 'list_accounts' } },
                  { id: 'call-2', function: { name: 'list_categories', arguments: '' } },
                ],
              },
            },
          ],
        })),
      },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.message.toolCalls).toEqual([
        { id: 'call-1', name: 'list_accounts', argumentsJson: '{}' },
        { id: 'call-2', name: 'list_categories', argumentsJson: '{}' },
      ]);
    }
  });

  it('status no-2xx (429) ⇒ http_error', async () => {
    const outcome = await llmChatCompletion(
      { ...LLM_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ error: 'rate limited' }, 429)) },
      VALID_LLM_REQUEST
    );
    expect(outcome).toEqual({ ok: false, reason: 'http_error', status: 429 });
  });

  it('fallo de red ⇒ network_error con solo error.name', async () => {
    const outcome = await llmChatCompletion(
      { ...LLM_CONFIG, fetchImpl: rejectingFetch(new TypeError('fetch failed')) },
      VALID_LLM_REQUEST
    );
    expect(outcome).toEqual({ ok: false, reason: 'network_error', errorName: 'TypeError' });
  });

  it('timeout del AbortController ⇒ timeout', async () => {
    const outcome = await llmChatCompletion(
      { ...LLM_CONFIG, fetchImpl: hangingFetch(), timeoutMs: 25 },
      VALID_LLM_REQUEST
    );
    expect(outcome).toEqual({ ok: false, reason: 'timeout' });
  });

  it('2xx sin choices ⇒ empty_choices', async () => {
    const outcome = await llmChatCompletion(
      { ...LLM_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ choices: [] })) },
      VALID_LLM_REQUEST
    );
    expect(outcome).toEqual({ ok: false, reason: 'empty_choices', status: 200 });
  });

  it('2xx con respuesta que incumple el schema (tool_call sin id) ⇒ invalid_response', async () => {
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [{ message: { tool_calls: [{ function: { name: 'list_accounts' } }] } }],
        })),
      },
      VALID_LLM_REQUEST
    );
    expect(outcome).toEqual({ ok: false, reason: 'invalid_response', status: 200 });
  });

  it('petición mal compuesta (stream: true) ⇒ TypeError sin abrir red y SIN eco del texto', async () => {
    const calls: RecordedCall[] = [];
    const malformed = { ...VALID_LLM_REQUEST, stream: true } as unknown as LlmChatCompletionRequest;
    await expect(
      llmChatCompletion(
        { ...LLM_CONFIG, fetchImpl: fakeFetch(() => jsonResponse({ choices: [] }), calls) },
        malformed
      )
    ).rejects.toThrow('Invalid chat completions request');
    expect(calls).toHaveLength(0);
  });

  it('el outcome jamás contiene la API key ni el texto del usuario', async () => {
    const outcome = await llmChatCompletion(
      { ...LLM_CONFIG, fetchImpl: rejectingFetch(new TypeError('boom')) },
      VALID_LLM_REQUEST
    );
    const serialized = JSON.stringify(outcome);
    expect(serialized).not.toContain(LLM_KEY);
    expect(serialized).not.toContain(USER_TEXT);
    expect(serialized).not.toContain('llm.example.invalid');
  });

  it('timeout por defecto del LLM = presupuesto total de §6.3 (12 s)', () => {
    expect(DEFAULT_LLM_TIMEOUT_MS).toBe(TELEGRAM_LIMITS.llmBudgetMs);
    expect(DEFAULT_LLM_TIMEOUT_MS).toBe(12_000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tool-calls del LLM — válida / inválida / de escritura (§2.3/§6.3)
// ─────────────────────────────────────────────────────────────────────────────

const VALID_DRAFT_PROPOSAL: DraftProposal = {
  kind: 'draft',
  direction: 'expense',
  amount: 250,
  currency: 'DOP',
  accountId: 'acc-1',
  category: { mode: 'existing', categoryId: 'cat-1' },
  occurredOn: '2026-12-19',
  description: 'comida',
};

describe('tool-calls del LLM de punta a punta (fetch falso + validación)', () => {
  it('tool call VÁLIDA: la normalización alimenta a parseLlmToolCall y produce un draft', async () => {
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: 'call-1',
                    function: {
                      name: 'propose_transaction_draft',
                      arguments: JSON.stringify(VALID_DRAFT_PROPOSAL),
                    },
                  },
                ],
              },
            },
          ],
        })),
      },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const toolCall = outcome.message.toolCalls[0];
    expect(toolCall).toBeDefined();
    if (!toolCall) return;

    const parsed = parseLlmToolCall(toolCall.name, toolCall.argumentsJson);
    expect(parsed).toEqual({ ok: true, tool: 'propose_transaction_draft', proposal: VALID_DRAFT_PROPOSAL });
  });

  it('tool call INVÁLIDA (arguments que no es JSON) ⇒ unparseable_arguments', async () => {
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [
            {
              message: {
                tool_calls: [
                  { id: 'call-1', function: { name: 'propose_transaction_draft', arguments: '{malformed' } },
                ],
              },
            },
          ],
        })),
      },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const toolCall = outcome.message.toolCalls[0];
    if (!toolCall) throw new Error('la tool call debió normalizarse');
    expect(parseLlmToolCall(toolCall.name, toolCall.argumentsJson)).toEqual({
      ok: false,
      reason: 'unparseable_arguments',
    });
  });

  it('tool call INVÁLIDA (schema del draft) ⇒ invalid_arguments, sin re-prompta automática', async () => {
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: 'call-1',
                    function: {
                      name: 'propose_transaction_draft',
                      arguments: JSON.stringify({ ...VALID_DRAFT_PROPOSAL, currency: 'EUR' }),
                    },
                  },
                ],
              },
            },
          ],
        })),
      },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const toolCall = outcome.message.toolCalls[0];
    if (!toolCall) throw new Error('la tool call debió normalizarse');
    expect(parseLlmToolCall(toolCall.name, toolCall.argumentsJson)).toEqual({
      ok: false,
      reason: 'invalid_arguments',
    });
  });

  it('tool de ESCRITURA (record_expense) ⇒ unknown_tool — el piloto nunca expone escrituras', async () => {
    const outcome = await llmChatCompletion(
      {
        ...LLM_CONFIG,
        fetchImpl: fakeFetch(() => jsonResponse({
          choices: [
            {
              message: {
                tool_calls: [
                  { id: 'call-1', function: { name: 'record_expense', arguments: '{}' } },
                ],
              },
            },
          ],
        })),
      },
      VALID_LLM_REQUEST
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const toolCall = outcome.message.toolCalls[0];
    if (!toolCall) throw new Error('la tool call debió normalizarse');
    expect(parseLlmToolCall(toolCall.name, toolCall.argumentsJson)).toEqual({
      ok: false,
      reason: 'unknown_tool',
    });
  });
});
