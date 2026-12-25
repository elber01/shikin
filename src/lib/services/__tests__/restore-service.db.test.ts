import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { restoreForUser } from '@/lib/services/restore-service';

/**
 * Fase 1 — `restore-service` contra la BD REAL (SQLite TEMPORAL).
 *
 * Locks del COMPORTAMIENTO que `POST /api/restore` tenía ANTES de la
 * extracción (la extracción tiene que ser PRESERVADORA):
 * 1. **Idempotencia por id** — reimportar el mismo lote NO duplica filas.
 * 2. **`userId` forzado** — el respaldo NUNCA reasigna datos a otro usuario.
 * 3. **SIN defaults inventados** — una fila malformada (sin campo
 *    obligatorio) NO se escribe: Prisma la rechaza y la fila se OMITE
 *    (y no se cuenta en `restoredTransactions`).
 * 4. **Shape** — `{ restoredAccounts, restoredTransactions }`.
 */

const USER_A = 'user-restore-a';
const OTHER_USER = 'user-restore-b';
/** T1.6: usuario con baseCurrency EUR (el fallback NO puede ser 'DOP'). */
const USER_EUR = 'user-restore-eur';
/** T1.6: usuario con baseCurrency inválida ⇒ el guard canónico cae a 'USD'. */
const USER_BAD_CUR = 'user-restore-badcur';
const OWN_ACCOUNT = 'acc-restore-hardening-a';
const FOREIGN_ACCOUNT = 'acc-restore-hardening-b';
const CATEGORY_OWN = 'cat-restore-hardening-a';
const CATEGORY_GLOBAL = 'cat-restore-hardening-global';
const CATEGORY_FOREIGN = 'cat-restore-hardening-b';
const CATEGORY_FOREIGN_SYSTEM = 'cat-restore-hardening-b-system';

