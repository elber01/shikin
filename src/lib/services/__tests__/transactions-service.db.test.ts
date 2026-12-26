import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { db } from '@/lib/db';
import {
  deleteApiTransactionForUser,
  listTransactionsForUser,
  recordExpenseForUser,
  recordIncomeForUser,
  recordRawTransactionForUser,
  updateExpenseForUser,
} from '@/lib/services/transactions-service';

/**
 * Fase 1 — `transactions-service` contra la BD REAL (SQLite TEMPORAL).
 *
 * La BD la monta `tests/global-setup.ts` (temporal, borrada al terminar):
 * nunca `db/custom.db`, nunca Turso.
 *
 * Este suite es el LOCK de las reglas que la API v1 y la legacy heredaron:
 * - la DOBLE ENTRADA por construcción (real ↔ `x_<categoryId>`),
 * - el SCOPING por `userId` (un usuario NO toca los datos de otro),
 * - los CÓDIGOS DE ERROR snake_case del contrato v1 congelado,
 * - los caminos de error NO escriben NADA (0 escrituras).
 */

const USER_A = 'user-tx-a';
const USER_B = 'user-tx-b';

const ACC_A = 'acc-tx-a';
const ACC_B = 'acc-tx-b';

const CAT_A = 'cat-tx-a'; // expense (nameEs 'Comida')
const CAT_INCOME_A = 'cat-tx-income-a'; // income (name 'Salary')

/** Nº de transacciones del usuario (para afirmar "0 escrituras"). */
async function countTx(userId: string): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

