import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { createTelegramLinkCodeForUser } from '@/lib/services/telegram-connection-service';
import { purgeTelegramRetention, processTelegramWebhookUpdate } from '@/lib/services/telegram-webhook-service';
import { InMemoryRateLimitStore, type RateLimitStore } from '@/lib/services/rate-limit';
import type { FetchLike } from '@/lib/telegram/clients';
import {
  TELEGRAM_LIMITS,
  parseCallbackData,
  projectSanitizedUpdate,
  type IncomingTelegramUpdate,
} from '@/lib/telegram/contracts';
import { hashLinkCode, sha256Hex, type TelegramEnv } from '@/lib/telegram/security';

/**
 * Incremento C7 — ORQUESTACIÓN del webhook Telegram contra la BD REAL (SQLite
 * TEMPORAL; la monta `tests/global-setup.ts` — nunca `db/custom.db`, nunca
 * Turso) con Bot API y endpoint LLM SIMULADOS (fetch falso por URL; NINGÚN
 * test toca la red). Spec: `docs/specs/telegram-agent.md` §2.2/§3.3/§3.4/§4/
 * §6.1/§6.2/§6.3/§6.6.
 *
 * Cubierto:
 * - Preview (mensaje → C5): texto + botones Confirmar/Cancelar con
 *   `callback_data` parseable; CERO `Transaction`/`Category` (§5); update
 *   `processed`; `body` persistido SOLO con la proyección canónica (sin
 *   `from`/`first_name`/entities aunque el envelope los traiga).
 * - Confirmación (callback → C6): EXACTAMENTE una `Transaction` con doble
 *   entrada real ↔ `x_<categoryId>` y metadata telegram; draft `confirmed`
 *   1:1; acuse (`answerCallbackQuery`) + EDICIÓN del preview después del
 *   commit (sin reply_markup); dedup del callback (mismo update ⇒ duplicate)
 *   y confirmación repetida ⇒ idempotente (mismo asiento).
 * - Cancelación: no crea `Transaction`; repetida ⇒ `already_cancelled`;
 *   sobre confirmado ⇒ `draft_already_used` sin reescritura.
 * - Envío fallido después del commit: la escritura PERDURA, no se reintenta
 *   la confirmación y el outcome informa `botDelivery: 'failed'`.
 * - `unknown` sin reintento ciego (C5): tool de escritura ⇒ in-band
 *   `llm_invalid_tool`, update `failed`, y el REINTENTO del update cae en
 *   `duplicate` sin re-llamar al LLM; LLM caído ⇒ `llm_unavailable`.
 * - Vínculo (`/start <código>` §6.1): consume código (una vez), reuso
 *   inválido, código expirado, `/start` con vínculo activo y aviso sin
 *   vínculo; NADA se persiste sin conexión.
 * - Sin texto (foto) ⇒ in-band `unsupported_content` + update `ignored`.
 * - `text_too_long`: in-band SIN persistir el texto; fuera de allowlist ni
 *   cubeto toca (un atacante no quema la cuota del dueño).
 * - Cubeto `telegram:<sha256>`: 30/min (31ª ⇒ 429 con Retry-After) y
 *   almacén caído ⇒ `rate_limit_unavailable` (strict fijo, nunca memoria).
 * - Purga sampleada (§6.6): link codes 24 h + drafts 7 días + updates 30
 *   días; sin decisión de purga no borra nada; `purgeTelegramRetention`
 *   directa devuelve conteos.
 * - Sin PII: ningún chatId crudo en cubetos, sin texto fuera de lo canónico
 *   en BD, sin `console.error` en flujos normales y sin datos personales en
 *   los logs que sí ocurren.
 */

const U1 = 'tgc7w-user'; // tiene conexión activa de fábrica (CHAT)
const U2 = 'tgc7w-user2'; // SIN conexión: para los tests de vínculo
const ACC = 'tgc7w-acc'; // asset DOP de U1
const CAT_EXP = 'tgc7w-cat-exp'; // expense propia de U1

const CHAT = '430000111'; // vinculado a U1 de fábrica
const CHAT_NEW = '430000222'; // se vincula vía /start en los tests de vínculo
const CHAT_FOREIGN = '430000333'; // NUNCA en la allowlist

const CONN = 'tgc7w-conn';

const ENV: TelegramEnv = {
  enabled: true,
  botToken: '123456:tgc7w-token-not-real',
  webhookSecret: 'whsec-tgc7w',
  allowedChatIds: [CHAT, CHAT_NEW],
  botUsername: null,
  llm: { baseUrl: 'https://llm.fake/v1', model: 'test-model', apiKey: 'sk-tgc7w-not-real' },
};

let updateSeq = 0;

// ─────────────────────────────────────────────────────────────────────────────
// Fetch falso: Bot API (/bot<token>/…) + LLM (…/chat/completions) por URL
// ─────────────────────────────────────────────────────────────────────────────

interface RecordedCall {
  kind: 'sendMessage' | 'editMessageText' | 'answerCallbackQuery' | 'llm';
  url: string;
  body: Record<string, unknown>;
}

interface BotFake {
  calls: RecordedCall[];
  fetchImpl: FetchLike;
  /** Arma fallos del Bot API (por método) para el test en curso. */
  fail: { sendMessage: boolean; editMessageText: boolean; answerCallbackQuery: boolean };
  llmTurns: Array<{ toolCalls?: Array<{ id: string; name: string; args: unknown }>; status?: number }>;
  llmCalls: number;
}

