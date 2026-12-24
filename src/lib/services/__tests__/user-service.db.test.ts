import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { DELETE } from '@/app/api/me/route';
import { GET as getOnboardingStatus } from '@/app/api/onboarding-status/route';
import { deleteUserAccountForUser, isNewUser } from '@/lib/services/user-service';

const sessionState = vi.hoisted((): { userId: string | null } => ({ userId: null }));

vi.mock('@/lib/auth/session', () => ({
  getSessionUserId: vi.fn(() => Promise.resolve(sessionState.userId)),
}));

/**
 * Incremento B2b — borrado de usuario contra el SQLite TEMPORAL del harness.
 * Nunca usa `db/custom.db` ni Turso. El fallo a mitad se provoca con un trigger
 * real sobre ApiKey: antes ya se han borrado el grafo Telegram (C1),
 * transacciones, partidas, presupuestos, cuentas y categorías dentro de la
 * transacción del servicio.
 */

const SUCCESS_USER_ID = 'user-service-success';
const OTHER_USER_ID = 'user-service-other';
const ROLLBACK_USER_ID = 'user-service-rollback';
const MISSING_USER_ID = 'user-service-missing';
const FAILURE_TRIGGER = 'user_service_force_api_key_failure';

/** Secuencia determinista para `telegramUpdateId` (BigInt unique). */
let telegramUpdateSeq = 0;

async function seedUserGraph(userId: string, suffix: string): Promise<void> {
  const accountId = `account-${suffix}`;
  const categoryId = `category-${suffix}`;
  const budgetId = `budget-${suffix}`;
  const connectionId = `tg-connection-${suffix}`;
  const updateId = `tg-update-${suffix}`;

  await db.user.create({
    data: {
      id: userId,
      email: `${suffix}@example.invalid`,
      name: 'User service test',
      passwordHash: 'not-a-real-hash',
    },
  });
  await db.account.create({
    data: {
      id: accountId,
      userId,
      name: 'Test account',
      accountType: 'asset',
      currency: 'USD',
    },
  });
  await db.category.create({
    data: {
      id: categoryId,
      userId,
      name: 'Test category',
      direction: 'expense',
    },
  });
  await db.transaction.create({
    data: {
      id: `transaction-${suffix}`,
      userId,
      type: 'expense',
      amount: 25,
      currency: 'USD',
      fromAccountId: accountId,
      toAccountId: `x_${categoryId}`,
      categoryId,
      occurredOn: new Date('2026-12-15T12:00:00.000Z'),
    },
  });
  await db.budget.create({
    data: {
      id: budgetId,
      userId,
      name: 'Test budget',
      period: 'monthly',
      startDate: new Date('2026-12-01T00:00:00.000Z'),
      endDate: new Date('2026-12-31T23:59:59.000Z'),
    },
  });
  await db.budgetItem.create({
    data: {
      id: `budget-item-${suffix}`,
      budgetId,
      categoryId,
      plannedAmount: 100,
    },
  });
  // Grafo Telegram (C1): conexión → update → draft, más un código de vínculo.
  // El draft queda `pending` (sin transactionId): es el estado que el borrado
  // del usuario encuentra en producción.
  await db.telegramConnection.create({
    data: {
      id: connectionId,
      userId,
      chatId: `tg-chat-${suffix}`,
      status: 'connected',
    },
  });
  await db.telegramLinkCode.create({
    data: {
      id: `tg-link-code-${suffix}`,
      userId,
      codeHash: `tg-code-hash-${suffix}`,
      expiresAt: new Date('2026-12-19T12:10:00.000Z'),
    },
  });
  await db.telegramUpdate.create({
    data: {
      id: updateId,
      connectionId,
      telegramUpdateId: BigInt(7_000_000_000_000 + ++telegramUpdateSeq),
      kind: 'message',
      body: JSON.stringify({ message: { text: 'gasto 250 DOP comida' } }),
      status: 'processed',
    },
  });
  await db.telegramDraft.create({
    data: {
      id: `tg-draft-${suffix}`,
      userId,
      connectionId,
      updateId,
      status: 'pending',
      payload: JSON.stringify({
        direction: 'expense',
        amount: 250,
        currency: 'DOP',
        accountId,
        category: { mode: 'existing', categoryId },
        occurredOn: '2026-12-19',
        description: 'Comida',
      }),
      confirmBy: new Date('2026-12-19T12:15:00.000Z'),
    },
  });
  await db.apiKey.create({
    data: {
      id: `api-key-${suffix}`,
      userId,
      name: 'Test key',
      keyHash: `test-hash-${suffix}`,
      keyPrefix: 'fz_test...',
      permissions: 'read,write',
    },
  });
  await db.session.create({
    data: {
      id: `session-${suffix}`,
      sessionToken: `test-session-token-${suffix}`,
      userId,
      expires: new Date('2027-01-15T12:00:00.000Z'),
    },
  });
}

