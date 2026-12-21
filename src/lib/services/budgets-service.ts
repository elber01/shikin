/**
 * Budgets service — business rules for budget lines.
 *
 * The internal UI needs to add a line to a budget that ALREADY exists
 * (`POST /api/budgets/:budgetId/items`). That mutation used to live nowhere:
 * the store faked it with a temporary id and the line vanished on reload.
 * The rules live here so the route handler stays a thin adapter.
 */

import { db } from '@/lib/db';
import type { BudgetItem, Prisma } from '@prisma/client';
import type { BudgetItemUndoSnapshot } from '@/lib/finzen/undo';
import { isCategoryAvailableToUser } from '@/lib/services/reference-ownership-core';
import {
  findAvailableCategoryForUser,
  listAvailableCategoriesForUser,
} from '@/lib/services/reference-ownership';
import { issueUndoReceipt } from '@/lib/services/undo-receipt';

export type BudgetItemErrorCode = 'not_found' | 'invalid_category' | 'invalid_amount';

export interface BudgetItemCategory {
  id: string;
  name: string;
  nameEs: string | null;
  nameEn: string | null;
  icon: string | null;
  color: string | null;
  direction: string;
  isSystem: boolean;
  sortOrder: number;
}

/** Misma forma que devuelve `GET /api/budgets` (items con su categoría). */
export interface BudgetItemPublic {
  id: string;
  budgetId: string;
  categoryId: string;
  plannedAmount: number;
  alertThresholdPct: number;
  category: BudgetItemCategory | null;
}

export type AddBudgetItemResult =
  | { ok: true; item: BudgetItemPublic }
  | { ok: false; code: BudgetItemErrorCode; message: string };

export type DeleteBudgetItemResult =
  | { ok: true; deleted: BudgetItemUndoSnapshot; undoReceipt: string }
  | {
      ok: false;
      code: 'not_found';
      message: string;
      resource: 'budget' | 'item';
    };

export interface AddBudgetItemInput {
  categoryId: string;
  plannedAmount: number;
  alertThresholdPct?: number;
}

export interface CreateBudgetInput {
  name?: string;
  period?: string;
  startDate?: string;
  endDate?: string;
  items?: AddBudgetItemInput[];
}

export type BudgetWithItems = Prisma.BudgetGetPayload<{
  include: { items: { include: { category: true } } };
}>;

export type CreateBudgetResult =
  | { ok: true; budget: BudgetWithItems }
  | { ok: false; code: 'invalid_category'; message: string };

/**
 * Crea un presupuesto y sus partidas preservando el contrato interno.
 * Todas las categorías se validan antes de la única escritura: una referencia
 * inexistente o no disponible para el usuario aborta el lote completo.
 */
export async function createBudgetForUser(
  userId: string,
  input: CreateBudgetInput
): Promise<CreateBudgetResult> {
  const items = input.items;

  if (items && items.length > 0) {
    const categoryIds = items.map((item) => item.categoryId);
    if (categoryIds.some((id) => typeof id !== 'string' || id.length === 0)) {
      return {
        ok: false,
        code: 'invalid_category',
        message: 'Category not found or not available for this user',
      };
    }

    const categories = await listAvailableCategoriesForUser({ ids: categoryIds, userId });
    const availableCategoryIds = new Set(categories.map((category) => category.id));
    if (categoryIds.some((id) => !availableCategoryIds.has(id))) {
      return {
        ok: false,
        code: 'invalid_category',
        message: 'Category not found or not available for this user',
      };
    }
  }

  const now = new Date();
  const start = input.startDate
    ? new Date(input.startDate)
    : new Date(now.getFullYear(), now.getMonth(), 1);
  const end = input.endDate
    ? new Date(input.endDate)
    : new Date(now.getFullYear(), now.getMonth() + 1, 0);

  // El nombre automático conserva el idioma preferido del usuario.
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { preferredLang: true },
  });
  const monthLocale = user?.preferredLang === 'en' ? 'en-US' : 'es-DO';

  const budget = await db.budget.create({
    data: {
      userId,
      name:
        input.name ||
        `${now.toLocaleString(monthLocale, { month: 'long' })} ${now.getFullYear()}`,
      period: input.period || 'monthly',
      startDate: start,
      endDate: end,
      items: items
        ? {
            create: items.map((item) => ({
              categoryId: item.categoryId,
              plannedAmount: Number(item.plannedAmount),
              alertThresholdPct: item.alertThresholdPct || 80,
            })),
          }
        : undefined,
    },
    include: { items: { include: { category: true } } },
  });

  return { ok: true, budget };
}

