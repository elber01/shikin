import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { POST, GET, DELETE, OPTIONS } from '@/app/api/telegram/webhook/route';
import { telegramRateLimitScope } from '@/lib/telegram/security';
import type { FetchLike } from '@/lib/telegram/clients';

/**
 * Incremento C7 — TRANSPORTE del webhook (`POST /api/telegram/webhook`) contra
 * la BD REAL (SQLite TEMPORAL) con el env del servidor SIMULADO (`vi.stubEnv`)
 * y el Bot API/LLM interceptados a nivel de `fetch` global (ningún test toca
 * la red). Spec: `docs/specs/telegram-agent.md` §2.2/§4.
 *
 * Cubierto (el orden EXACTO del transporte §2.2):
 * - `GET`/`DELETE`/`OPTIONS` ⇒ 405 `method_not_allowed` (shape snake_case).
 * - Secreto: sin header o incorrecto ⇒ 401 `unauthorized` — y el check va
 *   ANTES del kill switch (sin secreto no hay 200 ignored).
 * - Kill switch apagado (`TELEGRAM_AGENT_ENABLED`≠1 o token ausente) ⇒
 *   `200 {"ok":true,"ignored":true}` ANTES de parsear el body (un body
 *   basura sigue siendo 200 ignored) y sin BD ni cubeto.
 * - Tamaño: `content-length` declarado > 16 KiB ⇒ 413; body REAL > 16 KiB con
 *   content-length mentiroso ⇒ 413 (lectura acotada).
 * - JSON: content-type ajeno, body no-JSON y JSON que no es un update de
 *   Telegram ⇒ 400 `invalid_json`.
 * - Allowlist: chat fuera ⇒ 200 ignored SIN cubeto (una petición legítima
 *   posterior conserva los 30 hits) y sin persistir nada.
 * - Dedup de Telegram: el MISMO update dos veces ⇒ segunda `200 duplicate`.
 * - Mensaje sin LLM configurado ⇒ 200 {"ok":true} + respuesta in-band del bot
 *   (fetch global) + update `failed`/`llm_not_configured`.
 * - Rate limit vía la fila REAL del cubeto compartido (`RateLimitBucket` con
 *   30 hits) ⇒ 429 `rate_limited` con `Retry-After`/`X-RateLimit-*`.
 * - `db/custom.db` jamás tocado (BD temporal del global-setup) y sin PII en
 *   las respuestas (nunca el chatId crudo ni el token).
 */

vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  // `ensureDb` es infra de arranque (seed dev en file-SQLite); en los tests la
  // saltamos para no sembrar el usuario de desarrollo en la BD temporal.
  return { ...actual, ensureDb: vi.fn(async () => {}) };
});

const U1 = 'tgc7r-user';
const CHAT = '431000111'; // allowlisted y vinculado
const CHAT_FOREIGN = '431000999'; // NUNCA allowlisted
const CONN = 'tgc7r-conn';

const WEBHOOK_SECRET = 'whsec-tgc7r';
const BOT_TOKEN = '123456:tgc7r-token-not-real';

const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

let fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
const fakeGlobalFetch: FetchLike = async (url, init) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  fetchCalls.push({ url, body });
  return new Response(JSON.stringify({ ok: true, result: {} }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};

function webhookRequest(update: unknown, opts?: {
  secret?: string | null;
  contentType?: string | null;
  contentLength?: string | null;
  rawBody?: string;
}): Request {
  const headers: Record<string, string> = {};
  if (opts?.secret !== null) headers[SECRET_HEADER] = opts?.secret ?? WEBHOOK_SECRET;
  if (opts?.contentType !== null) headers['content-type'] = opts?.contentType ?? 'application/json';
  if (opts?.contentLength) headers['content-length'] = opts.contentLength;
  return new Request('http://localhost/api/telegram/webhook', {
    method: 'POST',
    headers,
    body: opts?.rawBody ?? JSON.stringify(update),
  });
}

function messageUpdate(text: string | null, chatId: string, updateId: number): unknown {
  return {
    update_id: updateId,
    message: {
      message_id: 6_000 + (updateId % 1000),
      chat: { id: Number(chatId), type: 'private' },
      ...(text === null ? {} : { text }),
    },
  };
}

async function countUpdates(): Promise<number> {
  return db.telegramUpdate.count({ where: { connection: { chatId: CHAT } } });
}

describe('webhook Telegram — transporte (C7, BD temporal)', () => {
  beforeAll(async () => {
    await db.user.create({
      data: { id: U1, email: 'tgc7r-user@example.invalid', name: 'TG C7 Route', passwordHash: 'x' },
    });
    await db.telegramConnection.create({
      data: { id: CONN, userId: U1, chatId: CHAT, status: 'connected' },
    });
  });

  beforeEach(() => {
    fetchCalls = [];
    vi.stubGlobal('fetch', vi.fn(fakeGlobalFetch));
    vi.stubEnv('TELEGRAM_AGENT_ENABLED', '1');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', BOT_TOKEN);
    vi.stubEnv('TELEGRAM_WEBHOOK_SECRET', WEBHOOK_SECRET);
    // SOLO el chat del dueño está allowlisted (CHAT_FOREIGN jamás).
    vi.stubEnv('TELEGRAM_ALLOWED_CHAT_IDS', CHAT);
    // Sin LLM_* ⇒ llm_not_configured in-band (§2.2) — el default del entorno.
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await db.telegramConnection.deleteMany({ where: { userId: U1 } });
    await db.telegramLinkCode.deleteMany({ where: { userId: U1 } });
    await db.user.deleteMany({ where: { id: U1 } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('GET / DELETE / OPTIONS ⇒ 405 method_not_allowed con shape snake_case', async () => {
    for (const [handler, method] of [
      [GET, 'GET'],
      [DELETE, 'DELETE'],
      [OPTIONS, 'OPTIONS'],
    ] as const) {
      const response = await handler();
      expect(response.status, method).toBe(405);
      const body = (await response.json()) as { success: boolean; error: string; message: string };
      expect(body.success).toBe(false);
      expect(body.error).toBe('method_not_allowed');
      expect(body.message.length).toBeGreaterThan(0);
    }
  });

  it('401 unauthorized SIN header de secreto y con secreto INCORRECTO — antes del kill switch', async () => {
    vi.stubEnv('TELEGRAM_AGENT_ENABLED', ''); // kill switch apagado: aún así 401 primero
    const noSecret = await POST(webhookRequest(messageUpdate('hola', CHAT, 1), { secret: null }));
    expect(noSecret.status).toBe(401);
    expect(await noSecret.json()).toMatchObject({ success: false, error: 'unauthorized' });

    const badSecret = await POST(webhookRequest(messageUpdate('hola', CHAT, 2), { secret: 'wrong-secret' }));
    expect(badSecret.status).toBe(401);
    expect(await badSecret.json()).toMatchObject({ success: false, error: 'unauthorized' });

    // Ni BD ni bot: nada se procesó.
    expect(fetchCalls).toHaveLength(0);
    expect(await countUpdates()).toBe(0);
  });

  it('kill switch APAGADO (flag≠1 o token ausente) ⇒ 200 {"ok":true,"ignored":true} aunque el body sea basura', async () => {
    vi.stubEnv('TELEGRAM_AGENT_ENABLED', '');
    const response = await POST(webhookRequest('esto no es json', { rawBody: 'esto no es json' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
    expect(fetchCalls).toHaveLength(0); // sin BD ni bot (§2.2)

    vi.stubEnv('TELEGRAM_AGENT_ENABLED', '1');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    const withoutToken = await POST(webhookRequest('tampoco json', { rawBody: 'tampoco json' }));
    expect(withoutToken.status).toBe(200);
    expect(await withoutToken.json()).toEqual({ ok: true, ignored: true });
    expect(await countUpdates()).toBe(0);
  });

  it('413 payload_too_large: por content-length declarado Y por body real (lectura acotada)', async () => {
    // 1) Declarado > 16 KiB (el body real es pequeño).
    const declared = await POST(
      webhookRequest(messageUpdate('hola', CHAT, 3), { contentLength: String(17 * 1024) })
    );
    expect(declared.status).toBe(413);
    expect(await declared.json()).toMatchObject({ success: false, error: 'payload_too_large' });

    // 2) Body REAL > 16 KiB con content-length mentiroso (faltante).
    const bigText = 'x'.repeat(17 * 1024);
    const real = await POST(
      webhookRequest(null, {
        rawBody: JSON.stringify({ update_id: 4, message: { chat: { id: Number(CHAT) }, text: bigText } }),
        contentLength: '10', // mentira: el stream manda ~17 KiB
      })
    );
    expect(real.status).toBe(413);
    expect(await real.json()).toMatchObject({ success: false, error: 'payload_too_large' });
  });

  it('400 invalid_json: content-type ajeno, body no-JSON y JSON que no es un update de Telegram', async () => {
    const wrongType = await POST(
      webhookRequest(messageUpdate('hola', CHAT, 5), { contentType: 'text/plain' })
    );
    expect(wrongType.status).toBe(400);
    expect(await wrongType.json()).toMatchObject({ success: false, error: 'invalid_json' });

    const notJson = await POST(webhookRequest('no-soy-json', { rawBody: 'no-soy-json' }));
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toMatchObject({ success: false, error: 'invalid_json' });

    const notUpdate = await POST(webhookRequest({ hello: 'world' }));
    expect(notUpdate.status).toBe(400);
    expect(await notUpdate.json()).toMatchObject({ success: false, error: 'invalid_json' });

    expect(fetchCalls).toHaveLength(0);
  });

  it('chat fuera de allowlist ⇒ 200 ignored SIN cubeto (el dueño conserva su cuota) y sin persistir', async () => {
    const response = await POST(webhookRequest(messageUpdate('gasto 1 DOP x', CHAT_FOREIGN, 6)));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
    expect(fetchCalls).toHaveLength(0);
    expect(await countUpdates()).toBe(0);

    // El cubeto del chat ajeno NO existe (la cuota del dueño queda intacta).
    const bucket = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT "id" FROM "RateLimitBucket" WHERE "id" = ?`,
      telegramRateLimitScope(CHAT_FOREIGN)
    );
    expect(bucket).toHaveLength(0);
  });

  it('mensaje del dueño sin LLM configurado ⇒ 200 {"ok":true} + in-band llm_not_configured + update failed', async () => {
    const response = await POST(webhookRequest(messageUpdate('gasto 250 DOP comida', CHAT, 7)));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });

    // El bot respondió IN-BAND por el fetch global (interceptado).
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toContain('/sendMessage');
    const text = (fetchCalls[0].body as { text: string }).text;
    expect(text).toContain('no está configurado');
    // La RESPUESTA HTTP jamás filtra el token (el fetch interceptado lo lleva
    // en el path de la Bot API por diseño — nunca en un body de respuesta).

    const row = await db.telegramUpdate.findFirst({ where: { connectionId: CONN, kind: 'message' } });
    expect(row).not.toBeNull();
    expect(row!.status).toBe('failed');
    expect(row!.ignoreReason).toBe('llm_not_configured');
  });

  it('el MISMO update entregado dos veces ⇒ segunda respuesta 200 {"ok":true,"duplicate":true}', async () => {
    const update = messageUpdate('gasto 5 DOP comida', CHAT, 8);
    const first = await POST(webhookRequest(update));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const second = await POST(webhookRequest(update));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, duplicate: true });
    // El duplicado no volvió a llamar al bot.
    expect(fetchCalls).toHaveLength(1);
  });

  it('429 rate_limited con cabeceras cuando el cubeto compartido ya gastó los 30 hits', async () => {
    const scope = telegramRateLimitScope(CHAT);
    const now = Date.now();
    const rowsBefore = await countUpdates();
    // La fila REAL del almacén compartido (misma SQL que usa el webhook).
    await db.$executeRawUnsafe(
      `INSERT INTO "RateLimitBucket" ("id","hits","windowStartMs","expiresAtMs","updatedAtMs")
       VALUES (?, 30, ?, ?, ?)
       ON CONFLICT("id") DO UPDATE SET "hits" = 30, "expiresAtMs" = ?`,
      scope,
      now,
      now + 60_000,
      now,
      now + 60_000
    );

    const response = await POST(webhookRequest(messageUpdate('gasto 1 DOP x', CHAT, 9)));

    expect(response.status).toBe(429);
    const body = (await response.json()) as { success: boolean; error: string };
    expect(body).toMatchObject({ success: false, error: 'rate_limited' });
    expect(response.headers.get('Retry-After')).toBeDefined();
    expect(Number(response.headers.get('x-ratelimit-limit'))).toBe(30);
    expect(Number(response.headers.get('x-ratelimit-remaining'))).toBe(0);

    // Limpieza: la fila del cubeto no contamina otros tests.
    await db.$executeRawUnsafe(`DELETE FROM "RateLimitBucket" WHERE "id" = ?`, scope);
    // El update excedido no se procesó (ni persistió).
    expect(await countUpdates()).toBe(rowsBefore);
  });

  it('las respuestas 2xx no filtran ni el token del bot ni el chatId completo', async () => {
    const response = await POST(webhookRequest(messageUpdate('hola', CHAT_FOREIGN, 10)));
    const serialized = JSON.stringify(await response.json());
    expect(serialized).not.toContain(BOT_TOKEN);
    expect(serialized).not.toContain(CHAT_FOREIGN);
    expect(serialized).not.toContain(CHAT);
  });
});
