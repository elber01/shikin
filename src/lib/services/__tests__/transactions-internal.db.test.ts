import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { listCategoriesForUser } from '@/lib/services/categories-service';
import {
  listTransactionsForUser,
  updateExpenseForUser,
} from '@/lib/services/transactions-service';

/**
 * Incremento B3a — rutas internas y proyecciones contra SQLite TEMPORAL.
 *
 * La sesión y `ensureDb` se sustituyen en la frontera HTTP; Prisma usa la BD
 * temporal de `tests/global-setup.ts` (nunca `db/custom.db`, nunca Turso).
 */

const USER_A = 'user-internal-a';
const USER_B = 'user-internal-b';
const ACC_A = 'acc-internal-a';
const ACC_A_SECOND = 'acc-internal-a-second';
const ACC_B = 'acc-internal-b';
const CAT_A = 'cat-internal-a';
const CAT_B = 'cat-internal-b';
const CAT_B_SYSTEM = 'cat-internal-b-system';
const CAT_GLOBAL = 'cat-internal-global';
const CAT_ORPHAN = 'cat-internal-orphan';
const TX_OWN = 'tx-internal-own';
const TX_HISTORICAL = 'tx-internal-historical-foreign';

vi.mock('next-auth', () => ({
  getServerSession: async () => ({ user: { id: USER_A } }),
}));

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return { ...actual, ensureDb: async () => {} };
});

const { GET: internalGetTransactions, POST: internalPostTransaction } = await import(
  '@/app/api/transactions/route'
);
const { PATCH: internalPatchTransaction } = await import(
  '@/app/api/transactions/[id]/route'
);

function internalPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'expense',
    amount: 125,
    currency: 'DOP',
    fromAccountId: ACC_A,
    toAccountId: `x_${CAT_A}`,
    categoryId: CAT_A,
    description: 'Asiento interno',
    occurredOn: '2026-12-10',
    tags: ['manual', 'test'],
    importSource: 'manual',
    ...overrides,
  };
}

