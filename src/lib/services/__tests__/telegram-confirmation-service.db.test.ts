import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import {
  cancelTelegramDraft,
  confirmTelegramDraft,
  confirmTelegramDraftInTx,
  type ConfirmTelegramDraftResult,
} from '@/lib/services/telegram-confirmation-service';
import { recordExpenseForUser } from '@/lib/services/transactions-service';
import type { DraftProposalData } from '@/lib/telegram/contracts';

/**
 * Incremento C6 — confirmación/cancelación atómica de drafts Telegram contra
 * la BD REAL (SQLite TEMPORAL; la monta `tests/global-setup.ts` — nunca
 * `db/custom.db`, nunca Turso). Spec: `docs/specs/telegram-agent.md`
 * §3.4/§4/§5/§6.2/§6.4/§6.5.
 *
 * Cubierto:
 * - Confirmación atómica: gasto/ingreso con doble entrada real ↔
 *   `x_<categoryId>` y metadata `telegram`; draft `confirmed` 1:1 con la
 *   única `Transaction`; update asociado finalizado condicionalmente.
 * - Categoría `create`: nace SOLO dentro de la tx de confirmación (jamás en el
 *   preview) y el rollback completo la revierte junto al asiento.
 * - Fallos con cero escrituras: cuenta/categoría borradas tras el preview
 *   (`account_not_found`/`category_not_found` vía la excepción C2), payload
 *   corrupto y dependencias inservibles (`draft_dependency_missing`), draft
 *   expirado (`draft_expired`), conexión revocada (`telegram_not_linked`),
 *   scoping cross-tenant/otra conexión (`draft_not_found`).
 * - Dedup/concurrencia: confirmación repetida reconcilia con el MISMO
 *   `transactionId` sin fila nueva; confirm/confirm, cancel/cancel,
 *   confirm/cancel y cancel/confirm concurrentes dejan UN solo estado; el
 *   perdedor recibe resultado idempotente o `draft_already_used`, nunca
 *   reintenta la escritura; como máximo una `Category`.
 * - Contrato v1 intacto (defaults `api_v1` byte-idénticos) y CERO llamadas de
 *   red (ni Telegram ni LLM) y cero logs (sin PII).
 */

const U1 = 'tgc6f-user';
const U2 = 'tgc6f-other';

const ACC = 'tgc6f-acc'; // asset DOP del usuario
const ACC_USD = 'tgc6f-acc-usd'; // asset USD del usuario
const ACC_DELETE = 'tgc6f-acc-del'; // asset que se BORRA tras el preview
const ACC_OTHER = 'tgc6f-acc-other'; // asset de OTRO usuario

const CAT_EXP = 'tgc6f-cat-exp'; // expense propia (nameEs 'Comida')
const CAT_INC = 'tgc6f-cat-inc'; // income propia
const CAT_GLOBAL = 'tgc6f-cat-global'; // global ESTRICTA (userId null + isSystem)
const CAT_DELETE = 'tgc6f-cat-del'; // expense propia que se BORRA tras el preview
// Nombres `create` ÚNICOS por test: el matcher del executor encuentra una
// categoría existente con el mismo nombre y NO crearía otra (comportamiento
// v1 correcto — cada test necesita su nombre propio para medir la creación).
const CAT_CREATE_NAME = 'Panadería TG C6';
const CAT_CREATE_ROLLBACK_NAME = 'Rollback TG C6';
const CAT_CREATE_RACE_NAME = 'Carrera Create TG C6';

const CHAT_MAIN = '429900001';
const CHAT_SECOND = '429900002';
const CHAT_U2 = '429900003';
const CHAT_REVOKED = '429900004';

const CONN = 'tgc6f-conn-main';
const CONN_SECOND = 'tgc6f-conn-second';
const CONN_U2 = 'tgc6f-conn-u2';
const CONN_REVOKED = 'tgc6f-conn-revoked';

/** Secuencia determinista para `telegramUpdateId`/`callbackId` (unique global). */
let updateSeq = 0;

