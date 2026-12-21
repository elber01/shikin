import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import {
  addBudgetItemForUser,
  createBudgetForUser,
  deleteBudgetItemForUser,
  listBudgetsForUser,
  updateBudgetItemForUser,
} from '@/lib/services/budgets-service';

/**
 * Fase 1 — `budgets-service` contra la BD REAL (SQLite TEMPORAL).
 *
 * Locks:
 * - `listBudgetsForUser` → SCOPING por `userId` (cada usuario ve solo sus
 *   presupuestos).
 * - `updateBudgetItemForUser` → OWNERSHIP (una partida de otro usuario →
 *   `not_found` y **0 escrituras**) y VALIDACIÓN (`plannedAmount` inválido →
 *   `invalid_amount` y **0 escrituras**: nunca se escribe `NaN`).
 * - `addBudgetItemForUser` → OWNERSHIP del presupuesto, CATEGORÍA válida
 *   (propia o de sistema) y `plannedAmount` finito ≥ 0.
 * - `deleteBudgetItemForUser` → OWNERSHIP + snapshot de undo (mismos campos de
 *   negocio) + recibo HMAC.
 */

const USER_A = 'user-budget-a';
const USER_B = 'user-budget-b';

const BUDGET_A = 'budget-a';
const ITEM_A = 'item-a';
const BUDGET_B = 'budget-b';
const ITEM_B = 'item-b';
const ITEM_B_GLOBAL = 'item-b-global';

const CATEGORY_A = 'cat-budget-a';
const CATEGORY_SYSTEM = 'cat-budget-system';
const CATEGORY_FOREIGN = 'cat-budget-foreign';
const CATEGORY_FOREIGN_SYSTEM = 'cat-budget-foreign-system';

