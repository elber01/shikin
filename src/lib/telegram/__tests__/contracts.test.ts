import { describe, expect, it } from 'vitest';
import {
  DRAFT_CALLBACK_PREFIX,
  DRAFT_ID_PATTERN,
  LLM_TOOL_NAMES,
  TELEGRAM_ERROR_CODES,
  TELEGRAM_HTTP_ERROR_CODES,
  TELEGRAM_IN_BAND_CODES,
  TELEGRAM_LIMITS,
  TELEGRAM_OWNED_IN_BAND_CODES,
  TELEGRAM_SHARED_IN_BAND_CODES,
  TELEGRAM_WEBHOOK_SECRET_HEADER,
  buildDraftCallbackData,
  draftCategoryRefSchema,
  draftProposalDataSchema,
  draftProposalSchema,
  isLlmToolName,
  llmChatCompletionRequestSchema,
  llmChatCompletionResponseSchema,
  parseCallbackData,
  parseLlmToolCall,
  projectSanitizedUpdate,
  sanitizedUpdateBodySchema,
  telegramAnswerCallbackQueryRequestSchema,
  telegramInlineKeyboardMarkupSchema,
  telegramSendMessageRequestSchema,
  telegramUpdateSchema,
} from '@/lib/telegram/contracts';

/**
 * Incremento C3 — contratos PUROS del piloto Telegram (sin red, sin BD).
 * Spec: `docs/specs/telegram-agent.md` (§2.2/§2.3/§3.3/§4/§6.3/§6.6).
 */

// ─────────────────────────────────────────────────────────────────────────────
// Límites exactos (spec §2.2/§3.3/§6.1/§6.3/§6.6)
// ─────────────────────────────────────────────────────────────────────────────

