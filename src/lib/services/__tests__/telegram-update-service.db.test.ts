import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import {
  InMemoryRateLimitStore,
  RateLimitUnavailableError,
} from '@/lib/services/rate-limit';
import {
  claimTelegramUpdate,
  createTelegramWebhookRateLimiter,
  finalizeTelegramUpdate,
  purgeExpiredTelegramUpdates,
  resolveActiveTelegramConnectionForChat,
  routeTelegramUpdateBody,
} from '@/lib/services/telegram-update-service';
import { telegramRateLimitScope } from '@/lib/telegram/security';
import type { SanitizedUpdateBody } from '@/lib/telegram/contracts';

/**
 * Incremento C5 — servicio de updates Telegram contra la BD REAL (SQLite
 * TEMPORAL; la monta `tests/global-setup.ts` — nunca `db/custom.db`, nunca
 * Turso). Spec: `docs/specs/telegram-agent.md` §2.2/§6.2/§6.6.
 *
 * Cubierto:
 * - Resolución de la conexión activa por chat (orquestación del webhook).
 * - Reclamo (lease) por CREATE con dedup `telegramUpdateId`/`callbackId`
 *   unique — secuencial, concurrente y tras finalizar (redelivery).
 * - Body canónico persistido: SOLO la proyección saneada (nada del envelope
 *   crudo de Telegram, nada de PII), re-validado antes de escribir.
 * - `userId` derivado de la conexión; chatId del body debe coincidir.
 * - Estados: lease `received` → finalización ÚNICA e idempotente hacia
 *   `processed`/`ignored`/`failed`, scoped a la conexión.
 * - Enrutado puro del update proyectado (callback / texto / sin texto).
 * - Retención perezosa: purga a 30 días (y cascada del draft colgante).
 * - Fábrica del limitador del webhook: política 30/min, scope SOLO hash,
 *   `failMode: 'strict'` (almacén caído ⇒ RateLimitUnavailableError).
 * - Cero logs de consola en todo el ciclo (sin PII ni secretos por ahí).
 */

const U1 = 'tgc5u-user';
const U2 = 'tgc5u-other';

const CHAT_MAIN = '429811201';
const CHAT_REVOKED = '429811202';
const CHAT_OTHER = '429811203';

const CONN = 'tgc5u-conn-main';
const CONN_REVOKED = 'tgc5u-conn-revoked';
const CONN_OTHER = 'tgc5u-conn-other';

/** Secuencia determinista para `telegramUpdateId` (BigInt unique global). */
let updateSeq = 0;
function nextTelegramUpdateId(): number {
  updateSeq += 1;
  return 9_300_000_000 + updateSeq;
}

function makeBody(overrides?: {
  updateId?: number;
  kind?: 'message' | 'callback_query';
  chatId?: string;
  text?: string;
  callbackId?: string;
}): SanitizedUpdateBody {
  const kind = overrides?.kind ?? 'message';
  const text = overrides?.text;
  const callbackId = overrides?.callbackId;
  return {
    updateId: overrides?.updateId ?? nextTelegramUpdateId(),
    kind,
    chatId: overrides?.chatId ?? CHAT_MAIN,
    ...(kind === 'message' && text !== undefined ? { text } : {}),
    ...(kind === 'callback_query' && callbackId !== undefined ? { callbackId } : {}),
  };
}