describe('restore-service — importación masiva idempotente', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER_A, email: 'restore-a@example.invalid', name: 'Restore A', passwordHash: 'not-a-real-hash' },
        { id: OTHER_USER, email: 'restore-b@example.invalid', name: 'Restore B', passwordHash: 'not-a-real-hash' },
        { id: USER_EUR, email: 'restore-eur@example.invalid', name: 'Restore EUR', passwordHash: 'not-a-real-hash', baseCurrency: 'EUR' },
        { id: USER_BAD_CUR, email: 'restore-badcur@example.invalid', name: 'Restore BadCur', passwordHash: 'not-a-real-hash', baseCurrency: 'XXX' },
      ],
    });

    await db.account.createMany({
      data: [
        {
          id: OWN_ACCOUNT,
          userId: USER_A,
          name: 'Cuenta propia hardening',
          currency: 'USD',
          currentBalance: 100,
        },
        {
          id: FOREIGN_ACCOUNT,
          userId: OTHER_USER,
          name: 'Cuenta ajena intacta',
          currency: 'USD',
          currentBalance: 700,
        },
        // T1.6: cuentas propias de los usuarios de prueba de moneda.
        { id: 'acc-restore-t16-eur', userId: USER_EUR, name: 'Cuenta EUR', currency: 'EUR', currentBalance: 0 },
        { id: 'acc-restore-t16-badcur', userId: USER_BAD_CUR, name: 'Cuenta BadCur', currency: 'USD', currentBalance: 0 },
      ],
    });

    await db.category.createMany({
      data: [
        {
          id: CATEGORY_OWN,
          userId: USER_A,
          name: 'Categoría propia',
          direction: 'expense',
        },
        {
          id: CATEGORY_GLOBAL,
          userId: null,
          name: 'Categoría global',
          direction: 'expense',
          isSystem: true,
        },
        {
          id: CATEGORY_FOREIGN,
          userId: OTHER_USER,
          name: 'Categoría ajena',
          direction: 'expense',
        },
        {
          id: CATEGORY_FOREIGN_SYSTEM,
          userId: OTHER_USER,
          name: 'Sistema privado ajeno',
          direction: 'expense',
          isSystem: true,
        },
      ],
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({
      where: { id: { in: [USER_A, OTHER_USER, USER_EUR, USER_BAD_CUR] } },
    });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ── T1.6 (ola 1): moneda por defecto = baseCurrency del usuario ──
  // Control negativo: si alguien revierte a `t.currency || 'DOP'`, estos
  // tests fallan (recibirían 'DOP' en vez de la baseCurrency del usuario).

  it('T1.6: transacción sin `currency` se restaura con la baseCurrency del usuario (EUR)', async () => {
    const result = await restoreForUser(USER_EUR, {
      transactions: [
        {
          id: 'tx-restore-t16-eur',
          type: 'expense',
          amount: 10,
          // sin `currency` → fallback = baseCurrency del usuario
          fromAccountId: 'acc-restore-t16-eur',
          toAccountId: 'x_cat-restore-t16',
          occurredOn: '2026-12-20T12:00:00.000Z',
        },
      ],
    });

    expect(result.restoredTransactions).toBe(1);
    const tx = await db.transaction.findUnique({ where: { id: 'tx-restore-t16-eur' } });
    expect(tx!.currency).toBe('EUR');
    expect(tx!.currency).not.toBe('DOP');
  });

  it('T1.6: transacción sin `currency` de un usuario default cae a USD, nunca a DOP', async () => {
    // USER_A se creó SIN baseCurrency explícita ⇒ default del schema ('USD').
    const result = await restoreForUser(USER_A, {
      transactions: [
        {
          id: 'tx-restore-t16-usd',
          type: 'expense',
          amount: 11,
          fromAccountId: OWN_ACCOUNT,
          toAccountId: `x_${CATEGORY_OWN}`,
          occurredOn: '2026-12-20T12:00:00.000Z',
        },
      ],
    });

    expect(result.restoredTransactions).toBe(1);
    const tx = await db.transaction.findUnique({ where: { id: 'tx-restore-t16-usd' } });
    expect(tx!.currency).toBe('USD');
    expect(tx!.currency).not.toBe('DOP');
  });

  it('T1.6: una baseCurrency inválida en BD cae a USD por el guard canónico', async () => {
    const result = await restoreForUser(USER_BAD_CUR, {
      transactions: [
        {
          id: 'tx-restore-t16-badcur',
          type: 'expense',
          amount: 12,
          fromAccountId: 'acc-restore-t16-badcur',
          toAccountId: 'x_cat-restore-t16',
          occurredOn: '2026-12-20T12:00:00.000Z',
        },
      ],
    });

    expect(result.restoredTransactions).toBe(1);
    const tx = await db.transaction.findUnique({ where: { id: 'tx-restore-t16-badcur' } });
    expect(tx!.currency).toBe('USD');
  });

  it('T1.6: una transacción CON `currency` explícita la conserva (el fallback no pisa)', async () => {
    const result = await restoreForUser(USER_EUR, {
      transactions: [
        {
          id: 'tx-restore-t16-explicit',
          type: 'expense',
          amount: 13,
          currency: 'DOP',
          fromAccountId: 'acc-restore-t16-eur',
          toAccountId: 'x_cat-restore-t16',
          occurredOn: '2026-12-20T12:00:00.000Z',
        },
      ],
    });

    expect(result.restoredTransactions).toBe(1);
    const tx = await db.transaction.findUnique({ where: { id: 'tx-restore-t16-explicit' } });
    expect(tx!.currency).toBe('DOP');
  });

  it('restaura cuentas y transacciones con el shape previo', async () => {
    const result = await restoreForUser(USER_A, {
      accounts: [
        {
          id: 'acc-restore-1',
          name: 'Cuenta restaurada',
          accountType: 'asset',
          subType: 'checking',
          currency: 'USD',
          currentBalance: 250,
        },
      ],
      transactions: [
        {
          id: 'tx-restore-1',
          type: 'expense',
          amount: 42,
          currency: 'USD',
          fromAccountId: 'acc-restore-1',
          toAccountId: 'x_cat-restore',
          description: 'Restaurada',
          occurredOn: '2026-11-10T12:00:00.000Z',
          tags: ['csv'],
        },
      ],
    });

    expect(Object.keys(result).sort()).toEqual(['restoredAccounts', 'restoredTransactions']);
    expect(result.restoredAccounts).toBe(1);
    expect(result.restoredTransactions).toBe(1);

    const account = await db.account.findUnique({ where: { id: 'acc-restore-1' } });
    expect(account!.userId).toBe(USER_A);
    expect(account!.currentBalance).toBe(250);

    const tx = await db.transaction.findUnique({ where: { id: 'tx-restore-1' } });
    expect(tx!.userId).toBe(USER_A);
    expect(tx!.amount).toBe(42);
    expect(tx!.tags).toBe('csv');
  });

  it('es IDEMPOTENTE por id: reimportar el mismo lote no duplica nada', async () => {
    const beforeAccounts = await db.account.count({ where: { userId: USER_A } });
    const beforeTx = await db.transaction.count({ where: { userId: USER_A } });

    const result = await restoreForUser(USER_A, {
      accounts: [
        {
          id: 'acc-restore-1',
          name: 'Cuenta restaurada',
          accountType: 'asset',
          currency: 'USD',
          currentBalance: 250,
        },
      ],
      transactions: [
        {
          id: 'tx-restore-1',
          type: 'expense',
          amount: 42,
          currency: 'USD',
          fromAccountId: 'acc-restore-1',
          toAccountId: 'x_cat-restore',
          occurredOn: '2026-11-10T12:00:00.000Z',
        },
      ],
    });

    expect(result.restoredAccounts).toBe(0);
    expect(result.restoredTransactions).toBe(0);
    expect(await db.account.count({ where: { userId: USER_A } })).toBe(beforeAccounts);
    expect(await db.transaction.count({ where: { userId: USER_A } })).toBe(beforeTx);
  });

  it('el `userId` del respaldo se IGNORA: la fila es del usuario de sesión', async () => {
    const result = await restoreForUser(USER_A, {
      accounts: [
        {
          id: 'acc-restore-owned',
          name: 'Cuenta forzada',
          accountType: 'asset',
          currency: 'USD',
          currentBalance: 10,
          // El respaldo intenta reasignar la fila a OTRO usuario:
          userId: OTHER_USER,
        },
      ],
    });

    expect(result.restoredAccounts).toBe(1);
    const account = await db.account.findUnique({ where: { id: 'acc-restore-owned' } });
    expect(account!.userId).toBe(USER_A);
    expect(account!.userId).not.toBe(OTHER_USER);
  });

  /**
   * Campos OBLIGATORIOS del schema `Transaction` (Prisma los exige y NO
   * tienen default).
   */
  const OBLIGATORY_TX_FIELDS = ['type', 'fromAccountId', 'toAccountId', 'occurredOn'] as const;

  // Una iteración POR CADA campo obligatorio: la fila malformada omite SOLO
  // ese campo y el resto de la fila es VÁLIDA.
  //
  // Por qué no "omitir los 4 a la vez": esa variante NO discrimina — una
  // mutación que reintrodujera un default inventado solo en `type` (o solo en
  // `fromAccountId`, etc.) seguiría omitiendo la fila por el resto de
  // campos ausentes y el test seguiría en verde. Con una iteración por
  // campo, cada default inventado rompe SU caso.
  it.each(OBLIGATORY_TX_FIELDS)(
    'una transacción sin `%s` se omite (0 escrituras) y no se cuenta',
    async (campo) => {
      const beforeTx = await db.transaction.count({ where: { userId: USER_A } });
      const rowId = `tx-restore-malformada-${campo}`;

      const fila: Record<string, unknown> = {
        id: rowId,
        type: 'expense',
        amount: 10,
        currency: 'USD',
        fromAccountId: 'acc-restore-1',
        toAccountId: 'x_cat-restore',
        occurredOn: '2026-11-12T12:00:00.000Z',
      };
      // Se omite SOLO el campo bajo prueba: el resto de la fila es válido.
      delete fila[campo];

      const result = await restoreForUser(USER_A, { transactions: [fila] });

      // El schema lo exige → Prisma rechaza la fila → se OMITE (NO se
      // inventa ningún valor) y NO se cuenta en `restoredTransactions`.
      expect(result.restoredTransactions).toBe(0);
      expect(await db.transaction.count({ where: { userId: USER_A } })).toBe(beforeTx);
      expect(await db.transaction.findUnique({ where: { id: rowId } })).toBeNull();
    }
  );

  it('una cuenta MALFORMADA (sin `name`) NO se crea', async () => {
    // El handler previo NO rellenaba `name` con un valor inventado: Prisma
    // rechazaba la fila y el import abortaba (error hacia arriba).
    await expect(
      restoreForUser(USER_A, {
        accounts: [
          {
            id: 'acc-restore-malformada',
            accountType: 'asset',
            currency: 'USD',
            currentBalance: 0,
          },
        ],
      })
    ).rejects.toThrow();

    expect(await db.account.findUnique({ where: { id: 'acc-restore-malformada' } })).toBeNull();
  });

  it('un lote con una fila buena y otra malformada importa solo la buena', async () => {
    const beforeTx = await db.transaction.count({ where: { userId: USER_A } });

    const result = await restoreForUser(USER_A, {
      transactions: [
        {
          id: 'tx-restore-buena',
          type: 'expense',
          amount: 5,
          currency: 'USD',
          fromAccountId: 'acc-restore-1',
          toAccountId: 'x_cat-restore',
          occurredOn: '2026-11-11T12:00:00.000Z',
        },
        {
          id: 'tx-restore-mala',
          type: 'expense',
          amount: 5,
          currency: 'USD',
          fromAccountId: 'acc-restore-1',
          // sin `toAccountId` ni `occurredOn` → Prisma la rechaza
        },
      ],
    });

    expect(result.restoredTransactions).toBe(1);
    expect(await db.transaction.count({ where: { userId: USER_A } })).toBe(beforeTx + 1);
    expect(await db.transaction.findUnique({ where: { id: 'tx-restore-mala' } })).toBeNull();
  });

  it.each(['fromAccountId', 'toAccountId'] as const)(
    'omite una transacción con cuenta ajena en %s e importa la legítima del mismo lote',
    async (field) => {
      const beforeA = await db.transaction.count({ where: { userId: USER_A } });
      const beforeB = await db.transaction.count({ where: { userId: OTHER_USER } });
      const rejectedId = `tx-restore-cross-account-${field}`;
      const restoredId = `tx-restore-legit-account-${field}`;
      const crossTenant: Record<string, unknown> = {
        id: rejectedId,
        type: 'transfer',
        amount: 25,
        currency: 'USD',
        fromAccountId: OWN_ACCOUNT,
        toAccountId: OWN_ACCOUNT,
        occurredOn: '2026-12-01T12:00:00.000Z',
      };
      crossTenant[field] = FOREIGN_ACCOUNT;

      const result = await restoreForUser(USER_A, {
        transactions: [
          crossTenant,
          {
            id: restoredId,
            type: 'expense',
            amount: 8,
            currency: 'USD',
            fromAccountId: OWN_ACCOUNT,
            toAccountId: `x_${CATEGORY_OWN}`,
            categoryId: CATEGORY_OWN,
            occurredOn: '2026-12-01T12:00:00.000Z',
          },
        ],
      });

      expect(result).toEqual({ restoredAccounts: 0, restoredTransactions: 1 });
      expect(await db.transaction.findUnique({ where: { id: rejectedId } })).toBeNull();
      expect(await db.transaction.findUnique({ where: { id: restoredId } })).toMatchObject({
        userId: USER_A,
        fromAccountId: OWN_ACCOUNT,
        categoryId: CATEGORY_OWN,
      });
      expect(await db.transaction.count({ where: { userId: USER_A } })).toBe(beforeA + 1);
      expect(await db.transaction.count({ where: { userId: OTHER_USER } })).toBe(beforeB);
    }
  );

  it.each(['fromAccountId', 'toAccountId'] as const)(
    'omite una transacción con %s vacío y no escribe ninguna fila',
    async (field) => {
      const before = await db.transaction.count({ where: { userId: USER_A } });
      const rowId = `tx-restore-empty-account-${field}`;
      const transaction: Record<string, unknown> = {
        id: rowId,
        type: 'expense',
        amount: 18,
        currency: 'USD',
        fromAccountId: OWN_ACCOUNT,
        toAccountId: `x_${CATEGORY_OWN}`,
        categoryId: CATEGORY_OWN,
        occurredOn: '2026-12-02T12:00:00.000Z',
      };
      transaction[field] = '';

      const result = await restoreForUser(USER_A, { transactions: [transaction] });

      expect(result).toEqual({ restoredAccounts: 0, restoredTransactions: 0 });
      expect(await db.transaction.findUnique({ where: { id: rowId } })).toBeNull();
      expect(await db.transaction.count({ where: { userId: USER_A } })).toBe(before);
    }
  );

  it('la colisión con una cuenta de B no la reescribe ni habilita importar contra ella', async () => {
    const beforeForeignAccount = await db.account.findUnique({
      where: { id: FOREIGN_ACCOUNT },
    });
    const beforeB = await db.transaction.count({ where: { userId: OTHER_USER } });

    const result = await restoreForUser(USER_A, {
      accounts: [
        {
          id: FOREIGN_ACCOUNT,
          name: 'Cuenta suplantada',
          currency: 'DOP',
          currentBalance: 999_999,
        },
      ],
      transactions: [
        {
          id: 'tx-restore-account-collision-rejected',
          type: 'expense',
          amount: 50,
          currency: 'USD',
          fromAccountId: FOREIGN_ACCOUNT,
          toAccountId: `x_${CATEGORY_OWN}`,
          categoryId: CATEGORY_OWN,
          occurredOn: '2026-12-02T12:00:00.000Z',
        },
        {
          id: 'tx-restore-account-collision-legit',
          type: 'expense',
          amount: 5,
          currency: 'USD',
          fromAccountId: OWN_ACCOUNT,
          toAccountId: `x_${CATEGORY_OWN}`,
          categoryId: CATEGORY_OWN,
          occurredOn: '2026-12-02T12:00:00.000Z',
        },
      ],
    });

    expect(result).toEqual({ restoredAccounts: 0, restoredTransactions: 1 });
    expect(
      await db.transaction.findUnique({ where: { id: 'tx-restore-account-collision-rejected' } })
    ).toBeNull();
    expect(
      await db.transaction.findUnique({ where: { id: 'tx-restore-account-collision-legit' } })
    ).toMatchObject({ userId: USER_A, fromAccountId: OWN_ACCOUNT });
    expect(
      await db.account.findUnique({ where: { id: FOREIGN_ACCOUNT } })
    ).toEqual(beforeForeignAccount);
    expect(await db.transaction.count({ where: { userId: OTHER_USER } })).toBe(beforeB);
  });

  it.each([CATEGORY_FOREIGN, CATEGORY_FOREIGN_SYSTEM])(
    'omite una transacción con categoría ajena/no global (%s) y no la cuenta',
    async (categoryId) => {
      const beforeA = await db.transaction.count({ where: { userId: USER_A } });
      const rowId = `tx-restore-cross-category-${categoryId}`;

      const result = await restoreForUser(USER_A, {
        transactions: [
          {
            id: rowId,
            type: 'expense',
            amount: 15,
            currency: 'USD',
            fromAccountId: OWN_ACCOUNT,
            toAccountId: `x_${categoryId}`,
            categoryId,
            occurredOn: '2026-12-03T12:00:00.000Z',
          },
        ],
      });

      expect(result).toEqual({ restoredAccounts: 0, restoredTransactions: 0 });
      expect(await db.transaction.findUnique({ where: { id: rowId } })).toBeNull();
      expect(await db.transaction.count({ where: { userId: USER_A } })).toBe(beforeA);
    }
  );

  it('acepta una categoría GLOBAL estricta y conserva el conteo/shape de éxito', async () => {
    const result = await restoreForUser(USER_A, {
      transactions: [
        {
          id: 'tx-restore-global-category',
          type: 'expense',
          amount: 12,
          currency: 'USD',
          fromAccountId: OWN_ACCOUNT,
          toAccountId: `x_${CATEGORY_GLOBAL}`,
          categoryId: CATEGORY_GLOBAL,
          occurredOn: '2026-12-04T12:00:00.000Z',
        },
      ],
    });

    expect(result).toEqual({ restoredAccounts: 0, restoredTransactions: 1 });
    expect(
      await db.transaction.findUnique({ where: { id: 'tx-restore-global-category' } })
    ).toMatchObject({ userId: USER_A, categoryId: CATEGORY_GLOBAL });
  });

  it('la colisión con una transacción de B no reescribe ni reasigna la fila ajena', async () => {
    const foreignTx = await db.transaction.create({
      data: {
        id: 'tx-restore-foreign-existing',
        userId: OTHER_USER,
        type: 'expense',
        amount: 33,
        currency: 'USD',
        fromAccountId: FOREIGN_ACCOUNT,
        toAccountId: `x_${CATEGORY_FOREIGN}`,
        categoryId: CATEGORY_FOREIGN,
        description: 'Original de B',
        occurredOn: new Date('2026-12-05T12:00:00.000Z'),
      },
    });

    const result = await restoreForUser(USER_A, {
      transactions: [
        {
          id: foreignTx.id,
          type: 'expense',
          amount: 999,
          currency: 'DOP',
          fromAccountId: OWN_ACCOUNT,
          toAccountId: `x_${CATEGORY_OWN}`,
          categoryId: CATEGORY_OWN,
          description: 'Intento de sobrescritura',
          occurredOn: '2026-12-06T12:00:00.000Z',
        },
      ],
    });

    expect(result).toEqual({ restoredAccounts: 0, restoredTransactions: 0 });
    expect(await db.transaction.findUnique({ where: { id: foreignTx.id } })).toEqual(foreignTx);
  });
});
