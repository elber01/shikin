import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import {
  consumeTelegramLinkCode,
  createTelegramLinkCodeForUser,
  generateLinkCodeRaw,
  getTelegramConnectionForUser,
  getTelegramPilotConfigState,
  listTelegramAccountsForUser,
  listTelegramCategoriesForUser,
  revokeTelegramConnectionForUser,
  type ConsumeTelegramLinkCodeResult,
} from '@/lib/services/telegram-connection-service';
import {
  hashLinkCode,
  maskTelegramChatIdSuffix,
  sha256Hex,
  type TelegramEnv,
} from '@/lib/telegram/security';

/**
 * Incremento C4 — servicio de conexión Telegram contra la BD REAL (SQLite
 * TEMPORAL; la monta `tests/global-setup.ts` — nunca `db/custom.db`, nunca
 * Turso). Spec: `docs/specs/telegram-agent.md` §3.1/§3.2/§3.5/§6.1/§2.3.
 *
 * Cubierto:
 * - Código de un solo uso: crudo devuelto UNA vez, en BD SOLO su hash,
 *   TTL 10 min, nuevo código revoca pendientes, `telegram_already_linked`.
 * - Consumo: atómico (doble consumo concurrente gana UNO), TTL/expirado/
 *   revocado/reusado no vinculan, allowlist fail-closed sin quemar el código,
 *   conflicto cross-user sin sobrescribir, re-vínculo (mismo chat vivifica;
 *   chat nuevo crea fila nueva), máx. una activa por usuario.
 * - Revocación idempotente en estado: conexión `revoked`, códigos pendientes
 *   revocados, drafts pendientes `cancelled`, drafts confirmados y sus
 *   `Transaction` intactos.
 * - Estado §3.1 sin metadata sensible (nada de tokens/hashes NI el chatId
 *   completo — solo el sufijo enmascarado) y con botConfigured/enabled en
 *   caliente.
 * - Tools read-only del LLM: shape mínimo de cuentas (sin balances ni
 *   institution/lastFour) y categorías propias + globales estrictas.
 */

const USER = 'tgcon4-user';
const OTHER = 'tgcon4-other';

const ACC = 'tgcon4-acc'; // asset del usuario
const ACC_CARD = 'tgcon4-acc-card'; // liability del usuario (tarjeta)
const ACC_INCOME_ROW = 'tgcon4-acc-income-row'; // artifact contable (NO sale)

const CAT_OWN = 'tgcon4-cat-own'; // expense propia
const CAT_GLOBAL = 'tgcon4-cat-global'; // global ESTRICTA (userId null + isSystem)
const CAT_PRIV_OTHER = 'tgcon4-cat-priv'; // isSystem PRIVADA de otro (NO autoriza)

// ChatIds como strings numéricos (formato real de Telegram), únicos en la BD
// temporal compartida entre ficheros de test.
const CHAT_MAIN = '428711101';
const CHAT_OTHER = '428711102';
const CHAT_SECOND = '428711103';
const CHAT_FOREIGN = '428711104'; // NUNCA en allowlist
const CHAT_RACE = '428711105';
const CHAT_THIRD = '428711106';

/** Secuencia determinista para `telegramUpdateId` (BigInt unique). */
let updateSeq = 0;
function nextUpdateId(): bigint {
  updateSeq += 1;
  return BigInt(8455000000000 + updateSeq);
}

/** Entorno de consumo inyectable (la allowlist manda, §6.1). */
function makeConsumeEnv(allowedChatIds: string[], overrides?: Partial<TelegramEnv>): TelegramEnv {
  return {
    enabled: true,
    botToken: '123456:tgcon4-test-token',
    webhookSecret: 'whsec-tgcon4',
    allowedChatIds,
    botUsername: null,
    llm: { baseUrl: 'https://llm.example.invalid/v1', model: 'm', apiKey: 'k' },
    ...overrides,
  };
}

