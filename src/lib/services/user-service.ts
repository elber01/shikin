import { db } from '@/lib/db';

export type DeleteUserAccountResult =
  | { ok: true }
  | { ok: false; code: 'not_found'; message: string };

/**
 * Permanently deletes a user and every manually cascaded dependency
 * (including the Telegram pilot graph — C1).
 *
 * All writes share one Prisma transaction and retain the historical dependency
 * order. Unexpected failures propagate so the transport can return its
 * historical 500 response; Prisma rolls back every write before that happens.
 *
 * A stale session whose user no longer exists returns `not_found` deliberately,
 * without deleting orphaned rows or reporting a success that did not happen.
 * The route maps that result to the existing `{ error: 'Not found' }` shape.
 */
export async function deleteUserAccountForUser(
  userId: string
): Promise<DeleteUserAccountResult> {
  return db.$transaction(async (tx): Promise<DeleteUserAccountResult> => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) {
      return { ok: false, code: 'not_found', message: 'User not found' };
    }

    // Grafo Telegram (C1 — piloto, spec §6.6): dependientes primero.
    // - `telegramDraft` referencia update, connection y transaction ⇒ se borra
    //   antes que ellos (así el FK `transactionId` nunca dispara su ON DELETE).
    // - `telegramUpdate` no tiene userId propio: cuelga de la conexión.
    // - El borrado del User NO se deja al cascade: el orden explícito conserva
    //   la semántica histórica (una transacción, rollback completo).
    await tx.telegramDraft.deleteMany({ where: { userId } });
    await tx.telegramUpdate.deleteMany({ where: { connection: { userId } } });
    await tx.telegramLinkCode.deleteMany({ where: { userId } });
    await tx.telegramConnection.deleteMany({ where: { userId } });

    await tx.transaction.deleteMany({ where: { userId } });

    const budgets = await tx.budget.findMany({
      where: { userId },
      select: { id: true },
    });
    if (budgets.length > 0) {
      await tx.budgetItem.deleteMany({
        where: { budgetId: { in: budgets.map((budget) => budget.id) } },
      });
    }
    await tx.budget.deleteMany({ where: { userId } });

    await tx.account.deleteMany({ where: { userId } });
    await tx.category.deleteMany({ where: { userId } });
    await tx.apiKey.deleteMany({ where: { userId } });
    await tx.session.deleteMany({ where: { userId } });

    await tx.user.delete({ where: { id: userId } });

    return { ok: true };
  });
}
