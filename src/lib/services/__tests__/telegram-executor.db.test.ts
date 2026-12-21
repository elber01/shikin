import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import {
  ResolvedReferenceMissingError,
  ResolvedRequiresClientError,
  recordExpenseForUser,
  recordIncomeForUser,
  recordTransactionForUser,
  type RecordTransactionOptions,
  type RecordTransactionResult,
} from '@/lib/services/transactions-service';
import { matchCategoryByName } from '@/lib/finzen/v1-helpers';
import type { Prisma } from '@prisma/client';

/**
 * Incremento C2 — executor compartido para el piloto Telegram contra la BD
 * REAL (SQLite TEMPORAL; la monta `tests/global-setup.ts` — nunca
 * `db/custom.db`, nunca Turso). Spec: `docs/specs/telegram-agent.md` §6.4/§6.5.
 *
 * Cubierto:
 * - A/B: defaults BYTE-IDÉNTICOS con y sin options (`tags`/`importSource`
 *   `'api_v1'`, `db` global, resolución desde el payload).
 * - `metadata` aditiva: cambia SOLO tags/importSource (cada campo con su
 *   default independiente).
 * - `resolved` DENTRO de una transacción interactiva: re-lectura estricta
 *   (cuenta por `{ id, userId }`; categoría propia o global estricta), doble
 *   entrada real ↔ `x_<categoryId>`, autocreación de categoría nueva DENTRO
 *   de la tx.
 * - Referencia desaparecida/ajena ⇒ `ResolvedReferenceMissingError` (mensaje
 *   saneado, sin ids) ⇒ rollback completo (0 escrituras).
 * - Invariante §6.5: `resolved` sin `client` ⇒ `ResolvedRequiresClientError`.
 * - Matcher read-only de categoría para el preview (sin autocrear).
 * - Concurrencia razonable: executors paralelos y carrera del reclamo
 *   condicional del draft (§6.4.1) ⇒ exactamente UNA transacción.
 */

const USER = 'user-tg-exec';
const USER_OTHER = 'user-tg-exec-other';

const ACC = 'acc-tg-exec'; // asset DOP del usuario
const ACC_OTHER = 'acc-tg-exec-other'; // asset de OTRO usuario

const CAT_EXPENSE = 'cat-tg-exec-expense'; // expense (nameEs 'Comida')
const CAT_INCOME = 'cat-tg-exec-income'; // income (name 'Salary')
const CAT_GLOBAL = 'cat-tg-exec-global'; // global ESTRICTA (userId null + isSystem)
const CAT_OTHER = 'cat-tg-exec-other'; // isSystem PRIVADA de otro usuario (NO autoriza)

/** Nº de transacciones del usuario (para afirmar "0 escrituras"). */
async function countTx(userId: string): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

/** Opciones Telegram canónicas con el client de la tx interactiva. */
function telegramOptions(
  tx: Prisma.TransactionClient
): RecordTransactionOptions {
  return {
    client: tx,
    metadata: { tags: 'telegram', importSource: 'telegram' },
  };
}

