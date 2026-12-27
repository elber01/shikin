import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import {
  createRecurringForUser,
  deleteRecurringForUser,
  listRecurringForUser,
  runDueRecurringForUser,
  updateRecurringForUser,
} from '@/lib/services/recurring-service';

/**
 * Ola 3 · F6 — servicio de recurrencias + motor perezoso contra la BD REAL
 * (SQLite TEMPORAL; nunca `db/custom.db`, nunca Turso). Spec:
 * `docs/specs/recurring.md` §8.
 *
 * AISLAMIENTO: cada test del motor usa un usuario DEDICADO (`setupRecUser`),
 * así `runDueRecurringForUser(userId)` solo procesa las reglas de ESE test y
 * los conteos (`summary.created`, `countTransactions`) son exactos.
 *
 * Locks:
 * - **Doble entrada por construcción**: el vencimiento materializado es UNA
 *   `Transaction` del executor (expense real→`x_<cat>`, income `x_<cat>`→real,
 *   transfer real↔real con `categoryId: null`).
 * - **Idempotencia**: doble pasada ⇒ un solo run y una sola Transaction por
 *   vencimiento (reclamo atómico `@@unique([ruleId, scheduledFor])`).
 * - **Skipped con 0 escrituras de Transaction**: referencia muerta (cuenta /
 *   categoría) ⇒ run `skipped` + el calendario avanza, sin asientos.
 * - **CRUD**: ownership cross-tenant (`not_found`), validación de referencias
 *   y escalares con **0 escrituras** en los caminos de error.
 * - **Catch-up acotado**: tope por pasada; el excedente queda para la
 *   siguiente (`capped`).
 * - **Pausar ≠ borrar**: una regla pausada no materializa; reanudar conserva
 *   `nextRunAt` (catch-up de los atrasados).
 */

/** `now` fijo determinista para el motor. */
const NOW = new Date('2026-03-20T12:00:00.000Z');

interface RecFixture {
  userId: string;
  acc1: string;
  acc2: string;
  expCat: string;
  incCat: string;
}

let userSeq = 0;

/** Crea un usuario dedicado con 2 cuentas reales + categorías expense/income. */
async function setupRecUser(): Promise<RecFixture> {
  userSeq += 1;
  const tag = `t${userSeq}`;
  const userId = `user-rec-${tag}`;
  const acc1 = `acc-rec-${tag}-1`;
  const acc2 = `acc-rec-${tag}-2`;
  const expCat = `cat-rec-${tag}-e`;
  const incCat = `cat-rec-${tag}-i`;
  await db.user.create({
    data: { id: userId, email: `${tag}@example.invalid`, name: `Rec ${tag}`, passwordHash: 'not-a-real-hash' },
  });
  await db.account.createMany({
    data: [
      { id: acc1, userId, name: 'Cuenta 1', accountType: 'asset', currency: 'USD', currentBalance: 1000 },
      { id: acc2, userId, name: 'Cuenta 2', accountType: 'asset', currency: 'USD', currentBalance: 5000 },
    ],
  });
  await db.category.createMany({
    data: [
      { id: expCat, userId, name: 'Subscriptions', nameEs: 'Suscripciones', direction: 'expense', isSystem: false, sortOrder: 1 },
      { id: incCat, userId, name: 'Salary', nameEs: 'Salario', direction: 'income', isSystem: false, sortOrder: 2 },
    ],
  });
  return { userId, acc1, acc2, expCat, incCat };
}

async function countTransactions(userId: string): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

async function countRuns(ruleId: string, status?: string): Promise<number> {
  return db.recurringRun.count({ where: status ? { ruleId, status } : { ruleId } });
}