describe('telegram-update-service (C5) — BD temporal', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: U1, email: 'tgc5u-user@example.invalid', name: 'TG C5 User', passwordHash: 'not-a-real-hash' },
        { id: U2, email: 'tgc5u-other@example.invalid', name: 'TG C5 Other', passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.telegramConnection.createMany({
      data: [
        { id: CONN, userId: U1, chatId: CHAT_MAIN, status: 'connected' },
        { id: CONN_REVOKED, userId: U1, chatId: CHAT_REVOKED, status: 'revoked', revokedAt: new Date() },
        { id: CONN_OTHER, userId: U2, chatId: CHAT_OTHER, status: 'connected' },
      ],
    });
  });

  afterAll(async () => {
    // TelegramConnection cascada updates + drafts; User cascada el resto.
    await db.telegramConnection.deleteMany({ where: { userId: { in: [U1, U2] } } });
    await db.user.deleteMany({ where: { id: { in: [U1, U2] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Resolución de conexión por chat (orquestación del webhook)
  // ─────────────────────────────────────────────────────────────────────────

  describe('resolveActiveTelegramConnectionForChat', () => {
    it('devuelve la conexión activa con su userId (verdad del servidor)', async () => {
      const resolved = await resolveActiveTelegramConnectionForChat(CHAT_MAIN);
      expect(resolved).toEqual({ connectionId: CONN, userId: U1 });
    });

    it('una conexión revocada NO opera (§6.1)', async () => {
      expect(await resolveActiveTelegramConnectionForChat(CHAT_REVOKED)).toBeNull();
    });

    it('un chat sin vínculo ⇒ null (webhook responde telegram_not_linked)', async () => {
      expect(await resolveActiveTelegramConnectionForChat('429811999')).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Reclamo (lease) + dedup (§6.2)
  // ─────────────────────────────────────────────────────────────────────────

  describe('claimTelegramUpdate', () => {
    it('reclama y persiste SOLO la proyección canónica (sin envelope crudo ni PII)', async () => {
      const telegramUpdateId = nextTelegramUpdateId();
      const claim = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ updateId: telegramUpdateId, text: 'gasto 250 DOP comida' }),
      });

      expect(claim.ok).toBe(true);
      if (!claim.ok) throw new Error('el reclamo debía ganar');
      expect(claim.duplicate).toBe(false);
      expect(claim.update.userId).toBe(U1); // derivado de la conexión
      expect(claim.update.kind).toBe('message');
      expect(claim.update.text).toBe('gasto 250 DOP comida');
      expect(claim.update.telegramUpdateId).toBe(BigInt(telegramUpdateId));

      const row = await db.telegramUpdate.findUnique({ where: { id: claim.update.id } });
      expect(row).not.toBeNull();
      expect(row!.status).toBe('received'); // lease: reclamado, sin finalizar
      expect(row!.connectionId).toBe(CONN);
      const body = JSON.parse(row!.body) as Record<string, unknown>;
      // Claves canónicas EXACTAS — nada del payload crudo de Telegram.
      expect(Object.keys(body).sort()).toEqual(['chatId', 'kind', 'text', 'updateId']);
      expect(body['text']).toBe('gasto 250 DOP comida');
    });

    it('callback_query: callbackId persistido y dedup por él (unique)', async () => {
      const first = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ kind: 'callback_query', callbackId: 'cb-tgc5u-1' }),
      });
      expect(first.ok).toBe(true);

      const second = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ kind: 'callback_query', callbackId: 'cb-tgc5u-1' }),
      });
      expect(second).toEqual({ ok: false, code: 'duplicate' });
    });

    it('reintento del MISMO updateId ⇒ duplicate (§6.2: a lo sumo una vez)', async () => {
      const body = makeBody({ text: 'gasto 10' });
      const first = await claimTelegramUpdate({ connectionId: CONN, body });
      expect(first.ok).toBe(true);
      const retry = await claimTelegramUpdate({ connectionId: CONN, body });
      expect(retry).toEqual({ ok: false, code: 'duplicate' });
    });

    it('redelivery tras finalizar TAMBIÉN es duplicate (nunca se reprocesa)', async () => {
      const body = makeBody({ text: 'gasto 11' });
      const first = await claimTelegramUpdate({ connectionId: CONN, body });
      if (!first.ok) throw new Error('el primer reclamo debía ganar');
      await finalizeTelegramUpdate({
        updateId: first.update.id,
        connectionId: CONN,
        status: 'processed',
      });
      const retry = await claimTelegramUpdate({ connectionId: CONN, body });
      expect(retry).toEqual({ ok: false, code: 'duplicate' });
    });

    it('dos reclamos CONCURRENTES del mismo update ⇒ exactamente un ganador', async () => {
      const body = makeBody({ text: 'gasto concurrente' });
      const settled = await Promise.allSettled([
        claimTelegramUpdate({ connectionId: CONN, body }),
        claimTelegramUpdate({ connectionId: CONN, body }),
      ]);
      const fulfilled = settled.filter(
        (s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof claimTelegramUpdate>>> =>
          s.status === 'fulfilled'
      );
      expect(fulfilled).toHaveLength(2);
      const winners = fulfilled.filter((s) => s.value.ok);
      const losers = fulfilled.filter((s) => !s.value.ok && s.value.code === 'duplicate');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
    });

    it('conexión revocada ⇒ connection_not_found (interna, sin escribir)', async () => {
      const claim = await claimTelegramUpdate({
        connectionId: CONN_REVOKED,
        body: makeBody({ chatId: CHAT_REVOKED, text: 'gasto 12' }),
      });
      expect(claim).toEqual({ ok: false, code: 'connection_not_found' });
    });

    it('body que no cumple la proyección canónica ⇒ invalid_body (guard)', async () => {
      // `updateId` fraccional: type-válido pero schema-inválido (int()).
      const claim = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ updateId: 1.5, text: 'gasto 13' }),
      });
      expect(claim).toEqual({ ok: false, code: 'invalid_body' });
    });

    it('body con chatId de OTRA conexión ⇒ invalid_body (sin atribución cruzada)', async () => {
      const claim = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ chatId: CHAT_OTHER, text: 'gasto 14' }),
      });
      expect(claim).toEqual({ ok: false, code: 'invalid_body' });
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Finalización del lease — estados §6.6
  // ─────────────────────────────────────────────────────────────────────────

  describe('finalizeTelegramUpdate', () => {
    it('received → processed; segunda llamada idempotente (finalized: false)', async () => {
      const claim = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ text: 'gasto 20' }),
      });
      if (!claim.ok) throw new Error('el reclamo debía ganar');

      const first = await finalizeTelegramUpdate({
        updateId: claim.update.id,
        connectionId: CONN,
        status: 'processed',
      });
      expect(first).toEqual({ ok: true, finalized: true });

      const again = await finalizeTelegramUpdate({
        updateId: claim.update.id,
        connectionId: CONN,
        status: 'failed',
        ignoreReason: 'llm_unavailable',
      });
      expect(again).toEqual({ ok: true, finalized: false });

      const row = await db.telegramUpdate.findUnique({ where: { id: claim.update.id } });
      expect(row!.status).toBe('processed');
      expect(row!.ignoreReason).toBeNull();
    });

    it('ignored/failed llevan el motivo snake_case como ignoreReason', async () => {
      const ignored = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ text: 'gasto 21' }),
      });
      if (!ignored.ok) throw new Error('el reclamo debía ganar');
      await finalizeTelegramUpdate({
        updateId: ignored.update.id,
        connectionId: CONN,
        status: 'ignored',
        ignoreReason: 'unsupported_content',
      });
      const ignoredRow = await db.telegramUpdate.findUnique({ where: { id: ignored.update.id } });
      expect(ignoredRow!.status).toBe('ignored');
      expect(ignoredRow!.ignoreReason).toBe('unsupported_content');

      const failed = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ text: 'gasto 22' }),
      });
      if (!failed.ok) throw new Error('el reclamo debía ganar');
      await finalizeTelegramUpdate({
        updateId: failed.update.id,
        connectionId: CONN,
        status: 'failed',
        ignoreReason: 'llm_timeout',
      });
      const failedRow = await db.telegramUpdate.findUnique({ where: { id: failed.update.id } });
      expect(failedRow!.status).toBe('failed');
      expect(failedRow!.ignoreReason).toBe('llm_timeout');
    });

    it('scope por conexión: finalizar desde OTRA conexión no escribe nada', async () => {
      const claim = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ text: 'gasto 23' }),
      });
      if (!claim.ok) throw new Error('el reclamo debía ganar');

      const cross = await finalizeTelegramUpdate({
        updateId: claim.update.id,
        connectionId: CONN_OTHER,
        status: 'processed',
      });
      expect(cross).toEqual({ ok: true, finalized: false });

      const row = await db.telegramUpdate.findUnique({ where: { id: claim.update.id } });
      expect(row!.status).toBe('received');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Enrutado puro del update proyectado
  // ─────────────────────────────────────────────────────────────────────────

  describe('routeTelegramUpdateBody', () => {
    it('callback_query ⇒ callback_query; texto ⇒ message_text; sin texto ⇒ message_without_text', () => {
      expect(routeTelegramUpdateBody(makeBody({ kind: 'callback_query', callbackId: 'cb-x' }))).toBe('callback_query');
      expect(routeTelegramUpdateBody(makeBody({ text: 'gasto 5' }))).toBe('message_text');
      expect(routeTelegramUpdateBody(makeBody({ text: '   ' }))).toBe('message_without_text');
      expect(routeTelegramUpdateBody(makeBody({}))).toBe('message_without_text');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Retención perezosa (§6.6) — updates a 30 días
  // ─────────────────────────────────────────────────────────────────────────

  describe('purgeExpiredTelegramUpdates', () => {
    it('purga updates con receivedAt > 30 días (y el draft colgante en cascada); los recientes quedan', async () => {
      const now = new Date();
      const oldDate = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);

      const oldUpdate = await db.telegramUpdate.create({
        data: {
          connectionId: CONN,
          telegramUpdateId: BigInt(nextTelegramUpdateId()),
          kind: 'message',
          body: JSON.stringify(makeBody({ text: 'viejo' })),
          status: 'processed',
          receivedAt: oldDate,
        },
      });
      await db.telegramDraft.create({
        data: {
          userId: U1,
          connectionId: CONN,
          updateId: oldUpdate.id,
          status: 'confirmed',
          payload: '{}',
          confirmBy: now,
        },
      });
      const freshUpdate = await db.telegramUpdate.create({
        data: {
          connectionId: CONN,
          telegramUpdateId: BigInt(nextTelegramUpdateId()),
          kind: 'message',
          body: JSON.stringify(makeBody({ text: 'reciente' })),
          status: 'processed',
          receivedAt: new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000),
        },
      });

      const purged = await purgeExpiredTelegramUpdates(now);
      expect(purged).toBeGreaterThanOrEqual(1);
      expect(await db.telegramUpdate.findUnique({ where: { id: oldUpdate.id } })).toBeNull();
      // El draft colgante se eliminó en cascada (FK onDelete: Cascade).
      expect(
        await db.telegramDraft.count({ where: { updateId: oldUpdate.id } })
      ).toBe(0);
      expect(await db.telegramUpdate.findUnique({ where: { id: freshUpdate.id } })).not.toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Fábrica del limitador del webhook (§2.2) — strict, scope solo hash
  // ─────────────────────────────────────────────────────────────────────────

  describe('createTelegramWebhookRateLimiter', () => {
    it('política 30/min; el 31er hit de la ventana se bloquea; el scope JAMÁS contiene el chatId crudo', async () => {
      const limiter = createTelegramWebhookRateLimiter({ store: new InMemoryRateLimitStore() });
      const scope = telegramRateLimitScope(CHAT_MAIN);
      expect(scope).not.toContain(CHAT_MAIN);
      expect(scope.startsWith('telegram:')).toBe(true);

      let blocked = 0;
      for (let i = 0; i < 31; i += 1) {
        const decision = await limiter.consume(scope);
        if (!decision.ok) {
          blocked += 1;
          expect(decision.retryAfterSeconds).toBeGreaterThan(0);
        }
      }
      expect(blocked).toBe(1);
    });

    it('failMode strict FIJO: almacén caído ⇒ RateLimitUnavailableError (nunca memoria)', async () => {
      const limiter = createTelegramWebhookRateLimiter({
        store: {
          hit: async () => {
            throw new Error('shared store down');
          },
        },
      });
      await expect(limiter.consume(telegramRateLimitScope(CHAT_MAIN))).rejects.toBeInstanceOf(
        RateLimitUnavailableError
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Cero logs de consola (sin PII ni secretos por ahí)
  // ─────────────────────────────────────────────────────────────────────────

  it('el ciclo reclamar→finalizar no escribe NADA en consola', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      const claim = await claimTelegramUpdate({
        connectionId: CONN,
        body: makeBody({ text: 'gasto 30 — sin logs' }),
      });
      if (!claim.ok) throw new Error('el reclamo debía ganar');
      await finalizeTelegramUpdate({
        updateId: claim.update.id,
        connectionId: CONN,
        status: 'processed',
      });
      await resolveActiveTelegramConnectionForChat(CHAT_MAIN);

      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