describe('TELEGRAM_LIMITS — límites exactos de la spec', () => {
  it('los valores son EXACTAMENTE los de la spec', () => {
    expect(TELEGRAM_LIMITS.webhookBodyMaxBytes).toBe(16 * 1024);
    expect(TELEGRAM_LIMITS.messageTextMaxChars).toBe(500);
    expect(TELEGRAM_LIMITS.llmMaxRounds).toBe(3);
    expect(TELEGRAM_LIMITS.llmBudgetMs).toBe(12_000);
    expect(TELEGRAM_LIMITS.draftConfirmWindowMs).toBe(15 * 60 * 1000);
    expect(TELEGRAM_LIMITS.linkCodeTtlMs).toBe(10 * 60 * 1000);
    expect(TELEGRAM_LIMITS.webhookRateLimitPerMinute).toBe(30);
    expect(TELEGRAM_LIMITS.retentionDraftDays).toBe(7);
    expect(TELEGRAM_LIMITS.retentionUpdateDays).toBe(30);
    expect(TELEGRAM_LIMITS.retentionLinkCodeHours).toBe(24);
    expect(TELEGRAM_LIMITS.draftDescriptionMaxChars).toBe(200);
    expect(TELEGRAM_LIMITS.draftCategoryNameMaxChars).toBe(80);
    expect(TELEGRAM_LIMITS.callbackDataMaxBytes).toBe(64);
  });

  it('el header del secreto del webhook es el canónico de la Bot API', () => {
    expect(TELEGRAM_WEBHOOK_SECRET_HEADER).toBe('x-telegram-bot-api-secret-token');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Códigos de error (§4) — solo los PROPIOS; los ajenos NO se redeclaran
// ─────────────────────────────────────────────────────────────────────────────

describe('códigos de error del piloto (§4)', () => {
  it('los códigos HTTP propios son exactamente los de la spec', () => {
    expect(TELEGRAM_HTTP_ERROR_CODES).toEqual([
      'telegram_already_linked',
      'connection_not_found',
    ]);
  });

  it('los códigos propios in-band son exactamente los de la spec', () => {
    expect(TELEGRAM_OWNED_IN_BAND_CODES).toEqual([
      'invalid_link_code',
      'link_code_expired',
      'telegram_not_linked',
      'unsupported_content',
      'text_too_long',
      'multiple_operations',
      'invalid_direction',
      'invalid_description',
      'llm_not_configured',
      'llm_unavailable',
      'llm_timeout',
      'llm_invalid_tool',
      'draft_not_found',
      'draft_expired',
      'draft_already_used',
      'category_not_found',
    ]);
  });

  it('TELEGRAM_ERROR_CODES = HTTP ∪ propios in-band, sin duplicados', () => {
    expect(TELEGRAM_ERROR_CODES).toHaveLength(
      TELEGRAM_HTTP_ERROR_CODES.length + TELEGRAM_OWNED_IN_BAND_CODES.length
    );
    expect(new Set(TELEGRAM_ERROR_CODES).size).toBe(TELEGRAM_ERROR_CODES.length);
  });

  it('los códigos compartidos in-band son los del executor v1, verbatim', () => {
    expect(TELEGRAM_SHARED_IN_BAND_CODES).toEqual([
      'invalid_amount',
      'invalid_currency',
      'invalid_date',
      'account_not_found',
    ]);
  });

  it('TELEGRAM_IN_BAND_CODES = propios ∪ compartidos', () => {
    expect(TELEGRAM_IN_BAND_CODES).toEqual([
      ...TELEGRAM_OWNED_IN_BAND_CODES,
      ...TELEGRAM_SHARED_IN_BAND_CODES,
    ]);
  });

  it('NINGÚN código de transporte/auth ajeno vive en estos conjuntos', () => {
    const foreign = [
      'unauthorized',
      'invalid_json',
      'payload_too_large',
      'rate_limited',
      'rate_limit_unavailable',
      'internal_error',
    ];
    for (const code of foreign) {
      expect(TELEGRAM_ERROR_CODES).not.toContain(code);
      expect(TELEGRAM_IN_BAND_CODES).not.toContain(code);
    }
  });

  it('todos los códigos son snake_case', () => {
    for (const code of TELEGRAM_ERROR_CODES) {
      expect(code).toMatch(/^[a-z0-9_]+$/);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Update entrante (loose) y proyección canónica persistida
// ─────────────────────────────────────────────────────────────────────────────

describe('telegramUpdateSchema — envelope de tercero (loose)', () => {
  it('parsea un mensaje de texto DM', () => {
    const parsed = telegramUpdateSchema.safeParse({
      update_id: 7_000_000_001,
      message: { chat: { id: 42, type: 'private' }, text: 'gasto 250 DOP comida' },
    });
    expect(parsed.success).toBe(true);
  });

  it('ignora campos nuevos de la Bot API (loose) sin fallar', () => {
    const parsed = telegramUpdateSchema.safeParse({
      update_id: 1,
      message: {
        message_id: 9,
        from: { id: 42, is_bot: false, first_name: 'Edwin', username: 'edwin' },
        chat: { id: 42, type: 'private', extra_field: 'nuevo-en-la-api' },
        date: 1_700_000_000,
        text: 'hola',
        entities: [],
      },
    });
    expect(parsed.success).toBe(true);
  });

  it('un mensaje SIN texto (foto, sticker) parsea — el webhook clasifica', () => {
    const parsed = telegramUpdateSchema.safeParse({
      update_id: 2,
      message: { chat: { id: 42, type: 'private' }, photo: [{ file_id: 'x' }] },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.message) {
      expect(parsed.data.message.text).toBeUndefined();
    }
  });

  it('parsea un callback_query (con o sin data/message)', () => {
    const withData = telegramUpdateSchema.safeParse({
      update_id: 3,
      callback_query: {
        id: 'cb-1',
        from: { id: 42 },
        message: { chat: { id: 42, type: 'private' } },
        data: 'draft:abc123',
      },
    });
    expect(withData.success).toBe(true);

    const bare = telegramUpdateSchema.safeParse({
      update_id: 4,
      callback_query: { id: 'cb-2' },
    });
    expect(bare.success).toBe(true);
  });

  it('rechaza update sin update_id, negativo o no entero', () => {
    expect(telegramUpdateSchema.safeParse({ message: { chat: { id: 1 } } }).success).toBe(false);
    expect(
      telegramUpdateSchema.safeParse({ update_id: -1, message: { chat: { id: 1 } } }).success
    ).toBe(false);
    expect(
      telegramUpdateSchema.safeParse({ update_id: 1.5, message: { chat: { id: 1 } } }).success
    ).toBe(false);
    expect(
      telegramUpdateSchema.safeParse({ update_id: '7', message: { chat: { id: 1 } } }).success
    ).toBe(false);
  });
});

describe('projectSanitizedUpdate — payload canónico persistido en TelegramUpdate.body', () => {
  const UPDATE_ID = 7_000_000_002;

  it('proyecta un mensaje de texto al body saneado (chatId como string)', () => {
    const parsed = telegramUpdateSchema.parse({
      update_id: UPDATE_ID,
      message: { chat: { id: 42, type: 'private' }, text: 'gasto 250 DOP comida' },
    });
    const projection = projectSanitizedUpdate(parsed);
    expect(projection).toEqual({
      ok: true,
      body: {
        updateId: UPDATE_ID,
        kind: 'message',
        chatId: '42',
        text: 'gasto 250 DOP comida',
      },
    });
  });

  it('un mensaje sin texto se proyecta SIN la clave text (foto → unsupported_content en C4)', () => {
    const parsed = telegramUpdateSchema.parse({
      update_id: UPDATE_ID,
      message: { chat: { id: 42, type: 'private' } },
    });
    const projection = projectSanitizedUpdate(parsed);
    expect(projection.ok).toBe(true);
    if (projection.ok) {
      expect('text' in projection.body).toBe(false);
    }
  });

  it('texto de exactamente 500 caracteres se proyecta', () => {
    const parsed = telegramUpdateSchema.parse({
      update_id: UPDATE_ID,
      message: { chat: { id: 42 }, text: 'a'.repeat(TELEGRAM_LIMITS.messageTextMaxChars) },
    });
    expect(projectSanitizedUpdate(parsed).ok).toBe(true);
  });

  it('texto de 501 caracteres ⇒ text_too_long (y NO se persiste el texto)', () => {
    const parsed = telegramUpdateSchema.parse({
      update_id: UPDATE_ID,
      message: { chat: { id: 42 }, text: 'a'.repeat(501) },
    });
    expect(projectSanitizedUpdate(parsed)).toEqual({ ok: false, reason: 'text_too_long' });
  });

  it('proyecta un callback_query con su callbackId', () => {
    const parsed = telegramUpdateSchema.parse({
      update_id: UPDATE_ID,
      callback_query: { id: 'cb-9', message: { chat: { id: 42 } }, data: 'draft:abc123' },
    });
    expect(projectSanitizedUpdate(parsed)).toEqual({
      ok: true,
      body: { updateId: UPDATE_ID, kind: 'callback_query', chatId: '42', callbackId: 'cb-9' },
    });
  });

  it('callback sin message ⇒ missing_chat (no hay allowlist posible)', () => {
    const parsed = telegramUpdateSchema.parse({
      update_id: UPDATE_ID,
      callback_query: { id: 'cb-9' },
    });
    expect(projectSanitizedUpdate(parsed)).toEqual({ ok: false, reason: 'missing_chat' });
  });

  it('update sin message ni callback_query ⇒ empty_update', () => {
    const parsed = telegramUpdateSchema.parse({ update_id: UPDATE_ID });
    expect(projectSanitizedUpdate(parsed)).toEqual({ ok: false, reason: 'empty_update' });
  });

  it('el body canónico es STRICT: una clave de más se rechaza', () => {
    expect(
      sanitizedUpdateBodySchema.safeParse({
        updateId: 1,
        kind: 'message',
        chatId: '42',
        raw: 'eco-del-update-completo',
      }).success
    ).toBe(false);
  });

  it('el body canónico no admite texto > 500', () => {
    expect(
      sanitizedUpdateBodySchema.safeParse({
        updateId: 1,
        kind: 'message',
        chatId: '42',
        text: 'a'.repeat(501),
      }).success
    ).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DraftProposal (§3.3) — unión draft | clarification | unsupported
// ─────────────────────────────────────────────────────────────────────────────

const VALID_DRAFT_DATA = {
  direction: 'expense',
  amount: 250,
  currency: 'DOP',
  accountId: 'acc-1',
  category: { mode: 'existing', categoryId: 'cat-1' },
  occurredOn: '2026-12-19',
  description: 'comida',
} as const;

describe('draftProposalDataSchema — payload canónico persistido (§3.3)', () => {
  it('acepta el shape §3.3 completo (existing)', () => {
    const parsed = draftProposalDataSchema.safeParse(VALID_DRAFT_DATA);
    expect(parsed.success).toBe(true);
  });

  it('acepta categoría create (1..80 caracteres)', () => {
    expect(
      draftProposalDataSchema.safeParse({
        ...VALID_DRAFT_DATA,
        category: { mode: 'create', name: 'Comida nueva' },
      }).success
    ).toBe(true);
    expect(
      draftProposalDataSchema.safeParse({
        ...VALID_DRAFT_DATA,
        category: { mode: 'create', name: 'x'.repeat(80) },
      }).success
    ).toBe(true);
  });

  it('rechaza nombre de categoría vacío o de 81 caracteres', () => {
    expect(draftCategoryRefSchema.safeParse({ mode: 'create', name: '' }).success).toBe(false);
    expect(
      draftCategoryRefSchema.safeParse({ mode: 'create', name: 'x'.repeat(81) }).success
    ).toBe(false);
  });

  it('rechaza monedas fuera del par del piloto (solo DOP/USD)', () => {
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, currency: 'EUR' }).success
    ).toBe(false);
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, currency: 'BTC' }).success
    ).toBe(false);
  });

  it('rechaza direction fuera de expense|income', () => {
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, direction: 'transfer' }).success
    ).toBe(false);
  });

  it('amount debe ser número (NaN y strings rechazados; el > 0 es determinista en C4)', () => {
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, amount: '250' }).success
    ).toBe(false);
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, amount: Number.NaN }).success
    ).toBe(false);
  });

  it('descripción ≤ 200 pasa; 201 se rechaza', () => {
    expect(
      draftProposalDataSchema.safeParse({
        ...VALID_DRAFT_DATA,
        description: 'x'.repeat(200),
      }).success
    ).toBe(true);
    expect(
      draftProposalDataSchema.safeParse({
        ...VALID_DRAFT_DATA,
        description: 'x'.repeat(201),
      }).success
    ).toBe(false);
  });

  it('occurredOn exige FORMA YYYY-MM-DD (calendario real ⇒ invalid_date en C4)', () => {
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, occurredOn: '19-12-2026' }).success
    ).toBe(false);
    // Forma válida; la validez de CALENDARIO la valida el determinista (C4).
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, occurredOn: '2026-13-45' }).success
    ).toBe(true);
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, occurredOn: 'ayer' }).success
    ).toBe(false);
  });

  it('es STRICT: una clave de más se rechaza (p. ej. confidence inventada)', () => {
    expect(
      draftProposalDataSchema.safeParse({ ...VALID_DRAFT_DATA, confidence: 0.9 }).success
    ).toBe(false);
  });
});

