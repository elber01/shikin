import { db } from '@/lib/db';
import type { CurrencyCode } from '@/lib/finzen/currency';
import {
  getDefaultExpenseAccount,
  resolveAccountFromPayload,
  resolveCategoryByName,
} from '@/lib/finzen/v1-helpers';
import type { TransactionUndoSnapshot } from '@/lib/finzen/undo';
import { validateDoubleEntry } from '@/lib/services/double-entry';
import { issueUndoReceipt } from '@/lib/services/undo-receipt';

const TRANSACTION_TYPES = ['income', 'expense', 'transfer', 'adjustment'] as const;
const CURRENCY_CODES = ['USD', 'DOP', 'EUR', 'USDT', 'BTC'] as const;

export type DeleteTransactionErrorCode = 'not_found' | 'invalid_transaction';

export type DeleteTransactionResult =
  | { ok: true; deleted: TransactionUndoSnapshot; undoReceipt: string }
  | { ok: false; code: DeleteTransactionErrorCode; message: string };

// ─────────────────────────────────────────────────────────────────────────────
// Fase 1 — capa de servicios de transacciones (v1 + legacy)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Códigos de error que la CAPA DE SERVICIOS puede devolver. El adaptador HTTP
 * los traduce a status + body v1 (`{ success: false, error, message }`).
 * Todos son snake_case (contrato v1 congelado).
 */
export type ApiTransactionErrorCode =
  | 'invalid_amount'
  | 'invalid_currency'
  | 'invalid_date'
  | 'account_not_found'
  | 'no_account'
  | 'not_found';

export type LegacyTransactionErrorCode =
  | 'invalid_payload'
  | 'invalid_amount'
  | 'invalid_transaction'
  | 'internal_error';

export type TransactionServiceErrorCode = ApiTransactionErrorCode | LegacyTransactionErrorCode;

/** Fallo del servicio (unión discriminada). */
export type TransactionServiceFailure = {
  ok: false;
  code: TransactionServiceErrorCode;
  message: string;
  /** Nombre del campo del payload que provocó el error (si aplica). */
  field?: string;
};

/** Fallo del servicio en las rutas v1 (subconjunto del contrato v1). */
export type ApiTransactionFailure = {
  ok: false;
  code: ApiTransactionErrorCode;
  message: string;
  field?: string;
};

/** Fallo del servicio en la ruta legacy (contrato legacy). */
export type LegacyTransactionFailure = {
  ok: false;
  code: LegacyTransactionErrorCode;
  message: string;
};

/** Payload accepted por el registro de gastos/ingresos (API v1). */
export interface RecordTransactionPayload {
  amount?: unknown;
  currency?: unknown;
  category?: unknown;
  merchant?: unknown;
  description?: unknown;
  date?: unknown;
  account_id?: unknown;
  accountId?: unknown;
  account?: unknown;
}

/** Cuenta resuelta (forma pública). */
export interface ResolvedAccount {
  id: string;
  name: string;
  currency: string;
}

/** Shape público de un gasto/ingreso (el que ve la API v1). */
export interface ApiTransactionShape {
  id: string;
  amount: number;
  currency: string;
  category: string | null;
  merchant: string | null;
  description: string | null;
  date: string;
  account: ResolvedAccount | null;
  account_source: string | null;
}

/**
 * Shape público de la EDICIÓN (API v1). NO lleva `merchant` ni
 * `account_source`: el contrato PATCH está congelado.
 */
export interface ApiTransactionUpdateShape {
  id: string;
  amount: number;
  currency: string;
  category: string | null;
  description: string | null;
  date: string;
  account: ResolvedAccount | null;
}

export type RecordTransactionResult =
  | { ok: true; id: string; transaction: ApiTransactionShape }
  | ApiTransactionFailure;

export type UpdateTransactionResult =
  | { ok: true; id: string; transaction: ApiTransactionUpdateShape }
  | ApiTransactionFailure;