describe('budgets-service — listado y actualización de partidas', () => {
  /**
   * Recuento **acotado** a los presupuestos de este suite: la BD de test es
   * compartida con otros ficheros de test (que corren en paralelo), así que un
   * `count()` global fluctuaría y el lock "0 escrituras" sería inestable.
   */
  const scopedItemCount = () =>
    db.budgetItem.count({ where: { budgetId: { in: [BUDGET_A, BUDGET_B] } } });

  beforeAll(async () => {
    await db.user.createMany({
      data: [
        { id: USER_A, email: 'budget-a@example.invalid', name: 'Budget A', passwordHash: 'not-a-real-hash' },
        { id: USER_B, email: 'budget-b@example.invalid', name: 'Budget B', passwordHash: 'not-a-real-hash' },
      ],
    });

    await db.category.create({
      data: {
        id: CATEGORY_A,
        userId: USER_A,
        name: 'Food',
        nameEs: 'Comida',
        direction: 'expense',
      },
    });

    await db.category.create({
      data: {
        id: CATEGORY_SYSTEM,
        userId: null,
        name: 'System category',
        nameEs: 'Categoría del sistema',
        direction: 'expense',
        isSystem: true,
      },
    });

    await db.category.create({
      data: {
        id: CATEGORY_FOREIGN,
        userId: USER_B,
        name: 'Foreign category',
        nameEs: 'Categoría ajena',
        direction: 'expense',
      },
    });

    await db.category.create({
      data: {
        id: CATEGORY_FOREIGN_SYSTEM,
        userId: USER_B,
        name: 'Foreign private system category',
        nameEs: 'Categoría de sistema privada ajena',
        direction: 'expense',
        isSystem: true,
      },
    });

    await db.budget.create({
      data: {
        id: BUDGET_A,
        userId: USER_A,
        name: 'Presupuesto A',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: {
            id: ITEM_A,
            categoryId: CATEGORY_A,
            plannedAmount: 400,
            alertThresholdPct: 80,
          },
        },
      },
    });

    await db.budget.create({
      data: {
        id: BUDGET_B,
        userId: USER_B,
        name: 'Presupuesto B',
        period: 'monthly',
        startDate: new Date(2026, 10, 1, 12, 0, 0),
        endDate: new Date(2026, 10, 30, 12, 0, 0),
        items: {
          create: [
            {
              // Fixture histórico citado en revisión: presupuesto de B que
              // referencia una categoría PRIVADA de A.
              id: ITEM_B,
              categoryId: CATEGORY_A,
              plannedAmount: 100,
              alertThresholdPct: 50,
            },
            {
              id: ITEM_B_GLOBAL,
              categoryId: CATEGORY_SYSTEM,
              plannedAmount: 200,
              alertThresholdPct: 80,
            },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
    await db.$disconnect();
    Reflect.deleteProperty(globalThis, 'prisma');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // listBudgetsForUser
  // ───────────────────────────────────────────────────────────────────────────

  it('lista SOLO los presupuestos del usuario (scoping por userId)', async () => {
    const mine = await listBudgetsForUser(USER_A);
    const other = await listBudgetsForUser(USER_B);

    expect(mine.map((b) => b.id)).toEqual([BUDGET_A]);
    expect(other.map((b) => b.id)).toEqual([BUDGET_B]);
    expect(mine[0].items.map((i) => i.id)).toEqual([ITEM_A]);
  });

  it('excluye la partida histórica B → categoría privada de A y conserva la global', async () => {
    const result = await listBudgetsForUser(USER_B);
    const budget = result.find((row) => row.id === BUDGET_B);

    expect(budget).toBeDefined();
    expect(budget?.items.map((item) => item.id)).toEqual([ITEM_B_GLOBAL]);
    expect(budget?.items[0]?.category).toMatchObject({
      id: CATEGORY_SYSTEM,
      userId: null,
      isSystem: true,
      name: 'System category',
    });
    expect(JSON.stringify(result)).not.toContain('Food');
    expect(JSON.stringify(result)).not.toContain('Comida');

    // Control A/B: la fila histórica sigue en BD; solo se excluye de la salida.
    expect(await db.budgetItem.findUnique({ where: { id: ITEM_B } })).toMatchObject({
      budgetId: BUDGET_B,
      categoryId: CATEGORY_A,
    });
  });

  it('un usuario sin presupuestos recibe una lista vacía', async () => {
    await db.user.create({
      data: {
        id: 'user-budget-c',
        email: 'budget-c@example.invalid',
        name: 'Budget C',
        passwordHash: 'not-a-real-hash',
      },
    });

    const result = await listBudgetsForUser('user-budget-c');
    expect(result).toEqual([]);

    await db.user.delete({ where: { id: 'user-budget-c' } });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // createBudgetForUser
  // ───────────────────────────────────────────────────────────────────────────

  it.each([CATEGORY_FOREIGN, CATEGORY_FOREIGN_SYSTEM, 'cat-budget-missing'])(
    'un lote con categoría inválida/ajena (%s) → invalid_category y 0 presupuestos/items',
    async (categoryId) => {
      const beforeBudgets = await db.budget.count({ where: { userId: USER_A } });
      const beforeItems = await db.budgetItem.count({
        where: { budget: { userId: USER_A } },
      });

      const result = await createBudgetForUser(USER_A, {
        name: 'Lote que debe abortar',
        items: [
          { categoryId: CATEGORY_A, plannedAmount: 100 },
          { categoryId, plannedAmount: 200 },
        ],
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('se esperaba un error');
      expect(result.code).toBe('invalid_category');
      expect(result.message).toBe('Category not found or not available for this user');
      expect(await db.budget.count({ where: { userId: USER_A } })).toBe(beforeBudgets);
      expect(
        await db.budgetItem.count({ where: { budget: { userId: USER_A } } })
      ).toBe(beforeItems);
    }
  );

  it('crea un lote válido con categorías propias y GLOBALES, conservando fechas e items', async () => {
    const result = await createBudgetForUser(USER_A, {
      name: 'Presupuesto anual válido',
      period: 'yearly',
      startDate: '2026-01-01T00:00:00.000Z',
      endDate: '2026-12-31T00:00:00.000Z',
      items: [
        { categoryId: CATEGORY_A, plannedAmount: 300, alertThresholdPct: 75 },
        { categoryId: CATEGORY_SYSTEM, plannedAmount: 150 },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');

    expect(result.budget.userId).toBe(USER_A);
    expect(result.budget.name).toBe('Presupuesto anual válido');
    expect(result.budget.period).toBe('yearly');
    expect(result.budget.startDate.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(result.budget.endDate.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(result.budget.items).toHaveLength(2);
    expect(result.budget.items.map((item) => item.categoryId).sort()).toEqual(
      [CATEGORY_A, CATEGORY_SYSTEM].sort()
    );

    const ownItem = result.budget.items.find((item) => item.categoryId === CATEGORY_A);
    const globalItem = result.budget.items.find(
      (item) => item.categoryId === CATEGORY_SYSTEM
    );
    expect(ownItem?.plannedAmount).toBe(300);
    expect(ownItem?.alertThresholdPct).toBe(75);
    expect(globalItem?.plannedAmount).toBe(150);
    expect(globalItem?.alertThresholdPct).toBe(80);
    expect(globalItem?.category.userId).toBeNull();
    expect(globalItem?.category.isSystem).toBe(true);

    await db.budget.delete({ where: { id: result.budget.id } });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // updateBudgetItemForUser
  // ───────────────────────────────────────────────────────────────────────────

  it('actualiza la partida propia (plannedAmount + umbral)', async () => {
    const result = await updateBudgetItemForUser(USER_A, BUDGET_A, ITEM_A, {
      plannedAmount: 550,
      alertThresholdPct: 90,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');

    const row = await db.budgetItem.findUnique({ where: { id: ITEM_A } });
    expect(row!.plannedAmount).toBe(550);
    expect(row!.alertThresholdPct).toBe(90);
  });

  it('una partida de OTRO usuario → not_found y 0 escrituras', async () => {
    const before = await db.budgetItem.findUnique({ where: { id: ITEM_B } });

    const result = await updateBudgetItemForUser(USER_A, BUDGET_B, ITEM_B, {
      plannedAmount: 999,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');
    expect(result.resource).toBe('budget');

    const after = await db.budgetItem.findUnique({ where: { id: ITEM_B } });
    expect(after!.plannedAmount).toBe(before!.plannedAmount);
  });

  it('una partida que no pertenece al presupuesto → not_found (resource item) y 0 escrituras', async () => {
    const before = await db.budgetItem.findUnique({ where: { id: ITEM_A } });

    const result = await updateBudgetItemForUser(USER_A, BUDGET_A, ITEM_B, {
      plannedAmount: 999,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');
    expect(result.resource).toBe('item');

    const after = await db.budgetItem.findUnique({ where: { id: ITEM_A } });
    expect(after!.plannedAmount).toBe(before!.plannedAmount);
  });

  it('un `plannedAmount` inválido → invalid_amount y 0 escrituras (nunca NaN)', async () => {
    const before = await db.budgetItem.findUnique({ where: { id: ITEM_A } });

    const nan = await updateBudgetItemForUser(USER_A, BUDGET_A, ITEM_A, {
      plannedAmount: Number.NaN,
    });
    expect(nan.ok).toBe(false);
    if (nan.ok) throw new Error('se esperaba un error');
    expect(nan.code).toBe('invalid_amount');

    const negative = await updateBudgetItemForUser(USER_A, BUDGET_A, ITEM_A, {
      plannedAmount: -5,
    });
    expect(negative.ok).toBe(false);
    if (negative.ok) throw new Error('se esperaba un error');
    expect(negative.code).toBe('invalid_amount');

    const after = await db.budgetItem.findUnique({ where: { id: ITEM_A } });
    expect(after!.plannedAmount).toBe(before!.plannedAmount);
    expect(Number.isNaN(after!.plannedAmount)).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // addBudgetItemForUser
  // ───────────────────────────────────────────────────────────────────────────

  it('añade una partida a un presupuesto propio (categoría propia)', async () => {
    const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_A,
      plannedAmount: 250,
      alertThresholdPct: 85,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');

    expect(result.item.budgetId).toBe(BUDGET_A);
    expect(result.item.categoryId).toBe(CATEGORY_A);
    expect(result.item.plannedAmount).toBe(250);
    expect(result.item.alertThresholdPct).toBe(85);
    expect(result.item.category?.id).toBe(CATEGORY_A);

    const row = await db.budgetItem.findUnique({ where: { id: result.item.id } });
    expect(row).not.toBeNull();

    await db.budgetItem.delete({ where: { id: result.item.id } });
  });

  it('acepta una categoría del SISTEMA (isSystem) y aplica el umbral por defecto', async () => {
    const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_SYSTEM,
      plannedAmount: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.item.alertThresholdPct).toBe(80);

    await db.budgetItem.delete({ where: { id: result.item.id } });
  });

  it('un presupuesto de OTRO usuario → not_found y 0 escrituras', async () => {
    const before = await scopedItemCount();

    const result = await addBudgetItemForUser(USER_A, BUDGET_B, {
      categoryId: CATEGORY_A,
      plannedAmount: 300,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');

    expect(await scopedItemCount()).toBe(before);
  });

  it('una categoría ajena (ni propia ni del sistema) → invalid_category y 0 escrituras', async () => {
    const before = await scopedItemCount();

    const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_FOREIGN,
      plannedAmount: 300,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_category');

    expect(await scopedItemCount()).toBe(before);
  });

  it('una isSystem privada de OTRO usuario no pasa → invalid_category y 0 escrituras', async () => {
    const before = await scopedItemCount();

    const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_FOREIGN_SYSTEM,
      plannedAmount: 300,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_category');
    expect(await scopedItemCount()).toBe(before);
  });

  it('un `plannedAmount` inválido (NaN o negativo) → invalid_amount y 0 escrituras', async () => {
    const before = await scopedItemCount();

    const nan = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_A,
      plannedAmount: Number.NaN,
    });
    expect(nan.ok).toBe(false);
    if (nan.ok) throw new Error('se esperaba un error');
    expect(nan.code).toBe('invalid_amount');

    const negative = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_A,
      plannedAmount: -1,
    });
    expect(negative.ok).toBe(false);
    if (negative.ok) throw new Error('se esperaba un error');
    expect(negative.code).toBe('invalid_amount');

    expect(await scopedItemCount()).toBe(before);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // deleteBudgetItemForUser
  // ───────────────────────────────────────────────────────────────────────────

  it('elimina una partida propia y devuelve el snapshot + el recibo de undo', async () => {
    const created = await db.budgetItem.create({
      data: {
        budgetId: BUDGET_A,
        categoryId: CATEGORY_A,
        plannedAmount: 123,
        alertThresholdPct: 70,
      },
    });

    const result = await deleteBudgetItemForUser(USER_A, BUDGET_A, created.id);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.deleted).toEqual({
      id: created.id,
      budgetId: BUDGET_A,
      categoryId: CATEGORY_A,
      plannedAmount: 123,
      alertThresholdPct: 70,
    });
    expect(result.undoReceipt).toBeTruthy();

    expect(await db.budgetItem.findUnique({ where: { id: created.id } })).toBeNull();
  });

  it('eliminar una partida de OTRO usuario → not_found (resource budget) y 0 escrituras', async () => {
    const result = await deleteBudgetItemForUser(USER_A, BUDGET_B, ITEM_B);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');
    expect(result.resource).toBe('budget');

    expect(await db.budgetItem.findUnique({ where: { id: ITEM_B } })).not.toBeNull();
  });

  it('eliminar una partida que no pertenece al presupuesto → not_found (resource item) y 0 escrituras', async () => {
    const result = await deleteBudgetItemForUser(USER_A, BUDGET_A, ITEM_B);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');
    expect(result.resource).toBe('item');

    expect(await db.budgetItem.findUnique({ where: { id: ITEM_B } })).not.toBeNull();
  });
});