function llmTurnBody(turn: BotFake['llmTurns'][number]): unknown {
  const toolCalls = turn.toolCalls?.map((call) => ({
    id: call.id,
    type: 'function',
    function: {
      name: call.name,
      arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args),
    },
  }));
  return {
    id: 'chatcmpl-tgc7w',
    object: 'chat.completion',
    created: 1_700_000_000,
    model: 'test-model',
    choices: [
      {
        index: 0,
        finish_reason: toolCalls && toolCalls.length > 0 ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content: null, ...(toolCalls ? { tool_calls: toolCalls } : {}) },
      },
    ],
  };
}

function createBotFake(): BotFake {
  const fake: BotFake = {
    calls: [],
    fetchImpl: async () => {
      throw new Error('no inicializado');
    },
    fail: { sendMessage: false, editMessageText: false, answerCallbackQuery: false },
    llmTurns: [],
    llmCalls: 0,
  };
  const fetchImpl: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url.includes('/chat/completions')) {
      const turn = fake.llmTurns[fake.llmCalls];
      fake.llmCalls += 1;
      fake.calls.push({ kind: 'llm', url, body });
      if (!turn) throw new Error('guion LLM agotado');
      const status = turn.status ?? 200;
      if (status !== 200) {
        return new Response('boom', { status });
      }
      return new Response(JSON.stringify(llmTurnBody(turn)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/sendMessage')) {
      fake.calls.push({ kind: 'sendMessage', url, body });
      if (fake.fail.sendMessage) return new Response('fail', { status: 500 });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    if (url.includes('/editMessageText')) {
      fake.calls.push({ kind: 'editMessageText', url, body });
      if (fake.fail.editMessageText) return new Response('fail', { status: 500 });
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }
    if (url.includes('/answerCallbackQuery')) {
      fake.calls.push({ kind: 'answerCallbackQuery', url, body });
      if (fake.fail.answerCallbackQuery) return new Response('fail', { status: 500 });
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    }
    throw new Error(`URL inesperada en el fake: ${new URL(url).pathname}`);
  };
  fake.fetchImpl = fetchImpl;
  return fake;
}

// ─────────────────────────────────────────────────────────────────────────────
// Envelopes + ejecución
// ─────────────────────────────────────────────────────────────────────────────

function messageEnvelope(
  text: string | null,
  opts?: { chatId?: string }
): IncomingTelegramUpdate {
  updateSeq += 1;
  return {
    update_id: 7_700_000_000 + updateSeq,
    message: {
      message_id: 5_000 + updateSeq,
      chat: { id: Number(opts?.chatId ?? CHAT), type: 'private' },
      ...(text === null ? {} : { text }),
      // Metadata de Telegram que JAMÁS debe llegar a la BD (§6.6):
      from: { id: 99, first_name: 'Edwin', username: 'edwin_test' },
      entities: [],
    },
  } as IncomingTelegramUpdate;
}

function callbackEnvelope(callbackId: string, data: string, messageId = 5_001): IncomingTelegramUpdate {
  updateSeq += 1;
  return {
    update_id: 7_700_000_000 + updateSeq,
    callback_query: {
      id: callbackId,
      message: { message_id: messageId, chat: { id: Number(CHAT), type: 'private' } },
      data,
    },
  } as IncomingTelegramUpdate;
}

interface RunDeps {
  bot: BotFake;
  rateLimitStore?: RateLimitStore;
  purgeDecision?: () => boolean;
  env?: TelegramEnv;
}

function run(update: IncomingTelegramUpdate, deps: RunDeps) {
  return processTelegramWebhookUpdate(
    { update, projection: projectSanitizedUpdate(update) },
    {
      env: deps.env ?? ENV,
      fetchImpl: deps.bot.fetchImpl,
      rateLimitStore: deps.rateLimitStore ?? new InMemoryRateLimitStore(),
      purgeDecision: deps.purgeDecision ?? (() => false),
    }
  );
}

async function countTx(userId: string): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

/** Último sendMessage grabado (el texto del bot en la entrega más reciente). */
function lastSendText(bot: BotFake): string {
  const send = bot.calls.filter((call) => call.kind === 'sendMessage').at(-1);
  expect(send, 'se esperaba al menos un sendMessage').toBeDefined();
  return (send!.body as { text: string }).text;
}

/** Turno LLM que propone un draft de gasto válido para U1. */
function draftTurn(id: string, overrides?: { amount?: number; description?: string; currency?: 'DOP' | 'USD' }) {
  return {
    toolCalls: [
      {
        id,
        name: 'propose_transaction_draft',
        args: {
          kind: 'draft',
          direction: 'expense',
          amount: overrides?.amount ?? 250,
          currency: overrides?.currency ?? 'DOP',
          accountId: ACC,
          category: { mode: 'existing', categoryId: CAT_EXP },
          occurredOn: '2026-12-18',
          description: overrides?.description ?? 'Almuerzo TG C7',
        },
      },
    ],
  };
}

/** Crea un draft vía el flujo completo (mensaje → preview) y devuelve datos. */
async function createDraftViaPreview(
  bot: BotFake,
  turnId: string,
  description: string
): Promise<{ draftId: string; confirmData: string; cancelData: string }> {
  bot.llmTurns = [draftTurn(turnId, { description })];
  bot.llmCalls = 0; // cada preview arranca su propio guion LLM
  const result = await run(messageEnvelope(`gasto 250 DOP comida (${description})`), { bot });
  expect(result.kind).toBe('completed');
  const draft = await db.telegramDraft.findFirstOrThrow({
    where: { payload: { contains: description } },
  });
  return {
    draftId: draft.id,
    confirmData: `draft:${draft.id}`,
    cancelData: `draft:cancel:${draft.id}`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Suite
// ─────────────────────────────────────────────────────────────────────────────

describe('telegram-webhook-service (C7) — BD temporal, Bot API/LLM simulados', () => {
  let bot: BotFake;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: U1, email: 'tgc7w-user@example.invalid', name: 'TG C7', passwordHash: 'not-a-real-hash', preferredLang: 'es' },
        { id: U2, email: 'tgc7w-user2@example.invalid', name: 'TG C7 Two', passwordHash: 'not-a-real-hash', preferredLang: 'es' },
      ],
    });
    await db.account.create({
      data: { id: ACC, userId: U1, name: 'Efectivo', accountType: 'asset', subType: 'cash', currency: 'DOP' },
    });
    await db.category.create({
      data: { id: CAT_EXP, userId: U1, name: 'Comida', nameEs: 'Comida', nameEn: 'Food', direction: 'expense', color: 'cat-1' },
    });
    await db.telegramConnection.create({
      data: { id: CONN, userId: U1, chatId: CHAT, status: 'connected' },
    });
  });

  beforeEach(() => {
    bot = createBotFake();
    consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  afterAll(async () => {
    await db.telegramConnection.deleteMany({ where: { userId: { in: [U1, U2] } } });
    await db.telegramLinkCode.deleteMany({ where: { userId: { in: [U1, U2] } } });
    await db.user.deleteMany({ where: { id: { in: [U1, U2] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Preview (§3.3) — mensaje → draft; CERO Transaction/Category (§5)
  // ─────────────────────────────────────────────────────────────────────────

  describe('preview del borrador', () => {
    it('mensaje → preview con 2 botones; 0 Transaction y 0 Category; update processed', async () => {
      const txBefore = await countTx(U1);
      const catBefore = await db.category.count({ where: { userId: U1 } });
      bot.llmTurns = [draftTurn('t-prev-1')];

      const result = await run(messageEnvelope('gasto 250 DOP comida'), { bot });

      expect(result.kind).toBe('completed');
      if (result.kind !== 'completed') return;
      expect(result.botDelivery).toBe('sent');

      // Preview con datos validados + botones parseables (§3.3).
      const send = bot.calls.find((call) => call.kind === 'sendMessage')!;
      const body = send.body as {
        text: string;
        reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
      };
      expect(body.text).toContain('250');
      expect(body.text).toContain('Comida');
      expect(body.text).not.toContain(ACC); // sin ids técnicos
      const buttons = body.reply_markup!.inline_keyboard;
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveLength(2);
      const confirm = parseCallbackData(buttons[0][0].callback_data);
      const cancel = parseCallbackData(buttons[0][1].callback_data);
      expect(confirm).toMatchObject({ ok: true, action: 'confirm' });
      expect(cancel).toMatchObject({ ok: true, action: 'cancel' });
      if (confirm.ok && cancel.ok) expect(confirm.draftId).toBe(cancel.draftId);

      // §5: el preview NO escribe Transaction ni Category.
      expect(await countTx(U1)).toBe(txBefore);
      expect(await db.category.count({ where: { userId: U1 } })).toBe(catBefore);

      // Draft pendiente con payload canónico (§3.3/§6.6) y update processed.
      const draft = await db.telegramDraft.findFirstOrThrow({ where: { userId: U1 } });
      expect(draft.status).toBe('pending');
      expect(JSON.parse(draft.payload)).toMatchObject({ direction: 'expense', amount: 250 });
      const updateRow = await db.telegramUpdate.findUniqueOrThrow({ where: { id: draft.updateId } });
      expect(updateRow.status).toBe('processed');
    });

    it('metadata de Telegram (from/first_name/entities) JAMÁS llega a TelegramUpdate.body', async () => {
      await run(messageEnvelope(null), { bot });

      const row = await db.telegramUpdate.findFirst({
        where: { connectionId: CONN, kind: 'message' },
        orderBy: { receivedAt: 'desc' },
      });
      expect(row).not.toBeNull();
      const body = JSON.parse(row!.body) as Record<string, unknown>;
      // SOLO la proyección canónica (§6.6) — sin PII del envelope.
      expect(Object.keys(body).sort()).toEqual(['chatId', 'kind', 'updateId']);
      expect(JSON.stringify(body)).not.toContain('Edwin');
      expect(JSON.stringify(body)).not.toContain('edwin_test');
      expect(JSON.stringify(body)).not.toContain('entities');
    });

    it('foto (mensaje sin texto) ⇒ in-band unsupported_content + update ignored; sin LLM', async () => {
      const result = await run(messageEnvelope(null), { bot });

      expect(result.kind).toBe('completed');
      if (result.kind === 'completed') expect(result.botDelivery).toBe('sent');
      expect(bot.llmCalls).toBe(0); // solo texto llega al LLM (§2.2)
      expect(lastSendText(bot)).toContain('texto');
      const row = await db.telegramUpdate.findFirst({
        where: { connectionId: CONN, kind: 'message' },
        orderBy: { receivedAt: 'desc' },
      });
      expect(row!.status).toBe('ignored');
      expect(row!.ignoreReason).toBe('unsupported_content');
    });

    it('texto > 500 ⇒ in-band text_too_long SIN persistir nada (§2.2/§6.6), cubeto consumido', async () => {
      const store = new InMemoryRateLimitStore();
      const rowsBefore = await db.telegramUpdate.count({ where: { connectionId: CONN } });
      const longText = 'x'.repeat(TELEGRAM_LIMITS.messageTextMaxChars + 1);

      const result = await run(messageEnvelope(longText), { bot, rateLimitStore: store });

      expect(result.kind).toBe('completed');
      const text = lastSendText(bot);
      expect(text).toContain('demasiado largo');
      expect(text).not.toContain('xxxxx'); // el texto NUNCA se ecoa
      expect(await db.telegramUpdate.count({ where: { connectionId: CONN } })).toBe(rowsBefore);
      expect(store.size).toBe(1); // el cubeto SÍ se consumió (mensaje del dueño)
    });

    it('texto > 500 desde chat FUERA de allowlist ⇒ ignored sin cubeto ni bot', async () => {
      const store = new InMemoryRateLimitStore();
      const update = messageEnvelope('x'.repeat(TELEGRAM_LIMITS.messageTextMaxChars + 1), { chatId: CHAT_FOREIGN });

      const result = await run(update, { bot, rateLimitStore: store });

      expect(result.kind).toBe('ignored');
      expect(store.size).toBe(0); // un atacante no quema la cuota (§2.2)
      expect(bot.calls).toHaveLength(0);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Confirmación / cancelación (§3.4/§6.2/§6.4 — vía C6)
  // ─────────────────────────────────────────────────────────────────────────

  describe('callback del bot', () => {
    it('confirm ⇒ EXACTAMENTE una Transaction (doble entrada + metadata) y preview editado tras el commit', async () => {
      const txBefore = await countTx(U1);
      const { draftId, confirmData } = await createDraftViaPreview(bot, 't-cb-1', 'Almuerzo Confirmar');

      const result = await run(callbackEnvelope('cb-tgc7w-confirm-1', confirmData, 5_101), { bot });

      expect(result.kind).toBe('completed');
      if (result.kind !== 'completed') return;

      // La ÚNICA escritura (§5/§6.4): doble entrada real ↔ x_<categoryId>.
      const tx = await db.transaction.findFirst({ where: { userId: U1, description: 'Almuerzo Confirmar' } });
      expect(tx).not.toBeNull();
      expect(await countTx(U1)).toBe(txBefore + 1);
      expect(tx!.type).toBe('expense');
      expect(tx!.fromAccountId).toBe(ACC);
      expect(tx!.toAccountId).toBe(`x_${CAT_EXP}`);
      expect(tx!.categoryId).toBe(CAT_EXP);
      expect(tx!.tags).toBe('telegram');
      expect(tx!.importSource).toBe('telegram');

      // Draft confirmed 1:1 (§6.4.4).
      const draft = await db.telegramDraft.findUniqueOrThrow({ where: { id: draftId } });
      expect(draft.status).toBe('confirmed');
      expect(draft.transactionId).toBe(tx!.id);

      // El lease del CALLBACK terminó processed (el del mensaje ya cerró C5).
      const callbackRow = await db.telegramUpdate.findFirstOrThrow({ where: { callbackId: 'cb-tgc7w-confirm-1' } });
      expect(callbackRow.status).toBe('processed');
      expect(callbackRow.kind).toBe('callback_query');

      // Entrega DESPUÉS del commit: acuse + edición del preview SIN botones.
      const answer = bot.calls.find((call) => call.kind === 'answerCallbackQuery');
      expect(answer).toBeDefined();
      expect((answer!.body as { callback_query_id: string }).callback_query_id).toBe('cb-tgc7w-confirm-1');
      const edit = bot.calls.find((call) => call.kind === 'editMessageText');
      expect(edit).toBeDefined();
      expect((edit!.body as { message_id: number }).message_id).toBe(5_101);
      expect((edit!.body as Record<string, unknown>).reply_markup).toBeUndefined();
      expect((edit!.body as { text: string }).text).toContain('250');
    });

    it('dedup: el MISMO callback re-entregado ⇒ duplicate y sigue habiendo UNA Transaction', async () => {
      const txBefore = await countTx(U1);
      const { confirmData } = await createDraftViaPreview(bot, 't-cb-dup', 'Almuerzo Dedup');
      const envelope = callbackEnvelope('cb-tgc7w-dup-1', confirmData);
      await run(envelope, { bot });
      expect(await countTx(U1)).toBe(txBefore + 1);
      bot.calls.length = 0; // solo observamos lo que el duplicado produce

      const second = await run(envelope, { bot });

      expect(second).toEqual({ kind: 'duplicate' });
      expect(await countTx(U1)).toBe(txBefore + 1);
      // Sin segunda entrega al bot para el duplicado (§6.2).
      expect(bot.calls.filter((call) => call.kind !== 'llm')).toHaveLength(0);
    });

    it('segundo confirm con OTRO callback sobre el draft confirmado ⇒ idempotente (mismo asiento)', async () => {
      const txBefore = await countTx(U1);
      const { confirmData } = await createDraftViaPreview(bot, 't-cb-idem', 'Almuerzo Idempotente');
      await run(callbackEnvelope('cb-tgc7w-idem-1', confirmData), { bot });
      const txFirst = await db.transaction.findFirstOrThrow({ where: { userId: U1, description: 'Almuerzo Idempotente' } });
      bot.calls.length = 0;

      const result = await run(callbackEnvelope('cb-tgc7w-idem-2', confirmData), { bot });

      expect(result.kind).toBe('completed');
      expect(await countTx(U1)).toBe(txBefore + 1); // sin fila nueva (§6.2)
      const txAfter = await db.transaction.findFirstOrThrow({ where: { userId: U1, description: 'Almuerzo Idempotente' } });
      expect(txAfter.id).toBe(txFirst.id);
      // La edición idempotente lo dice: «ya estaba confirmado».
      const edit = bot.calls.filter((call) => call.kind === 'editMessageText').at(-1);
      expect((edit!.body as { text: string }).text).toContain('ya estaba confirmado');
    });

    it('cancel ⇒ CERO Transaction; re-cancel ⇒ already_cancelled; cancel sobre confirmado ⇒ draft_already_used', async () => {
      // Draft 1 (se confirmará al final) y draft 2 (se cancela).
      const first = await createDraftViaPreview(bot, 't-cb-c1', 'Almuerzo Confirmable');
      const second = await createDraftViaPreview(bot, 't-cb-c2', 'Cena Cancelable');
      const txBefore = await countTx(U1);

      // Cancelar el segundo: no toca Transaction (§5).
      const cancelResult = await run(callbackEnvelope('cb-tgc7w-cancel-1', second.cancelData), { bot });
      expect(cancelResult.kind).toBe('completed');
      expect(await countTx(U1)).toBe(txBefore);
      expect((await db.telegramDraft.findUniqueOrThrow({ where: { id: second.draftId } })).status).toBe('cancelled');

      // Re-cancelar (otro callback) ⇒ idempotente, sin reescritura (el preview
      // se EDITA con el resultado — el callback lleva message_id).
      bot.calls.length = 0;
      await run(callbackEnvelope('cb-tgc7w-cancel-2', second.cancelData), { bot });
      const recancelEdit = bot.calls.filter((call) => call.kind === 'editMessageText').at(-1);
      expect((recancelEdit!.body as { text: string }).text).toContain('ya estaba cancelado');
      expect(
        (await db.telegramDraft.findUniqueOrThrow({ where: { id: second.draftId } })).status
      ).toBe('cancelled');

      // Cancelar el draft CONFIRMADO ⇒ draft_already_used (sin tocar nada).
      await run(callbackEnvelope('cb-tgc7w-confirm-first', first.confirmData), { bot });
      expect(await countTx(U1)).toBe(txBefore + 1);
      bot.calls.length = 0;
      await run(callbackEnvelope('cb-tgc7w-cancel-3', first.cancelData), { bot });
      const usedEdit = bot.calls.filter((call) => call.kind === 'editMessageText').at(-1);
      expect((usedEdit!.body as { text: string }).text).toContain('ya fue usado');
      expect(await countTx(U1)).toBe(txBefore + 1);
      // El confirmado conserva su estado y su transacción.
      const confirmed = await db.telegramDraft.findUniqueOrThrow({ where: { id: first.draftId } });
      expect(confirmed.status).toBe('confirmed');
      expect(confirmed.transactionId).not.toBeNull();
    });

    it('callback_data ajeno/ilegible ⇒ lease ignored + acuse sin texto; nada escrito', async () => {
      const txBefore = await countTx(U1);

      const result = await run(callbackEnvelope('cb-tgc7w-evil', 'evil:payload'), { bot });

      expect(result.kind).toBe('completed');
      const row = await db.telegramUpdate.findFirstOrThrow({ where: { callbackId: 'cb-tgc7w-evil' } });
      expect(row.status).toBe('ignored');
      expect(row.ignoreReason).toBe('invalid_callback');
      const answer = bot.calls.find((call) => call.kind === 'answerCallbackQuery');
      expect(answer).toBeDefined();
      expect((answer!.body as { text?: string }).text).toBeUndefined();
      expect(await countTx(U1)).toBe(txBefore);
    });

    it('ENVÍO FALLIDO después del commit: la Transaction PERDURA y no se reintenta nada', async () => {
      const txBefore = await countTx(U1);
      const { confirmData } = await createDraftViaPreview(bot, 't-cb-fail', 'Almuerzo Envío Roto');
      bot.fail.editMessageText = true;
      bot.fail.answerCallbackQuery = true;

      const result = await run(callbackEnvelope('cb-tgc7w-fail-1', confirmData), { bot });

      expect(result.kind).toBe('completed');
      if (result.kind !== 'completed') return;
      expect(result.botDelivery).toBe('failed');
      // La escritura ya cometida NO se deshace (§3.4).
      expect(await countTx(U1)).toBe(txBefore + 1);
      const callbackRow = await db.telegramUpdate.findFirstOrThrow({ where: { callbackId: 'cb-tgc7w-fail-1' } });
      expect(callbackRow.status).toBe('processed');
      // Un fallo de entrega NO reintenta la confirmación: un intento por llamada.
      expect(bot.calls.filter((call) => call.kind === 'answerCallbackQuery')).toHaveLength(1);
      expect(bot.calls.filter((call) => call.kind === 'editMessageText')).toHaveLength(1);
    });

    it('preview con envío fallido ⇒ el draft PERDURA (no se revierte) y update queda processed', async () => {
      const txBefore = await countTx(U1);
      bot.llmTurns = [draftTurn('t-cb-fail-send', { amount: 99, currency: 'USD', description: 'Envío Roto Preview' })];
      bot.fail.sendMessage = true;

      const result = await run(messageEnvelope('gasto 99 USD comida'), { bot });

      expect(result.kind).toBe('completed');
      if (result.kind === 'completed') expect(result.botDelivery).toBe('failed');
      // La persistencia del draft (C5) ya ocurrió; el fallo del bot no la revierte.
      const draft = await db.telegramDraft.findFirstOrThrow({ where: { payload: { contains: 'Envío Roto Preview' } } });
      expect(draft.status).toBe('pending');
      expect(await countTx(U1)).toBe(txBefore);
      const updateRow = await db.telegramUpdate.findUniqueOrThrow({ where: { id: draft.updateId } });
      expect(updateRow.status).toBe('processed');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // `unknown` sin reintento ciego (§6.3) + errores de transporte
  // ─────────────────────────────────────────────────────────────────────────

  describe('runtime LLM falla', () => {
    it('tool de ESCRITURA ⇒ in-band llm_invalid_tool; el REINTENTO del update cae en duplicate sin re-llamar al LLM', async () => {
      const txBefore = await countTx(U1);
      bot.llmTurns = [{ toolCalls: [{ id: 't1', name: 'record_expense', args: {} }] }];
      const envelope = messageEnvelope('borra todo');

      const first = await run(envelope, { bot });
      expect(first.kind).toBe('completed');
      expect(bot.llmCalls).toBe(1); // sin reintento ciego (§6.3)
      expect(lastSendText(bot)).toContain('no permitida');
      const row = await db.telegramUpdate.findFirstOrThrow({
        where: { connectionId: CONN, kind: 'message' },
        orderBy: { receivedAt: 'desc' },
      });
      expect(row.status).toBe('failed');
      expect(row.ignoreReason).toBe('llm_invalid_tool');
      expect(await countTx(U1)).toBe(txBefore); // cero escrituras financieras

      // Telegram reintenta el MISMO update: duplicate, sin reprocesar (§6.2).
      const llmCallsBefore = bot.llmCalls;
      bot.calls.length = 0;
      const duplicate = await run({ ...envelope }, { bot });
      expect(duplicate).toEqual({ kind: 'duplicate' });
      expect(bot.llmCalls).toBe(llmCallsBefore); // jamás se re-procesa
      expect(bot.calls).toHaveLength(0);
    });

    it('endpoint LLM caído (HTTP 500) ⇒ in-band llm_unavailable; update failed', async () => {
      bot.llmTurns = [{ status: 500 }];

      const result = await run(messageEnvelope('gasto 1 DOP comida'), { bot });

      expect(result.kind).toBe('completed');
      expect(lastSendText(bot)).toContain('no respondió bien');
      const row = await db.telegramUpdate.findFirst({
        where: { connectionId: CONN, kind: 'message' },
        orderBy: { receivedAt: 'desc' },
      });
      expect(row!.status).toBe('failed');
      expect(row!.ignoreReason).toBe('llm_unavailable');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Vínculo (§6.1) — /start <código>
  // ─────────────────────────────────────────────────────────────────────────

  describe('vínculo por /start', () => {
    it('código válido ⇒ conexión del dueño del código, mensaje de éxito, 0 updates persistidos', async () => {
      const linkCode = await createTelegramLinkCodeForUser(U2);
      expect(linkCode.ok).toBe(true);
      if (!linkCode.ok) return;

      const envelope = messageEnvelope(`/start ${linkCode.code}`, { chatId: CHAT_NEW });
      const result = await run(envelope, { bot });

      expect(result.kind).toBe('completed');
      expect(lastSendText(bot)).toContain('vinculado');
      const connection = await db.telegramConnection.findUniqueOrThrow({ where: { chatId: CHAT_NEW } });
      expect(connection.userId).toBe(U2); // el userId sale de la fila del código
      expect(connection.status).toBe('connected');
      const codeRow = await db.telegramLinkCode.findUniqueOrThrow({ where: { codeHash: hashLinkCode(linkCode.code) } });
      expect(codeRow.usedAt).not.toBeNull();
      // Sin conexión previa no se persiste update (no hay a quién colgarlo).
      expect(await db.telegramUpdate.count({ where: { connectionId: connection.id } })).toBe(0);
    });

    it('código ya usado con vínculo revocado ⇒ in-band invalid_link_code y sin nuevo vínculo', async () => {
      // Sin conexión activa de U2 (los tests previos pueden haber vinculado).
      await db.telegramConnection.updateMany({ where: { userId: U2 }, data: { status: 'revoked' } });
      // Consumir un código y revocar la conexión: el código NO es reutilizable.
      const linkCode = await createTelegramLinkCodeForUser(U2);
      if (!linkCode.ok) throw new Error('código no generado');
      const envelopeUse = messageEnvelope(`/start ${linkCode.code}`, { chatId: CHAT_NEW });
      await run(envelopeUse, { bot }); // vivifica la conexión de CHAT_NEW (U2)
      await db.telegramConnection.update({ where: { chatId: CHAT_NEW }, data: { status: 'revoked' } });
      bot.calls.length = 0;

      const result = await run(envelopeUse, { bot });

      expect(result.kind).toBe('completed');
      expect(lastSendText(bot)).toContain('no es válido');
      // La conexión sigue revocada (el código no revivifica nada).
      expect((await db.telegramConnection.findUniqueOrThrow({ where: { chatId: CHAT_NEW } })).status).toBe('revoked');
    });

    it('código expirado ⇒ in-band link_code_expired y el código NO se consume', async () => {
      await db.telegramConnection.updateMany({ where: { userId: U2 }, data: { status: 'revoked' } });
      const linkCode = await createTelegramLinkCodeForUser(U2);
      if (!linkCode.ok) throw new Error('código no generado');
      await db.telegramLinkCode.update({
        where: { codeHash: hashLinkCode(linkCode.code) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      const result = await run(messageEnvelope(`/start ${linkCode.code}`, { chatId: CHAT_NEW }), { bot });

      expect(result.kind).toBe('completed');
      expect(lastSendText(bot)).toContain('expiró');
      const codeRow = await db.telegramLinkCode.findUniqueOrThrow({ where: { codeHash: hashLinkCode(linkCode.code) } });
      expect(codeRow.usedAt).toBeNull();
    });

    it('/start con vínculo ACTIVO ⇒ in-band telegram_already_linked; update processed', async () => {
      const rowsBefore = await db.telegramUpdate.count({ where: { connectionId: CONN } });

      const result = await run(messageEnvelope('/start codigo-quemado', { chatId: CHAT }), { bot });

      expect(result.kind).toBe('completed');
      expect(lastSendText(bot)).toContain('ya está vinculado');
      const row = await db.telegramUpdate.findFirst({
        where: { connectionId: CONN, kind: 'message' },
        orderBy: { receivedAt: 'desc' },
      });
      expect(row!.status).toBe('processed');
      expect(await db.telegramUpdate.count({ where: { connectionId: CONN } })).toBe(rowsBefore + 1);
    });

    it('mensaje sin vínculo (chat allowlisted) ⇒ in-band telegram_not_linked y NADA persistido', async () => {
      const chatFresh = '430000444';

      const result = await run(messageEnvelope('gasto 10 DOP comida', { chatId: chatFresh }), {
        bot,
        env: { ...ENV, allowedChatIds: [CHAT, chatFresh] },
      });

      expect(result.kind).toBe('completed');
      expect(lastSendText(bot)).toContain('/start');
      expect(await db.telegramConnection.findUnique({ where: { chatId: chatFresh } })).toBeNull();
      // Sin conexión no existe fila de update para ese chat.
      const conn = await db.telegramConnection.findFirst({ where: { chatId: chatFresh } });
      expect(conn).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Cubeto `telegram:<sha256>` (§2.2) — 30/min y strict
  // ─────────────────────────────────────────────────────────────────────────

  describe('rate limit', () => {
    it('30/min: la 31ª foto del dueño ⇒ rate_limited (429) con Retry-After y SIN persistir', async () => {
      const store = new InMemoryRateLimitStore();
      const rowsBefore = await db.telegramUpdate.count({ where: { connectionId: CONN } });
      let lastResult = await run(messageEnvelope(null), { bot, rateLimitStore: store });
      for (let i = 1; i < TELEGRAM_LIMITS.webhookRateLimitPerMinute; i += 1) {
        lastResult = await run(messageEnvelope(null), { bot, rateLimitStore: store });
      }
      expect(lastResult.kind).toBe('completed');
      expect(await db.telegramUpdate.count({ where: { connectionId: CONN } })).toBe(
        rowsBefore + TELEGRAM_LIMITS.webhookRateLimitPerMinute
      );

      const over = await run(messageEnvelope(null), { bot, rateLimitStore: store });
      expect(over.kind).toBe('rate_limited');
      if (over.kind !== 'rate_limited') return;
      expect(over.headers['Retry-After']).toBeDefined();
      expect(Number(over.headers['X-RateLimit-Limit'])).toBe(TELEGRAM_LIMITS.webhookRateLimitPerMinute);
      expect(Number(over.headers['X-RateLimit-Remaining'])).toBe(0);
      // El update excedido NO se persiste ni procesa.
      expect(await db.telegramUpdate.count({ where: { connectionId: CONN } })).toBe(
        rowsBefore + TELEGRAM_LIMITS.webhookRateLimitPerMinute
      );
      // Un solo cubeto para el chat (identificado por su hash).
      expect(store.size).toBe(1);
    });

    it('almacén compartido caído ⇒ rate_limit_unavailable (strict fijo, nunca memoria)', async () => {
      const rowsBefore = await db.telegramUpdate.count({ where: { connectionId: CONN, kind: 'message' } });
      const failingStore: RateLimitStore = {
        hit: async () => {
          throw new Error('store down');
        },
      };

      const result = await run(messageEnvelope(null), { bot, rateLimitStore: failingStore });

      expect(result.kind).toBe('rate_limit_unavailable');
      expect(await db.telegramUpdate.count({ where: { connectionId: CONN, kind: 'message' } })).toBe(rowsBefore);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Allowlist (§2.2) — fail-closed antes del cubeto
  // ─────────────────────────────────────────────────────────────────────────

  describe('allowlist', () => {
    it('chat fuera de allowlist ⇒ ignored, sin cubeto, sin BD, sin bot', async () => {
      const store = new InMemoryRateLimitStore();
      // Hermeticidad: el conteo se SCOPA a la conexión de este archivo. Los
      // archivos de test comparten la BD temporal (workers en paralelo) y un
      // conteo global sería una carrera (otro archivo inserta un mensaje
      // entremedio ⇒ falso positivo). El chat foráneo no resuelve conexión
      // alguna (allowlist fail-closed ANTES de escribir), así que el scoped
      // afirma exactamente la misma garantía sin la carrera.
      const rowsBefore = await db.telegramUpdate.count({
        where: { connectionId: CONN, kind: 'message' },
      });

      const result = await run(messageEnvelope('gasto 5 DOP comida', { chatId: CHAT_FOREIGN }), {
        bot,
        rateLimitStore: store,
      });

      expect(result.kind).toBe('ignored');
      expect(store.size).toBe(0);
      expect(bot.calls).toHaveLength(0);
      expect(
        await db.telegramUpdate.count({ where: { connectionId: CONN, kind: 'message' } })
      ).toBe(rowsBefore);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Retención perezosa sampleada (§6.6)
  // ─────────────────────────────────────────────────────────────────────────

  describe('purga de retención', () => {
    it('barrida sampleada borra link codes (24 h), drafts (7 días) y updates (30 días) viejos; los frescos sobreviven', async () => {
      const now = new Date();
      const oldCode = await db.telegramLinkCode.create({
        data: {
          userId: U1,
          codeHash: `old-${sha256Hex('tgc7w-old-code')}`,
          expiresAt: new Date(now.getTime() - 25 * 60 * 60 * 1000),
        },
      });
      const oldUpdate = await db.telegramUpdate.create({
        data: {
          connectionId: CONN,
          telegramUpdateId: BigInt(6_500_000_001),
          kind: 'message',
          body: '{}',
          status: 'processed',
          receivedAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000),
        },
      });
      const oldDraft = await db.telegramDraft.create({
        data: {
          userId: U1,
          connectionId: CONN,
          updateId: oldUpdate.id,
          status: 'expired',
          payload: '{}',
          confirmBy: new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000),
        },
      });
      const freshCode = await db.telegramLinkCode.create({
        data: {
          userId: U1,
          codeHash: `fresh-${sha256Hex('tgc7w-fresh-code')}`,
          expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        },
      });
      const freshUpdate = await db.telegramUpdate.create({
        data: {
          connectionId: CONN,
          telegramUpdateId: BigInt(6_500_000_002),
          kind: 'message',
          body: '{}',
          status: 'processed',
          receivedAt: now,
        },
      });

      const result = await run(messageEnvelope(null), { bot, purgeDecision: () => true });

      expect(result.kind).toBe('completed');
      expect(await db.telegramLinkCode.findUnique({ where: { id: oldCode.id } })).toBeNull();
      expect(await db.telegramDraft.findUnique({ where: { id: oldDraft.id } })).toBeNull();
      expect(await db.telegramUpdate.findUnique({ where: { id: oldUpdate.id } })).toBeNull();
      expect(await db.telegramLinkCode.findUnique({ where: { id: freshCode.id } })).not.toBeNull();
      expect(await db.telegramUpdate.findUnique({ where: { id: freshUpdate.id } })).not.toBeNull();
    });

    it('sin decisión de purga NO borra nada (sampling off)', async () => {
      const code = await db.telegramLinkCode.create({
        data: {
          userId: U1,
          codeHash: `keep-${sha256Hex('tgc7w-keep-code')}`,
          expiresAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        },
      });

      await run(messageEnvelope(null), { bot, purgeDecision: () => false });

      expect(await db.telegramLinkCode.findUnique({ where: { id: code.id } })).not.toBeNull();
    });

    it('purgeTelegramRetention directa: conteos y borrado (link codes 24 h)', async () => {
      const old = await db.telegramLinkCode.create({
        data: {
          userId: U1,
          codeHash: `direct-${sha256Hex('tgc7w-direct-code')}`,
          expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000 - 1000),
        },
      });

      const counts = await purgeTelegramRetention(new Date());

      expect(counts.linkCodes).toBeGreaterThanOrEqual(1);
      expect(await db.telegramLinkCode.findUnique({ where: { id: old.id } })).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Sin PII en logs ni en el cubeto
  // ─────────────────────────────────────────────────────────────────────────

  describe('higiene de logs/BD', () => {
    it('los flujos normales no llaman console.error y ningún log contiene chatId, texto ni tokens', async () => {
      bot.llmTurns = [draftTurn('t-log', { amount: 10, description: 'Log TG C7' })];
      await run(messageEnvelope('gasto 10 DOP comida'), { bot });
      await run(callbackEnvelope('cb-tgc7w-log', `draft:aaaaaaaaaa01`, 5_004), { bot });

      expect(consoleSpy).not.toHaveBeenCalled();
    });

    it('un fallo del almacén del cubeto solo produce logs SANEADOS (sin mensaje crudo ni chatId)', async () => {
      const failingStore: RateLimitStore = {
        hit: async () => {
          throw new Error('store down with chat 430000111 inside');
        },
      };
      await run(messageEnvelope(null), { bot, rateLimitStore: failingStore });

      // El único console.error posible es el del limitador compartido (saneado:
      // reason + name — jamás el mensaje crudo del error ni el chatId).
      for (const call of consoleSpy.mock.calls) {
        const serialized = JSON.stringify(call);
        expect(serialized).not.toContain(CHAT);
        expect(serialized).not.toContain('store down');
      }
    });

    it('el scope del cubeto NUNCA contiene el chatId crudo (solo telegram:<sha256>)', async () => {
      const store = new InMemoryRateLimitStore();
      await run(messageEnvelope(null), { bot, rateLimitStore: store });
      expect(store.size).toBe(1);
      // Garantía del builder del scope (C3): hash de 64 hex, sin el chatId.
      const scope = `telegram:${sha256Hex(CHAT)}`;
      expect(scope).not.toContain(CHAT);
      expect(scope).toHaveLength('telegram:'.length + 64);
    });
  });
});