export async function addBudgetItemForUser(
  userId: string,
  budgetId: string,
  item: AddBudgetItemInput
): Promise<AddBudgetItemResult> {
  // 1. Ownership — the budget must belong to the user (404 otherwise).
  const budget = await db.budget.findFirst({
    where: { id: budgetId, userId },
    select: { id: true },
  });
  if (!budget) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Budget not found or not owned by your user',
    };
  }

  // 2. Category — own or GLOBAL system (`userId: null` AND `isSystem: true`).
  const category = await findAvailableCategoryForUser({
    id: item.categoryId,
    userId,
  });
  if (!category) {
    return {
      ok: false,
      code: 'invalid_category',
      message: 'Category not found or not available for this user',
    };
  }

  // 3. Amount — finite and not negative.
  const plannedAmount = Number(item.plannedAmount);
  if (!Number.isFinite(plannedAmount) || plannedAmount < 0) {
    return {
      ok: false,
      code: 'invalid_amount',
      message: 'plannedAmount must be a finite number greater than or equal to 0',
    };
  }

  // 4. Threshold — clamped to 1..100 (default 80, same as the PATCH route).
  const threshold = Math.min(
    100,
    Math.max(1, Math.round(Number(item.alertThresholdPct ?? 80)) || 80)
  );

  const created = await db.budgetItem.create({
    data: {
      budgetId: budget.id,
      categoryId: category.id,
      plannedAmount,
      alertThresholdPct: threshold,
    },
    include: { category: true },
  });

  return {
    ok: true,
    item: {
      id: created.id,
      budgetId: created.budgetId,
      categoryId: created.categoryId,
      plannedAmount: created.plannedAmount,
      alertThresholdPct: created.alertThresholdPct,
      category: {
        id: created.category.id,
        name: created.category.name,
        nameEs: created.category.nameEs,
        nameEn: created.category.nameEn,
        icon: created.category.icon,
        color: created.category.color,
        direction: created.category.direction,
        isSystem: created.category.isSystem,
        sortOrder: created.category.sortOrder,
      },
    },
  };
}

/**
 * Lista los presupuestos del usuario (con sus partidas y categorías).
 * Una partida histórica cuya categoría ya no esté disponible se excluye: sus
 * metadatos nunca se proyectan y las partidas propias/globales conservan la
 * misma forma que devolvía `GET /api/budgets` antes de la Fase 1.
 */
export async function listBudgetsForUser(userId: string) {
  const budgets = await db.budget.findMany({
    where: { userId },
    include: { items: { include: { category: true } } },
    orderBy: { createdAt: 'desc' },
  });

  return budgets.map((budget) => ({
    ...budget,
    items: budget.items.filter((item) =>
      isCategoryAvailableToUser(item.category, userId)
    ),
  }));
}

/** Opciones de la actualización de una partida. */
export interface UpdateBudgetItemInput {
  plannedAmount?: number;
  alertThresholdPct?: number;
}

export type UpdateBudgetItemResult =
  | { ok: true; item: BudgetItem }
  | { ok: false; code: BudgetItemErrorCode; message: string; resource: 'budget' | 'item' };

/**
 * Actualiza una partida de presupuesto del usuario.
 *
 * Ownership primero (presupuesto + partida). `plannedAmount` se valida
 * (finito y ≥ 0) para NO escribir `NaN` en la base de datos.
 */
export async function updateBudgetItemForUser(
  userId: string,
  budgetId: string,
  itemId: string,
  input: UpdateBudgetItemInput
): Promise<UpdateBudgetItemResult> {
  const budget = await db.budget.findFirst({
    where: { id: budgetId, userId },
    select: { id: true },
  });
  if (!budget) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Budget not found or not owned by your user',
      resource: 'budget',
    };
  }

  const item = await db.budgetItem.findFirst({
    where: { id: itemId, budgetId },
  });
  if (!item) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Budget item not found',
      resource: 'item',
    };
  }

  const data: { plannedAmount?: number; alertThresholdPct?: number } = {};

  if (input.plannedAmount !== undefined) {
    const plannedAmount = Number(input.plannedAmount);
    if (!Number.isFinite(plannedAmount) || plannedAmount < 0) {
      return {
        ok: false,
        code: 'invalid_amount',
        message: 'plannedAmount must be a finite number greater than or equal to 0',
        resource: 'item',
      };
    }
    data.plannedAmount = plannedAmount;
  }

  if (input.alertThresholdPct !== undefined) {
    data.alertThresholdPct = Math.min(
      100,
      Math.max(1, parseInt(String(input.alertThresholdPct), 10) || 80)
    );
  }

  const updated = await db.budgetItem.update({
    where: { id: item.id },
    data,
  });

  return { ok: true, item: updated };
}

/**
 * Elimina una partida de un presupuesto propio y devuelve el snapshot que
 * permite restaurarla con su ID original.
 */
export async function deleteBudgetItemForUser(
  userId: string,
  budgetId: string,
  itemId: string
): Promise<DeleteBudgetItemResult> {
  const budget = await db.budget.findFirst({
    where: { id: budgetId, userId },
    select: { id: true },
  });
  if (!budget) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Budget not found or not owned by your user',
      resource: 'budget',
    };
  }

  const item = await db.budgetItem.findFirst({
    where: { id: itemId, budgetId },
  });
  if (!item) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Budget item not found',
      resource: 'item',
    };
  }

  const deleted: BudgetItemUndoSnapshot = {
    id: item.id,
    budgetId: item.budgetId,
    categoryId: item.categoryId,
    plannedAmount: item.plannedAmount,
    alertThresholdPct: item.alertThresholdPct,
  };

  const undoReceipt = issueUndoReceipt(userId, 'budget_item', item.id, deleted);

  await db.budgetItem.delete({ where: { id: item.id } });

  return { ok: true, deleted, undoReceipt };
}