describe('transactions-service — v1 y legacy contra la BD temporal', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER_A, email: 'tx-a@example.invalid', name: 'TX A', passwordHash: 'not-a-real-hash' },
        { id: USER_B, email: 'tx-b@example.invalid', name: 'TX B', passwordHash: 'not-a-real-hash' },
      ],
    });
    await db.account.createMany({
      data: [
        { id: ACC_A, userId: USER_A, name: 'Cuenta A', accountType: 'asset', currency: 'DOP' },
        { id: ACC_B, userId: USER_B, name: 'Cuenta B', accountType: 'asset', currency: 'DOP' },
      ],
    });
    await db.category.createMany({
      data: [
        {
          id: CAT_A,
          userId: USER_A,
          name: 'Food',
          nameEs: 'Comida',
          direction: 'expense',
          color: 'cat-1',
        },
        {
          id: CAT_INCOME_A,
          userId: USER_A,
          name: 'Salary',
          nameEs: 'Salario',
          direction: 'income',
          color: 'cat-2',
        },
      ],
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Alta (API v1)
  // ───────────────────────────────────────────────────────────────────────────

  it('registra un GASTO con doble entrada real → x_<categoryId>', async () => {
    const result = await recordExpenseForUser(USER_A, {
      amount: 250,
      currency: 'DOP',
      category: 'Comida',
      description: 'Almuerzo',
      date: '2026-11-15',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un alta válida');

    const row = await db.transaction.findUnique({ where: { id: result.id } });
    expect(row).not.toBeNull();
    expect(row!.userId).toBe(USER_A);
    expect(row!.type).toBe('expense');
    expect(row!.amount).toBe(250);
    expect(row!.fromAccountId).toBe(ACC_A);
    expect(row!.toAccountId).toBe(`x_${CAT_A}`);
    expect(row!.categoryId).toBe(CAT_A);
    expect(row!.tags).toBe('api_v1');
    expect(row!.importSource).toBe('api_v1');

    // Shape público v1 (CONGELADO).
    expect(result.transaction.date).toBe('2026-11-15');
    expect(result.transaction.category).toBe('Comida');
    expect(result.transaction.account?.id).toBe(ACC_A);
    expect(result.transaction.account_source).toBe('default');
  });

  it('registra un INGRESO con doble entrada x_<categoryId> → real', async () => {
    const result = await recordIncomeForUser(USER_A, {
      amount: 1000,
      currency: 'DOP',
      category: 'Salary',
      date: '2026-11-01',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un alta válida');

    const row = await db.transaction.findUnique({ where: { id: result.id } });
    expect(row!.type).toBe('income');
    expect(row!.fromAccountId).toBe(`x_${CAT_INCOME_A}`);
    expect(row!.toAccountId).toBe(ACC_A);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Caminos de error: 0 escrituras
  // ───────────────────────────────────────────────────────────────────────────

  it('un amount inválido NO escribe nada (0 escrituras)', async () => {
    const beforeTx = await countTx(USER_A);
    const beforeCat = await db.category.count({ where: { userId: USER_A } });

    const result = await recordExpenseForUser(USER_A, {
      amount: 0,
      category: 'Categoría Que No Debe Existir',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_amount');

    expect(await countTx(USER_A)).toBe(beforeTx);
    expect(await db.category.count({ where: { userId: USER_A } })).toBe(beforeCat);
  });

  it('una cuenta explícita inexistente → account_not_found y 0 escrituras', async () => {
    const beforeTx = await countTx(USER_A);

    const result = await recordExpenseForUser(USER_A, {
      amount: 100,
      category: 'Comida',
      account_id: 'acc-que-no-existe',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('account_not_found');
    expect(result.field).toBe('account_id');

    expect(await countTx(USER_A)).toBe(beforeTx);
  });

  it('una fecha inválida → invalid_date y 0 escrituras', async () => {
    const beforeTx = await countTx(USER_A);

    const result = await recordExpenseForUser(USER_A, {
      amount: 100,
      category: 'Comida',
      date: 'no-es-una-fecha',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_date');

    expect(await countTx(USER_A)).toBe(beforeTx);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Ownership (IDOR): un usuario NO toca los datos de otro
  // ───────────────────────────────────────────────────────────────────────────

  it('editar una transacción de OTRO usuario → not_found y 0 escrituras', async () => {
    const created = await recordExpenseForUser(USER_B, {
      amount: 80,
      category: 'Comida',
      date: '2026-11-10',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('se esperaba un alta válida');

    const before = await db.transaction.findUnique({ where: { id: created.id } });

    const result = await updateExpenseForUser(USER_A, created.id, { amount: 999 });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');

    const after = await db.transaction.findUnique({ where: { id: created.id } });
    expect(after!.amount).toBe(before!.amount);
  });

  it('borrar una transacción de OTRO usuario → not_found y la fila SIGUE', async () => {
    const created = await recordExpenseForUser(USER_B, {
      amount: 90,
      category: 'Comida',
      date: '2026-11-11',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('se esperaba un alta válida');

    const result = await deleteApiTransactionForUser(USER_A, created.id, 'expense');

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');

    expect(await db.transaction.findUnique({ where: { id: created.id } })).not.toBeNull();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Legacy `POST /api/agent/transactions` (raw) — guard de doble entrada
  // ───────────────────────────────────────────────────────────────────────────

  it('el guard de doble entrada rechaza un gasto legacy mal formado (0 escrituras)', async () => {
    const beforeTx = await countTx(USER_A);

    const result = await recordRawTransactionForUser(USER_A, {
      type: 'expense',
      amount: 100,
      fromAccountId: ACC_A,
      toAccountId: ACC_A, // ← real → real: NO cumple la convención
      categoryId: CAT_A,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_transaction');
    expect(result.message).toContain(`x_${CAT_A}`);

    expect(await countTx(USER_A)).toBe(beforeTx);
  });

  it('un amount NO numérico en el legacy → internal_error (comportamiento histórico, 0 escrituras)', async () => {
    const beforeTx = await countTx(USER_A);

    const result = await recordRawTransactionForUser(USER_A, {
      type: 'expense',
      amount: 'no-es-un-numero',
      fromAccountId: ACC_A,
      categoryId: CAT_A,
    });

    // El predicado histórico es `Number(amount) <= 0`: con `NaN` NO rechaza,
    // la escritura falla en Prisma y el `catch` devuelve `internal_error`
    // (500 en la ruta) — exactamente igual que antes de la Fase 1.
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('internal_error');

    expect(await countTx(USER_A)).toBe(beforeTx);
  });

  it('un amount ≤ 0 en el legacy → invalid_amount (0 escrituras)', async () => {
    const beforeTx = await countTx(USER_A);

    const result = await recordRawTransactionForUser(USER_A, {
      type: 'expense',
      amount: 0,
      fromAccountId: ACC_A,
      categoryId: CAT_A,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_amount');

    expect(await countTx(USER_A)).toBe(beforeTx);
  });

  it('un payload legacy incompleto → invalid_payload y 0 escrituras', async () => {
    const beforeTx = await countTx(USER_A);

    const result = await recordRawTransactionForUser(USER_A, { type: 'expense' });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_payload');

    expect(await countTx(USER_A)).toBe(beforeTx);
  });

  it('un legacy bien formado respeta la convención real ↔ x_<categoryId>', async () => {
    const result = await recordRawTransactionForUser(USER_A, {
      type: 'expense',
      amount: 120,
      currency: 'DOP',
      fromAccountId: ACC_A,
      categoryId: CAT_A,
      description: 'Legacy',
      date: '2026-11-20',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un alta válida');

    const row = await db.transaction.findUnique({ where: { id: result.id } });
    expect(row!.fromAccountId).toBe(ACC_A);
    expect(row!.toAccountId).toBe(`x_${CAT_A}`);
    expect(row!.importSource).toBe('api');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Listado (v1 + legacy) — scoping por usuario
  // ───────────────────────────────────────────────────────────────────────────

  it('el listado respeta el scope: cada usuario ve SOLO lo suyo', async () => {
    const createdB = await recordExpenseForUser(USER_B, {
      amount: 77,
      category: 'Comida',
      date: '2026-11-12',
    });
    expect(createdB.ok).toBe(true);
    if (!createdB.ok) throw new Error('se esperaba un alta válida');

    const listA = await listTransactionsForUser(USER_A, { mode: 'all' });
    const listB = await listTransactionsForUser(USER_B, { mode: 'all' });

    expect(listA.expenses.every((t) => t.id !== createdB.id)).toBe(true);
    expect(listB.expenses.some((t) => t.id === createdB.id)).toBe(true);

    // El listado legacy trae el shape histórico (tags como array).
    expect(listA.transactions.length).toBeGreaterThan(0);
    expect(Array.isArray(listA.transactions[0].tags)).toBe(true);
  });

  it('el listado v1 separa gastos e ingresos', async () => {
    const list = await listTransactionsForUser(USER_A, { mode: 'both' });

    expect(list.expenses.length).toBeGreaterThan(0);
    expect(list.incomes.length).toBeGreaterThan(0);
    expect(list.expenses.every((t) => t.amount > 0)).toBe(true);
  });

  it('cada modo lista SOLO lo que pide (A5: una query por listado)', async () => {
    const expenses = await listTransactionsForUser(USER_A, { mode: 'expense' });
    const incomes = await listTransactionsForUser(USER_A, { mode: 'income' });
    const legacy = await listTransactionsForUser(USER_A, { mode: 'legacy' });

    expect(expenses.incomes).toEqual([]);
    expect(expenses.transactions).toEqual([]);
    expect(incomes.expenses).toEqual([]);
    expect(incomes.transactions).toEqual([]);
    expect(legacy.expenses).toEqual([]);
    expect(legacy.incomes).toEqual([]);

    // El contenido NO cambia respecto al listado completo.
    const all = await listTransactionsForUser(USER_A, { mode: 'all' });
    expect(expenses.expenses).toEqual(all.expenses);
    expect(incomes.incomes).toEqual(all.incomes);
    expect(legacy.transactions).toEqual(all.transactions);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // T1.1 (ola 1, Q1-A): categoría fallback por usuario — NUNCA `x_undefined`.
  //
  // Control negativo: si se revierte el fix (ternario `cat.id ? x_${cat.id} :
  // 'x_undefined'`), estos tests fallan — el lado virtual volvería a contener
  // la cadena `x_undefined` y `categoryId` volvería a ser null.
  // ───────────────────────────────────────────────────────────────────────────

  it('T1.1: un GASTO v1 SIN categoría usa la fallback real (ningún campo con x_undefined)', async () => {
    const result = await recordExpenseForUser(USER_A, {
      amount: 55,
      currency: 'DOP',
      date: '2026-12-21',
      // sin `category` (payload vacío en ese campo)
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un alta válida');

    const row = await db.transaction.findUnique({ where: { id: result.id } });
    expect(row).not.toBeNull();
    // Afirmación explícita del plan: NINGÚN campo contiene `x_undefined`.
    expect(JSON.stringify(row)).not.toContain('x_undefined');
    // Doble entrada por construcción: lado virtual = x_<categoryId REAL>.
    expect(row!.categoryId).not.toBeNull();
    expect(row!.toAccountId).toBe(`x_${row!.categoryId}`);
    expect(row!.fromAccountId).toBe(ACC_A);

    // La categoría fallback es real, propia del usuario y con ambos nombres.
    const cat = await db.category.findUnique({ where: { id: row!.categoryId! } });
    expect(cat).not.toBeNull();
    expect(cat!.userId).toBe(USER_A);
    expect(cat!.name).toBe('Uncategorized');
    expect(cat!.nameEs).toBe('Sin categoría');
    expect(cat!.isSystem).toBe(false);

    // El 201 conserva el shape (category: string|null) y proyecta el nombre.
    expect(result.transaction.category).toBe('Sin categoría');
  });

  it('T1.1: un INGRESO v1 SIN categoría también usa la fallback (lado virtual real)', async () => {
    const result = await recordIncomeForUser(USER_A, {
      amount: 700,
      currency: 'DOP',
      date: '2026-12-21',
      category: '  ', // blank tras trim ⇒ misma rama que ausente
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un alta válida');

    const row = await db.transaction.findUnique({ where: { id: result.id } });
    expect(JSON.stringify(row)).not.toContain('x_undefined');
    expect(row!.categoryId).not.toBeNull();
    // Ingreso: virtual → real.
    expect(row!.fromAccountId).toBe(`x_${row!.categoryId}`);
    expect(row!.toAccountId).toBe(ACC_A);
  });

  it('T1.1: la fallback es IDEMPOTENTE — dos altas sin categoría reutilizan la misma', async () => {
    const first = await recordExpenseForUser(USER_A, {
      amount: 10,
      currency: 'DOP',
      date: '2026-12-22',
    });
    const second = await recordExpenseForUser(USER_A, {
      amount: 20,
      currency: 'DOP',
      date: '2026-12-22',
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error('se esperaban altas válidas');

    const rowFirst = await db.transaction.findUnique({ where: { id: first.id } });
    const rowSecond = await db.transaction.findUnique({ where: { id: second.id } });
    // MISMA categoría fallback (no se crean duplicadas).
    expect(rowSecond!.categoryId).toBe(rowFirst!.categoryId);

    const fallbackCount = await db.category.count({
      where: { userId: USER_A, OR: [{ name: 'Uncategorized' }, { nameEs: 'Sin categoría' }] },
    });
    expect(fallbackCount).toBe(1);
  });

  it('T1.1: PATCH con category:"" reescribe el lado virtual a la fallback (nunca x_undefined)', async () => {
    // Parte de una transacción con categoría real.
    const created = await recordExpenseForUser(USER_A, {
      amount: 30,
      currency: 'DOP',
      category: 'Comida',
      date: '2026-12-23',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('se esperaba un alta válida');

    const result = await updateExpenseForUser(USER_A, created.id, { category: '' });
    expect(result.ok).toBe(true);

    const row = await db.transaction.findUnique({ where: { id: created.id } });
    expect(JSON.stringify(row)).not.toContain('x_undefined');
    expect(row!.categoryId).not.toBeNull();
    expect(row!.toAccountId).toBe(`x_${row!.categoryId}`);
    // El shape PATCH conserva el nombre proyectado.
    if (result.ok) expect(result.transaction.category).toBe('Sin categoría');
  });

  it('T1.1: un amount inválido SIN categoría NO crea la fallback (0 escrituras)', async () => {
    // La validación de amount ocurre ANTES de resolver la categoría: el
    // camino de error no deja escrituras parciales (ni fila ni categoría).
    const beforeTx = await countTx(USER_A);
    const beforeCats = await db.category.count({ where: { userId: USER_A } });

    const result = await recordExpenseForUser(USER_A, {
      amount: 0,
      // sin `category`
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_amount');
    expect(await countTx(USER_A)).toBe(beforeTx);
    expect(await db.category.count({ where: { userId: USER_A } })).toBe(beforeCats);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Ola 3 — stamp `fxRateUsd` en el executor compartido (spec
  // `docs/specs/fx-rates.md` §3/§6): la escritura LEE la caché en BD y NUNCA
  // fetchea; sin dato ⇒ `null` y la fila se escribe igual; el shape v1
  // (CONGELADO) no expone la columna.
  // ───────────────────────────────────────────────────────────────────────────

  describe('Ola 3: fxRateUsd en el executor', () => {
    const FX_DATE = '2026-12-26';
    const FX_RATES_JSON = JSON.stringify({
      USD: 1,
      DOP: 61.75,
      EUR: 0.91,
      USDT: 1,
      BTC: 0.00001,
    });

    beforeEach(async () => {
      await db.fxRateSnapshot.deleteMany({});
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
      await db.fxRateSnapshot.deleteMany({});
    });

    it('stampa fxRateUsd con la tasa de la caché (DOP) y la escritura sigue ok', async () => {
      await db.fxRateSnapshot.create({
        data: { date: FX_DATE, rates: FX_RATES_JSON, source: 'er_api', fetchedAt: new Date() },
      });
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const result = await recordExpenseForUser(USER_A, {
        amount: 250,
        currency: 'DOP',
        category: 'Comida',
        date: '2026-12-26',
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');
      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row).not.toBeNull();
      expect(row!.fxRateUsd).toBe(61.75);
      // La escritura NUNCA fetchea (cero red dentro del registro).
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('sin caché ⇒ fxRateUsd: null y la escritura SIGUE ok (honestidad antes que precisión)', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const result = await recordExpenseForUser(USER_A, {
        amount: 100,
        currency: 'DOP',
        category: 'Comida',
        date: '2026-12-25',
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');
      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.fxRateUsd).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('fila USD ⇒ fxRateUsd: null (la referencia es 1:1, no se guarda)', async () => {
      await db.fxRateSnapshot.create({
        data: { date: FX_DATE, rates: FX_RATES_JSON, source: 'er_api', fetchedAt: new Date() },
      });

      const result = await recordExpenseForUser(USER_A, {
        amount: 50,
        currency: 'USD',
        category: 'Comida',
        date: '2026-12-24',
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');
      const row = await db.transaction.findUnique({ where: { id: result.id } });
      expect(row!.currency).toBe('USD');
      expect(row!.fxRateUsd).toBeNull();
    });

    it('el shape v1 (CONGELADO) NO expone fxRateUsd — contrato intacto', async () => {
      await db.fxRateSnapshot.create({
        data: { date: FX_DATE, rates: FX_RATES_JSON, source: 'er_api', fetchedAt: new Date() },
      });

      const result = await recordExpenseForUser(USER_A, {
        amount: 75,
        currency: 'DOP',
        category: 'Comida',
        date: '2026-12-23',
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('se esperaba un alta válida');
      expect(result.transaction).not.toHaveProperty('fxRateUsd');
    });
  });
});
