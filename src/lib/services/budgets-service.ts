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
import { isCurrencyCode } from '@/lib/finzen/domain';
import { extractCalendarDate } from '@/lib/finzen/budget-period';
import { toLocalDateString } from '@/lib/finzen/date-utils';
import type { BudgetItemUndoSnapshot } from '@/lib/finzen/undo';
import { isCategoryAvailableToUser } from '@/lib/services/reference-ownership-core';
import {
  findAvailableCategoryForUser,
  listAvailableCategoriesForUser,
} from '@/lib/services/reference-ownership';
import { issueUndoReceipt } from '@/lib/services/undo-receipt';

export type BudgetItemErrorCode =
  | 'not_found'
  | 'invalid_category'
  | 'invalid_amount'
  // Ola 3 · F2: `currency` de la partida fuera del enum cerrado
  // (`docs/specs/budgets.md` §4 — el lock v1 no aplica: código interno).
  | 'invalid_currency';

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
  /** Ola 3 · F2: moneda del planificado (enum cerrado; def `USD`). */
  currency: string;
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
  /**
   * Ola 3 · F2: moneda del planificado (enum cerrado `USD|DOP|EUR|USDT|BTC`).
   * Ausente ⇒ default del schema (`USD`). Inválida ⇒ `invalid_currency`.
   */
  currency?: string;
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
  | {
      ok: false;
      code: 'invalid_category' | 'invalid_currency' | 'invalid_period';
      message: string;
    };

/**
 * Crea un presupuesto y sus partidas preservando el contrato interno.
 * Todas las categorías y monedas se validan antes de la única escritura: una
 * referencia inexistente, no disponible para el usuario o una moneda fuera del
 * enum cierra el lote completo (`0 escrituras`, misma disciplina que
 * `docs/specs/security-hardening.md`). El periodo (Ola 3 · F7) se valida igual
 * antes de escribir: fechas reales y `endDate >= startDate`.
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

    // Ola 3 · F2: moneda del planificado — enum cerrado con el guard
    // canónico; inválida aborta el lote ANTES de cualquier escritura.
    if (items.some((item) => item.currency !== undefined && !isCurrencyCode(item.currency))) {
      return {
        ok: false,
        code: 'invalid_currency',
        message: 'currency must be one of USD, DOP, EUR, USDT, BTC',
      };
    }
  }

  // Periodo (Ola 3 · F7): sin fechas ⇒ mes natural actual (comportamiento de
  // hoy, intacto). Con AL MENOS un extremo ⇒ se exigen AMBOS, fechas reales
  // (`YYYY-MM-DD` o ISO con hora) y `endDate >= startDate`: nunca se inventa
  // la mitad que falta ni se guarda un rango incoherente.
  const now = new Date();
  const startInput = input.startDate;
  const endInput = input.endDate;
  let start: Date;
  let end: Date;
  if (startInput === undefined && endInput === undefined) {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  } else {
    if (startInput === undefined || endInput === undefined) {
      return {
        ok: false,
        code: 'invalid_period',
        message: 'startDate and endDate must be provided together',
      };
    }
    const startCal = extractCalendarDate(startInput);
    const endCal = extractCalendarDate(endInput);
    if (startCal === null || endCal === null || endCal < startCal) {
      return {
        ok: false,
        code: 'invalid_period',
        message: 'Budget period must be valid dates with endDate >= startDate',
      };
    }
    start = new Date(startInput);
    end = new Date(endInput);
  }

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
              // Ola 3 · F2: `undefined` ⇒ default del schema (`USD`).
              currency: item.currency,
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

  // 3b. Currency (Ola 3 · F2) — enum cerrado con el guard canónico
  // (`isCurrencyCode`); inválida ⇒ 422 y 0 escrituras. Ausente ⇒ default del
  // schema (`USD`).
  if (item.currency !== undefined && !isCurrencyCode(item.currency)) {
    return {
      ok: false,
      code: 'invalid_currency',
      message: 'currency must be one of USD, DOP, EUR, USDT, BTC',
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
      // `undefined` ⇒ default del schema (`USD`).
      currency: item.currency,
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
      currency: created.currency,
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
  /** Ola 3 · F2: moneda del planificado (enum cerrado; inválida ⇒ `invalid_currency`). */
  currency?: string;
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

  const data: {
    plannedAmount?: number;
    alertThresholdPct?: number;
    currency?: string;
  } = {};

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

  // Ola 3 · F2: moneda del planificado — enum cerrado con el guard canónico;
  // inválida ⇒ 422 y 0 escrituras.
  if (input.currency !== undefined) {
    if (!isCurrencyCode(input.currency)) {
      return {
        ok: false,
        code: 'invalid_currency',
        message: 'currency must be one of USD, DOP, EUR, USDT, BTC',
        resource: 'item',
      };
    }
    data.currency = input.currency;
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
    // Ola 3 · F2: el snapshot gana `currency` ⇒ el hash del recibo HMAC
    // cambia de shape (recibos de partida en vuelo desde un deploy anterior
    // fallan — ventana de 10 s; documentado en `docs/specs/undo.md`).
    // El snapshot exige `CurrencyCode`: la fila siempre trae una moneda
    // válida (el servicio valida al escribir; el default del schema es
    // `USD`), pero el guard mantiene el tipo honesto sin casts.
    currency: isCurrencyCode(item.currency) ? item.currency : 'USD',
    alertThresholdPct: item.alertThresholdPct,
  };

  const undoReceipt = issueUndoReceipt(userId, 'budget_item', item.id, deleted);

  await db.budgetItem.delete({ where: { id: item.id } });

  return { ok: true, deleted, undoReceipt };
}

