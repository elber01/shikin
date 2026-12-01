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

describe('restore-service — importación masiva idempotente', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER_A, email: 'restore-a@example.invalid', name: 'Restore A', passwordHash: 'not-a-real-hash' },
        { id: OTHER_USER, email: 'restore-b@example.invalid', name: 'Restore B', passwordHash: 'not-a-real-hash' },
      ],
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_A, OTHER_USER] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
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
});