describe('recurrentes — servicio y motor (BD temporal)', () => {
  afterAll(async () => {
    // Cascade: usuarios → cuentas/categorías/reglas/runs/transacciones.
    await db.user.deleteMany({ where: { id: { startsWith: 'user-rec-' } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // CRUD + validación (0 escrituras en caminos de error)
  // ─────────────────────────────────────────────────────────────────────────

  describe('CRUD — validación y ownership', () => {
    it('crea una regla expense válida con nextRunAt = ancla', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'Netflix',
        type: 'expense',
        amount: 14.99,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.rule.status).toBe('active');
      expect(result.rule.nextRunAt).toBe('2026-01-15T12:00:00.000Z');
      expect(result.rule.toAccountId).toBeNull(); // expense: el executor calcula x_<cat>
      expect(result.rule.fromAccountId).toBe(f.acc1);
    });

    it('amount <= 0 ⇒ invalid_amount con 0 escrituras', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'expense',
        amount: 0,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_amount');
      expect(await db.recurringRule.count({ where: { userId: f.userId } })).toBe(0);
    });

    it('frequency fuera de enum ⇒ invalid_frequency', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'expense',
        amount: 10,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'daily',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_frequency');
    });

    it('type adjustment ⇒ invalid_type (no es recurrencia)', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'adjustment',
        amount: 10,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_type');
    });

    it('anchorDate inválida ⇒ invalid_date', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'expense',
        amount: 10,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-02-30',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_date');
    });

    it('endDate < anchorDate ⇒ invalid_date', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'expense',
        amount: 10,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-03-15',
        endDate: '2026-02-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_date');
    });

    it('expense sin categoría ⇒ invalid_category con 0 escrituras', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'expense',
        amount: 10,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_category');
      expect(await countTransactions(f.userId)).toBe(0);
    });

    it('categoría de OTRO usuario ⇒ invalid_category (cross-tenant)', async () => {
      const owner = await setupRecUser();
      const other = await setupRecUser();
      const result = await createRecurringForUser(owner.userId, {
        name: 'X',
        type: 'expense',
        amount: 10,
        categoryId: other.expCat, // de otro usuario
        fromAccountId: owner.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_category');
    });

    it('transfer con cuenta ajena ⇒ account_not_found', async () => {
      const owner = await setupRecUser();
      const other = await setupRecUser();
      const result = await createRecurringForUser(owner.userId, {
        name: 'X',
        type: 'transfer',
        amount: 10,
        fromAccountId: owner.acc1,
        toAccountId: other.acc1, // de otro usuario
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('account_not_found');
    });

    it('transfer con una sola cuenta ⇒ account_not_found', async () => {
      const f = await setupRecUser();
      const result = await createRecurringForUser(f.userId, {
        name: 'X',
        type: 'transfer',
        amount: 10,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('account_not_found');
    });

    it('listRecurringForUser con scope: las reglas de A no aparecen para B', async () => {
      const a = await setupRecUser();
      const b = await setupRecUser();
      await createRecurringForUser(a.userId, {
        name: 'De A',
        type: 'expense',
        amount: 10,
        categoryId: a.expCat,
        fromAccountId: a.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      const aRules = await listRecurringForUser(a.userId);
      const bRules = await listRecurringForUser(b.userId);
      expect(aRules).toHaveLength(1);
      expect(aRules[0].userId).toBe(a.userId);
      expect(bRules).toHaveLength(0);
    });

    it('update/delete de una regla ajena ⇒ not_found (ownership)', async () => {
      const owner = await setupRecUser();
      const other = await setupRecUser();
      const created = await createRecurringForUser(owner.userId, {
        name: 'Propia',
        type: 'expense',
        amount: 10,
        categoryId: owner.expCat,
        fromAccountId: owner.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      if (!created.ok) throw new Error('create failed');

      const upd = await updateRecurringForUser(other.userId, created.rule.id, { name: 'hackeado' });
      expect(upd.ok).toBe(false);
      if (upd.ok) return;
      expect(upd.code).toBe('not_found');

      const del = await deleteRecurringForUser(other.userId, created.rule.id);
      expect(del.ok).toBe(false);
      if (del.ok) return;
      expect(del.code).toBe('not_found');
    });

    it('pausar conserva nextRunAt; reanudar no lo recalcula', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Pausable',
        type: 'expense',
        amount: 5,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
      });
      if (!created.ok) throw new Error('create failed');

      const paused = await updateRecurringForUser(f.userId, created.rule.id, { status: 'paused' });
      expect(paused.ok).toBe(true);
      if (!paused.ok) return;
      expect(paused.rule.status).toBe('paused');
      expect(paused.rule.nextRunAt).toBe(created.rule.nextRunAt); // conservado

      const resumed = await updateRecurringForUser(f.userId, created.rule.id, { status: 'active' });
      expect(resumed.ok).toBe(true);
      if (!resumed.ok) return;
      expect(resumed.rule.nextRunAt).toBe(created.rule.nextRunAt); // sigue conservado
    });

    it('cambiar la frecuencia recalcula nextRunAt (de hoy en adelante)', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Editable',
        type: 'expense',
        amount: 5,
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2020-01-15',
      });
      if (!created.ok) throw new Error('create failed');
      // nextRunAt inicial = ancla (2020, atrasada).
      expect(created.rule.nextRunAt).toBe('2020-01-15T12:00:00.000Z');

      const upd = await updateRecurringForUser(f.userId, created.rule.id, { frequency: 'yearly' });
      expect(upd.ok).toBe(true);
      if (!upd.ok) return;
      // El calendario se recalculó: la primera ocurrencia anual >= hoy (20-mar-2026)
      // desde el ancla 15-ene es 15-ene-2027 (15-ene-2026 ya pasó).
      expect(upd.rule.nextRunAt).toBe('2027-01-15T12:00:00.000Z');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Motor perezoso: materialización + doble entrada + idempotencia
  // ─────────────────────────────────────────────────────────────────────────

  describe('motor — materialización y doble entrada', () => {
    it('expense: materializa real → x_<cat> con catch-up (3 vencimientos)', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Gym',
        type: 'expense',
        amount: 30,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
        description: 'Membresía',
      });
      if (!created.ok) throw new Error('create failed');

      const summary = await runDueRecurringForUser(f.userId, NOW);
      // ancla 15-ene, now 20-mar ⇒ 15-ene, 15-feb, 15-mar (3 vencimientos).
      expect(summary.created).toBe(3);
      expect(summary.skipped).toBe(0);

      expect(await countTransactions(f.userId)).toBe(3);

      const txs = await db.transaction.findMany({
        where: { userId: f.userId, importSource: 'recurring' },
        orderBy: { occurredOn: 'asc' },
      });
      expect(txs).toHaveLength(3);
      for (const t of txs) {
        expect(t.type).toBe('expense');
        expect(t.fromAccountId).toBe(f.acc1);
        expect(t.toAccountId).toBe(`x_${f.expCat}`);
        expect(t.categoryId).toBe(f.expCat);
        expect(t.tags).toBe('recurring');
        expect(t.description).toBe('Membresía');
      }

      // nextRunAt avanzó a la ocurrencia siguiente (15-abr); lastRunAt = 15-mar.
      const rules = await listRecurringForUser(f.userId);
      const r = rules.find((x) => x.id === created.rule.id);
      expect(r?.nextRunAt).toBe('2026-04-15T12:00:00.000Z');
      expect(r?.lastRunAt).toBe('2026-03-15T12:00:00.000Z');
    });

    it('income: materializa x_<cat> → real', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Salario',
        type: 'income',
        amount: 2000,
        currency: 'USD',
        categoryId: f.incCat,
        toAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-03-01',
      });
      if (!created.ok) throw new Error('create failed');
      expect(created.rule.fromAccountId).toBeNull(); // income: el executor calcula x_<cat>

      const summary = await runDueRecurringForUser(f.userId, NOW);
      expect(summary.created).toBe(1); // solo 15-mar (ancla 01-mar, now 20-mar)

      const tx = await db.transaction.findFirst({
        where: { userId: f.userId, importSource: 'recurring', type: 'income' },
      });
      expect(tx).not.toBeNull();
      expect(tx!.fromAccountId).toBe(`x_${f.incCat}`);
      expect(tx!.toAccountId).toBe(f.acc1);
      expect(tx!.categoryId).toBe(f.incCat);
    });

    it('transfer: materializa real ↔ real con categoryId null', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Ahorro',
        type: 'transfer',
        amount: 100,
        currency: 'USD',
        fromAccountId: f.acc1,
        toAccountId: f.acc2,
        frequency: 'monthly',
        anchorDate: '2026-03-10',
      });
      if (!created.ok) throw new Error('create failed');

      const summary = await runDueRecurringForUser(f.userId, NOW);
      expect(summary.created).toBe(1);

      const tx = await db.transaction.findFirst({
        where: { userId: f.userId, importSource: 'recurring', type: 'transfer' },
      });
      expect(tx).not.toBeNull();
      expect(tx!.fromAccountId).toBe(f.acc1);
      expect(tx!.toAccountId).toBe(f.acc2);
      expect(tx!.categoryId).toBeNull();
    });

    it('IDEMPOTENCIA: doble pasada ⇒ un solo asiento por vencimiento', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Spotify',
        type: 'expense',
        amount: 9.99,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-03-15',
      });
      if (!created.ok) throw new Error('create failed');

      const first = await runDueRecurringForUser(f.userId, NOW);
      expect(first.created).toBe(1); // solo 15-mar
      expect(await countRuns(created.rule.id, 'created')).toBe(1);
      expect(await countTransactions(f.userId)).toBe(1);

      // Segunda pasada CON EL MISMO now: nextRunAt avanzó a 15-abr ⇒ nada nuevo.
      const second = await runDueRecurringForUser(f.userId, NOW);
      expect(second.created).toBe(0);
      expect(await countRuns(created.rule.id, 'created')).toBe(1); // no se duplicó
      expect(await countTransactions(f.userId)).toBe(1);
    });

    it('IDEMPOTENCIA: run ya reclamado por otra pasada ⇒ duplicate, 0 Transaction', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Reclamada',
        type: 'expense',
        amount: 7,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-03-15',
      });
      if (!created.ok) throw new Error('create failed');

      // Reclamo manual del run ANTES de que el motor corra (simula otra lambda).
      await db.recurringRun.create({
        data: {
          ruleId: created.rule.id,
          userId: f.userId,
          scheduledFor: new Date('2026-03-15T12:00:00.000Z'),
          status: 'created',
          transactionId: null,
        },
      });

      const summary = await runDueRecurringForUser(f.userId, NOW);
      // El reclamo conflictúa (P2002) ⇒ el motor no materializa ese vencimiento.
      expect(summary.created).toBe(0);
      expect(await countTransactions(f.userId)).toBe(0);
    });

    it('referencia muerta (cuenta borrada) ⇒ skipped con 0 escrituras de Transaction', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Cuenta muerta',
        type: 'expense',
        amount: 12,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc2,
        frequency: 'monthly',
        anchorDate: '2026-03-15',
      });
      if (!created.ok) throw new Error('create failed');

      // Borrar la cuenta referenciada (sin transacciones aún ⇒ borrable).
      await db.account.delete({ where: { id: f.acc2 } });

      const summary = await runDueRecurringForUser(f.userId, NOW);
      expect(summary.created).toBe(0);
      expect(await countTransactions(f.userId)).toBe(0); // 0 escrituras de Transaction

      const skipped = await db.recurringRun.findFirst({
        where: { ruleId: created.rule.id, status: 'skipped' },
      });
      expect(skipped).not.toBeNull();
      expect(skipped!.reason).toBe('account_not_found');

      // El calendario avanzó igual (la regla no se bloquea).
      const rules = await listRecurringForUser(f.userId);
      const r = rules.find((x) => x.id === created.rule.id);
      expect(r?.nextRunAt).toBe('2026-04-15T12:00:00.000Z');
    });

    it('categoría muerta ⇒ skipped category_not_found con 0 escrituras', async () => {
      const f = await setupRecUser();
      // Regla creada directamente en BD con una categoría inexistente: el motor
      // debe tolerar la referencia muerta sin escribir Transaction.
      const rule = await db.recurringRule.create({
        data: {
          userId: f.userId,
          name: 'Cat muerta',
          type: 'expense',
          amount: 8,
          currency: 'USD',
          categoryId: 'cat-que-no-existe',
          fromAccountId: f.acc1,
          frequency: 'monthly',
          anchorDate: '2026-03-15',
          nextRunAt: new Date('2026-03-15T12:00:00.000Z'),
          status: 'active',
        },
      });

      const summary = await runDueRecurringForUser(f.userId, NOW);
      expect(summary.created).toBe(0);
      expect(await countTransactions(f.userId)).toBe(0);

      const skipped = await db.recurringRun.findFirst({
        where: { ruleId: rule.id, status: 'skipped' },
      });
      expect(skipped).not.toBeNull();
      expect(skipped!.reason).toBe('category_not_found');
    });

    it('regla pausada NO materializa', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Pausada motor',
        type: 'expense',
        amount: 4,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-03-15',
      });
      if (!created.ok) throw new Error('create failed');
      await updateRecurringForUser(f.userId, created.rule.id, { status: 'paused' });

      const summary = await runDueRecurringForUser(f.userId, NOW);
      expect(summary.rulesProcessed).toBe(0); // la regla pausada no se consulta
      expect(summary.created).toBe(0);
      expect(await countTransactions(f.userId)).toBe(0);
    });

    it('catch-up acotado: tope por pasada + capped, excedente para la siguiente', async () => {
      const f = await setupRecUser();
      // Ancla muy atrás (mensual desde 2020) ⇒ ~74 vencimientos atrasados.
      const created = await createRecurringForUser(f.userId, {
        name: 'Atrasada',
        type: 'expense',
        amount: 3,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2020-01-15',
      });
      if (!created.ok) throw new Error('create failed');

      const summary = await runDueRecurringForUser(f.userId, NOW);
      expect(summary.created).toBe(24); // DEFAULT_CATCH_UP_CAP
      expect(summary.capped).toBe(1);
      expect(await countTransactions(f.userId)).toBe(24);

      // nextRunAt quedó <= now ⇒ la siguiente pasada retoma el excedente.
      const rules = await listRecurringForUser(f.userId);
      const r = rules.find((x) => x.id === created.rule.id);
      expect(r).toBeDefined();
      expect(new Date(r!.nextRunAt).getTime()).toBeLessThanOrEqual(NOW.getTime());

      // Segunda pasada: otros 24 (sigue habiendo excedente).
      const summary2 = await runDueRecurringForUser(f.userId, NOW);
      expect(summary2.created).toBe(24);
      expect(await countTransactions(f.userId)).toBe(48);
    });

    it('endDate alcanzado ⇒ deja de materializar vencimientos posteriores', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Finada',
        type: 'expense',
        amount: 6,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-01-15',
        endDate: '2026-02-15',
      });
      if (!created.ok) throw new Error('create failed');

      const summary = await runDueRecurringForUser(f.userId, NOW);
      // now = 20-mar; solo 15-ene y 15-feb son <= endDate 15-feb (15-mar queda fuera).
      expect(summary.created).toBe(2);
      expect(await countTransactions(f.userId)).toBe(2);
    });

    it('DELETE borra la regla y sus runs (cascade) pero NO las Transaction', async () => {
      const f = await setupRecUser();
      const created = await createRecurringForUser(f.userId, {
        name: 'Borrable',
        type: 'expense',
        amount: 11,
        currency: 'USD',
        categoryId: f.expCat,
        fromAccountId: f.acc1,
        frequency: 'monthly',
        anchorDate: '2026-03-15',
      });
      if (!created.ok) throw new Error('create failed');
      await runDueRecurringForUser(f.userId, NOW);
      expect(await countRuns(created.rule.id)).toBeGreaterThanOrEqual(1);
      const txBefore = await countTransactions(f.userId);

      const del = await deleteRecurringForUser(f.userId, created.rule.id);
      expect(del.ok).toBe(true);

      // Cascade: los runs caen.
      expect(await countRuns(created.rule.id)).toBe(0);
      // Las Transaction materializadas NO se tocan (son realidad contable).
      expect(await countTransactions(f.userId)).toBe(txBefore);
    });
  });
});