function expenseDraftPayload(overrides?: {
  accountId?: string;
  categoryId?: string;
  createName?: string;
  currency?: 'DOP' | 'USD';
  amount?: number;
  description?: string;
}): DraftProposalData {
  return {
    direction: 'expense',
    amount: overrides?.amount ?? 250,
    currency: overrides?.currency ?? 'DOP',
    accountId: overrides?.accountId ?? ACC,
    category:
      overrides?.categoryId === undefined
        ? { mode: 'create', name: overrides?.createName ?? CAT_CREATE_NAME }
        : { mode: 'existing', categoryId: overrides.categoryId },
    occurredOn: '2026-12-18',
    description: overrides?.description ?? 'Almuerzo TG C6',
  };
}

function incomeDraftPayload(categoryId: string, overrides?: { amount?: number }): DraftProposalData {
  return {
    direction: 'income',
    amount: overrides?.amount ?? 5000,
    currency: 'DOP',
    accountId: ACC,
    category: { mode: 'existing', categoryId },
    occurredOn: '2026-12-19',
    description: 'Salario TG C6',
  };
}

interface SeedDraftOptions {
  userId?: string;
  connectionId?: string;
  /** Payload canónico validado o string CRUDO (para payload corrupto). */
  payload: DraftProposalData | string;
  confirmBy?: Date;
  status?: string;
  /** Estado del update de origen del draft (default `processed`, como C5). */
  updateStatus?: string;
}

/** Siembra connection + update + draft (FK chain del schema C1) y devuelve ids. */
async function seedDraft(opts: SeedDraftOptions): Promise<{ draftId: string; updateId: string }> {
  updateSeq += 1;
  const userId = opts.userId ?? U1;
  const connectionId = opts.connectionId ?? CONN;
  const telegramUpdateId = 9_500_000_000 + updateSeq;
  const updateId = `tgc6f-upd-${updateSeq}`;
  const draftId = `tgc6f-draft-${updateSeq}`;

  await db.telegramUpdate.create({
    data: {
      id: updateId,
      connectionId,
      telegramUpdateId: BigInt(telegramUpdateId),
      kind: 'callback_query',
      callbackId: `cb-c6-${updateSeq}`,
      body: '{}',
      status: opts.updateStatus ?? 'processed',
    },
  });
  await db.telegramDraft.create({
    data: {
      id: draftId,
      userId,
      connectionId,
      updateId,
      status: opts.status ?? 'pending',
      payload: typeof opts.payload === 'string' ? opts.payload : JSON.stringify(opts.payload),
      confirmBy: opts.confirmBy ?? new Date(Date.now() + 15 * 60 * 1000),
    },
  });
  return { draftId, updateId };
}

async function countTx(userId: string): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

async function countOwnCategories(userId: string): Promise<number> {
  return db.category.count({ where: { userId } });
}

function expectFailure(
  result: ConfirmTelegramDraftResult | Awaited<ReturnType<typeof cancelTelegramDraft>>,
  code: string
): void {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.code).toBe(code);
    // Mensaje saneado: nunca vacío ni con contenido de filas.
    expect(result.message.length).toBeGreaterThan(0);
  }
}