async function clearConnectionsFor(userId: string): Promise<void> {
  // TelegramConnection cascada drafts + updates (FK del schema C1).
  await db.telegramConnection.deleteMany({ where: { userId } });
}

async function createActiveConnection(userId: string, chatId: string): Promise<string> {
  const row = await db.telegramConnection.create({
    data: { userId, chatId, status: 'connected' },
  });
  return row.id;
}

async function pendingCodeCount(userId: string): Promise<number> {
  return db.telegramLinkCode.count({
    where: { userId, usedAt: null, revokedAt: null },
  });
}

describe('telegram-connection-service (C4) — BD temporal', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER, email: 'tgcon4-user@example.invalid', name: 'TG C4 User', passwordHash: 'not-a-real-hash' },
        { id: OTHER, email: 'tgcon4-other@example.invalid', name: 'TG C4 Other', passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.account.createMany({
      data: [
        { id: ACC, userId: USER, name: 'Efectivo C4', accountType: 'asset', subType: 'cash', currency: 'DOP' },
        { id: ACC_CARD, userId: USER, name: 'Tarjeta C4', accountType: 'liability', subType: 'credit_card', currency: 'USD' },
        { id: ACC_INCOME_ROW, userId: USER, name: 'Income artifact', accountType: 'income', currency: 'USD' },
      ],
    });
    await db.category.createMany({
      data: [
        { id: CAT_OWN, userId: USER, name: 'Comida C4', nameEs: 'Comida C4', nameEn: 'Food C4', direction: 'expense' },
        { id: CAT_GLOBAL, userId: null, name: 'Global Estricta C4', direction: 'expense', isSystem: true },
        { id: CAT_PRIV_OTHER, userId: OTHER, name: 'Privada Ajena C4', direction: 'expense', isSystem: true },
      ],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db.telegramConnection.deleteMany({ where: { userId: { in: [USER, OTHER] } } });
    await db.telegramLinkCode.deleteMany({ where: { userId: { in: [USER, OTHER] } } });
    await db.user.deleteMany({ where: { id: { in: [USER, OTHER] } } });
    await db.category.deleteMany({ where: { id: CAT_GLOBAL } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // createTelegramLinkCodeForUser (§3.2/§6.1)
  // ─────────────────────────────────────────────────────────────────────────

  describe('createTelegramLinkCodeForUser', () => {
    it('devuelve el código crudo UNA vez y en BD SOLO su hash (TTL 10 min)', async () => {
      const result = await createTelegramLinkCodeForUser(USER);

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un código válido');

      // ≥ 128 bits de entropía: 16 bytes ⇒ 32 hex chars.
      expect(result.code).toMatch(/^[0-9a-f]{32}$/);
      expect(result.ttlSeconds).toBe(600);
      const driftMs = Math.abs(result.expiresAt.getTime() - (Date.now() + 10 * 60 * 1000));
      expect(driftMs).toBeLessThan(5_000);
      // Sin bot username configurado ⇒ sin deep link (instrucción manual).
      expect(result.botUsername).toBeNull();
      expect(result.deepLink).toBeNull();

      const rows = await db.telegramLinkCode.findMany({ where: { userId: USER } });
      const row = rows.find((r) => r.codeHash === sha256Hex(result.code));
      expect(row).toBeDefined();
      expect(row!.usedAt).toBeNull();
      expect(row!.revokedAt).toBeNull();
      expect(row!.codeHash).toBe(hashLinkCode(result.code));
      // El crudo NO está en ninguna columna de la fila.
      expect(JSON.stringify(row)).not.toContain(result.code);
    });

    it('genera ≥ 128 bits aleatorios: dos códigos nunca coinciden', () => {
      const a = generateLinkCodeRaw();
      const b = generateLinkCodeRaw();
      expect(a).not.toBe(b);
      expect(a).toMatch(/^[0-9a-f]{32}$/);
    });

    it('un código nuevo revoca los pendientes anteriores (§3.2)', async () => {
      const first = await createTelegramLinkCodeForUser(USER);
      const second = await createTelegramLinkCodeForUser(USER);
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);

      const rows = await db.telegramLinkCode.findMany({ where: { userId: USER } });
      const firstRow = rows.find((r) => r.codeHash === sha256Hex((first as { code: string }).code));
      const secondRow = rows.find((r) => r.codeHash === sha256Hex((second as { code: string }).code));
      expect(firstRow!.revokedAt).not.toBeNull();
      expect(secondRow!.revokedAt).toBeNull();
      expect(secondRow!.usedAt).toBeNull();
      expect(await pendingCodeCount(USER)).toBe(1);
    });

    it('con conexión activa ⇒ telegram_already_linked y NO crea código (§3.2)', async () => {
      await clearConnectionsFor(USER);
      await createActiveConnection(USER, CHAT_MAIN);
      const before = await db.telegramLinkCode.count({ where: { userId: USER } });

      const result = await createTelegramLinkCodeForUser(USER);

      expect(result).toEqual({ ok: false, code: 'telegram_already_linked' });
      expect(await db.telegramLinkCode.count({ where: { userId: USER } })).toBe(before);

      await clearConnectionsFor(USER);
    });

    it('con bot username configurado ⇒ botUsername y deep link (C4, §6.1)', async () => {
      vi.stubEnv('TELEGRAM_BOT_USERNAME', 'MyTgBot');
      try {
        const result = await createTelegramLinkCodeForUser(USER);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('se esperaba un código válido');
        expect(result.botUsername).toBe('MyTgBot');
        expect(result.deepLink).toBe(`https://t.me/MyTgBot?start=${result.code}`);
        // El deep link nunca viaja a la BD.
        expect(JSON.stringify(await db.telegramLinkCode.findMany({ where: { userId: USER } }))).not.toContain(
          'https://t.me'
        );
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // consumeTelegramLinkCode (§6.1)
  // ─────────────────────────────────────────────────────────────────────────

  describe('consumeTelegramLinkCode', () => {
    it('vínculo feliz: crea la conexión del DUEÑO del código y marca usedAt', async () => {
      await clearConnectionsFor(USER);
      const issued = await createTelegramLinkCodeForUser(USER);
      expect(issued.ok).toBe(true);
      if (!issued.ok) throw new Error('setup inválido');

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba vínculo ok');
      expect(result.userId).toBe(USER);
      expect(result.relinked).toBe(false);

      const conn = await db.telegramConnection.findUnique({ where: { chatId: CHAT_MAIN } });
      expect(conn).not.toBeNull();
      expect(conn!.id).toBe(result.connectionId);
      expect(conn!.userId).toBe(USER);
      expect(conn!.status).toBe('connected');
      expect(conn!.revokedAt).toBeNull();

      const codeRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: hashLinkCode(issued.code) },
      });
      expect(codeRow!.usedAt).not.toBeNull();
    });

    it('reusar el mismo código NO vincula dos veces (invalid_link_code)', async () => {
      await clearConnectionsFor(USER);
      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');
      await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });
      const connectionsBefore = await db.telegramConnection.count({ where: { userId: USER } });

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });

      expect(result).toEqual({ ok: false, code: 'invalid_link_code' });
      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(connectionsBefore);
    });

    it('código desconocido o vacío ⇒ invalid_link_code sin escribir', async () => {
      await clearConnectionsFor(USER);
      const before = await db.telegramConnection.count({ where: { userId: USER } });

      expect(
        await consumeTelegramLinkCode({
          rawCode: 'tgcon4-codigo-que-no-existe',
          chatId: CHAT_MAIN,
          env: makeConsumeEnv([CHAT_MAIN]),
        })
      ).toEqual({ ok: false, code: 'invalid_link_code' });
      expect(
        await consumeTelegramLinkCode({ rawCode: '', chatId: CHAT_MAIN, env: makeConsumeEnv([CHAT_MAIN]) })
      ).toEqual({ ok: false, code: 'invalid_link_code' });
      expect(
        await consumeTelegramLinkCode({ rawCode: 'abc', chatId: '', env: makeConsumeEnv([CHAT_MAIN]) })
      ).toEqual({ ok: false, code: 'invalid_link_code' });

      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(before);
    });

    it('código expirado (TTL vencido) ⇒ link_code_expired y no vincula (§6.1)', async () => {
      await clearConnectionsFor(USER);
      await db.telegramLinkCode.create({
        data: {
          id: 'tgcon4-lc-expired',
          userId: USER,
          codeHash: hashLinkCode('tgcon4-raw-expired-code'),
          expiresAt: new Date(Date.now() - 1_000),
        },
      });

      const result = await consumeTelegramLinkCode({
        rawCode: 'tgcon4-raw-expired-code',
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });

      expect(result).toEqual({ ok: false, code: 'link_code_expired' });
      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(0);
    });

    it('código revocado ⇒ invalid_link_code (§6.1: revocable)', async () => {
      await clearConnectionsFor(USER);
      await db.telegramLinkCode.create({
        data: {
          id: 'tgcon4-lc-revoked',
          userId: USER,
          codeHash: hashLinkCode('tgcon4-raw-revoked-code'),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
          revokedAt: new Date(),
        },
      });

      const result = await consumeTelegramLinkCode({
        rawCode: 'tgcon4-raw-revoked-code',
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });

      expect(result).toEqual({ ok: false, code: 'invalid_link_code' });
      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(0);
    });

    it('DOBLE consumo concurrente gana EXACTAMENTE uno (reclamo condicional §6.1)', async () => {
      await clearConnectionsFor(USER);
      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');

      const settled = await Promise.allSettled([
        consumeTelegramLinkCode({
          rawCode: issued.code,
          chatId: CHAT_RACE,
          env: makeConsumeEnv([CHAT_RACE]),
        }),
        consumeTelegramLinkCode({
          rawCode: issued.code,
          chatId: CHAT_RACE,
          env: makeConsumeEnv([CHAT_RACE]),
        }),
      ]);

      const results = settled
        .filter((s): s is PromiseFulfilledResult<ConsumeTelegramLinkCodeResult> => s.status === 'fulfilled')
        .map((s) => s.value);

      // Exactamente UN ganador entre los resultados completados; cero
      // escrituras parciales en cualquier calendarización.
      expect(results.filter((r) => r.ok).length).toBe(1);
      const connections = await db.telegramConnection.findMany({ where: { chatId: CHAT_RACE } });
      expect(connections.length).toBe(1);
      expect(connections[0]!.userId).toBe(USER);

      const codeRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: hashLinkCode(issued.code) },
      });
      expect(codeRow!.usedAt).not.toBeNull();
    });

    it('chat fuera de allowlist ⇒ chat_not_allowed (interno) y NO quema el código (§2.2/§6.1)', async () => {
      await clearConnectionsFor(USER);
      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_FOREIGN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });

      expect(result).toEqual({ ok: false, code: 'chat_not_allowed' });
      const codeRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: hashLinkCode(issued.code) },
      });
      expect(codeRow!.usedAt).toBeNull();
      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(0);
    });

    it('allowlist VACÍA es fail-closed: ningún chat vincula (§1/§2.2)', async () => {
      await clearConnectionsFor(USER);
      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([]),
      });

      expect(result).toEqual({ ok: false, code: 'chat_not_allowed' });
      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(0);
    });

    it('conflicto cross-user: el chat de OTRO usuario NO se sobrescribe (Incremento B)', async () => {
      await clearConnectionsFor(USER);
      await clearConnectionsFor(OTHER);
      const otherConnId = await createActiveConnection(OTHER, CHAT_OTHER);
      const otherBefore = await db.telegramConnection.findUnique({ where: { id: otherConnId } });

      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_OTHER,
        env: makeConsumeEnv([CHAT_OTHER]),
      });

      expect(result).toEqual({ ok: false, code: 'telegram_already_linked' });

      // La conexión ajena queda EXACTAMENTE igual (misma fila, mismo linkedAt).
      const otherAfter = await db.telegramConnection.findUnique({ where: { id: otherConnId } });
      expect(otherAfter).toEqual(otherBefore);
      // El solicitante no obtuvo conexión; su código quedó quemado (un solo uso).
      expect(await db.telegramConnection.count({ where: { userId: USER } })).toBe(0);
      const codeRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: hashLinkCode(issued.code) },
      });
      expect(codeRow!.usedAt).not.toBeNull();
    });

    it('re-vínculo del MISMO chat vivifica la fila existente (chatId unique, historial intacto)', async () => {
      await clearConnectionsFor(USER);
      const originalId = await createActiveConnection(USER, CHAT_MAIN);
      const revoke = await revokeTelegramConnectionForUser(USER);
      expect(revoke.ok).toBe(true);

      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_MAIN,
        env: makeConsumeEnv([CHAT_MAIN]),
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba re-vínculo ok');
      expect(result.relinked).toBe(true);
      expect(result.connectionId).toBe(originalId);

      const conn = await db.telegramConnection.findUnique({ where: { id: originalId } });
      expect(conn!.status).toBe('connected');
      expect(conn!.revokedAt).toBeNull();
      expect(conn!.chatId).toBe(CHAT_MAIN);
      // Máx. una activa para el usuario.
      expect(await db.telegramConnection.count({ where: { userId: USER, status: 'connected' } })).toBe(1);
    });

    it('re-vínculo con chat NUEVO crea fila nueva y conserva la anterior revocada (§6.1)', async () => {
      await clearConnectionsFor(USER);
      const firstId = await createActiveConnection(USER, CHAT_MAIN);
      await revokeTelegramConnectionForUser(USER);

      const issued = await createTelegramLinkCodeForUser(USER);
      if (!issued.ok) throw new Error('setup inválido');

      const result = await consumeTelegramLinkCode({
        rawCode: issued.code,
        chatId: CHAT_SECOND,
        env: makeConsumeEnv([CHAT_MAIN, CHAT_SECOND]),
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba vínculo ok');
      expect(result.relinked).toBe(false);
      expect(result.connectionId).not.toBe(firstId);

      const oldRow = await db.telegramConnection.findUnique({ where: { id: firstId } });
      expect(oldRow!.status).toBe('revoked');
      expect(oldRow!.revokedAt).not.toBeNull();
      expect(
        await db.telegramConnection.count({ where: { userId: USER, status: 'connected' } })
      ).toBe(1);
    });

    it('usuario ya activo con OTRO chat ⇒ telegram_already_linked (máx. 1 activa, §6.1)', async () => {
      await clearConnectionsFor(USER);
      await createActiveConnection(USER, CHAT_SECOND);

      const issued = await createTelegramLinkCodeForUser(USER);
      // Con conexión activa, generar código ya falla; para probar el guard del
      // consumo se siembra el código directamente.
      expect(issued.ok).toBe(false);
      await db.telegramLinkCode.create({
        data: {
          id: 'tgcon4-lc-second-chat',
          userId: USER,
          codeHash: hashLinkCode('tgcon4-raw-second-chat'),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });

      const result = await consumeTelegramLinkCode({
        rawCode: 'tgcon4-raw-second-chat',
        chatId: CHAT_THIRD,
        env: makeConsumeEnv([CHAT_THIRD]),
      });

      expect(result).toEqual({ ok: false, code: 'telegram_already_linked' });
      expect(
        await db.telegramConnection.count({ where: { userId: USER, status: 'connected' } })
      ).toBe(1);
      const codeRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: hashLinkCode('tgcon4-raw-second-chat') },
      });
      expect(codeRow!.usedAt).not.toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // revokeTelegramConnectionForUser (§3.5)
  // ─────────────────────────────────────────────────────────────────────────

  describe('revokeTelegramConnectionForUser', () => {
    it('revoca conexión + códigos pendientes + drafts pendientes; NO toca Transaction ni drafts confirmados', async () => {
      await clearConnectionsFor(USER);
      const connId = await createActiveConnection(USER, CHAT_MAIN);

      // Código pendiente y código ya usado.
      await db.telegramLinkCode.create({
        data: {
          id: 'tgcon4-lc-rev-pending',
          userId: USER,
          codeHash: hashLinkCode('tgcon4-raw-rev-pending'),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });
      await db.telegramLinkCode.create({
        data: {
          id: 'tgcon4-lc-rev-used',
          userId: USER,
          codeHash: hashLinkCode('tgcon4-raw-rev-used'),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
          usedAt: new Date(Date.now() - 60_000),
        },
      });

      // Draft pendiente y draft confirmado (con su Transaction 1:1).
      const updPending = await db.telegramUpdate.create({
        data: {
          id: 'tgcon4-upd-rev-pending',
          connectionId: connId,
          telegramUpdateId: nextUpdateId(),
          kind: 'message',
          body: '{}',
          status: 'processed',
        },
      });
      await db.telegramDraft.create({
        data: {
          id: 'tgcon4-draft-rev-pending',
          userId: USER,
          connectionId: connId,
          updateId: updPending.id,
          status: 'pending',
          payload: '{}',
          confirmBy: new Date(Date.now() + 15 * 60 * 1000),
        },
      });
      const updConfirmed = await db.telegramUpdate.create({
        data: {
          id: 'tgcon4-upd-rev-confirmed',
          connectionId: connId,
          telegramUpdateId: nextUpdateId(),
          kind: 'callback_query',
          callbackId: 'cb-tgcon4-rev',
          body: '{}',
          status: 'processed',
        },
      });
      const txRow = await db.transaction.create({
        data: {
          id: 'tgcon4-tx-confirmed',
          userId: USER,
          type: 'expense',
          amount: 250,
          currency: 'DOP',
          fromAccountId: ACC,
          toAccountId: `x_${CAT_OWN}`,
          categoryId: CAT_OWN,
          description: 'Gasto confirmado por Telegram',
          occurredOn: new Date('2026-12-19T12:00:00.000Z'),
          tags: 'telegram',
          importSource: 'telegram',
        },
      });
      await db.telegramDraft.create({
        data: {
          id: 'tgcon4-draft-rev-confirmed',
          userId: USER,
          connectionId: connId,
          updateId: updConfirmed.id,
          status: 'confirmed',
          payload: '{}',
          confirmBy: new Date(Date.now() - 60_000),
          confirmedAt: new Date(Date.now() - 30_000),
          transactionId: txRow.id,
        },
      });

      const txCountBefore = await db.transaction.count({ where: { userId: USER } });

      const result = await revokeTelegramConnectionForUser(USER);

      expect(result).toEqual({ ok: true, revoked: true });

      const conn = await db.telegramConnection.findUnique({ where: { id: connId } });
      expect(conn!.status).toBe('revoked');
      expect(conn!.revokedAt).not.toBeNull();

      const pendingRow = await db.telegramLinkCode.findUnique({ where: { id: 'tgcon4-lc-rev-pending' } });
      expect(pendingRow!.revokedAt).not.toBeNull();
      const usedRow = await db.telegramLinkCode.findUnique({ where: { id: 'tgcon4-lc-rev-used' } });
      expect(usedRow!.revokedAt).toBeNull(); // los usados no se tocan
      expect(usedRow!.usedAt).not.toBeNull();

      const pendingDraft = await db.telegramDraft.findUnique({ where: { id: 'tgcon4-draft-rev-pending' } });
      expect(pendingDraft!.status).toBe('cancelled');
      const confirmedDraft = await db.telegramDraft.findUnique({
        where: { id: 'tgcon4-draft-rev-confirmed' },
      });
      expect(confirmedDraft!.status).toBe('confirmed');
      expect(confirmedDraft!.transactionId).toBe(txRow.id);

      // Las Transaction JAMÁS se tocan desde la revocación.
      expect(await db.transaction.count({ where: { userId: USER } })).toBe(txCountBefore);
      const txAfter = await db.transaction.findUnique({ where: { id: txRow.id } });
      expect(txAfter).toEqual(txRow);
    });

    it('es idempotente en estado: repetir ⇒ connection_not_found y nada cambia', async () => {
      await clearConnectionsFor(USER);
      const connId = await createActiveConnection(USER, CHAT_MAIN);

      const first = await revokeTelegramConnectionForUser(USER);
      expect(first).toEqual({ ok: true, revoked: true });

      const second = await revokeTelegramConnectionForUser(USER);
      expect(second).toEqual({ ok: false, code: 'connection_not_found' });

      const conn = await db.telegramConnection.findUnique({ where: { id: connId } });
      expect(conn!.status).toBe('revoked');
      expect(
        await db.telegramDraft.count({ where: { userId: USER, status: 'cancelled' } })
      ).toBe(0);
    });

    it('sin conexión activa ⇒ connection_not_found sin escribir', async () => {
      await clearConnectionsFor(USER);
      const codesBefore = await db.telegramLinkCode.count({ where: { userId: USER } });

      const result = await revokeTelegramConnectionForUser(USER);

      expect(result).toEqual({ ok: false, code: 'connection_not_found' });
      expect(await db.telegramLinkCode.count({ where: { userId: USER } })).toBe(codesBefore);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // getTelegramConnectionForUser + config (§3.1/§2.2)
  // ─────────────────────────────────────────────────────────────────────────

  describe('getTelegramConnectionForUser / getTelegramPilotConfigState', () => {
    it('sin vínculo ⇒ connection null (§3.1)', async () => {
      await clearConnectionsFor(USER);
      const { connection } = await getTelegramConnectionForUser(USER);
      expect(connection).toBeNull();
    });

    it('conexión activa ⇒ shape §3.1 EXACTO: sufijo enmascarado, sin tokens ni hashes ni chatId completo', async () => {
      await clearConnectionsFor(USER);
      const connId = await createActiveConnection(USER, CHAT_MAIN);
      const row = await db.telegramConnection.findUnique({ where: { id: connId } });

      vi.stubEnv('TELEGRAM_AGENT_ENABLED', '1');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456:super-secreto-no-exponer');
      try {
        const { connection } = await getTelegramConnectionForUser(USER);
        expect(connection).not.toBeNull();
        expect(Object.keys(connection!).sort()).toEqual([
          'botConfigured',
          'enabled',
          'externalIdSuffix',
          'linkedAt',
          'revokedAt',
          'status',
        ]);
        // Sufijo enmascarado, consistente; JAMÁS el chatId completo.
        expect(connection!.externalIdSuffix).toBe(maskTelegramChatIdSuffix(CHAT_MAIN));
        expect(connection!.externalIdSuffix).not.toBe(CHAT_MAIN);
        expect(connection!.status).toBe('connected');
        expect(connection!.linkedAt).toBe(row!.linkedAt.toISOString());
        expect(connection!.revokedAt).toBeNull();
        expect(connection!.botConfigured).toBe(true);
        expect(connection!.enabled).toBe(true);
        // Ningún secreto se filtra por la proyección.
        expect(JSON.stringify(connection)).not.toContain('super-secreto-no-exponer');
        expect(JSON.stringify(connection)).not.toContain('codeHash');
        expect(JSON.stringify(connection)).not.toContain(CHAT_MAIN);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('env apagado y sin token ⇒ enabled/botConfigured false (honesto, §6.8)', async () => {
      vi.stubEnv('TELEGRAM_AGENT_ENABLED', '');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
      try {
        const config = getTelegramPilotConfigState();
        expect(config.enabled).toBe(false);
        expect(config.botConfigured).toBe(false);

        await clearConnectionsFor(USER);
        const connId = await createActiveConnection(USER, CHAT_MAIN);
        const { connection } = await getTelegramConnectionForUser(USER);
        expect(connection!.enabled).toBe(false);
        expect(connection!.botConfigured).toBe(false);
        expect(connection!.status).toBe('connected');
        await clearConnectionsFor(USER);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('solo revocada ⇒ estado «revocado» con revokedAt (CTA de re-vínculo, §6.8)', async () => {
      await clearConnectionsFor(USER);
      await createActiveConnection(USER, CHAT_MAIN);
      await revokeTelegramConnectionForUser(USER);

      const { connection } = await getTelegramConnectionForUser(USER);

      expect(connection).not.toBeNull();
      expect(connection!.status).toBe('revoked');
      // Mismo sufijo enmascarado que la fila conectada del mismo chat (§3.1).
      expect(connection!.externalIdSuffix).toBe(maskTelegramChatIdSuffix(CHAT_MAIN));
      expect(JSON.stringify(connection)).not.toContain(CHAT_MAIN);
      expect(connection!.revokedAt).not.toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Tools read-only del LLM (§2.3)
  // ─────────────────────────────────────────────────────────────────────────

  describe('listTelegramAccountsForUser / listTelegramCategoriesForUser', () => {
    it('list_accounts: shape mínimo SIN balances/institution/lastFour y scoped al usuario', async () => {
      const accounts = await listTelegramAccountsForUser(USER);

      expect(accounts.length).toBeGreaterThanOrEqual(2);
      for (const account of accounts) {
        expect(Object.keys(account).sort()).toEqual([
          'accountType',
          'currency',
          'id',
          'name',
          'subType',
        ]);
      }
      const byId = new Map(accounts.map((a) => [a.id, a]));
      expect(byId.get(ACC)).toMatchObject({ accountType: 'asset', subType: 'cash', currency: 'DOP' });
      expect(byId.get(ACC_CARD)).toMatchObject({ accountType: 'liability', subType: 'credit_card' });
      // El artifact contable NO es cuenta del usuario para el LLM.
      expect(byId.has(ACC_INCOME_ROW)).toBe(false);
      // Nada de metadata sensible en la proyección completa.
      expect(JSON.stringify(accounts)).not.toContain('currentBalance');
      expect(JSON.stringify(accounts)).not.toContain('institution');
      expect(JSON.stringify(accounts)).not.toContain('lastFour');
    });

    it('list_categories: propias + global ESTRICTA; la isSystem privada ajena NO sale (Incremento B)', async () => {
      const categories = await listTelegramCategoriesForUser(USER);

      const byId = new Map(categories.map((c) => [c.id, c]));
      expect(byId.has(CAT_OWN)).toBe(true);
      expect(byId.has(CAT_GLOBAL)).toBe(true);
      expect(byId.has(CAT_PRIV_OTHER)).toBe(false);

      for (const category of categories) {
        expect(Object.keys(category).sort()).toEqual(['direction', 'id', 'name', 'nameEn', 'nameEs']);
      }
      expect(byId.get(CAT_OWN)).toMatchObject({ nameEs: 'Comida C4', nameEn: 'Food C4', direction: 'expense' });
    });

    it('list_categories para OTRO usuario: SU propia sí, la global también, la de USER no', async () => {
      const categories = await listTelegramCategoriesForUser(OTHER);
      const byId = new Map(categories.map((c) => [c.id, c]));
      expect(byId.has(CAT_PRIV_OTHER)).toBe(true);
      expect(byId.has(CAT_GLOBAL)).toBe(true);
      expect(byId.has(CAT_OWN)).toBe(false);
    });
  });
});