/** Opciones de la actualización de un presupuesto (Ola 3 · F7). */
export interface UpdateBudgetInput {
  name?: string;
  startDate?: string;
  endDate?: string;
}

export type UpdateBudgetResult =
  | { ok: true; budget: BudgetWithItems }
  | { ok: false; code: 'not_found' | 'invalid_period'; message: string };

/**
 * Actualiza el nombre y/o el periodo de un presupuesto propio (Ola 3 · F7).
 *
 * El periodo se RESUELVE contra la fila (lo indicado manda; lo ausente se
 * conserva) y se valida el rango final: fechas reales y `endDate >=
 * startDate` ⇒ `invalid_period` (422) con 0 escrituras. Un patch vacío es un
 * no-op que devuelve la fila intacta.
 */
export async function updateBudgetForUser(
  userId: string,
  budgetId: string,
  input: UpdateBudgetInput
): Promise<UpdateBudgetResult> {
  const existing = await db.budget.findFirst({
    where: { id: budgetId, userId },
    select: { id: true, startDate: true, endDate: true },
  });
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Budget not found or not owned by your user',
    };
  }

  // Periodo resuelto: lo indicado en el patch manda; el resto viene de la fila.
  const startCal =
    input.startDate !== undefined
      ? extractCalendarDate(input.startDate)
      : toLocalDateString(existing.startDate);
  const endCal =
    input.endDate !== undefined
      ? extractCalendarDate(input.endDate)
      : toLocalDateString(existing.endDate);
  if (startCal === null || endCal === null || endCal < startCal) {
    return {
      ok: false,
      code: 'invalid_period',
      message: 'Budget period must be valid dates with endDate >= startDate',
    };
  }

  const data: { name?: string; startDate?: Date; endDate?: Date } = {};

  // Nombre: sólo se toca si llega una cadena no vacía (un vacío es un no-op,
  // no se inventa un nombre por defecto en la edición).
  if (typeof input.name === 'string' && input.name.trim().length > 0) {
    data.name = input.name.trim();
  }
  if (input.startDate !== undefined) {
    data.startDate = new Date(input.startDate);
  }
  if (input.endDate !== undefined) {
    data.endDate = new Date(input.endDate);
  }

  if (Object.keys(data).length === 0) {
    // Patch vacío ⇒ no-op: se devuelve la fila sin escribir.
    const unchanged = await db.budget.findFirst({
      where: { id: existing.id },
      include: { items: { include: { category: true } } },
    });
    return unchanged
      ? { ok: true, budget: unchanged }
      : {
          ok: false,
          code: 'not_found',
          message: 'Budget not found or not owned by your user',
        };
  }

  const budget = await db.budget.update({
    where: { id: existing.id },
    data,
    include: { items: { include: { category: true } } },
  });

  return { ok: true, budget };
}