describe('telegram-confirmation-service (C6) — BD temporal', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: U1, email: 'tgc6f-user@example.invalid', name: 'TG C6', passwordHash: 'not-a-real-hash' },
        { id: U2, email: 'tgc6f-other@example.invalid', name: 'TG C6 Other', passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.account.createMany({
      data: [
        { id: ACC, userId: U1, name: 'Efectivo', accountType: 'asset', subType: 'cash', currency: 'DOP' },
        { id: ACC_USD, userId: U1, name: 'Ahorros USD', accountType: 'asset', currency: 'USD' },
        { id: ACC_DELETE, userId: U1, name: 'Cuenta Efímera', accountType: 'asset', currency: 'DOP' },
        { id: ACC_OTHER, userId: U2, name: 'Cuenta Ajena', accountType: 'asset', currency: 'DOP' },
      ],
    });
    await db.category.createMany({
      data: [
        { id: CAT_EXP, userId: U1, name: 'Comida', nameEs: 'Comida', nameEn: 'Food', direction: 'expense', color: 'cat-1' },
        { id: CAT_INC, userId: U1, name: 'Salario', nameEs: 'Salario', nameEn: 'Salary', direction: 'income', color: 'cat-2' },
        { id: CAT_GLOBAL, userId: null, name: 'Comida Global', direction: 'expense', isSystem: true },
        { id: CAT_DELETE, userId: U1, name: 'Categoría Efímera', direction: 'expense' },
      ],
    });
    await db.telegramConnection.createMany({
      data: [
        { id: CONN, userId: U1, chatId: CHAT_MAIN, status: 'connected' },
        { id: CONN_SECOND, userId: U1, chatId: CHAT_SECOND, status: 'connected' },
        { id: CONN_U2, userId: U2, chatId: CHAT_U2, status: 'connected' },
        { id: CONN_REVOKED, userId: U1, chatId: CHAT_REVOKED, status: 'connected' },
      ],
    });
  });

  afterAll(async () => {
    // TelegramConnection cascada drafts + updates; User cascada cuentas,
    // categorías propias y transacciones. La global (userId null) se borra
    // explícita (no cascada).
    await db.telegramConnection.deleteMany({ where: { userId: { in: [U1, U2] } } });
    await db.user.deleteMany({ where: { id: { in: [U1, U2] } } });
    await db.category.deleteMany({ where: { id: CAT_GLOBAL } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Confirmación atómica — gasto e ingreso (§5/§6.4)
  // ─────────────────────────────────────────────────────────────────────────

  describe('confirmación exitosa', () => {
    it('GASTO existing: única Transaction con doble entrada y metadata telegram; draft confirmed 1:1', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Almuerzo Confirmado' }),
      });
      const beforeTx = await countTx(U1);

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });

      expect(result.ok).toBe(true);
      if (!result.ok || result.outcome !== 'confirmed') throw new Error('se esperaba confirmed');
      const shape = result.transaction;

      // El shape público es el del executor de v1 (§3.4).
      expect(shape.amount).toBe(250);
      expect(shape.currency).toBe('DOP');
      expect(shape.category).toBe('Comida');
      expect(shape.account).toEqual({ id: ACC, name: 'Efectivo', currency: 'DOP' });
      expect(shape.account_source).toBe('account_id');
      expect(shape.description).toBe('Almuerzo Confirmado');

      const row = await db.transaction.findUnique({ where: { id: result.transactionId } });
      expect(row).not.toBeNull();
      expect(row!.userId).toBe(U1);
      expect(row!.type).toBe('expense');
      expect(row!.fromAccountId).toBe(ACC);
      expect(row!.toAccountId).toBe(`x_${CAT_EXP}`);
      expect(row!.categoryId).toBe(CAT_EXP);
      expect(row!.tags).toBe('telegram');
      expect(row!.importSource).toBe('telegram');
      // `date` ISO `YYYY-MM-DD` → `T12:00:00` local (comportamiento v1 intacto).
      expect(row!.occurredOn.getTime()).toBe(new Date('2026-12-18T12:00:00').getTime());
      expect(row!.occurredOn.toISOString().split('T')[0]).toBe(shape.date);

      // Draft confirmed 1:1 con la única Transaction (§6.4.4).
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('confirmed');
      expect(draft!.transactionId).toBe(result.transactionId);
      expect(draft!.confirmedAt).not.toBeNull();
      expect(await countTx(U1)).toBe(beforeTx + 1);
    });

    it('INGRESO existing: espejo de doble entrada `x_<categoryId>` → real', async () => {
      const { draftId } = await seedDraft({ payload: incomeDraftPayload(CAT_INC) });

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });

      expect(result.ok).toBe(true);
      if (!result.ok || result.outcome !== 'confirmed') throw new Error('se esperaba confirmed');
      const row = await db.transaction.findUnique({ where: { id: result.transactionId } });
      expect(row!.type).toBe('income');
      expect(row!.fromAccountId).toBe(`x_${CAT_INC}`);
      expect(row!.toAccountId).toBe(ACC);
      expect(row!.tags).toBe('telegram');
      expect(row!.importSource).toBe('telegram');
      expect(result.transaction.category).toBe('Salario');
    });

    it('acepta una categoría GLOBAL estricta y el update de origen `received` se finaliza a processed', async () => {
      const { draftId, updateId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_GLOBAL, currency: 'USD', amount: 12 }),
        updateStatus: 'received', // variante: el lease del update origen sigue abierto
      });

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });

      expect(result.ok).toBe(true);
      if (!result.ok || result.outcome !== 'confirmed') throw new Error('se esperaba confirmed');
      const row = await db.transaction.findUnique({ where: { id: result.transactionId } });
      expect(row!.categoryId).toBe(CAT_GLOBAL);
      expect(row!.toAccountId).toBe(`x_${CAT_GLOBAL}`);
      expect(result.transaction.category).toBe('Comida Global');

      // El update ASOCIADO AL DRAFT se finaliza (§6.4.4) — condicional.
      const update = await db.telegramUpdate.findUnique({ where: { id: updateId } });
      expect(update!.status).toBe('processed');
    });

    it('categoría `create`: NO existe tras el preview y nace SOLO dentro de la tx de confirmación', async () => {
      const { draftId } = await seedDraft({ payload: expenseDraftPayload({}) });

      // El preview (C5) no escribe: la categoría no existe todavía (§5).
      expect(
        await db.category.count({ where: { userId: U1, name: CAT_CREATE_NAME } })
      ).toBe(0);

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });

      expect(result.ok).toBe(true);
      if (!result.ok || result.outcome !== 'confirmed') throw new Error('se esperaba confirmed');
      const created = await db.category.findFirst({ where: { userId: U1, name: CAT_CREATE_NAME } });
      expect(created).not.toBeNull();
      expect(created!.direction).toBe('expense');
      expect(created!.isSystem).toBe(false);
      expect(created!.color).toBeNull(); // como en v1: token fallback en la vista

      const row = await db.transaction.findUnique({ where: { id: result.transactionId } });
      expect(row!.categoryId).toBe(created!.id);
      expect(row!.toAccountId).toBe(`x_${created!.id}`);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Rollback completo (§6.4.5) — incluida la categoría nueva
  // ─────────────────────────────────────────────────────────────────────────

  describe('rollback completo', () => {
    it('fallo tras el marcado final revoca asiento + categoría nueva + reclamo (0 escrituras)', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ createName: CAT_CREATE_ROLLBACK_NAME }),
      });
      const beforeTx = await countTx(U1);
      const beforeCats = await countOwnCategories(U1);

      await expect(
        db.$transaction(async (tx) => {
          const result = await confirmTelegramDraftInTx(tx, { userId: U1, connectionId: CONN, draftId });
          expect(result.ok).toBe(true);
          // Fallo posterior al marcado final (§6.4.5) ⇒ TODO se revierte.
          throw new Error('fallo posterior al marcado final');
        })
      ).rejects.toThrow('fallo posterior al marcado final');

      // 0 escrituras: ni asiento, ni categoría, ni reclamo persistido.
      expect(await countTx(U1)).toBe(beforeTx);
      expect(await countOwnCategories(U1)).toBe(beforeCats);
      expect(
        await db.category.count({ where: { userId: U1, name: CAT_CREATE_ROLLBACK_NAME } })
      ).toBe(0);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('pending'); // el `confirming` se revocó con la tx
      expect(draft!.transactionId).toBeNull();
      expect(draft!.confirmedAt).toBeNull();
    });

    it('el draft sigue confirmable tras un rollback completo', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Reintentable' }),
      });
      const beforeTx = await countTx(U1);

      await expect(
        db.$transaction(async (tx) => {
          await confirmTelegramDraftInTx(tx, { userId: U1, connectionId: CONN, draftId });
          throw new Error('fallo inyectado');
        })
      ).rejects.toThrow('fallo inyectado');

      const retry = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(retry.ok).toBe(true);
      if (!retry.ok || retry.outcome !== 'confirmed') throw new Error('se esperaba confirmed');
      expect(await countTx(U1)).toBe(beforeTx + 1);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('confirmed');
      expect(draft!.transactionId).toBe(retry.transactionId);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Dependencias desaparecidas / payload inservible — cero escrituras
  // ─────────────────────────────────────────────────────────────────────────

  describe('dependencias desaparecidas tras el preview', () => {
    it('cuenta borrada tras el preview ⇒ account_not_found, draft pending, 0 escrituras', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ accountId: ACC_DELETE, categoryId: CAT_EXP }),
      });
      const beforeTx = await countTx(U1);

      await db.account.delete({ where: { id: ACC_DELETE } });

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'account_not_found');
      expect(await countTx(U1)).toBe(beforeTx);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('pending');
      expect(draft!.transactionId).toBeNull();
    });

    it('categoría borrada tras el preview ⇒ category_not_found, draft pending, 0 escrituras', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_DELETE }),
      });
      const beforeTx = await countTx(U1);

      await db.category.delete({ where: { id: CAT_DELETE } });

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'category_not_found');
      expect(await countTx(U1)).toBe(beforeTx);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('pending');
    });

    it('payload corrupto ⇒ draft_dependency_missing (interno), sin reclamo persistido', async () => {
      const { draftId } = await seedDraft({ payload: '{no-es-json' });
      const beforeTx = await countTx(U1);

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'draft_dependency_missing');
      expect(await countTx(U1)).toBe(beforeTx);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('pending');
    });

    it('draft confirmado cuya Transaction fue borrada ⇒ draft_dependency_missing, sin fila nueva', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Asiento Efímero' }),
      });
      const first = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error('se esperaba éxito');
      const beforeTx = await countTx(U1);

      await db.transaction.delete({ where: { id: first.transactionId } }); // FK SetNull

      const again = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(again, 'draft_dependency_missing');
      expect(await countTx(U1)).toBe(beforeTx - 1);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Ventana, conexión y scoping — errores §4 con cero escrituras
  // ─────────────────────────────────────────────────────────────────────────

  describe('ventana, conexión y scoping', () => {
    it('callback después de confirmBy ⇒ draft_expired; el draft queda pending, 0 escrituras', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
        confirmBy: new Date(Date.now() - 60 * 1000),
      });
      const beforeTx = await countTx(U1);

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'draft_expired');
      expect(await countTx(U1)).toBe(beforeTx);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('pending');
    });

    it('conexión revocada entre preview y callback ⇒ telegram_not_linked, 0 escrituras', async () => {
      const { draftId } = await seedDraft({
        connectionId: CONN_REVOKED,
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
      });
      const beforeTx = await countTx(U1);

      // Carrera: la conexión se revoca SIN pasar por el servicio de revocación
      // (la vía canónica habría cancelado los pending); el draft queda pending
      // y el callback llega con la conexión ya no activa (§4).
      await db.telegramConnection.update({
        where: { id: CONN_REVOKED },
        data: { status: 'revoked', revokedAt: new Date() },
      });

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN_REVOKED, draftId });
      expectFailure(result, 'telegram_not_linked');
      expect(await countTx(U1)).toBe(beforeTx);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('pending');
      expect(draft!.transactionId).toBeNull();
    });

    it('draft de OTRO usuario ⇒ draft_not_found (scoping cross-tenant)', async () => {
      const { draftId } = await seedDraft({
        userId: U2,
        connectionId: CONN_U2,
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
      });
      const beforeTxU2 = await countTx(U2);

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'draft_not_found');
      expect(await countTx(U2)).toBe(beforeTxU2);
    });

    it('draft de OTRA conexión del mismo usuario ⇒ draft_not_found', async () => {
      const { draftId } = await seedDraft({
        connectionId: CONN_SECOND,
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
      });

      const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'draft_not_found');
    });

    it('draft inexistente y draft en estado terminal ⇒ draft_not_found / draft_already_used', async () => {
      expectFailure(
        await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId: 'tgc6f-no-existe' }),
        'draft_not_found'
      );

      const expired = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
        status: 'expired',
      });
      expectFailure(
        await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId: expired.draftId }),
        'draft_already_used'
      );

      // Estado de lease huérfano (`confirming` persistido — carrera irrecuperable):
      // estado seguro sin escritura.
      const confirming = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
        status: 'confirming',
      });
      const beforeTx = await countTx(U1);
      expectFailure(
        await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId: confirming.draftId }),
        'draft_already_used'
      );
      expect(await countTx(U1)).toBe(beforeTx);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Dedup e idempotencia (§6.2) — reconciliación con el MISMO transactionId
  // ─────────────────────────────────────────────────────────────────────────

  describe('dedup e idempotencia', () => {
    it('dos callbacks distintos sobre el mismo draft ⇒ UNA Transaction; el segundo reconcilia', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Doble callback' }),
      });
      const beforeTx = await countTx(U1);

      const first = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(first.ok).toBe(true);
      if (!first.ok || first.outcome !== 'confirmed') throw new Error('se esperaba confirmed');

      const second = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(second.ok).toBe(true);
      if (!second.ok || second.outcome !== 'already_confirmed') {
        throw new Error('se esperaba already_confirmed');
      }
      expect(second.transactionId).toBe(first.transactionId);
      expect(second.transaction.id).toBe(first.transaction.id);
      expect(await countTx(U1)).toBe(beforeTx + 1);
    });

    it('timeout/fallo después del commit: la conciliación devuelve el MISMO transactionId sin crear fila', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Conciliada' }),
      });
      const committed = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(committed.ok).toBe(true);
      if (!committed.ok) throw new Error('se esperaba éxito');
      const beforeTx = await countTx(U1);

      // El reintento llega cuando el commit ya ganó: lee el draft persistido.
      const reconciled = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(reconciled.ok).toBe(true);
      if (!reconciled.ok || reconciled.outcome !== 'already_confirmed') {
        throw new Error('se esperaba already_confirmed');
      }
      expect(reconciled.transactionId).toBe(committed.transactionId);
      expect(reconciled.transaction.date).toBe(committed.transaction.date);
      expect(reconciled.transaction.amount).toBe(committed.transaction.amount);
      expect(await countTx(U1)).toBe(beforeTx); // sin fila nueva
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Cancelación (§3.3/§6.2) — idempotente, atómica, sin tocar Transaction
  // ─────────────────────────────────────────────────────────────────────────

  describe('cancelación', () => {
    it('pending → cancelled; repetir devuelve already_cancelled; JAMÁS crea Transaction', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
      });
      const beforeTx = await countTx(U1);

      const first = await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(first).toEqual({ ok: true, outcome: 'cancelled' });

      const second = await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(second).toEqual({ ok: true, outcome: 'already_cancelled' });

      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('cancelled');
      expect(draft!.transactionId).toBeNull();
      expect(await countTx(U1)).toBe(beforeTx); // 0 transacciones
    });

    it('cancelar sin ventana funciona (pending vencido → cancelled) y sobre un confirmado ⇒ draft_already_used', async () => {
      const late = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
        confirmBy: new Date(Date.now() - 60 * 1000),
      });
      const lateCancel = await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId: late.draftId });
      expect(lateCancel).toEqual({ ok: true, outcome: 'cancelled' });

      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Cancelado tarde' }),
      });
      const confirmed = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expect(confirmed.ok).toBe(true);
      const beforeTx = await countTx(U1);

      const result = await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'draft_already_used');
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('confirmed'); // estado intacto
      expect(await countTx(U1)).toBe(beforeTx); // la Transaction no se toca
    });

    it('cancelar un draft ajeno o inexistente ⇒ draft_not_found', async () => {
      expectFailure(
        await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId: 'tgc6f-no-existe' }),
        'draft_not_found'
      );
      const foreign = await seedDraft({
        userId: U2,
        connectionId: CONN_U2,
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
      });
      expectFailure(
        await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId: foreign.draftId }),
        'draft_not_found'
      );
    });

    it('cancelar un draft en lease huérfano (`confirming`) ⇒ draft_already_used, sin escritura', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
        status: 'confirming',
      });
      const result = await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId });
      expectFailure(result, 'draft_already_used');
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('confirming');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Concurrencia (§6.2/§6.4.1) — un solo estado, sin escrituras del perdedor
  // ─────────────────────────────────────────────────────────────────────────

  describe('concurrencia', () => {
    it('confirm/confirm paralelos ⇒ EXACTAMENTE una Transaction y un transactionId', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Doble tap' }),
      });
      const beforeTx = await countTx(U1);

      const settled = await Promise.allSettled([
        confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
        confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
      ]);

      const fulfilled = settled
        .filter((s): s is PromiseFulfilledResult<ConfirmTelegramDraftResult> => s.status === 'fulfilled')
        .map((s) => s.value);
      const successes = fulfilled.filter((r): r is Extract<ConfirmTelegramDraftResult, { ok: true }> => r.ok);

      // Al menos un ganador; exactamente UN outcome `confirmed` (el otro, si
      // hubo, es la reconciliación idempotente con el MISMO id).
      expect(successes.length).toBeGreaterThanOrEqual(1);
      expect(successes.filter((r) => r.outcome === 'confirmed').length).toBe(1);
      expect(new Set(successes.map((r) => r.transactionId)).size).toBe(1);

      // BD: una sola fila telegram con ese id; draft consistente con ella.
      const telegramTxs = await db.transaction.findMany({
        where: { userId: U1, importSource: 'telegram', description: 'Doble tap' },
      });
      expect(telegramTxs.length).toBe(1);
      expect(telegramTxs[0]!.id).toBe(successes[0]!.transactionId);
      expect(await countTx(U1)).toBe(beforeTx + 1);
      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('confirmed');
      expect(draft!.transactionId).toBe(telegramTxs[0]!.id);
    });

    it('confirm/confirm paralelos con categoría create ⇒ UNA Transaction y COMO MUCHO una Category', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ createName: CAT_CREATE_RACE_NAME, description: 'Carrera create' }),
      });
      const beforeTx = await countTx(U1);
      const beforeCats = await countOwnCategories(U1);

      const settled = await Promise.allSettled([
        confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
        confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
      ]);

      const successes = settled
        .filter((s): s is PromiseFulfilledResult<ConfirmTelegramDraftResult> => s.status === 'fulfilled')
        .map((s) => s.value)
        .filter((r): r is Extract<ConfirmTelegramDraftResult, { ok: true }> => r.ok);
      expect(successes.length).toBeGreaterThanOrEqual(1);
      expect(new Set(successes.map((r) => r.transactionId)).size).toBe(1);

      // Una sola fila (el rollback del perdedor jamás deja categoría suelta).
      expect(await countTx(U1)).toBe(beforeTx + 1);
      expect(await countOwnCategories(U1)).toBe(beforeCats + 1);
      expect(
        await db.category.count({ where: { userId: U1, name: CAT_CREATE_RACE_NAME } })
      ).toBe(1);
    });

    it('cancel/cancel paralelas ⇒ un solo estado cancelled y 0 transacciones', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP }),
      });
      const beforeTx = await countTx(U1);

      const settled = await Promise.allSettled([
        cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
        cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
      ]);

      const values = settled
        .filter((s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof cancelTelegramDraft>>> => s.status === 'fulfilled')
        .map((s) => s.value);
      // Como mucho una cancelación "fresca"; el resto es idempotente.
      expect(values.filter((r) => r.ok && r.outcome === 'cancelled').length).toBeLessThanOrEqual(1);
      for (const value of values) {
        if (value.ok) {
          expect(['cancelled', 'already_cancelled']).toContain(value.outcome);
        } else {
          // Solo posible si otro camino usó el draft antes — estado seguro.
          expect(value.code).toBe('draft_already_used');
        }
      }

      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft!.status).toBe('cancelled');
      expect(await countTx(U1)).toBe(beforeTx);
    });

    it('confirm/cancel paralelos ⇒ un solo estado final consistente (confirmed XOR cancelled)', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Carrera confirm/cancel' }),
      });
      const beforeTx = await countTx(U1);

      const settled = await Promise.allSettled([
        confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
        cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
      ]);

      const confirmValue = settled[0].status === 'fulfilled' ? settled[0].value : null;
      const cancelValue = settled[1].status === 'fulfilled' ? settled[1].value : null;

      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft).not.toBeNull();
      // Un solo estado final: siempre terminal (nunca pending/confirming).
      expect(['confirmed', 'cancelled']).toContain(draft!.status);

      if (draft!.status === 'confirmed') {
        // Ganó la confirmación: exactamente una fila y el resultado concuerda.
        const telegramTxs = await db.transaction.findMany({
          where: { userId: U1, importSource: 'telegram', description: 'Carrera confirm/cancel' },
        });
        expect(telegramTxs.length).toBe(1);
        expect(draft!.transactionId).toBe(telegramTxs[0]!.id);
        expect(await countTx(U1)).toBe(beforeTx + 1);
        if (confirmValue && confirmValue.ok) {
          expect(confirmValue.outcome === 'confirmed' || confirmValue.outcome === 'already_confirmed').toBe(true);
          expect(confirmValue.transactionId).toBe(telegramTxs[0]!.id);
        }
        // Una cancelación que "gana" sobre un confirmado es imposible: el
        // perdedor ve el estado terminal y responde draft_already_used.
        expect(cancelValue === null || !cancelValue.ok).toBe(true);
      } else {
        // Ganó la cancelación: 0 filas y sin transactionId.
        expect(draft!.status).toBe('cancelled');
        expect(draft!.transactionId).toBeNull();
        expect(await countTx(U1)).toBe(beforeTx);
        // Un confirm que "gana" sobre un cancelado es imposible.
        expect(confirmValue === null || !confirmValue.ok).toBe(true);
      }
    });

    it('cancel/confirm paralelos (orden invertido) ⇒ un solo estado final consistente', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Carrera cancel/confirm' }),
      });
      const beforeTx = await countTx(U1);

      const settled = await Promise.allSettled([
        cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
        confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId }),
      ]);

      const cancelValue = settled[0].status === 'fulfilled' ? settled[0].value : null;
      const confirmValue = settled[1].status === 'fulfilled' ? settled[1].value : null;

      const draft = await db.telegramDraft.findUnique({ where: { id: draftId } });
      expect(draft).not.toBeNull();
      // Un solo estado final: siempre terminal (nunca pending/confirming).
      expect(['confirmed', 'cancelled']).toContain(draft!.status);

      if (draft!.status === 'confirmed') {
        const telegramTxs = await db.transaction.findMany({
          where: { userId: U1, importSource: 'telegram', description: 'Carrera cancel/confirm' },
        });
        expect(telegramTxs.length).toBe(1);
        if (confirmValue && confirmValue.ok) {
          expect(confirmValue.transactionId).toBe(telegramTxs[0]!.id);
        }
      } else {
        expect(draft!.status).toBe('cancelled');
        expect(draft!.transactionId).toBeNull();
        expect(await countTx(U1)).toBe(beforeTx);
      }
      // En cualquier calendarización, los resultados ok son coherentes con la BD.
      if (confirmValue && confirmValue.ok) {
        const row = await db.transaction.findUnique({ where: { id: confirmValue.transactionId } });
        expect(row).not.toBeNull();
      }
      if (cancelValue && cancelValue.ok) {
        expect(draft!.status).toBe('cancelled');
      }
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Contrato v1 intacto y superficie sin red/logs
  // ─────────────────────────────────────────────────────────────────────────

  describe('contrato v1 y superficie', () => {
    it('defaults v1 byte-idénticos: el executor SIN opciones sigue escribiendo api_v1', async () => {
      const beforeTx = await countTx(U1);

      const result = await recordExpenseForUser(
        U1,
        { amount: 42, currency: 'DOP', category: 'Comida', description: 'A/B C6', date: '2026-12-20' },
        {} // sin options — camino v1 intacto
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');
      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.tags).toBe('api_v1');
      expect(row!.importSource).toBe('api_v1');
      expect(row!.toAccountId).toBe(`x_${CAT_EXP}`);
      expect(await countTx(U1)).toBe(beforeTx + 1);
    });

    it('ni una sola llamada de red (Telegram ni LLM) en confirmación y cancelación', async () => {
      const { draftId } = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Sin red' }),
      });
      const cancelDraft = await seedDraft({
        payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Sin red cancel' }),
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        throw new Error('este camino no debe abrir red');
      });
      try {
        const result = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('se esperaba éxito');

        const cancelResult = await cancelTelegramDraft({
          userId: U1,
          connectionId: CONN,
          draftId: cancelDraft.draftId,
        });
        expect(cancelResult).toEqual({ ok: true, outcome: 'cancelled' });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('cero console.* en ciclos completos (éxito y fallo); sin PII nueva en BD', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        const ok = await seedDraft({
          payload: expenseDraftPayload({ categoryId: CAT_EXP, description: 'Silencioso' }),
        });
        const okResult = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId: ok.draftId });
        expect(okResult.ok).toBe(true);

        const bad = await seedDraft({ payload: '{roto' });
        const badResult = await confirmTelegramDraft({ userId: U1, connectionId: CONN, draftId: bad.draftId });
        expectFailure(badResult, 'draft_dependency_missing');

        const cancelled = await seedDraft({
          payload: expenseDraftPayload({ categoryId: CAT_EXP }),
        });
        const cancelResult = await cancelTelegramDraft({ userId: U1, connectionId: CONN, draftId: cancelled.draftId });
        expect(cancelResult.ok).toBe(true);

        expect(errorSpy).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
        expect(logSpy).not.toHaveBeenCalled();

        // El payload del draft solo contiene datos estructurados canónicos —
        // sin texto crudo del usuario ni identificadores externos (§6.6).
        const draftRow = await db.telegramDraft.findUnique({ where: { id: ok.draftId } });
        const payloadKeys = Object.keys(JSON.parse(draftRow!.payload) as Record<string, unknown>).sort();
        expect(payloadKeys).toEqual(['accountId', 'amount', 'category', 'currency', 'description', 'direction', 'occurredOn']);
      } finally {
        errorSpy.mockRestore();
        warnSpy.mockRestore();
        logSpy.mockRestore();
      }
    });
  });
});