async function dependencyCounts(userId: string) {
  const [
    transactions,
    budgetItems,
    budgets,
    accounts,
    categories,
    apiKeys,
    sessions,
    telegramConnections,
    telegramLinkCodes,
    telegramUpdates,
    telegramDrafts,
    user,
  ] = await Promise.all([
    db.transaction.count({ where: { userId } }),
    db.budgetItem.count({ where: { budget: { userId } } }),
    db.budget.count({ where: { userId } }),
    db.account.count({ where: { userId } }),
    db.category.count({ where: { userId } }),
    db.apiKey.count({ where: { userId } }),
    db.session.count({ where: { userId } }),
    db.telegramConnection.count({ where: { userId } }),
    db.telegramLinkCode.count({ where: { userId } }),
    // `TelegramUpdate` no tiene userId: cuelga de la conexión del usuario.
    db.telegramUpdate.count({ where: { connection: { userId } } }),
    db.telegramDraft.count({ where: { userId } }),
    db.user.count({ where: { id: userId } }),
  ]);

  return {
    transactions,
    budgetItems,
    budgets,
    accounts,
    categories,
    apiKeys,
    sessions,
    telegramConnections,
    telegramLinkCodes,
    telegramUpdates,
    telegramDrafts,
    user,
  };
}

const FULL_GRAPH_COUNTS = {
  transactions: 1,
  budgetItems: 1,
  budgets: 1,
  accounts: 1,
  categories: 1,
  apiKeys: 1,
  sessions: 1,
  telegramConnections: 1,
  telegramLinkCodes: 1,
  telegramUpdates: 1,
  telegramDrafts: 1,
  user: 1,
};

const EMPTY_GRAPH_COUNTS = {
  transactions: 0,
  budgetItems: 0,
  budgets: 0,
  accounts: 0,
  categories: 0,
  apiKeys: 0,
  sessions: 0,
  telegramConnections: 0,
  telegramLinkCodes: 0,
  telegramUpdates: 0,
  telegramDrafts: 0,
  user: 0,
};