describe('draftProposalSchema — unión draft | clarification | unsupported', () => {
  it('la variante draft lleva los datos §3.3 + kind', () => {
    const parsed = draftProposalSchema.safeParse({ kind: 'draft', ...VALID_DRAFT_DATA });
    expect(parsed.success).toBe(true);
  });

  it('la variante clarification lleva una pregunta acotada', () => {
    expect(
      draftProposalSchema.safeParse({ kind: 'clarification', question: '¿En qué cuenta?' })
        .success
    ).toBe(true);
    expect(
      draftProposalSchema.safeParse({
        kind: 'clarification',
        question: 'x'.repeat(TELEGRAM_LIMITS.messageTextMaxChars + 1),
      }).success
    ).toBe(false);
    expect(
      draftProposalSchema.safeParse({ kind: 'clarification', question: '' }).success
    ).toBe(false);
  });

  it('la variante unsupported lleva un motivo acotado', () => {
    expect(
      draftProposalSchema.safeParse({
        kind: 'unsupported',
        reason: 'transferencias fuera de alcance',
      }).success
    ).toBe(true);
    expect(draftProposalSchema.safeParse({ kind: 'unsupported', reason: '' }).success).toBe(false);
  });

  it('rechaza kind desconocido y variantes sin kind', () => {
    expect(draftProposalSchema.safeParse({ kind: 'delete', ...VALID_DRAFT_DATA }).success).toBe(
      false
    );
    expect(draftProposalSchema.safeParse(VALID_DRAFT_DATA).success).toBe(false);
  });

  it('es STRICT en cada variante', () => {
    expect(
      draftProposalSchema.safeParse({
        kind: 'clarification',
        question: '¿En qué cuenta?',
        extra: 1,
      }).success
    ).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// callback_data seguro (§3.3)
// ─────────────────────────────────────────────────────────────────────────────

describe('callback_data — build/parse (§3.3)', () => {
  it('confirm = draft:<id> (formato literal de la spec) y cancel = draft:cancel:<id>', () => {
    expect(buildDraftCallbackData('abc123def456', 'confirm')).toBe('draft:abc123def456');
    expect(buildDraftCallbackData('abc123def456', 'cancel')).toBe('draft:cancel:abc123def456');
  });

  it('round-trip confirm/cancel', () => {
    for (const action of ['confirm', 'cancel'] as const) {
      const data = buildDraftCallbackData('abc123def456', action);
      expect(parseCallbackData(data)).toEqual({ ok: true, action, draftId: 'abc123def456' });
    }
  });

  it('rechaza prefijos ajenos, ids malformados y datos vacíos', () => {
    expect(parseCallbackData('other:abc123').ok).toBe(false);
    expect(parseCallbackData('draft:').ok).toBe(false);
    expect(parseCallbackData('draft:ABC123').ok).toBe(false); // el cuid es minúsculas
    expect(parseCallbackData('draft:cancel:').ok).toBe(false);
    expect(parseCallbackData('draft:ab;cd').ok).toBe(false); // charset acotado
    expect(parseCallbackData('').ok).toBe(false);
    expect(parseCallbackData(null).ok).toBe(false);
    expect(parseCallbackData(undefined).ok).toBe(false);
  });

  it('rechaza > 64 BYTES (no caracteres) — límite duro de la Bot API', () => {
    // 70 caracteres ASCII ⇒ 70 bytes
    const tooLong = parseCallbackData(`draft:${'a'.repeat(64)}`);
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.reason).toBe('too_long');
    }
    // 20 emojis (pares sustitutos: 4 bytes c/u) ⇒ 86 bytes con solo 46 caracteres
    const multibyte = `draft:${'💡'.repeat(20)}`;
    expect(multibyte.length).toBeLessThan(64);
    expect(parseCallbackData(multibyte).ok).toBe(false);
  });

  it('buildDraftCallbackData lanza (mensaje sano) si el id no cumple el patrón propio', () => {
    expect(() => buildDraftCallbackData('NOT-VALID-ID', 'confirm')).toThrow(TypeError);
    try {
      buildDraftCallbackData('NOT-VALID-ID', 'confirm');
    } catch (error) {
      expect(error instanceof Error && error.message.includes('NOT-VALID-ID')).toBe(false);
    }
  });

  it('el patrón de id es 6..40 [a-z0-9] (cuid de Prisma dentro del rango)', () => {
    expect(DRAFT_ID_PATTERN.test('abc123def456')).toBe(true);
    expect(DRAFT_ID_PATTERN.test('a'.repeat(25))).toBe(true);
    expect(DRAFT_ID_PATTERN.test('abc')).toBe(false);
    expect(DRAFT_ID_PATTERN.test('a'.repeat(41))).toBe(false);
  });

  it('el prefijo es draft:', () => {
    expect(DRAFT_CALLBACK_PREFIX).toBe('draft:');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tools del LLM (§2.3/§6.3) — solo 3 read-only; escritura ⇒ desconocida
// ─────────────────────────────────────────────────────────────────────────────

describe('tools del runtime LLM (§2.3)', () => {
  it('el set es EXACTAMENTE el de la spec: 3 tools read-only', () => {
    expect(LLM_TOOL_NAMES).toEqual([
      'list_accounts',
      'list_categories',
      'propose_transaction_draft',
    ]);
  });

  it('isLlmToolName: true solo para las 3; tools de ESCRITURA son false', () => {
    expect(isLlmToolName('list_accounts')).toBe(true);
    expect(isLlmToolName('list_categories')).toBe(true);
    expect(isLlmToolName('propose_transaction_draft')).toBe(true);
    expect(isLlmToolName('record_expense')).toBe(false);
    expect(isLlmToolName('delete_transaction')).toBe(false);
    expect(isLlmToolName('create_category')).toBe(false);
    expect(isLlmToolName(42)).toBe(false);
    expect(isLlmToolName(null)).toBe(false);
  });

  it('parseLlmToolCall — válida sin argumentos (undefined/"" normalizan a {})', () => {
    expect(parseLlmToolCall('list_accounts', undefined)).toEqual({
      ok: true,
      tool: 'list_accounts',
    });
    expect(parseLlmToolCall('list_categories', '')).toEqual({
      ok: true,
      tool: 'list_categories',
    });
    expect(parseLlmToolCall('list_accounts', '{}')).toEqual({
      ok: true,
      tool: 'list_accounts',
    });
  });

  it('parseLlmToolCall — draft válido devuelve la unión validada', () => {
    const result = parseLlmToolCall(
      'propose_transaction_draft',
      JSON.stringify({ kind: 'draft', ...VALID_DRAFT_DATA })
    );
    expect(result).toEqual({
      ok: true,
      tool: 'propose_transaction_draft',
      proposal: { kind: 'draft', ...VALID_DRAFT_DATA },
    });
  });

  it('parseLlmToolCall — arguments que no es JSON ⇒ unparseable_arguments (sin eco del texto)', () => {
    const result = parseLlmToolCall('propose_transaction_draft', '{no-es-json');
    expect(result).toEqual({ ok: false, reason: 'unparseable_arguments' });
  });

  it('parseLlmToolCall — draft que incumple schema ⇒ invalid_arguments', () => {
    const result = parseLlmToolCall(
      'propose_transaction_draft',
      JSON.stringify({ kind: 'draft', ...VALID_DRAFT_DATA, currency: 'EUR' })
    );
    expect(result).toEqual({ ok: false, reason: 'invalid_arguments' });
  });

  it('parseLlmToolCall — list_accounts con argumentos extra ⇒ invalid_arguments', () => {
    expect(parseLlmToolCall('list_accounts', '{"x":1}')).toEqual({
      ok: false,
      reason: 'invalid_arguments',
    });
  });

  it('parseLlmToolCall — tool de ESCRITURA o desconocida ⇒ unknown_tool', () => {
    for (const name of ['record_expense', 'delete_transaction', 'check_weather']) {
      const result = parseLlmToolCall(name, '{}');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('unknown_tool');
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Wire-schemas del Bot API y del LLM
// ─────────────────────────────────────────────────────────────────────────────

describe('wire-schemas del Bot API', () => {
  it('sendMessage: strict — chat_id string, text, reply_markup opcional', () => {
    expect(
      telegramSendMessageRequestSchema.safeParse({ chat_id: '42', text: 'hola' }).success
    ).toBe(true);
    expect(
      telegramSendMessageRequestSchema.safeParse({ chat_id: 42, text: 'hola' }).success
    ).toBe(false);
    expect(
      telegramSendMessageRequestSchema.safeParse({
        chat_id: '42',
        text: 'hola',
        extra: true,
      }).success
    ).toBe(false);
  });

  it('reply_markup: botones con callback_data ≤ 64', () => {
    const markup = {
      inline_keyboard: [
        [
          { text: 'Confirmar', callback_data: 'draft:abc123def456' },
          { text: 'Cancelar', callback_data: 'draft:cancel:abc123def456' },
        ],
      ],
    };
    expect(telegramInlineKeyboardMarkupSchema.safeParse(markup).success).toBe(true);
    expect(
      telegramInlineKeyboardMarkupSchema.safeParse({
        inline_keyboard: [[{ text: 'X', callback_data: 'd'.repeat(65) }]],
      }).success
    ).toBe(false);
    expect(
      telegramInlineKeyboardMarkupSchema.safeParse({
        inline_keyboard: [[{ text: 'X' }]],
      }).success
    ).toBe(false);
  });

  it('answerCallbackQuery: strict, callback_query_id obligatorio', () => {
    expect(
      telegramAnswerCallbackQueryRequestSchema.safeParse({ callback_query_id: 'cb-1' }).success
    ).toBe(true);
    expect(telegramAnswerCallbackQueryRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('wire-schemas del LLM OpenAI-compatible', () => {
  it('petición: stream clavado a false (sin streaming), strict', () => {
    const base = {
      model: 'test-model',
      messages: [{ role: 'user', content: 'gasto 250 DOP comida' }],
    };
    expect(llmChatCompletionRequestSchema.safeParse({ ...base, stream: false }).success).toBe(
      true
    );
    expect(llmChatCompletionRequestSchema.safeParse({ ...base, stream: true }).success).toBe(
      false
    );
    expect(llmChatCompletionRequestSchema.safeParse(base).success).toBe(false);
    expect(
      llmChatCompletionRequestSchema.safeParse({ ...base, stream: false, temperature: 0.5 })
        .success
    ).toBe(false);
  });

  it('mensajes: las 4 roles del contrato; tool exige tool_call_id', () => {
    expect(
      llmChatCompletionRequestSchema.safeParse({
        model: 'm',
        stream: false,
        messages: [
          { role: 'system', content: 's' },
          { role: 'user', content: 'u' },
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: '1', type: 'function', function: { name: 'list_accounts', arguments: '{}' } },
            ],
          },
          { role: 'tool', content: '[]', tool_call_id: '1' },
        ],
      }).success
    ).toBe(true);

    expect(
      llmChatCompletionRequestSchema.safeParse({
        model: 'm',
        stream: false,
        messages: [{ role: 'tool', content: '[]' }],
      }).success
    ).toBe(false);
  });

  it('respuesta: loose — tolera campos nuevos del endpoint', () => {
    expect(
      llmChatCompletionResponseSchema.safeParse({
        id: 'cmpl-1',
        object: 'chat.completion',
        created: 1,
        model: 'm',
        choices: [
          {
            index: 0,
            logprobs: null,
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'hola', refusal: null },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }).success
    ).toBe(true);
  });

  it('respuesta: sin clave choices ⇒ no parsea; choices [] parsea (el cliente la clasifica)', () => {
    expect(llmChatCompletionResponseSchema.safeParse({}).success).toBe(false);
    expect(llmChatCompletionResponseSchema.safeParse({ choices: [] }).success).toBe(true);
  });

  it('respuesta: tool_calls del LLM son loose (id + function.name obligatorios)', () => {
    expect(
      llmChatCompletionResponseSchema.safeParse({
        choices: [
          {
            message: {
              tool_calls: [{ id: 'call-1', function: { name: 'list_accounts' } }],
            },
          },
        ],
      }).success
    ).toBe(true);
    expect(
      llmChatCompletionResponseSchema.safeParse({
        choices: [{ message: { tool_calls: [{ function: { name: 'list_accounts' } }] } }],
      }).success
    ).toBe(false); // sin id
  });
});