export type DeleteApiTransactionResult =
  | { ok: true; id: string; deleted: true }
  | ApiTransactionFailure;

/**
 * Modo del listado:
 * - `expense` → SOLO gastos (query de gastos; no lanza la de ingresos).
 * - `income`  → SOLO ingresos (query de ingresos; no lanza la de gastos).
 * - `both`    → gastos + ingresos (los dos listados v1).
 * - `legacy`  → SOLO el listado histórico (`transactions`).
 * - `all`     → los tres (uso interno/tests).
 */
export type ListTransactionsMode = 'expense' | 'income' | 'both' | 'legacy' | 'all';

/** Filtros de listado (v1 y legacy). */
export interface ListTransactionsFilters {
  limit?: number;
  /** Qué listados se necesitan (por defecto `both`: los dos v1). */
  mode?: ListTransactionsMode;
  /** `YYYY-MM` (v1). */
  month?: string | null;
  /** `income|expense|transfer|adjustment` (legacy). */
  type?: string | null;
  categoryId?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  search?: string | null;
}

export interface LegacyTransactionShape {
  id: string;
  type: string;
  amount: number;
  currency: string;
  description: string | null;
  date: string;
  categoryId: string | null;
  category: { name: string; nameEs: string | null; icon: string | null; color: string | null } | null;
  tags: string[];
  importSource: string | null;
}

export interface ApiTransactionListItem {
  id: string;
  amount: number;
  currency: string;
  category: string | null;
  description: string | null;
  date: string;
  account: ResolvedAccount | null;
}

export interface ListTransactionsResult {
  expenses: ApiTransactionListItem[];
  incomes: ApiTransactionListItem[];
  transactions: LegacyTransactionShape[];
}

function isTransactionType(value: string): value is TransactionUndoSnapshot['type'] {
  return TRANSACTION_TYPES.includes(value as TransactionUndoSnapshot['type']);
}

function isCurrencyCode(value: string): value is CurrencyCode {
  return CURRENCY_CODES.includes(value as CurrencyCode);
}

/**
 * Elimina una transacción del usuario y devuelve el snapshot autoritativo
 * necesario para deshacer el borrado sin perder su ID ni sus campos.
 *
 * ESTE es el camino de undo de la UI (no el DELETE de la API v1): por eso
 * devuelve el snapshot + el recibo firmado.
 */
export async function deleteTransactionForUser(
  userId: string,
  id: string
): Promise<DeleteTransactionResult> {
  const existing = await db.transaction.findFirst({
    where: { id, userId },
  });

  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Transaction not found or not owned by your user',
    };
  }

  if (!isTransactionType(existing.type) || !isCurrencyCode(existing.currency)) {
    return {
      ok: false,
      code: 'invalid_transaction',
      message: 'The transaction contains unsupported legacy values',
    };
  }

  const deleted: TransactionUndoSnapshot = {
    id: existing.id,
    type: existing.type,
    amount: existing.amount,
    currency: existing.currency,
    fromAccountId: existing.fromAccountId,
    toAccountId: existing.toAccountId,
    categoryId: existing.categoryId,
    description: existing.description,
    occurredOn: existing.occurredOn.toISOString(),
    tags: existing.tags,
    importSource: existing.importSource,
    createdAt: existing.createdAt.toISOString(),
    updatedAt: existing.updatedAt.toISOString(),
  };

  const undoReceipt = issueUndoReceipt(
    userId,
    'transaction',
    existing.id,
    deleted
  );

  await db.transaction.delete({ where: { id: existing.id } });

  return { ok: true, deleted, undoReceipt };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de validación (reglas preservadas de los handlers v1)
// ─────────────────────────────────────────────────────────────────────────────

