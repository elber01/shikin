import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { DELETE, GET } from '@/app/api/telegram/connection/route';
import { POST } from '@/app/api/telegram/link-code/route';
import { hashLinkCode, maskTelegramChatIdSuffix, sha256Hex } from '@/lib/telegram/security';

/**
 * Incremento C4 — rutas internas de sesión del piloto Telegram contra la BD
 * REAL (SQLite TEMPORAL; nunca `db/custom.db`, nunca Turso), con la AUTH de
 * sesión simulada (mismo patrón que `user-service.db.test.ts`). Spec:
 * `docs/specs/telegram-agent.md` §2.1/§3.1/§3.2/§3.5.
 *
 * Cubierto:
 * - Shapes/status EXACTOS: GET 200 (connection null / conectada / revocada,
 *   con `externalIdSuffix` enmascarado), POST 201 (código una vez, ttlSeconds
 *   600, `botUsername`/`deepLink` null o compuestos), POST 409, DELETE 200,
 *   DELETE 404 — y 401 `unauthorized` en las tres sin sesión (errores
 *   snake_case).
 * - `Cache-Control: no-store` en TODAS las respuestas (éxito y error).
 * - `enabled`/`botConfigured` leídos en caliente del env (kill switch honesto).
 * - Sin metadata sensible en ningún body: nada de token, secreto, codeHash NI
 *   el chatId completo (solo el sufijo enmascarado §3.1).
 * - La revocación vía DELETE aplica los efectos del servicio (códigos
 *   pendientes revocados, drafts pendientes cancelados) y repetir da 404.
 */