describe('user-service — DELETE /api/me atómico', () => {
  afterEach(() => {
    sessionState.userId = null;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${FAILURE_TRIGGER}"`);
    await db.user.deleteMany({
      where: { id: { in: [SUCCESS_USER_ID, OTHER_USER_ID, ROLLBACK_USER_ID] } },
    });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('devuelve 200 solo tras borrar y commitear todas las dependencias del usuario', async () => {
    await seedUserGraph(SUCCESS_USER_ID, 'user-service-success');
    await seedUserGraph(OTHER_USER_ID, 'user-service-other');
    sessionState.userId = SUCCESS_USER_ID;

    const response = await DELETE();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await dependencyCounts(SUCCESS_USER_ID)).toEqual(EMPTY_GRAPH_COUNTS);
    expect(await dependencyCounts(OTHER_USER_ID)).toEqual(FULL_GRAPH_COUNTS);
  });

  it('un fallo real a mitad devuelve 500, revierte todo y deja 0 filas borradas', async () => {
    await seedUserGraph(ROLLBACK_USER_ID, 'user-service-rollback');
    expect(await dependencyCounts(ROLLBACK_USER_ID)).toEqual(FULL_GRAPH_COUNTS);

    await db.$executeRawUnsafe(`
      CREATE TRIGGER "${FAILURE_TRIGGER}"
      BEFORE DELETE ON "ApiKey"
      WHEN OLD."userId" = '${ROLLBACK_USER_ID}'
      BEGIN
        SELECT RAISE(ABORT, 'forced user-service test failure');
      END
    `);
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    sessionState.userId = ROLLBACK_USER_ID;

    const response = await (async () => {
      try {
        return await DELETE();
      } finally {
        await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${FAILURE_TRIGGER}"`);
      }
    })();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to delete account' });
    expect(await dependencyCounts(ROLLBACK_USER_ID)).toEqual(FULL_GRAPH_COUNTS);
    expect(logSpy).toHaveBeenCalledWith('[finzen] DELETE /api/me failed', {
      name: expect.any(String),
    });
    const logged = logSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain('forced user-service test failure');
    expect(logged).not.toContain(ROLLBACK_USER_ID);
    expect(logged).not.toContain('@example.invalid');
  });

  it('un usuario inexistente devuelve not_found/404 sin inventar éxito ni escribir', async () => {
    const result = await deleteUserAccountForUser(MISSING_USER_ID);
    expect(result).toEqual({ ok: false, code: 'not_found', message: 'User not found' });

    sessionState.userId = MISSING_USER_ID;
    const response = await DELETE();

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
    expect(await dependencyCounts(MISSING_USER_ID)).toEqual(EMPTY_GRAPH_COUNTS);
  });
});

describe('isNewUser + GET /api/onboarding-status — landing/onboarding', () => {
  const NEW_USER_ID = 'onboarding-status-new-user';
  const OTHER_USER_ID = 'onboarding-status-other-user';
  const SESSION_USER_ID = 'onboarding-status-session-user';

  afterEach(() => {
    sessionState.userId = null;
    vi.restoreAllMocks();
  });

  /**
   * Spec `docs/specs/landing-onboarding-implementation.md` §4: «nuevo» =
   * cero cuentas. El conteo lleva `userId` en el `where`: una cuenta ajena
   * jamás marca a otro usuario como existente. BD: SQLite temporal del
   * harness (nunca `db/custom.db` ni Turso).
   */
  it('isNewUser: true sin cuentas; una cuenta ajena no contamina; la primera propia cambia el veredicto', async () => {
    await db.user.create({
      data: {
        id: NEW_USER_ID,
        email: 'onboarding-status-new@example.invalid',
        name: null,
        passwordHash: 'not-a-real-hash',
      },
    });
    await db.user.create({
      data: {
        id: OTHER_USER_ID,
        email: 'onboarding-status-other@example.invalid',
        name: null,
        passwordHash: 'not-a-real-hash',
      },
    });

    // Usuario sin cuentas ⇒ nuevo.
    expect(await isNewUser(NEW_USER_ID)).toBe(true);

    // Una cuenta del OTRO usuario no lo marca como existente (scoping).
    await db.account.create({
      data: {
        id: 'onboarding-status-other-account',
        userId: OTHER_USER_ID,
        name: 'Cuenta ajena',
        accountType: 'asset',
        currency: 'USD',
      },
    });
    expect(await isNewUser(NEW_USER_ID)).toBe(true);
    expect(await isNewUser(OTHER_USER_ID)).toBe(false);

    // La primera cuenta propia ⇒ ya no es nuevo.
    await db.account.create({
      data: {
        id: 'onboarding-status-own-account',
        userId: NEW_USER_ID,
        name: 'Primera cuenta',
        accountType: 'asset',
        currency: 'USD',
      },
    });
    expect(await isNewUser(NEW_USER_ID)).toBe(false);

    // Limpieza explícita (la BD temporal muere con el harness, pero el test
    // no deja filas huérfanas entre sí mismos).
    await db.account.deleteMany({
      where: { userId: { in: [NEW_USER_ID, OTHER_USER_ID] } },
    });
    await db.user.deleteMany({ where: { id: { in: [NEW_USER_ID, OTHER_USER_ID] } } });
  });

  it('GET /api/onboarding-status responde 401 unauthorized sin sesión', async () => {
    sessionState.userId = null;

    const response = await getOnboardingStatus();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      success: false,
      error: 'unauthorized',
      message: 'Authentication required',
    });
  });

  it('GET /api/onboarding-status devuelve isNewUser del usuario de la sesión', async () => {
    await db.user.create({
      data: {
        id: SESSION_USER_ID,
        email: 'onboarding-status-session@example.invalid',
        name: null,
        passwordHash: 'not-a-real-hash',
      },
    });
    sessionState.userId = SESSION_USER_ID;

    const response = await getOnboardingStatus();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, isNewUser: true });

    await db.user.delete({ where: { id: SESSION_USER_ID } });
  });
});