/** `amount` → número positivo (> 0). NaN o `<= 0` → `invalid_amount`. */
function parseAmount(raw: unknown): { ok: true; amount: number } | { ok: false; message: string } {
  const numAmount = Number(raw);
  if (raw === undefined || raw === null || Number.isNaN(numAmount) || numAmount <= 0) {
    return {
      ok: false,
      message: 'amount is required and must be a positive number',
    };
  }
  return { ok: true, amount: numAmount };
}

/**
 * `currency`: `DOP`|`USD` (case-insensitive) o `DOP` por defecto.
 * COMPORTAMIENTO HISTÓRICO: una moneda inválida NO es un error (se coerce a
 * `DOP`). No se corrige en esta fase (deuda documentada).
 */
function parseCurrency(raw: unknown): string {
  return typeof raw === 'string' && ['DOP', 'USD'].includes(raw.toUpperCase())
    ? raw.toUpperCase()
    : 'DOP';
}

/**
 * `date` ISO: `YYYY-MM-DD` → `T12:00:00` (hora local); un ISO con `T` se
 * respeta tal cual; una fecha inválida → `invalid_date`.
 */
function parseDate(raw: unknown): { ok: true; date: Date } | { ok: false; message: string } {
  if (!raw) return { ok: true, date: new Date() };

  let d: Date;
  if (typeof raw === 'string') {
    d = new Date(raw.includes('T') ? raw : `${raw}T12:00:00`);
  } else if (raw instanceof Date) {
    d = new Date(raw.getTime());
  } else if (typeof raw === 'number') {
    d = new Date(raw);
  } else {
    d = new Date(Number.NaN);
  }

  if (Number.isNaN(d.getTime())) {
    return {
      ok: false,
      message: 'date must be an ISO date string (YYYY-MM-DD)',
    };
  }
  return { ok: true, date: d };
}

/** Texto normalizado de un campo libre del payload (vacío si no hay). */
function textOrEmpty(value: unknown): string {
  if (!value) return '';
  return String(value).trim();
}

/**
 * `description` final: `merchant · description` (si ambos), si no solo el que
 * exista, si no el texto por defecto del tipo de operación.
 */
function buildDescription(
  merchant: unknown,
  description: unknown,
  fallback: 'External expense' | 'External income'
): { full: string; merchant: string | null; description: string | null } {
  const merchantStr = textOrEmpty(merchant);
  const descStr = textOrEmpty(description);
  const full = [merchantStr, descStr].filter(Boolean).join(' · ') || merchantStr || descStr || fallback;
  return {
    full,
    merchant: merchantStr || null,
    description: descStr || null,
  };
}

/** Nombre del campo de cuenta explícito que falló (para el mensaje). */
function accountFieldName(payload: {
  account_id?: unknown;
  accountId?: unknown;
  account?: unknown;
}): string {
  if (payload.account_id) return 'account_id';
  if (payload.accountId) return 'accountId';
  return 'account';
}