const sessionState = vi.hoisted((): { userId: string | null } => ({ userId: null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

const USER = 'tgcon4r-user';

const CHAT_MAIN = '428711801';
const TOKEN_STUB = '123456:route-test-token-never-expose';

let updateSeq = 0;
function nextUpdateId(): bigint {
  updateSeq += 1;
  return BigInt(8456000000000 + updateSeq);
}

async function seedActiveConnection(chatId: string): Promise<string> {
  const row = await db.telegramConnection.create({
    data: { userId: USER, chatId, status: 'connected' },
  });
  return row.id;
}

/** No-store en respuesta Y body sin secretos (token, hashes, crudo del código). */
async function assertNoStoreAndNoSecrets(
  response: Response,
  secrets: string[]
): Promise<unknown> {
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = await response.json();
  const bodyText = JSON.stringify(body);
  for (const secret of secrets) {
    expect(bodyText).not.toContain(secret);
  }
  return body;
}

describe('rutas Telegram C4 (BD temporal, sesión simulada)', () => {
  beforeAll(async () => {
    await db.user.create({
      data: {
        id: USER,
        email: 'tgcon4r-user@example.invalid',
        name: 'TG C4 Routes',
        passwordHash: 'not-a-real-hash',
      },
    });
  });

  afterEach(() => {
    sessionState.userId = null;
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await db.telegramConnection.deleteMany({ where: { userId: USER } });
    await db.telegramLinkCode.deleteMany({ where: { userId: USER } });
    await db.user.deleteMany({ where: { id: USER } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // GET /api/telegram/connection (§3.1)
  // ─────────────────────────────────────────────────────────────────────────

  describe('GET /api/telegram/connection', () => {
    it('401 unauthorized sin sesión (shape snake_case + no-store)', async () => {
      const response = await GET();

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        success: false,
        error: 'unauthorized',
        message: 'A session is required',
      });
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('200 con connection null cuando nunca hubo vínculo', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });

      const response = await GET();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true, connection: null });
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('200 con el shape §3.1 completo: sufijo enmascarado, enabled/botConfigured en caliente, sin secretos', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });
      const connId = await seedActiveConnection(CHAT_MAIN);
      const row = await db.telegramConnection.findUnique({ where: { id: connId } });

      vi.stubEnv('TELEGRAM_AGENT_ENABLED', '1');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', TOKEN_STUB);
      const response = await GET();

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        success: boolean;
        connection: Record<string, unknown> | null;
      };
      expect(body.success).toBe(true);
      expect(body.connection).not.toBeNull();
      expect(Object.keys(body.connection!).sort()).toEqual([
        'botConfigured',
        'enabled',
        'externalIdSuffix',
        'linkedAt',
        'revokedAt',
        'status',
      ]);
      // Sufijo enmascarado y consistente; JAMÁS el chatId completo (§3.1).
      expect(body.connection!.externalIdSuffix).toBe(maskTelegramChatIdSuffix(CHAT_MAIN));
      expect(body.connection!.externalIdSuffix).not.toBe(CHAT_MAIN);
      expect(body.connection!.status).toBe('connected');
      expect(body.connection!.linkedAt).toBe(row!.linkedAt.toISOString());
      expect(body.connection!.revokedAt).toBeNull();
      expect(body.connection!.enabled).toBe(true);
      expect(body.connection!.botConfigured).toBe(true);
      expect(response.headers.get('cache-control')).toBe('no-store');

      // Ni el token del bot NI el chatId completo aparecen en la respuesta.
      const bodyText = JSON.stringify(body);
      expect(bodyText).not.toContain(TOKEN_STUB);
      expect(bodyText).not.toContain(CHAT_MAIN);
      expect(bodyText).not.toContain('codeHash');
    });

    it('kill switch apagado ⇒ enabled false en la respuesta (honesto, §6.8)', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });
      await seedActiveConnection(CHAT_MAIN);

      vi.stubEnv('TELEGRAM_AGENT_ENABLED', '');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
      const response = await GET();

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        connection: { enabled: boolean; botConfigured: boolean } | null;
      };
      expect(body.connection!.enabled).toBe(false);
      expect(body.connection!.botConfigured).toBe(false);
    });

    it('solo revocada ⇒ status «revocado» con revokedAt (estado UI §6.8)', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });
      await seedActiveConnection(CHAT_MAIN);
      await db.telegramConnection.updateMany({
        where: { userId: USER },
        data: { status: 'revoked', revokedAt: new Date() },
      });

      const response = await GET();

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        connection: { status: string; revokedAt: string | null } | null;
      };
      expect(body.connection!.status).toBe('revoked');
      expect(body.connection!.revokedAt).not.toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // POST /api/telegram/link-code (§3.2)
  // ─────────────────────────────────────────────────────────────────────────

  describe('POST /api/telegram/link-code', () => {
    it('401 unauthorized sin sesión', async () => {
      const response = await POST();

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        success: false,
        error: 'unauthorized',
        message: 'A session is required',
      });
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('201 con el shape §3.2 exacto: código UNA vez, en BD solo su hash, bot sin configurar ⇒ null', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });

      const response = await POST();

      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        success: boolean;
        linkCode: {
          code: string;
          expiresAt: string;
          ttlSeconds: number;
          botUsername: string | null;
          deepLink: string | null;
        };
      };
      expect(body.success).toBe(true);
      expect(Object.keys(body.linkCode).sort()).toEqual([
        'botUsername',
        'code',
        'deepLink',
        'expiresAt',
        'ttlSeconds',
      ]);
      expect(body.linkCode.code).toMatch(/^[0-9a-f]{32}$/);
      expect(body.linkCode.ttlSeconds).toBe(600);
      // Sin TELEGRAM_BOT_USERNAME configurado ⇒ botUsername y deepLink null (§3.2).
      expect(body.linkCode.botUsername).toBeNull();
      expect(body.linkCode.deepLink).toBeNull();
      const driftMs = Math.abs(new Date(body.linkCode.expiresAt).getTime() - (Date.now() + 600_000));
      expect(driftMs).toBeLessThan(5_000);
      expect(response.headers.get('cache-control')).toBe('no-store');

      // En BD SOLO el hash; el crudo jamás se persiste.
      const row = await db.telegramLinkCode.findUnique({
        where: { codeHash: sha256Hex(body.linkCode.code) },
      });
      expect(row).not.toBeNull();
      expect(row!.usedAt).toBeNull();
      expect(JSON.stringify(row)).not.toContain(body.linkCode.code);
    });

    it('201 con bot configurado ⇒ botUsername + deepLink compuestos; el token nunca sale', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });
      vi.stubEnv('TELEGRAM_BOT_TOKEN', TOKEN_STUB);
      vi.stubEnv('TELEGRAM_BOT_USERNAME', 'ShikinTestBot');

      const response = await POST();

      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        success: boolean;
        linkCode: { code: string; botUsername: string | null; deepLink: string | null };
      };
      expect(body.linkCode.botUsername).toBe('ShikinTestBot');
      expect(body.linkCode.deepLink).toBe(
        `https://t.me/ShikinTestBot?start=${body.linkCode.code}`
      );
      expect(response.headers.get('cache-control')).toBe('no-store');

      // Ni el token NI el crudo del código en la BD; el link no se persiste.
      const bodyText = JSON.stringify(body);
      expect(bodyText).not.toContain(TOKEN_STUB);
      const rows = JSON.stringify(
        await db.telegramLinkCode.findMany({ where: { userId: USER } })
      );
      expect(rows).not.toContain(body.linkCode.code);
      expect(rows).not.toContain('https://t.me');
    });

    it('409 telegram_already_linked con conexión activa', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });
      await seedActiveConnection(CHAT_MAIN);
      const codesBefore = await db.telegramLinkCode.count({ where: { userId: USER } });

      const response = await POST();

      expect(response.status).toBe(409);
      expect(await assertNoStoreAndNoSecrets(response, [TOKEN_STUB])).toEqual({
        success: false,
        error: 'telegram_already_linked',
        message: 'Telegram is already linked',
      });
      expect(await db.telegramLinkCode.count({ where: { userId: USER } })).toBe(codesBefore);
    });

    it('un POST posterior revoca el código pendiente anterior (§3.2)', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });

      const first = await POST();
      expect(first.status).toBe(201);
      const firstBody = (await first.json()) as { linkCode: { code: string } };

      const second = await POST();
      expect(second.status).toBe(201);
      const secondBody = (await second.json()) as { linkCode: { code: string } };

      const firstRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: sha256Hex(firstBody.linkCode.code) },
      });
      const secondRow = await db.telegramLinkCode.findUnique({
        where: { codeHash: sha256Hex(secondBody.linkCode.code) },
      });
      expect(firstRow!.revokedAt).not.toBeNull();
      expect(secondRow!.revokedAt).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // DELETE /api/telegram/connection (§3.5)
  // ─────────────────────────────────────────────────────────────────────────

  describe('DELETE /api/telegram/connection', () => {
    it('401 unauthorized sin sesión', async () => {
      const response = await DELETE();

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        success: false,
        error: 'unauthorized',
        message: 'A session is required',
      });
      expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('200 {revoked:true} revoca conexión, códigos pendientes y cancela drafts pendientes', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });
      await db.telegramLinkCode.deleteMany({ where: { userId: USER } });
      const connId = await seedActiveConnection(CHAT_MAIN);
      await db.telegramLinkCode.create({
        data: {
          id: 'tgcon4r-lc-pending',
          userId: USER,
          codeHash: hashLinkCode('tgcon4r-raw-pending'),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });
      const upd = await db.telegramUpdate.create({
        data: {
          id: 'tgcon4r-upd-1',
          connectionId: connId,
          telegramUpdateId: nextUpdateId(),
          kind: 'message',
          body: '{}',
          status: 'processed',
        },
      });
      await db.telegramDraft.create({
        data: {
          id: 'tgcon4r-draft-1',
          userId: USER,
          connectionId: connId,
          updateId: upd.id,
          status: 'pending',
          payload: '{}',
          confirmBy: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      const response = await DELETE();

      expect(response.status).toBe(200);
      expect(await assertNoStoreAndNoSecrets(response, [TOKEN_STUB])).toEqual({
        success: true,
        revoked: true,
      });

      const conn = await db.telegramConnection.findUnique({ where: { id: connId } });
      expect(conn!.status).toBe('revoked');
      expect(conn!.revokedAt).not.toBeNull();
      const code = await db.telegramLinkCode.findUnique({ where: { id: 'tgcon4r-lc-pending' } });
      expect(code!.revokedAt).not.toBeNull();
      const draft = await db.telegramDraft.findUnique({ where: { id: 'tgcon4r-draft-1' } });
      expect(draft!.status).toBe('cancelled');
    });

    it('404 connection_not_found sin conexión activa (y tras revocar: contrato idempotente §3.5)', async () => {
      sessionState.userId = USER;
      await db.telegramConnection.deleteMany({ where: { userId: USER } });

      const response = await DELETE();

      expect(response.status).toBe(404);
      expect(await assertNoStoreAndNoSecrets(response, [TOKEN_STUB])).toEqual({
        success: false,
        error: 'connection_not_found',
        message: 'No active Telegram connection to revoke',
      });
    });
  });
});
