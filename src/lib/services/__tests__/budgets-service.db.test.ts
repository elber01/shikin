import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import {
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
 */

const USER_A = 'user-budget-a';
const USER_B = 'user-budget-b';

const BUDGET_A = 'budget-a';
const ITEM_A = 'item-a';
const BUDGET_B = 'budget-b';
const ITEM_B = 'item-b';

const CATEGORY_A = 'cat-budget-a';

describe('budgets-service — listado y actualización de partidas', () => {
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
          create: {
            id: ITEM_B,
            categoryId: CATEGORY_A,
            plannedAmount: 100,
            alertThresholdPct: 50,
          },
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
});