describe('telegram-executor — executor compartido (C2) sobre la BD temporal', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER, email: 'tg-exec@example.invalid', name: 'TG Exec', passwordHash: 'not-a-real-hash' },
        { id: USER_OTHER, email: 'tg-exec-other@example.invalid', name: 'TG Other', passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.account.createMany({
      data: [
        { id: ACC, userId: USER, name: 'Efectivo TG', accountType: 'asset', currency: 'DOP' },
        { id: ACC_OTHER, userId: USER_OTHER, name: 'Cuenta Otro', accountType: 'asset', currency: 'DOP' },
      ],
    });
    await db.category.createMany({
      data: [
        {
          id: CAT_EXPENSE,
          userId: USER,
          name: 'Food',
          nameEs: 'Comida',
          direction: 'expense',
          color: 'cat-1',
        },
        {
          id: CAT_INCOME,
          userId: USER,
          name: 'Salary',
          nameEs: 'Salario',
          direction: 'income',
          color: 'cat-2',
        },
        {
          // Global estricta: `userId: null` Y `isSystem: true` (Incremento B).
          id: CAT_GLOBAL,
          userId: null,
          name: 'Comida Global',
          direction: 'expense',
          isSystem: true,
        },
        {
          // isSystem PRIVADA de otro usuario: disponible para NADIE más.
          id: CAT_OTHER,
          userId: USER_OTHER,
          name: 'Categoría Ajena',
          direction: 'expense',
          isSystem: true,
        },
      ],
    });
  });

  afterAll(async () => {
    // TelegramConnection cascada drafts + updates; User cascada cuentas,
    // categorías propias y transacciones. La categoría global (userId null)
    // no cascada: se borra explícita.
    await db.telegramConnection.deleteMany({ where: { userId: { in: [USER, USER_OTHER] } } });
    await db.user.deleteMany({ where: { id: { in: [USER, USER_OTHER] } } });
    await db.category.deleteMany({ where: { id: CAT_GLOBAL } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // A/B — defaults byte-idénticos (spec §8: "executor A/B")
  // ─────────────────────────────────────────────────────────────────────────

  describe('defaults v1 byte-idénticos (A/B sin y con options)', () => {
    it('sin options → tags/importSource api_v1, doble entrada y account_source default', async () => {
      const beforeTx = await countTx(USER);

      const result = await recordExpenseForUser(USER, {
        amount: 250,
        currency: 'DOP',
        category: 'Comida',
        description: 'Almuerzo TG A/B',
        date: '2026-12-01',
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row).not.toBeNull();
      expect(row!.tags).toBe('api_v1');
      expect(row!.importSource).toBe('api_v1');
      expect(row!.fromAccountId).toBe(ACC);
      expect(row!.toAccountId).toBe(`x_${CAT_EXPENSE}`);
      expect(row!.categoryId).toBe(CAT_EXPENSE);
      expect(result.transaction.account_source).toBe('default');
      expect(result.transaction.category).toBe('Comida');
      expect(await countTx(USER)).toBe(beforeTx + 1);
    });

    it('con options {} → EXACTAMENTE el mismo comportamiento que sin options', async () => {
      const result = await recordExpenseForUser(
        USER,
        { amount: 260, currency: 'DOP', category: 'Comida', date: '2026-12-02' },
        {}
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.tags).toBe('api_v1');
      expect(row!.importSource).toBe('api_v1');
      expect(row!.fromAccountId).toBe(ACC);
      expect(row!.toAccountId).toBe(`x_${CAT_EXPENSE}`);
      expect(result.transaction.account_source).toBe('default');
    });

    it('INGRESO sin options → espejo de doble entrada intacto', async () => {
      const result = await recordIncomeForUser(USER, {
        amount: 1000,
        currency: 'DOP',
        category: 'Salary',
        date: '2026-12-03',
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.tags).toBe('api_v1');
      expect(row!.importSource).toBe('api_v1');
      expect(row!.fromAccountId).toBe(`x_${CAT_INCOME}`);
      expect(row!.toAccountId).toBe(ACC);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // metadata aditiva (§6.5: Telegram escribe 'telegram')
  // ─────────────────────────────────────────────────────────────────────────

  describe('metadata aditiva', () => {
    it('metadata completa → SOLO cambian tags/importSource; lo demás idéntico', async () => {
      const result = await recordExpenseForUser(
        USER,
        { amount: 300, currency: 'DOP', category: 'Comida', description: 'Cena', date: '2026-12-04' },
        { metadata: { tags: 'telegram', importSource: 'telegram' } }
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.tags).toBe('telegram');
      expect(row!.importSource).toBe('telegram');
      // Shape público y doble entrada intactos.
      expect(row!.fromAccountId).toBe(ACC);
      expect(row!.toAccountId).toBe(`x_${CAT_EXPENSE}`);
      expect(result.transaction.account_source).toBe('default');
      expect(result.transaction.category).toBe('Comida');
    });

    it('metadata parcial (solo tags) → importSource conserva su default api_v1', async () => {
      const result = await recordExpenseForUser(
        USER,
        { amount: 310, category: 'Comida', date: '2026-12-05' },
        { metadata: { tags: 'telegram' } }
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.tags).toBe('telegram');
      expect(row!.importSource).toBe('api_v1');
    });

    it('metadata parcial (solo importSource) → tags conserva su default api_v1', async () => {
      const result = await recordExpenseForUser(
        USER,
        { amount: 320, category: 'Comida', date: '2026-12-06' },
        { metadata: { importSource: 'telegram' } }
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.tags).toBe('api_v1');
      expect(row!.importSource).toBe('telegram');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // `resolved` dentro de la transacción interactiva (§6.4.2/§6.4.3)
  // ─────────────────────────────────────────────────────────────────────────

  describe('referencias resueltas dentro de la transacción interactiva', () => {
    it('GASTO con resolved → fila creada con el client tx y doble entrada real → x_<categoryId>', async () => {
      const beforeTx = await countTx(USER);

      const result = await db.$transaction((tx) =>
        recordExpenseForUser(
          USER,
          { amount: 250, currency: 'DOP', description: 'Gasto confirmado', date: '2026-12-07' },
          { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      // La fila EXISTE tras el commit (se escribió con el client de la tx).
      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row).not.toBeNull();
      expect(row!.userId).toBe(USER);
      expect(row!.tags).toBe('telegram');
      expect(row!.importSource).toBe('telegram');
      expect(row!.fromAccountId).toBe(ACC);
      expect(row!.toAccountId).toBe(`x_${CAT_EXPENSE}`);
      expect(row!.categoryId).toBe(CAT_EXPENSE);
      // La referencia llegó por id: account_source 'account_id' (vocabulario v1).
      expect(result.transaction.account_source).toBe('account_id');
      expect(result.transaction.account?.id).toBe(ACC);
      expect(await countTx(USER)).toBe(beforeTx + 1);
    });

    it('INGRESO con resolved → x_<categoryId> → real', async () => {
      const result = await db.$transaction((tx) =>
        recordIncomeForUser(
          USER,
          { amount: 5000, currency: 'DOP', description: 'Ingreso confirmado', date: '2026-12-08' },
          { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_INCOME } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.fromAccountId).toBe(`x_${CAT_INCOME}`);
      expect(row!.toAccountId).toBe(ACC);
      expect(row!.importSource).toBe('telegram');
    });

    it('`recordTransactionForUser` exportada acepta las mismas opciones (contrato C3)', async () => {
      const result = await db.$transaction((tx) =>
        recordTransactionForUser(
          USER,
          { amount: 90, currency: 'USD', description: 'Directa', date: '2026-12-09' },
          'expense',
          { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.type).toBe('expense');
      expect(row!.toAccountId).toBe(`x_${CAT_EXPENSE}`);
      expect(row!.importSource).toBe('telegram');
    });

    it('resolved acepta una categoría GLOBAL estricta (userId null + isSystem true)', async () => {
      const result = await db.$transaction((tx) =>
        recordExpenseForUser(
          USER,
          { amount: 15, currency: 'USD', description: 'Global', date: '2026-12-10' },
          { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_GLOBAL } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.categoryId).toBe(CAT_GLOBAL);
      expect(row!.toAccountId).toBe(`x_${CAT_GLOBAL}`);
      expect(result.transaction.category).toBe('Comida Global');
    });

    it('una categoría isSystem PRIVADA de otro usuario NO autoriza (Incremento B) → excepción y 0 escrituras', async () => {
      const beforeTx = await countTx(USER);

      const outcome = await db
        .$transaction((tx) =>
          recordExpenseForUser(
            USER,
            { amount: 25, description: 'Privada ajena' },
            { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_OTHER } }
          )
        )
        .then(
          () => 'no-throw' as const,
          (error: unknown) => error
        );

      expect(outcome).toBeInstanceOf(ResolvedReferenceMissingError);
      if (outcome instanceof ResolvedReferenceMissingError) {
        expect(outcome.reference).toBe('category');
        // Mensaje saneado: sin ids ni metadatos de la fila ajena.
        expect(outcome.message).not.toContain(CAT_OTHER);
        expect(outcome.message).not.toContain('Categoría Ajena');
      }
      expect(await countTx(USER)).toBe(beforeTx);
    });

    it('una cuenta de OTRO usuario NO autoriza → excepción y 0 escrituras', async () => {
      const beforeTx = await countTx(USER);

      const outcome = await db
        .$transaction((tx) =>
          recordExpenseForUser(
            USER,
            { amount: 35, description: 'Cuenta ajena' },
            { ...telegramOptions(tx), resolved: { accountId: ACC_OTHER, categoryId: CAT_EXPENSE } }
          )
        )
        .then(
          () => 'no-throw' as const,
          (error: unknown) => error
        );

      expect(outcome).toBeInstanceOf(ResolvedReferenceMissingError);
      if (outcome instanceof ResolvedReferenceMissingError) {
        expect(outcome.reference).toBe('account');
        expect(outcome.message).not.toContain(ACC_OTHER);
        expect(outcome.message).not.toContain('Cuenta Otro');
      }
      expect(await countTx(USER)).toBe(beforeTx);
    });

    it('referencia DESAPARECIDA (account inexistente / category inexistente) → excepción interna clara', async () => {
      const beforeTx = await countTx(USER);

      const ghostAccount = await db
        .$transaction((tx) =>
          recordExpenseForUser(
            USER,
            { amount: 45, description: 'Cuenta fantasma' },
            { ...telegramOptions(tx), resolved: { accountId: 'acc-desaparecida', categoryId: CAT_EXPENSE } }
          )
        )
        .then(
          () => 'no-throw' as const,
          (error: unknown) => error
        );
      expect(ghostAccount).toBeInstanceOf(ResolvedReferenceMissingError);
      if (ghostAccount instanceof ResolvedReferenceMissingError) {
        expect(ghostAccount.reference).toBe('account');
        expect(ghostAccount.message).not.toContain('acc-desaparecida');
      }

      const ghostCategory = await db
        .$transaction((tx) =>
          recordExpenseForUser(
            USER,
            { amount: 46, description: 'Categoría fantasma' },
            { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: 'cat-desaparecida' } }
          )
        )
        .then(
          () => 'no-throw' as const,
          (error: unknown) => error
        );
      expect(ghostCategory).toBeInstanceOf(ResolvedReferenceMissingError);
      if (ghostCategory instanceof ResolvedReferenceMissingError) {
        expect(ghostCategory.reference).toBe('category');
        expect(ghostCategory.message).not.toContain('cat-desaparecida');
      }

      expect(await countTx(USER)).toBe(beforeTx);
    });

    it('la categoría existente respeta la DIRECTION del asiento (la del executor, como en v1)', async () => {
      // La categoría 'Comida' es expense, pero el executor en modo income fija
      // los lados x_<categoryId> → real: v1 NUNCA fuerza el direction de una
      // categoría existente (la validación determinista del draft es la que
      // rechaza la dirección incompatible con `category_not_found`).
      const result = await db.$transaction((tx) =>
        recordIncomeForUser(
          USER,
          { amount: 70, currency: 'DOP', description: 'Dirección del asiento' },
          { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.type).toBe('income');
      expect(row!.fromAccountId).toBe(`x_${CAT_EXPENSE}`);
      expect(row!.toAccountId).toBe(ACC);
    });

    it('resolved SIN categoryId → fuzzy match + AUTOCREACIÓN con el client tx (expense)', async () => {
      const beforeTx = await countTx(USER);
      const beforeCats = await db.category.count({ where: { userId: USER } });

      const result = await db.$transaction((tx) =>
        recordExpenseForUser(
          USER,
          { amount: 40, currency: 'DOP', category: 'Panadería Nueva', description: 'Pan', date: '2026-12-11' },
          { ...telegramOptions(tx), resolved: { accountId: ACC } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      // La categoría nueva nació DENTRO de la tx y sobrevivió al commit.
      const createdCat = await db.category.findFirst({
        where: { userId: USER, name: 'Panadería Nueva' },
      });
      expect(createdCat).not.toBeNull();
      expect(createdCat!.direction).toBe('expense');
      expect(createdCat!.isSystem).toBe(false);

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.categoryId).toBe(createdCat!.id);
      expect(row!.toAccountId).toBe(`x_${createdCat!.id}`);
      expect(row!.importSource).toBe('telegram');
      expect(await countTx(USER)).toBe(beforeTx + 1);
      expect(await db.category.count({ where: { userId: USER } })).toBe(beforeCats + 1);
    });

    it('resolved SIN categoryId → autocreación income con direction income', async () => {
      const result = await db.$transaction((tx) =>
        recordIncomeForUser(
          USER,
          { amount: 80, currency: 'DOP', category: 'Propina Nueva', date: '2026-12-12' },
          { ...telegramOptions(tx), resolved: { accountId: ACC } }
        )
      );

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');

      const createdCat = await db.category.findFirst({
        where: { userId: USER, name: 'Propina Nueva' },
      });
      expect(createdCat).not.toBeNull();
      expect(createdCat!.direction).toBe('income');

      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.fromAccountId).toBe(`x_${createdCat!.id}`);
      expect(row!.toAccountId).toBe(ACC);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Invariante §6.5 y rollback completo (§6.4.5)
  // ─────────────────────────────────────────────────────────────────────────

  describe('invariante y rollback completo', () => {
    it('`resolved` sin `client` → ResolvedRequiresClientError y 0 escrituras', async () => {
      const beforeTx = await countTx(USER);
      // Conteo scoped al usuario: la BD temporal es COMPARTIDA por los
      // ficheros de test en paralelo — un conteo global sería raro (otro
      // fichero puede sembrar categorías ajenas entre mis dos lecturas).
      const beforeCats = await db.category.count({ where: { userId: USER } });

      const outcome = await recordExpenseForUser(
        USER,
        { amount: 50, description: 'Invariante' },
        // SIN client — la invarianta se viola por construcción.
        { metadata: { tags: 'telegram', importSource: 'telegram' }, resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
      ).then(
        () => 'no-throw' as const,
        (error: unknown) => error
      );

      expect(outcome).toBeInstanceOf(ResolvedRequiresClientError);
      expect(await countTx(USER)).toBe(beforeTx);
      expect(await db.category.count({ where: { userId: USER } })).toBe(beforeCats);
    });

    it('rollback completo: fallo posterior revierte la transacción Y la categoría autocreada', async () => {
      const beforeTx = await countTx(USER);
      // Scoped al usuario (BD compartida entre ficheros — ver el test anterior).
      const beforeCats = await db.category.count({ where: { userId: USER } });

      await expect(
        db.$transaction(async (tx) => {
          const result = await recordExpenseForUser(
            USER,
            { amount: 60, currency: 'DOP', category: 'Categoría Solo En Tx', description: 'Rollback' },
            { ...telegramOptions(tx), resolved: { accountId: ACC } }
          );
          expect(result.ok).toBe(true);
          // Fallo posterior dentro de la MISMA tx (§6.4.5) ⇒ todo se revierte.
          throw new Error('fallo posterior inyectado');
        })
      ).rejects.toThrow('fallo posterior inyectado');

      // 0 escrituras: ni transacción ni categoría (nada escapó de la tx).
      expect(await countTx(USER)).toBe(beforeTx);
      expect(await db.category.count({ where: { userId: USER } })).toBe(beforeCats);
      expect(
        await db.category.count({ where: { userId: USER, name: 'Categoría Solo En Tx' } })
      ).toBe(0);
    });

    it('rollback completo: la fila del executor con referencias resueltas se revierte ante un fallo posterior', async () => {
      const beforeTx = await countTx(USER);

      await expect(
        db.$transaction(async (tx) => {
          const result = await recordExpenseForUser(
            USER,
            { amount: 65, currency: 'DOP', description: 'Rollback resuelto' },
            { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
          );
          expect(result.ok).toBe(true);
          throw new Error('fallo posterior inyectado 2');
        })
      ).rejects.toThrow('fallo posterior inyectado 2');

      expect(await countTx(USER)).toBe(beforeTx);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Matcher read-only de categoría (preview — §3.3/§5: el preview no escribe)
  // ─────────────────────────────────────────────────────────────────────────

  describe('matchCategoryByName — matcher read-only para el preview', () => {
    it('matchea nameEs exacto y NO escribe nada', async () => {
      const beforeCats = await db.category.count({ where: { userId: USER } });

      const matched = await matchCategoryByName(USER, 'Comida');

      expect(matched).toEqual({ id: CAT_EXPENSE, name: 'Comida' });
      expect(await db.category.count({ where: { userId: USER } })).toBe(beforeCats);
    });

    it('matchea contains case-insensitive sobre name/nameEs', async () => {
      const matched = await matchCategoryByName(USER, 'comi');
      expect(matched?.id).toBe(CAT_EXPENSE);
    });

    it('sin match → null y 0 categorías creadas (sin autocreación)', async () => {
      const beforeCats = await db.category.count({ where: { userId: USER } });

      const matched = await matchCategoryByName(USER, 'Nombre Que No Existe');

      expect(matched).toBeNull();
      expect(await db.category.count({ where: { userId: USER } })).toBe(beforeCats);
    });

    it('texto vacío o undefined → null', async () => {
      expect(await matchCategoryByName(USER, undefined)).toBeNull();
      expect(await matchCategoryByName(USER, '   ')).toBeNull();
    });

    it('mismo scope que v1: NO matchea la categoría global ni la ajena', async () => {
      expect(await matchCategoryByName(USER, 'Comida Global')).toBeNull();
      expect(await matchCategoryByName(USER, 'Categoría Ajena')).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Concurrencia razonable
  // ─────────────────────────────────────────────────────────────────────────

  describe('concurrencia razonable', () => {
    it('dos executors paralelos en txs independientes no pierden ni duplican filas', async () => {
      const beforeTx = await countTx(USER);

      const settled = await Promise.allSettled([
        db.$transaction((tx) =>
          recordExpenseForUser(
            USER,
            { amount: 10, currency: 'DOP', description: 'Paralelo 1', date: '2026-12-13' },
            { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
          )
        ),
        db.$transaction((tx) =>
          recordExpenseForUser(
            USER,
            { amount: 20, currency: 'DOP', description: 'Paralelo 2', date: '2026-12-14' },
            { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
          )
        ),
      ]);

      // SQLite serializa escritores: cada tx commita o revoca COMPLETA. El
      // invariante es que las filas creadas == txs confirmadas, con ids únicos
      // (y 0 escrituras parciales si alguna falla).
      const fulfilled = settled.filter(
        (s): s is PromiseFulfilledResult<RecordTransactionResult> => s.status === 'fulfilled'
      );
      const created = await db.transaction.findMany({
        where: { userId: USER, description: { in: ['Paralelo 1', 'Paralelo 2'] } },
      });
      expect(created.length).toBe(fulfilled.length);
      expect(new Set(created.map((t) => t.id)).size).toBe(created.length);
      expect(await countTx(USER)).toBe(beforeTx + fulfilled.length);
    });

    it('carrera del reclamo condicional del draft (§6.4.1): dos confirmaciones ⇒ UNA transacción', async () => {
      // FK chain del schema C1: Draft → Connection + Update.
      const conn = await db.telegramConnection.create({
        data: { id: 'tg-conn-exec-race', userId: USER, chatId: 'tg-chat-exec-race', status: 'connected' },
      });
      const upd = await db.telegramUpdate.create({
        data: {
          id: 'tg-upd-exec-race',
          connectionId: conn.id,
          telegramUpdateId: BigInt(910001),
          kind: 'callback_query',
          callbackId: 'cb-exec-race',
          body: '{}',
          status: 'processed',
        },
      });
      const draft = await db.telegramDraft.create({
        data: {
          id: 'tg-draft-exec-race',
          userId: USER,
          connectionId: conn.id,
          updateId: upd.id,
          status: 'pending',
          payload: '{}',
          confirmBy: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      // El confirmador §6.4: reclamo condicional → executor → marcado final.
      const confirmOnce = (amount: number) =>
        db.$transaction(async (tx) => {
          const claim = await tx.telegramDraft.updateMany({
            where: { id: draft.id, userId: USER, status: 'pending' },
            data: { status: 'confirming' },
          });
          if (claim.count === 0) {
            return { ok: false as const, code: 'draft_already_used' };
          }
          const result = await recordExpenseForUser(
            USER,
            { amount, currency: 'DOP', description: 'Doble tap' },
            { ...telegramOptions(tx), resolved: { accountId: ACC, categoryId: CAT_EXPENSE } }
          );
          if (!result.ok) throw new Error(result.message);
          await tx.telegramDraft.update({
            where: { id: draft.id },
            data: { status: 'confirmed', confirmedAt: new Date(), transactionId: result.id },
          });
          return { ok: true as const, transactionId: result.id };
        });

      const settled = await Promise.allSettled([confirmOnce(55), confirmOnce(66)]);
      const results = settled
        .filter((s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof confirmOnce>>> => s.status === 'fulfilled')
        .map((s) => s.value);

      // Al menos un confirmador completó y el reclamo condicional garantiza
      // EXACTAMENTE una transacción (el perdedor ve el draft usado o su tx
      // revoca completa: 0 escrituras parciales en cualquier calendarización).
      expect(results.length).toBeGreaterThanOrEqual(1);
      expect(results.filter((r) => r.ok).length).toBe(1);

      const telegramTxs = await db.transaction.findMany({
        where: { userId: USER, importSource: 'telegram', description: 'Doble tap' },
      });
      expect(telegramTxs.length).toBe(1);

      const draftAfter = await db.telegramDraft.findUnique({ where: { id: draft.id } });
      expect(draftAfter!.status).toBe('confirmed');
      expect(draftAfter!.transactionId).toBe(telegramTxs[0]!.id);
      expect(draftAfter!.confirmedAt).not.toBeNull();
    });
  });
});