function jsonRequest(
  method: 'POST' | 'PATCH',
  body: unknown,
  id?: string
): Request {
  const suffix = id ? `/${id}` : '';
  return new Request(`http://localhost/api/transactions${suffix}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

async function responseObject(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

async function countTransactions(userId: string = USER_A): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

let patchSequence = 0;
async function createPatchTarget() {
  patchSequence += 1;
  return db.transaction.create({
    data: {
      id: `tx-internal-patch-${patchSequence}`,
      userId: USER_A,
      type: 'expense',
      amount: 75,
      currency: 'DOP',
      fromAccountId: ACC_A,
      toAccountId: `x_${CAT_A}`,
      categoryId: CAT_A,
      description: 'Original',
      occurredOn: new Date('2026-12-03T12:00:00.000Z'),
      tags: 'manual',
      importSource: 'manual',
    },
  });
}

describe('Incremento B3a — transacciones internas y proyecciones', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER_A, email: 'internal-a@example.invalid', passwordHash: 'not-a-real-hash' },
        { id: USER_B, email: 'internal-b@example.invalid', passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.account.createMany({
      data: [
        { id: ACC_A, userId: USER_A, name: 'Cuenta propia', accountType: 'asset', currency: 'DOP' },
        { id: ACC_A_SECOND, userId: USER_A, name: 'Segunda propia', accountType: 'asset', currency: 'DOP' },
        { id: ACC_B, userId: USER_B, name: 'Nombre secreto de cuenta B', accountType: 'asset', currency: 'USD' },
      ],
    });
    await db.category.createMany({
      data: [
        {
          id: CAT_A,
          userId: USER_A,
          name: 'Food own',
          nameEs: 'Comida propia',
          direction: 'expense',
          color: 'cat-1',
        },
        {
          id: CAT_B,
          userId: USER_B,
          name: 'Secret B category',
          nameEs: 'Categoría secreta B',
          direction: 'expense',
          color: 'cat-2',
        },
        {
          // `isSystem: true` NO la hace global: sigue siendo privada de B.
          id: CAT_B_SYSTEM,
          userId: USER_B,
          name: 'Private system B',
          nameEs: 'Sistema privado B',
          direction: 'expense',
          isSystem: true,
        },
        {
          id: CAT_GLOBAL,
          userId: null,
          name: 'Global utilities',
          nameEs: 'Servicios globales',
          direction: 'expense',
          isSystem: true,
        },
        {
          // Una fila huérfana sin dueño pero sin `isSystem` no es global.
          id: CAT_ORPHAN,
          userId: null,
          name: 'Orphan not global',
          direction: 'expense',
          isSystem: false,
        },
      ],
    });
    await db.transaction.createMany({
      data: [
        {
          id: TX_OWN,
          userId: USER_A,
          type: 'expense',
          amount: 50,
          currency: 'DOP',
          fromAccountId: ACC_A,
          toAccountId: `x_${CAT_A}`,
          categoryId: CAT_A,
          description: 'Propio histórico',
          occurredOn: new Date('2026-12-01T12:00:00.000Z'),
          tags: 'manual',
          importSource: 'manual',
        },
        {
          // Fila heredada: sirve para probar saneado y PATCH no referencial.
          id: TX_HISTORICAL,
          userId: USER_A,
          type: 'expense',
          amount: 60,
          currency: 'DOP',
          fromAccountId: ACC_B,
          toAccountId: `x_${CAT_B}`,
          categoryId: CAT_B,
          description: 'Histórico con referencias ajenas',
          occurredOn: new Date('2026-12-02T12:00:00.000Z'),
          tags: 'legacy',
          importSource: 'manual',
        },
      ],
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
    await db.category.deleteMany({ where: { id: { in: [CAT_GLOBAL, CAT_ORPHAN] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  it('POST propio conserva status, fila cruda y doble entrada', async () => {
    const res = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'Propio válido' }))
    );

    expect(res.status).toBe(200);
    const body = await responseObject(res);
    expect(body).toMatchObject({
      userId: USER_A,
      type: 'expense',
      amount: 125,
      fromAccountId: ACC_A,
      toAccountId: `x_${CAT_A}`,
      categoryId: CAT_A,
      description: 'Propio válido',
      tags: 'manual,test',
      importSource: 'manual',
    });
    expect('category' in body).toBe(false);

    const row = await db.transaction.findUnique({ where: { id: String(body.id) } });
    expect(row).not.toBeNull();
  });

  it('POST mantiene el error histórico de amount y añade su code', async () => {
    const before = await countTransactions();
    const res = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ amount: 0 }))
    );

    expect(res.status).toBe(400);
    expect(await responseObject(res)).toEqual({
      error: 'Invalid amount',
      code: 'invalid_amount',
    });
    expect(await countTransactions()).toBe(before);
  });

  it.each(['fromAccountId', 'toAccountId'] as const)(
    'POST con %s vacío conserva invalid_payload y 0 escrituras',
    async (field) => {
      const before = await countTransactions();
      const res = await internalPostTransaction(
        jsonRequest('POST', internalPayload({ [field]: '' }))
      );

      expect(res.status).toBe(400);
      expect(await responseObject(res)).toEqual({
        error: 'Source and destination required',
        code: 'invalid_payload',
      });
      expect(await countTransactions()).toBe(before);
    }
  );

  it('POST con destino real ajeno → 404 not_found y 0 escrituras', async () => {
    const before = await countTransactions();
    const res = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ toAccountId: ACC_B }))
    );

    expect(res.status).toBe(404);
    const body = await responseObject(res);
    expect(body).toEqual({ error: 'Account not found', code: 'not_found' });
    expect(JSON.stringify(body)).not.toContain('Nombre secreto');
    expect(await countTransactions()).toBe(before);
  });

  it('POST con categoría isSystem privada de otro usuario → 404 y 0 escrituras', async () => {
    const before = await countTransactions();
    const res = await internalPostTransaction(
      jsonRequest(
        'POST',
        internalPayload({
          toAccountId: `x_${CAT_B_SYSTEM}`,
          categoryId: CAT_B_SYSTEM,
        })
      )
    );

    expect(res.status).toBe(404);
    const body = await responseObject(res);
    expect(body).toEqual({ error: 'Category not found', code: 'not_found' });
    expect(JSON.stringify(body)).not.toContain('Private system B');
    expect(await countTransactions()).toBe(before);
  });

  it('POST con categoría global legítima sigue siendo válido', async () => {
    const res = await internalPostTransaction(
      jsonRequest(
        'POST',
        internalPayload({
          toAccountId: `x_${CAT_GLOBAL}`,
          categoryId: CAT_GLOBAL,
        })
      )
    );

    expect(res.status).toBe(200);
    const body = await responseObject(res);
    const row = await db.transaction.findUnique({ where: { id: String(body.id) } });
    expect(row?.categoryId).toBe(CAT_GLOBAL);
    expect(row?.toAccountId).toBe(`x_${CAT_GLOBAL}`);
  });

  it('POST transferencia entre dos cuentas propias sigue siendo válido', async () => {
    const res = await internalPostTransaction(
      jsonRequest(
        'POST',
        internalPayload({
          type: 'transfer',
          toAccountId: ACC_A_SECOND,
          categoryId: null,
        })
      )
    );

    expect(res.status).toBe(200);
    const body = await responseObject(res);
    expect(body.fromAccountId).toBe(ACC_A);
    expect(body.toAccountId).toBe(ACC_A_SECOND);
    expect(body.categoryId).toBeNull();
  });

  it.each([
    { field: 'fromAccountId', label: 'origen' },
    { field: 'toAccountId', label: 'destino' },
  ])('PATCH con $label ajeno → 404, 0 escrituras y fila intacta', async ({ field }) => {
    const target = await createPatchTarget();
    const beforeCount = await countTransactions();
    const res = await internalPatchTransaction(
      jsonRequest('PATCH', { [field]: ACC_B, description: 'No debe aplicarse' }, target.id),
      params(target.id)
    );

    expect(res.status).toBe(404);
    expect(await responseObject(res)).toEqual({
      error: 'Account not found',
      code: 'not_found',
    });
    expect(await countTransactions()).toBe(beforeCount);
    expect(await db.transaction.findUnique({ where: { id: target.id } })).toEqual(target);
  });

  it.each(['fromAccountId', 'toAccountId'] as const)(
    'PATCH con %s vacío → 404, 0 escrituras y fila intacta',
    async (field) => {
      const target = await createPatchTarget();
      const beforeCount = await countTransactions();
      const res = await internalPatchTransaction(
        jsonRequest('PATCH', { [field]: '', description: 'No debe aplicarse' }, target.id),
        params(target.id)
      );

      expect(res.status).toBe(404);
      expect(await responseObject(res)).toEqual({
        error: 'Account not found',
        code: 'not_found',
      });
      expect(await countTransactions()).toBe(beforeCount);
      expect(await db.transaction.findUnique({ where: { id: target.id } })).toEqual(target);
    }
  );

  it.each([
    { categoryId: CAT_B, label: 'ajena' },
    { categoryId: CAT_B_SYSTEM, label: 'isSystem privada ajena' },
  ])('PATCH con categoría $label → 404, 0 escrituras y fila intacta', async ({ categoryId }) => {
    const target = await createPatchTarget();
    const beforeCount = await countTransactions();
    const res = await internalPatchTransaction(
      jsonRequest(
        'PATCH',
        {
          categoryId,
          toAccountId: `x_${categoryId}`,
          description: 'No debe aplicarse',
        },
        target.id
      ),
      params(target.id)
    );

    expect(res.status).toBe(404);
    expect(await responseObject(res)).toEqual({
      error: 'Category not found',
      code: 'not_found',
    });
    expect(await countTransactions()).toBe(beforeCount);
    expect(await db.transaction.findUnique({ where: { id: target.id } })).toEqual(target);
  });

  it('PATCH a una categoría global legítima actualiza el estado final', async () => {
    const target = await createPatchTarget();
    const res = await internalPatchTransaction(
      jsonRequest(
        'PATCH',
        {
          categoryId: CAT_GLOBAL,
          toAccountId: `x_${CAT_GLOBAL}`,
          description: 'Global válido',
        },
        target.id
      ),
      params(target.id)
    );

    expect(res.status).toBe(200);
    const body = await responseObject(res);
    expect(body.categoryId).toBe(CAT_GLOBAL);
    expect(body.toAccountId).toBe(`x_${CAT_GLOBAL}`);
    expect(body.description).toBe('Global válido');
  });

  it('PATCH de campos no referenciales no rompe un asiento heredado', async () => {
    const before = await db.transaction.findUnique({ where: { id: TX_HISTORICAL } });
    const res = await internalPatchTransaction(
      jsonRequest('PATCH', { description: 'Descripción heredada editada' }, TX_HISTORICAL),
      params(TX_HISTORICAL)
    );

    expect(res.status).toBe(200);
    const after = await db.transaction.findUnique({ where: { id: TX_HISTORICAL } });
    expect(after?.description).toBe('Descripción heredada editada');
    expect(after?.fromAccountId).toBe(before?.fromAccountId);
    expect(after?.toAccountId).toBe(before?.toAccountId);
    expect(after?.categoryId).toBe(before?.categoryId);
  });

  it('PATCH inexistente conserva 404 Not found con code aditivo', async () => {
    const res = await internalPatchTransaction(
      jsonRequest('PATCH', { description: 'Nada' }, 'tx-internal-no-existe'),
      params('tx-internal-no-existe')
    );

    expect(res.status).toBe(404);
    expect(await responseObject(res)).toEqual({ error: 'Not found', code: 'not_found' });
  });

  it('listTransactionsForUser proyecta account:null y category:null en una fila heredada ajena', async () => {
    const list = await listTransactionsForUser(USER_A, { mode: 'all' });
    const expense = list.expenses.find((transaction) => transaction.id === TX_HISTORICAL);
    const legacy = list.transactions.find((transaction) => transaction.id === TX_HISTORICAL);

    expect(expense).toBeDefined();
    expect(expense?.account).toBeNull();
    expect(expense?.category).toBeNull();
    expect(legacy).toBeDefined();
    expect(legacy?.category).toBeNull();
    expect(legacy?.categoryId).toBe(CAT_B);
  });

  it('updateApiTransactionForUser proyecta account:null sin filtrar metadatos ajenos', async () => {
    const result = await updateExpenseForUser(USER_A, TX_HISTORICAL, {
      description: 'Edición v1 de una fila heredada',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba una edición válida');
    expect(result.transaction.account).toBeNull();
    expect(result.transaction.category).toBeNull();
    expect(JSON.stringify(result.transaction)).not.toContain('Nombre secreto');
    expect(JSON.stringify(result.transaction)).not.toContain('Secret B category');
  });

  it('GET interno sanea Category ajena pero conserva las categorías válidas', async () => {
    const res = await internalGetTransactions(
      new Request('http://localhost/api/transactions?limit=1000')
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<Record<string, unknown>>;
    const historical = body.find((transaction) => transaction.id === TX_HISTORICAL);
    const own = body.find((transaction) => transaction.id === TX_OWN);

    expect(historical?.category).toBeNull();
    expect(historical?.categoryId).toBe(CAT_B);
    expect(own?.category).toMatchObject({ id: CAT_A, nameEs: 'Comida propia' });
    expect(JSON.stringify(body)).not.toContain('Secret B category');
  });

  it('la proyección interna de Category solo admite propias o globales estrictas', async () => {
    const categories = await listCategoriesForUser(USER_A, { includeSystem: true });
    const ids = categories.map((category) => category.id);

    expect(ids).toContain(CAT_A);
    expect(ids).toContain(CAT_GLOBAL);
    expect(ids).not.toContain(CAT_B);
    expect(ids).not.toContain(CAT_B_SYSTEM);
    expect(ids).not.toContain(CAT_ORPHAN);
  });

  // ── T1.3 (ola 1): dedup por FITID en el alta interna ──
  // El unique `@@unique([userId, fitid])` es la última línea de defensa; el
  // servicio responde `duplicate_transaction` (409 en la ruta interna) con
  // 0 escrituras. La API pública v1 NO expone este código (contrato intacto).

  it('T1.3: POST con `fitid` persiste la fila con el FITID', async () => {
    const res = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'OFX con FITID', fitid: 'FITID-T13-UNIQUE' }))
    );

    expect(res.status).toBe(200);
    const body = await responseObject(res);
    expect(body.fitid).toBe('FITID-T13-UNIQUE');

    const row = await db.transaction.findUnique({ where: { id: String(body.id) } });
    expect(row?.fitid).toBe('FITID-T13-UNIQUE');
  });

  it('T1.3: el MISMO fitid del mismo usuario ⇒ 409 duplicate_transaction y 0 escrituras', async () => {
    const fitid = 'FITID-T13-DUP';
    const first = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'Primera', fitid }))
    );
    expect(first.status).toBe(200);

    const before = await countTransactions();
    const second = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'Duplicada', fitid }))
    );

    expect(second.status).toBe(409);
    const body = await responseObject(second);
    expect(body.code).toBe('duplicate_transaction');
    expect(typeof body.error).toBe('string');
    // 0 escrituras en el camino de error.
    expect(await countTransactions()).toBe(before);
  });

  it('T1.3: varias filas SIN fitid conviven (NULOS múltiples en el unique)', async () => {
    const before = await countTransactions();

    const first = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'Sin FITID 1', fitid: null }))
    );
    const second = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'Sin FITID 2' }))
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await countTransactions()).toBe(before + 2);
    const firstRow = await db.transaction.findUnique({ where: { id: String((await responseObject(first)).id) } });
    expect(firstRow?.fitid).toBeNull();
  });

  it('T1.3: un fitid de OTRO usuario no bloquea (el unique es por usuario)', async () => {
    const sharedFitid = 'FITID-T13-CROSS-USER';
    // Fila de USER_B con ese FITID (creada directo: la sesión mockeada es A).
    await db.transaction.create({
      data: {
        id: 'tx-fitid-cross-user-b',
        userId: USER_B,
        type: 'expense',
        amount: 5,
        currency: 'DOP',
        fromAccountId: ACC_B,
        toAccountId: `x_${CAT_B}`,
        categoryId: CAT_B,
        occurredOn: new Date('2026-12-20T12:00:00.000Z'),
        fitid: sharedFitid,
      },
    });

    const before = await countTransactions();
    const res = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'Mismo FITID, otro usuario', fitid: sharedFitid }))
    );

    expect(res.status).toBe(200);
    expect(await countTransactions()).toBe(before + 1);
  });

  it('T1.3: fitid vacío/blank se normaliza a null (sin dedup, sin colisión)', async () => {
    const before = await countTransactions();

    const blank = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'FITID blank', fitid: '   ' }))
    );
    const empty = await internalPostTransaction(
      jsonRequest('POST', internalPayload({ description: 'FITID vacío', fitid: '' }))
    );

    expect(blank.status).toBe(200);
    expect(empty.status).toBe(200);
    expect(await countTransactions()).toBe(before + 2);
    const blankRow = await db.transaction.findUnique({
      where: { id: String((await responseObject(blank)).id) },
    });
    expect(blankRow?.fitid).toBeNull();
  });

  it('CONTROL NEGATIVO A/B: sin guard la BD admite el destino ajeno; el servicio lo bloquea', async () => {
    // A = comportamiento histórico sin guard, ejecutado solo contra el temporal.
    const unguarded = await db.transaction.create({
      data: {
        userId: USER_A,
        type: 'transfer',
        amount: 10,
        currency: 'DOP',
        fromAccountId: ACC_A,
        toAccountId: ACC_B,
        description: 'Control A sin guard',
        occurredOn: new Date('2026-12-04T12:00:00.000Z'),
      },
    });
    expect(unguarded.toAccountId).toBe(ACC_B);
    await db.transaction.delete({ where: { id: unguarded.id } });

    // B = misma referencia a través del servicio endurecido: 0 filas nuevas.
    const before = await countTransactions();
    const res = await internalPostTransaction(
      jsonRequest(
        'POST',
        internalPayload({ type: 'transfer', toAccountId: ACC_B, categoryId: null })
      )
    );
    expect(res.status).toBe(404);
    expect(await responseObject(res)).toEqual({
      error: 'Account not found',
      code: 'not_found',
    });
    expect(await countTransactions()).toBe(before);
  });
});