/** `YYYY-MM-DD` de una fecha (para el shape público). */
function toDateKey(date: Date): string {
  return date.toISOString().split('T')[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// Registro de gastos / ingresos (API v1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Registra un GASTO (API v1).
 *
 * Doble entrada POR CONSTRUCCIÓN: `fromAccountId` = cuenta REAL,
 * `toAccountId` = `x_<categoryId>` (cuenta virtual de la categoría).
 *
 * Preserva EXACTAMENTE el comportamiento del handler `/api/v1/expenses`.
 */
export async function recordExpenseForUser(
  userId: string,
  payload: RecordTransactionPayload
): Promise<RecordTransactionResult> {
  return recordTransactionForUser(userId, payload, 'expense');
}

/**
 * Registra un INGRESO (API v1).
 *
 * Doble entrada POR CONSTRUCCIÓN (espejo del gasto): `fromAccountId` =
 * `x_<categoryId>` (virtual), `toAccountId` = cuenta REAL.
 */
export async function recordIncomeForUser(
  userId: string,
  payload: RecordTransactionPayload
): Promise<RecordTransactionResult> {
  return recordTransactionForUser(userId, payload, 'income');
}

/** Implementación compartida de `recordExpenseForUser` / `recordIncomeForUser`. */
async function recordTransactionForUser(
  userId: string,
  payload: RecordTransactionPayload,
  direction: 'expense' | 'income'
): Promise<RecordTransactionResult> {
  // 1. amount
  const amountResult = parseAmount(payload.amount);
  if (!amountResult.ok) {
    return { ok: false, code: 'invalid_amount', message: amountResult.message };
  }
  const numAmount = amountResult.amount;

  // 2. currency (DOP|USD, default DOP — coerción silenciosa histórica)
  const cur = parseCurrency(payload.currency);

  // 3. description
  const fallback = direction === 'expense' ? 'External expense' : 'External income';
  const desc = buildDescription(payload.merchant, payload.description, fallback);

  // 4. date
  const dateResult = parseDate(payload.date);
  if (!dateResult.ok) {
    return { ok: false, code: 'invalid_date', message: dateResult.message };
  }
  const occurredOn = dateResult.date;

  // 5. Categoría (fuzzy match + autocreación)
  const categoryText = typeof payload.category === 'string' ? payload.category : undefined;
  const cat = await resolveCategoryByName(userId, categoryText, direction);

  // 6. Cuenta — PRIORIDAD: account_id > accountId > account > default.
  //    Una cuenta explícita que no existe → `account_not_found` (sin fallback).
  const { account: resolvedAcc, source } = await resolveAccountFromPayload(userId, {
    account_id: typeof payload.account_id === 'string' ? payload.account_id : undefined,
    accountId: typeof payload.accountId === 'string' ? payload.accountId : undefined,
    account: typeof payload.account === 'string' ? payload.account : undefined,
  });

  let acc = resolvedAcc;
  let usedDefault = false;
  if (!acc && source === null) {
    acc = await getDefaultExpenseAccount(userId, cur);
    usedDefault = true;
  }
  if (!acc) {
    const field = accountFieldName(payload);
    return {
      ok: false,
      code: 'account_not_found',
      message: `The "${field}" you provided doesn't exist or doesn't belong to your user.`,
      field,
    };
  }
  if (!acc && usedDefault) {
    // Rama INALCANZABLE (bug histórico conservado: el `if (!acc)` anterior ya
    // devuelve). Se mantiene para no cambiar el contrato v1 (deuda D8).
    return {
      ok: false,
      code: 'no_account',
      message:
        'No asset account found for this user. Open the app and create a checking account first, or pass the "account_id" field.',
    };
  }

  // 7. Doble entrada por construcción
  const virtualAccountId = cat.id ? `x_${cat.id}` : 'x_undefined';
  const fromAccountId = direction === 'expense' ? acc.id : virtualAccountId;
  const toAccountId = direction === 'expense' ? virtualAccountId : acc.id;

  const tx = await db.transaction.create({
    data: {
      userId,
      type: direction,
      amount: numAmount,
      currency: cur,
      fromAccountId,
      toAccountId,
      categoryId: cat.id,
      description: desc.full,
      occurredOn,
      tags: 'api_v1',
      importSource: 'api_v1',
    },
    include: { category: true },
  });

  return {
    ok: true,
    id: tx.id,
    transaction: {
      id: tx.id,
      amount: tx.amount,
      currency: tx.currency,
      category: tx.category?.nameEs || tx.category?.name || cat.name || null,
      merchant: desc.merchant,
      description: desc.description,
      date: toDateKey(occurredOn),
      account: { id: acc.id, name: acc.name, currency: acc.currency },
      account_source: usedDefault ? 'default' : source,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Edición / borrado (API v1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Edita un GASTO (API v1). Solo toca campos presentes en el payload.
 *
 * Al cambiar la categoría se reescribe el lado virtual (`toAccountId`), para
 * preservar la convención de doble entrada.
 */
export async function updateExpenseForUser(
  userId: string,
  id: string,
  payload: RecordTransactionPayload
): Promise<UpdateTransactionResult> {
  return updateApiTransactionForUser(userId, id, payload, 'expense');
}

/**
 * Edita un INGRESO (API v1). Al cambiar la categoría se reescribe el lado
 * virtual (`fromAccountId`).
 */
export async function updateIncomeForUser(
  userId: string,
  id: string,
  payload: RecordTransactionPayload
): Promise<UpdateTransactionResult> {
  return updateApiTransactionForUser(userId, id, payload, 'income');
}

/** Implementación compartida de la edición v1. */
async function updateApiTransactionForUser(
  userId: string,
  id: string,
  payload: RecordTransactionPayload,
  direction: 'expense' | 'income'
): Promise<UpdateTransactionResult> {
  // 1. Ownership: la fila debe ser del usuario Y del tipo esperado.
  const existing = await db.transaction.findFirst({
    where: { id, userId, type: direction },
    include: { category: true },
  });
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: `${direction === 'expense' ? 'Expense' : 'Income'} not found or not owned by your user`,
    };
  }

  // 2. Datos a actualizar (solo los presentes en el payload).
  const data: Record<string, unknown> = {};

  if (payload.amount !== undefined) {
    const amountResult = parseAmount(payload.amount);
    if (!amountResult.ok) {
      return { ok: false, code: 'invalid_amount', message: 'amount must be a positive number' };
    }
    data.amount = amountResult.amount;
  }

  if (payload.currency !== undefined) {
    if (
      typeof payload.currency !== 'string' ||
      !['DOP', 'USD'].includes(payload.currency.toUpperCase())
    ) {
      return {
        ok: false,
        code: 'invalid_currency',
        message: 'currency must be "DOP" or "USD"',
      };
    }
    data.currency = payload.currency.toUpperCase();
  }

  if (payload.merchant !== undefined || payload.description !== undefined) {
    const fallback = direction === 'expense' ? 'External expense' : 'External income';
    const merchantStr =
      payload.merchant !== undefined
        ? String(payload.merchant).trim()
        : existing.description?.split(' · ')[0] || '';
    const descStr =
      payload.description !== undefined
        ? String(payload.description).trim()
        : existing.description?.split(' · ')[1] || '';
    data.description =
      [merchantStr, descStr].filter(Boolean).join(' · ') || merchantStr || descStr || fallback;
  }

  if (payload.date !== undefined) {
    const dateResult = parseDate(payload.date);
    if (!dateResult.ok) {
      return { ok: false, code: 'invalid_date', message: dateResult.message };
    }
    data.occurredOn = dateResult.date;
  }

  if (payload.category !== undefined) {
    const categoryText = typeof payload.category === 'string' ? payload.category : undefined;
    const cat = await resolveCategoryByName(userId, categoryText, direction);
    data.categoryId = cat.id;
    // Doble entrada: el lado virtual se reescribe con la nueva categoría.
    if (direction === 'expense') data.toAccountId = cat.id ? `x_${cat.id}` : 'x_undefined';
    else data.fromAccountId = cat.id ? `x_${cat.id}` : 'x_undefined';
  }

  if (
    payload.account_id !== undefined ||
    payload.accountId !== undefined ||
    payload.account !== undefined
  ) {
    const { account: resolvedAcc } = await resolveAccountFromPayload(userId, {
      account_id: typeof payload.account_id === 'string' ? payload.account_id : undefined,
      accountId: typeof payload.accountId === 'string' ? payload.accountId : undefined,
      account: typeof payload.account === 'string' ? payload.account : undefined,
    });
    if (!resolvedAcc) {
      const field = accountFieldName(payload);
      return {
        ok: false,
        code: 'account_not_found',
        message: `The "${field}" you provided doesn't exist or doesn't belong to your user.`,
        field,
      };
    }
    if (direction === 'expense') data.fromAccountId = resolvedAcc.id;
    else data.toAccountId = resolvedAcc.id;
  }

  const updated = await db.transaction.update({
    where: { id: existing.id },
    data,
    include: { category: true },
  });

  // Cuenta real de la respuesta (la que NO es virtual).
  const realAccountId = direction === 'expense' ? updated.fromAccountId : updated.toAccountId;
  const acc =
    realAccountId && !realAccountId.startsWith('x_')
      ? await db.account.findFirst({
          where: { id: realAccountId },
          select: { id: true, name: true, currency: true },
        })
      : null;

  return {
    ok: true,
    id: updated.id,
    transaction: {
      id: updated.id,
      amount: updated.amount,
      currency: updated.currency,
      category: updated.category?.nameEs || updated.category?.name || null,
      description: updated.description,
      date: toDateKey(updated.occurredOn),
      account: acc ? { id: acc.id, name: acc.name, currency: acc.currency } : null,
    },
  };
}

/**
 * Borra un gasto/ingreso de la API v1 (físico, sin snapshot de undo: el undo
 * es una capacidad de la UI interna, no del contrato v1).
 */
export async function deleteApiTransactionForUser(
  userId: string,
  id: string,
  direction: 'expense' | 'income'
): Promise<DeleteApiTransactionResult> {
  const existing = await db.transaction.findFirst({
    where: { id, userId, type: direction },
    select: { id: true },
  });
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: `${direction === 'expense' ? 'Expense' : 'Income'} not found or not owned by your user`,
    };
  }

  await db.transaction.delete({ where: { id: existing.id } });

  return { ok: true, id: existing.id, deleted: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Listado (API v1 + legacy)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lista transacciones del usuario.
 *
 * - `GET /api/v1/expenses|incomes` → `expenses` / `incomes` (shape v1).
 * - `GET /api/agent/transactions` → `transactions` (shape legacy).
 */
export async function listTransactionsForUser(
  userId: string,
  filters: ListTransactionsFilters = {}
): Promise<ListTransactionsResult> {
  const limit = filters.limit ?? 50;
  const mode = filters.mode ?? 'both';
  const month = filters.month && /^\d{4}-\d{2}$/.test(filters.month) ? filters.month : null;

  const v1Where: Record<string, unknown> = { userId };
  if (month) {
    const [y, m] = month.split('-').map(Number);
    const start = new Date(y, m - 1, 1, 0, 0, 0, 0);
    const end = new Date(y, m, 1, 0, 0, 0, 0);
    v1Where.occurredOn = { gte: start, lt: end };
  }

  // Cada listado lanza SOLO su query: `GET /api/v1/expenses` no consulta
  // ingresos (ni al revés). El OUTPUT no cambia.
  const wantsExpenses = mode === 'expense' || mode === 'both' || mode === 'all';
  const wantsIncomes = mode === 'income' || mode === 'both' || mode === 'all';
  const wantsLegacy = mode === 'legacy' || mode === 'all';

  const [expenses, incomes] = await Promise.all([
    wantsExpenses
      ? db.transaction.findMany({
          where: { ...v1Where, type: 'expense' },
          orderBy: { occurredOn: 'desc' },
          take: limit,
          include: { category: true },
        })
      : [],
    wantsIncomes
      ? db.transaction.findMany({
          where: { ...v1Where, type: 'income' },
          orderBy: { occurredOn: 'desc' },
          take: limit,
          include: { category: true },
        })
      : [],
  ]);

  // Cuentas reales de ambos listados (expense → fromAccountId, income → toAccountId).
  const accountIds = Array.from(
    new Set(
      [...expenses.map((t) => t.fromAccountId), ...incomes.map((t) => t.toAccountId)].filter(
        (id) => !id.startsWith('x_')
      )
    )
  );
  const accounts = accountIds.length
    ? await db.account.findMany({
        where: { id: { in: accountIds } },
        select: { id: true, name: true, currency: true },
      })
    : [];
  const acctMap = new Map(accounts.map((a) => [a.id, a]));

  const shapeExpense = (t: (typeof expenses)[number]): ApiTransactionListItem => {
    const acct = acctMap.get(t.fromAccountId);
    return {
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      category: t.category?.nameEs || t.category?.name || null,
      description: t.description,
      date: toDateKey(t.occurredOn),
      account: acct ? { id: acct.id, name: acct.name, currency: acct.currency } : null,
    };
  };

  const shapeIncome = (t: (typeof incomes)[number]): ApiTransactionListItem => {
    const acct = acctMap.get(t.toAccountId);
    return {
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      category: t.category?.nameEs || t.category?.name || null,
      description: t.description,
      date: toDateKey(t.occurredOn),
      account: acct ? { id: acct.id, name: acct.name, currency: acct.currency } : null,
    };
  };

  // ── Legacy (`GET /api/agent/transactions`): filtros propios ──
  const legacyWhere: Record<string, unknown> = { userId };
  if (filters.type) legacyWhere.type = filters.type;
  if (filters.categoryId) legacyWhere.categoryId = filters.categoryId;
  if (filters.fromDate || filters.toDate) {
    const occurredOn: Record<string, Date> = {};
    if (filters.fromDate) occurredOn.gte = new Date(filters.fromDate + 'T12:00:00');
    if (filters.toDate) occurredOn.lte = new Date(filters.toDate + 'T23:59:59');
    legacyWhere.occurredOn = occurredOn;
  }
  if (filters.search) legacyWhere.description = { contains: filters.search };

  const legacyTxs = wantsLegacy
    ? await db.transaction.findMany({
        where: legacyWhere,
        include: {
          category: { select: { id: true, name: true, nameEs: true, icon: true, color: true } },
        },
        orderBy: { occurredOn: 'desc' },
        take: limit,
      })
    : [];

  const transactions: LegacyTransactionShape[] = legacyTxs.map((tx) => ({
    id: tx.id,
    type: tx.type,
    amount: tx.amount,
    currency: tx.currency,
    description: tx.description,
    date: toDateKey(tx.occurredOn),
    categoryId: tx.categoryId,
    category: tx.category
      ? {
          name: tx.category.name,
          nameEs: tx.category.nameEs,
          icon: tx.category.icon,
          color: tx.category.color,
        }
      : null,
    tags: tx.tags ? tx.tags.split(',') : [],
    importSource: tx.importSource,
  }));

  return {
    expenses: expenses.map(shapeExpense),
    incomes: incomes.map(shapeIncome),
    transactions,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy `POST /api/agent/transactions` (raw)
// ─────────────────────────────────────────────────────────────────────────────

/** Payload crudo del POST legacy (el agente manda las cuentas explícitas). */
export interface RawTransactionPayload {
  type?: string;
  amount?: number | string;
  currency?: string;
  fromAccountId?: string;
  toAccountId?: string;
  categoryId?: string;
  description?: string;
  date?: string;
  tags?: string[] | string;
}

export type RecordRawTransactionResult =
  | {
      ok: true;
      id: string;
      type: string;
      amount: number;
      currency: string;
      description: string;
      date: string;
      category: { name: string; nameEs: string | null; icon: string | null } | null;
    }
  | LegacyTransactionFailure;

/**
 * Registra una transacción CRUDA (legacy `POST /api/agent/transactions`).
 *
 * El legacy manda `fromAccountId`/`toAccountId` explícitos: el servicio
 * resuelve el destino y **aplica el guard de doble entrada**
 * (`validateDoubleEntry`) — la regla vive en `src/lib/services/double-entry.ts`,
 * nunca en el handler.
 */
export async function recordRawTransactionForUser(
  userId: string,
  payload: RawTransactionPayload
): Promise<RecordRawTransactionResult> {
  // 1. Payload mínimo
  if (!payload.type || payload.amount === undefined || payload.amount === null || !payload.fromAccountId) {
    return {
      ok: false,
      code: 'invalid_payload',
      message: 'type, amount and fromAccountId are required',
    };
  }

  // 2. Amount (positivo).
  //
  //    PREDICADO HISTÓRICO (se conserva EXACTAMENTE): `Number(amount) <= 0`.
  //    Con `amount: "abc"` → `NaN` → `NaN <= 0` es `false` → el guard NO
  //    rechaza → `db.transaction.create({ amount: NaN })` lanza → `catch` →
  //    `500 internal_error` (0 filas), igual que antes de la Fase 1.
  //
  //    El camino v1 (`recordExpenseForUser`/`recordIncomeForUser`) usa un
  //    predicado DISTINTO y CONGELADO: `Number.isNaN(amount) || amount <= 0`
  //    → `422 invalid_amount`. OJO: el v1 NO comprueba que el número sea
  //    FINITO, así que `Infinity` sigue colándose en v1 (comportamiento
  //    histórico, idéntico al previo a la Fase 1).
  //
  //    NO se deben unificar ni "arreglar" estos predicados sin una decisión
  //    EXPLÍCITA de Edwin: el contrato v1 está congelado (y el legacy
  //    también). Un cambio aquí alteraría status y/o código de error.
  const numAmount = Number(payload.amount);
  if (numAmount <= 0) {
    return { ok: false, code: 'invalid_amount', message: 'amount must be positive' };
  }

  // 3. Moneda: la del payload, si no la `baseCurrency` del usuario, si no USD.
  const userRecord = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  const currency = payload.currency || userRecord?.baseCurrency || 'USD';

  // 4. Fecha (sin validación: una fecha inválida falla al escribir → 500).
  const dateStr = payload.date || new Date().toISOString().split('T')[0];
  const occurredOn = dateStr.includes('T')
    ? new Date(dateStr)
    : new Date(dateStr + 'T12:00:00');

  // 5. Cuentas + guard de doble entrada
  const categoryId = payload.categoryId ?? null;
  const virtualAccountId = categoryId ? `x_${categoryId}` : null;
  const resolvedToAccountId =
    payload.toAccountId ||
    (payload.type === 'expense' && virtualAccountId ? virtualAccountId : payload.fromAccountId);

  const doubleEntryViolation = validateDoubleEntry({
    type: payload.type,
    categoryId,
    fromAccountId: payload.fromAccountId,
    toAccountId: payload.toAccountId,
    resolvedToAccountId,
  });
  if (doubleEntryViolation) {
    return {
      ok: false,
      code: doubleEntryViolation.error,
      message: doubleEntryViolation.message,
    };
  }

  // 6. Escritura
  try {
    const transaction = await db.transaction.create({
      data: {
        userId,
        type: payload.type,
        amount: numAmount,
        currency,
        fromAccountId: payload.fromAccountId,
        toAccountId: resolvedToAccountId,
        categoryId: categoryId || null,
        description: payload.description || '',
        occurredOn,
        tags: Array.isArray(payload.tags)
          ? payload.tags.join(',')
          : typeof payload.tags === 'string'
            ? payload.tags
            : '',
        importSource: 'api',
      },
      include: { category: true },
    });

    return {
      ok: true,
      id: transaction.id,
      type: transaction.type,
      amount: transaction.amount,
      currency: transaction.currency,
      description: transaction.description ?? '',
      date: toDateKey(transaction.occurredOn),
      category: transaction.category
        ? {
            name: transaction.category.name,
            nameEs: transaction.category.nameEs,
            icon: transaction.category.icon,
          }
        : null,
    };
  } catch {
    return {
      ok: false,
      code: 'internal_error',
      message: 'Could not create the transaction',
    };
  }
}
