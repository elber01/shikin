import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import {
  addBudgetItemForUser,
  createBudgetForUser,
  deleteBudgetItemForUser,
  listBudgetsForUser,
  updateBudgetForUser,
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
    // Ola 3 · F2: el snapshot de undo gana `currency` (def del schema 'USD').
    expect(result.deleted).toEqual({
      id: created.id,
      budgetId: BUDGET_A,
      categoryId: CATEGORY_A,
      plannedAmount: 123,
      currency: 'USD',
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

  // ───────────────────────────────────────────────────────────────────────────
  // Ola 3 · F2 — moneda de la partida (`BudgetItem.currency`)
  // ───────────────────────────────────────────────────────────────────────────

  it('añade una partida con moneda propia (DOP) y la proyecta en el wire interno', async () => {
    const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_A,
      plannedAmount: 5000,
      currency: 'DOP',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.item.currency).toBe('DOP');

    const row = await db.budgetItem.findUnique({ where: { id: result.item.id } });
    expect(row!.currency).toBe('DOP');

    await db.budgetItem.delete({ where: { id: result.item.id } });
  });

  it('sin moneda la partida toma el default del schema (USD)', async () => {
    const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
      categoryId: CATEGORY_A,
      plannedAmount: 100,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.item.currency).toBe('USD');

    await db.budgetItem.delete({ where: { id: result.item.id } });
  });

  it('una moneda fuera del enum → invalid_currency y 0 escrituras (add)', async () => {
    const before = await scopedItemCount();

    for (const currency of ['XYZ', 'dolares', 'us', '']) {
      const result = await addBudgetItemForUser(USER_A, BUDGET_A, {
        categoryId: CATEGORY_A,
        plannedAmount: 100,
        currency,
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('se esperaba un error');
      expect(result.code).toBe('invalid_currency');
    }

    expect(await scopedItemCount()).toBe(before);
  });

  it('actualiza la moneda de una partida propia', async () => {
    const result = await updateBudgetItemForUser(USER_A, BUDGET_A, ITEM_A, {
      currency: 'EUR',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');

    const row = await db.budgetItem.findUnique({ where: { id: ITEM_A } });
    expect(row!.currency).toBe('EUR');
  });

  it('una moneda inválida en el update → invalid_currency y 0 escrituras', async () => {
    const before = await db.budgetItem.findUnique({ where: { id: ITEM_A } });

    const result = await updateBudgetItemForUser(USER_A, BUDGET_A, ITEM_A, {
      currency: 'XYZ',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_currency');
    expect(result.resource).toBe('item');

    const after = await db.budgetItem.findUnique({ where: { id: ITEM_A } });
    expect(after!.currency).toBe(before!.currency);
  });

  it('el lote de `createBudgetForUser` acepta monedas por item y aborta si alguna es inválida', async () => {
    // Lote inválido: 0 presupuestos, 0 items.
    const beforeBudgets = await db.budget.count({ where: { userId: USER_A } });
    const beforeItems = await db.budgetItem.count({
      where: { budget: { userId: USER_A } },
    });

    const invalid = await createBudgetForUser(USER_A, {
      name: 'Lote con moneda inválida',
      items: [
        { categoryId: CATEGORY_A, plannedAmount: 100, currency: 'DOP' },
        { categoryId: CATEGORY_A, plannedAmount: 200, currency: 'XYZ' },
      ],
    });

    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error('se esperaba un error');
    expect(invalid.code).toBe('invalid_currency');
    expect(await db.budget.count({ where: { userId: USER_A } })).toBe(beforeBudgets);
    expect(
      await db.budgetItem.count({ where: { budget: { userId: USER_A } } })
    ).toBe(beforeItems);

    // Lote válido: las monedas se persisten.
    const valid = await createBudgetForUser(USER_A, {
      name: 'Lote multi-moneda válido',
      items: [
        { categoryId: CATEGORY_A, plannedAmount: 100, currency: 'DOP' },
        { categoryId: CATEGORY_SYSTEM, plannedAmount: 200 },
      ],
    });

    expect(valid.ok).toBe(true);
    if (!valid.ok) throw new Error('se esperaba un éxito');
    const dopItem = valid.budget.items.find((item) => item.currency === 'DOP');
    const usdItem = valid.budget.items.find((item) => item.currency === 'USD');
    expect(dopItem).toBeDefined();
    expect(usdItem).toBeDefined();

    await db.budget.delete({ where: { id: valid.budget.id } });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Ola 3 · F7 — periodo del presupuesto (validación + edición)
  // ───────────────────────────────────────────────────────────────────────────

  it.each([
    ['endDate anterior a startDate', '2026-11-15', '2026-11-01'],
    ['fecha inexistente (30-feb)', '2026-01-01', '2026-02-30'],
    ['fecha inexistente (mes 13)', '2026-01-01', '2026-13-01'],
    ['texto basura', '2026-01-01', 'basura'],
  ])('un periodo inválido (%s) → invalid_period y 0 escrituras', async (_label, startDate, endDate) => {
    const beforeBudgets = await db.budget.count({ where: { userId: USER_A } });
    const beforeItems = await db.budgetItem.count({
      where: { budget: { userId: USER_A } },
    });

    const result = await createBudgetForUser(USER_A, {
      name: 'Periodo inválido',
      startDate,
      endDate,
      items: [{ categoryId: CATEGORY_A, plannedAmount: 100 }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_period');
    expect(await db.budget.count({ where: { userId: USER_A } })).toBe(beforeBudgets);
    expect(
      await db.budgetItem.count({ where: { budget: { userId: USER_A } } })
    ).toBe(beforeItems);
  });

  it('indicar solo un extremo del periodo → invalid_period y 0 escrituras', async () => {
    const beforeBudgets = await db.budget.count({ where: { userId: USER_A } });

    const onlyStart = await createBudgetForUser(USER_A, {
      name: 'Solo inicio',
      startDate: '2027-01-01',
    });
    expect(onlyStart.ok).toBe(false);
    if (onlyStart.ok) throw new Error('se esperaba un error');
    expect(onlyStart.code).toBe('invalid_period');

    const onlyEnd = await createBudgetForUser(USER_A, {
      name: 'Solo fin',
      endDate: '2027-01-31',
    });
    expect(onlyEnd.ok).toBe(false);
    if (onlyEnd.ok) throw new Error('se esperaba un error');
    expect(onlyEnd.code).toBe('invalid_period');

    expect(await db.budget.count({ where: { userId: USER_A } })).toBe(beforeBudgets);
  });

  it('sin fechas el presupuesto toma el mes actual (comportamiento de hoy, intacto)', async () => {
    const result = await createBudgetForUser(USER_A, {
      name: 'Presupuesto sin fechas',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');

    const now = new Date();
    const expectedStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const expectedEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    expect(result.budget.startDate.getTime()).toBe(expectedStart.getTime());
    expect(result.budget.endDate.getTime()).toBe(expectedEnd.getTime());

    await db.budget.delete({ where: { id: result.budget.id } });
  });

  it('acepta un periodo multi-mes válido (ISO con hora, como lo envía la UI)', async () => {
    const result = await createBudgetForUser(USER_A, {
      name: 'Trimestre Q1 2027',
      startDate: '2027-01-01T00:00:00.000Z',
      endDate: '2027-03-31T00:00:00.000Z',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.budget.startDate.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(result.budget.endDate.toISOString()).toBe('2027-03-31T00:00:00.000Z');

    await db.budget.delete({ where: { id: result.budget.id } });
  });

  it('updateBudgetForUser actualiza nombre y periodo del presupuesto propio', async () => {
    const result = await updateBudgetForUser(USER_A, BUDGET_A, {
      name: 'Presupuesto A editado',
      startDate: '2026-12-01',
      endDate: '2027-02-28',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.budget.name).toBe('Presupuesto A editado');
    expect(result.budget.items.map((item) => item.id)).toContain(ITEM_A);

    // Restaurar el fixture para los tests siguientes.
    await updateBudgetForUser(USER_A, BUDGET_A, {
      name: 'Presupuesto A',
      startDate: '2026-11-01T12:00:00.000',
      endDate: '2026-11-30T12:00:00.000',
    });
  });

  it('updateBudgetForUser con periodo incoherente → invalid_period y la fila intacta', async () => {
    const before = await db.budget.findFirst({ where: { id: BUDGET_A } });

    const result = await updateBudgetForUser(USER_A, BUDGET_A, {
      startDate: '2026-11-15',
      endDate: '2026-11-01',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('invalid_period');

    const after = await db.budget.findFirst({ where: { id: BUDGET_A } });
    expect(after!.startDate.getTime()).toBe(before!.startDate.getTime());
    expect(after!.endDate.getTime()).toBe(before!.endDate.getTime());
  });

  it('updateBudgetForUser de un presupuesto ajeno → not_found y 0 escrituras', async () => {
    const before = await db.budget.findFirst({ where: { id: BUDGET_B } });

    const result = await updateBudgetForUser(USER_A, BUDGET_B, {
      name: 'Robo de presupuesto',
      startDate: '2027-01-01',
      endDate: '2027-12-31',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('se esperaba un error');
    expect(result.code).toBe('not_found');

    const after = await db.budget.findFirst({ where: { id: BUDGET_B } });
    expect(after!.name).toBe(before!.name);
    expect(after!.startDate.getTime()).toBe(before!.startDate.getTime());
  });

  it('updateBudgetForUser con patch vacío es un no-op (devuelve la fila sin escribir)', async () => {
    const before = await db.budget.findFirst({ where: { id: BUDGET_A } });

    const result = await updateBudgetForUser(USER_A, BUDGET_A, {});

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.budget.name).toBe(before!.name);

    const after = await db.budget.findFirst({ where: { id: BUDGET_A } });
    expect(after!.startDate.getTime()).toBe(before!.startDate.getTime());
  });

  it('updateBudgetForUser resuelve el periodo contra la fila (patch parcial coherente)', async () => {
    // Solo se mueve el fin: el inicio queda el de la fila (01-nov) ⇒ rango
    // coherente (noviembre completo → febrero).
    const result = await updateBudgetForUser(USER_A, BUDGET_A, {
      endDate: '2027-02-28',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('se esperaba un éxito');
    expect(result.budget.startDate.getMonth()).toBe(10); // noviembre (0-based)
    expect(result.budget.endDate.getMonth()).toBe(1); // febrero

    // Restaurar el fixture.
    await updateBudgetForUser(USER_A, BUDGET_A, {
      startDate: '2026-11-01T12:00:00.000',
      endDate: '2026-11-30T12:00:00.000',
    });
  });
});
