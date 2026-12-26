/**
 * Analytics service — patrimonio, resumen mensual y progreso de presupuesto.
 * ------------------------------------------------------------------
 * Fase 1 (convención 12 — SDD §5): la lógica de negocio de las rutas
 * `/api/agent/summary`, `/api/v1/summary`, `/api/v1/net-worth` y
 * `/api/v1/budget-progress` vive AQUÍ; los route handlers quedan como
 * adaptadores delgados (auth → permiso → parseo → servicio → status/body).
 *
 * Reglas:
 * 1. **Scoping por `userId`** — nunca se lee nada de otro usuario.
 * 2. **Moneda** — el patrimonio y el progreso se CONVIERTEN a la `baseCurrency`
 *    del usuario (`convertAmount`). `planned` se devuelve TAL CUAL por defecto
 *    (contrato v1 CONGELADO); la opción `convertPlanned` (Ola 3 · F2) lo
 *    convierte desde `item.currency` con las tasas de la caché FX — la usan
 *    los consumidores internos, no el wire v1.
 * 3. **Cuentas virtuales** — `income`/`expense` no cuentan en el patrimonio.
 * 4. **Presupuesto** — el primero del usuario (`findFirst` sin `orderBy`),
 *    igual que hacía la ruta legacy.
 */

import { db } from '@/lib/db';
import {
  convertAmount,
  convertAmountWithRates,
  FX_RATES,
  type CurrencyCode,
} from '@/lib/finzen/currency';
import { isCurrencyCode } from '@/lib/finzen/domain';
import { getLatestCachedRates } from '@/lib/services/fx-service';
import { toLocalDateString } from '@/lib/finzen/date-utils';
import { budgetPeriodRange } from '@/lib/finzen/budget-period';
import {
  computeNetWorth,
  computeTotalAssets,
  computeTotalEquity,
  computeTotalLiabilities,
} from '@/lib/finzen/finance';
import { isCategoryAvailableToUser } from '@/lib/services/reference-ownership-core';

/** `baseCurrency` del usuario (o la indicada), normalizada a `CurrencyCode`. */
function resolveBaseCurrency(raw: string | null | undefined): CurrencyCode {
  if (raw && isCurrencyCode(raw)) return raw;
  return 'USD';
}

// ─────────────────────────────────────────────────────────────────────────────
// Patrimonio neto
// ─────────────────────────────────────────────────────────────────────────────

export interface NetWorthForUser {
  currency: CurrencyCode;
  netWorth: number;
  assets: number;
  equity: number;
  liabilities: number;
}

/**
 * Patrimonio neto del usuario, CONVERTIDO a su `baseCurrency`.
 *
 * `netWorth = assets + equity − liabilities`
 * (`assets` = asset + investment; las cuentas virtuales no cuentan).
 */
export async function getNetWorthForUser(
  userId: string,
  baseCurrency?: string
): Promise<NetWorthForUser> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });

  const currency = resolveBaseCurrency(baseCurrency ?? user?.baseCurrency);

  const accounts = await db.account.findMany({ where: { userId } });

  return {
    currency,
    netWorth: computeNetWorth(accounts, currency),
    assets: computeTotalAssets(accounts, currency),
    equity: computeTotalEquity(accounts, currency),
    liabilities: computeTotalLiabilities(accounts, currency),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Resumen mensual
// ─────────────────────────────────────────────────────────────────────────────

export interface RecentTransactionSummary {
  id: string;
  type: string;
  amount: number;
  currency: string;
  description: string | null;
  date: string;
  category: string | null;
  categoryEs: string | null;
}

export interface MonthlySummaryForUser {
  /** `YYYY-MM` */
  month: string;
  currency: CurrencyCode;
  /** Ingresos del mes convertidos a `currency`. */
  income: number;
  /** Gastos del mes convertidos a `currency`. */
  expenses: number;
  savings: number;
  /** Porcentaje de ahorro (2 decimales, como el legacy). */
  savingsRatio: number;
  /** Nº de transacciones del mes (cualquier tipo). */
  transactionCount: number;
  /** Últimas 10 transacciones (moneda ORIGINAL de cada una). */
  recentTransactions: RecentTransactionSummary[];
  /** Periodo mostrado (`month`/`year`/`label`) — lo usa la ruta legacy. */
  period: { month: number; year: number; label: string };
  /** Idioma preferido del usuario — lo usa la ruta legacy. */
  language: string;
}

/**
 * Resumen mensual con la FORMA del legacy `/api/agent/summary`, pero con las
 * cifras CONVERTIDAS a la `baseCurrency` del usuario (corrección documentada
 * en SDD §2, nota Fase 1).
 */
export async function getMonthlySummaryForUser(
  userId: string,
  month: string,
  baseCurrency?: string
): Promise<MonthlySummaryForUser> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true, preferredLang: true },
  });

  const currency = resolveBaseCurrency(baseCurrency ?? user?.baseCurrency);
  const language = user?.preferredLang || 'es';

  const [year, monthNumber] = month.split('-').map(Number);
  const viewDate = new Date(year, monthNumber - 1, 1);
  const monthStart = new Date(year, monthNumber - 1, 1);
  const monthEnd = new Date(year, monthNumber, 0, 23, 59, 59);

  const monthTransactions = await db.transaction.findMany({
    where: {
      userId,
      occurredOn: { gte: monthStart, lte: monthEnd },
    },
    include: { category: true },
    orderBy: { occurredOn: 'desc' },
  });

  let income = 0;
  let expenses = 0;
  monthTransactions.forEach((tx) => {
    const value = convertAmount(tx.amount, tx.currency as CurrencyCode, currency);
    if (tx.type === 'income') income += value;
    else if (tx.type === 'expense') expenses += value;
  });

  const savings = income - expenses;
  const savingsRatio = income > 0 ? (savings / income) * 100 : 0;

  const recent = await db.transaction.findMany({
    where: { userId },
    orderBy: { occurredOn: 'desc' },
    take: 10,
    select: {
      id: true,
      type: true,
      amount: true,
      currency: true,
      description: true,
      occurredOn: true,
      category: { select: { name: true, nameEs: true, icon: true, userId: true, isSystem: true } },
    },
  });

  return {
    month,
    currency,
    income,
    expenses,
    savings,
    savingsRatio: parseFloat(savingsRatio.toFixed(2)),
    transactionCount: monthTransactions.length,
    recentTransactions: recent.map((tx) => {
      const category = isCategoryAvailableToUser(tx.category, userId) ? tx.category : null;
      return {
        id: tx.id,
        type: tx.type,
        amount: tx.amount,
        currency: tx.currency,
        description: tx.description,
        date: tx.occurredOn.toISOString().split('T')[0],
        category: category?.name || null,
        categoryEs: category?.nameEs || category?.name || null,
      };
    }),
    period: {
      month: viewDate.getMonth() + 1,
      year: viewDate.getFullYear(),
      label: new Intl.DateTimeFormat(language === 'es' ? 'es-DO' : 'en-US', {
        month: 'long',
        year: 'numeric',
      }).format(viewDate),
    },
    language,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Resumen mensual de la API v1 (CONGELADO: NO convierte a baseCurrency)
// ─────────────────────────────────────────────────────────────────────────────

export interface V1CategoryAggregate {
  category: string;
  total: number;
  count: number;
}

export interface V1MonthlySummary {
  month: string;
  /** Moneda MÁS FRECUENTE del mes (estadística, NO conversión). */
  currency: string;
  expenses: { total: number; count: number; byCategory: V1CategoryAggregate[] };
  income: { total: number; count: number; byCategory: V1CategoryAggregate[] };
  net: number;
}

/**
 * Resumen mensual de `/api/v1/summary` — CONTRATO CONGELADO (SDD §2, nota
 * Fase 1): NO convierte a `baseCurrency`; la `currency` es la moneda más
 * frecuente del mes. La extracción a servicio es preservadora de
 * comportamiento (mismos status, payload y códigos de error).
 */
export async function getV1MonthlySummaryForUser(
  userId: string,
  month: string
): Promise<V1MonthlySummary> {
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(year, monthNumber - 1, 1, 0, 0, 0, 0);
  const end = new Date(year, monthNumber, 1, 0, 0, 0, 0);

  const txs = await db.transaction.findMany({
    where: {
      userId,
      occurredOn: { gte: start, lt: end },
      type: { in: ['income', 'expense'] },
    },
    select: {
      id: true,
      type: true,
      amount: true,
      currency: true,
      categoryId: true,
      category: { select: { id: true, name: true, nameEs: true, userId: true, isSystem: true } },
    },
  });

  const expenseTxs = txs.filter((t) => t.type === 'expense');
  const incomeTxs = txs.filter((t) => t.type === 'income');

  const totalExpenses = expenseTxs.reduce((sum, t) => sum + t.amount, 0);
  const totalIncome = incomeTxs.reduce((sum, t) => sum + t.amount, 0);

  function aggregateByCategory(items: typeof txs): V1CategoryAggregate[] {
    const map = new Map<string, V1CategoryAggregate>();
    for (const t of items) {
      const category = isCategoryAvailableToUser(t.category, userId) ? t.category : null;
      const catName = category?.nameEs || category?.name || 'Sin categoría';
      const existing = map.get(catName) || { category: catName, total: 0, count: 0 };
      existing.total += t.amount;
      existing.count += 1;
      map.set(catName, existing);
    }
    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .map((c) => ({ ...c, total: Number(c.total.toFixed(2)) }));
  }

  const curCounts = new Map<string, number>();
  for (const t of txs) {
    curCounts.set(t.currency, (curCounts.get(t.currency) || 0) + 1);
  }
  const currency = txs.length > 0 ? Array.from(curCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] : 'DOP';

  return {
    month,
    currency,
    expenses: {
      total: Number(totalExpenses.toFixed(2)),
      count: expenseTxs.length,
      byCategory: aggregateByCategory(expenseTxs),
    },
    income: {
      total: Number(totalIncome.toFixed(2)),
      count: incomeTxs.length,
      byCategory: aggregateByCategory(incomeTxs),
    },
    net: Number((totalIncome - totalExpenses).toFixed(2)),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Progreso del presupuesto
// ─────────────────────────────────────────────────────────────────────────────

/** Periodo del cálculo del progreso. */
export type BudgetProgressScope =
  | { kind: 'month'; month: string }
  | { kind: 'budget_period'; now: Date };

export interface BudgetProgressItem {
  category: string;
  categoryEs: string;
  icon: string;
  planned: number;
  spent: number;
  remaining: number;
  pct: number;
  threshold: number;
}

export interface BudgetProgressForUser {
  /** Moneda en la que está convertido `spent` (la `baseCurrency` del usuario). */
  currency: CurrencyCode;
  period: { from: string; to: string; scope: 'month' | 'budget_period' };
  items: BudgetProgressItem[];
}

/**
 * Opciones de `getBudgetProgressForUser` (Ola 3 · F2 —
 * `docs/specs/budgets.md` §6 regla 9).
 */
export interface BudgetProgressOptions {
  /**
   * Convierte `planned` de `item.currency` a la `baseCurrency` con las tasas
   * de la caché FX en BD (lectura pura — nunca fetchea; sin dato ⇒ estáticos
   * `FX_RATES`, la misma degradación del servicio FX) antes de compararlo con
   * `spent`: magnitudes homogéneas.
   *
   * Default `false` ⇒ `planned` se devuelve TAL CUAL: el wire v1
   * `GET /api/v1/budget-progress` está CONGELADO (la conversión vive en la UI
   * y en los consumidores internos hasta una decisión de contrato aparte).
   */
  convertPlanned?: boolean;
}

/**
 * Progreso por partida de presupuesto.
 *
 * - `scope.kind = 'month'` → el mes natural indicado.
 * - `scope.kind = 'budget_period'` → el periodo PROPIO del presupuesto
 *   (`startDate`…`endDate`, `budgetPeriodRange`).
 *
 * `spent` se convierte a la `baseCurrency`. `planned` se devuelve tal cual
 * POR DEFECTO (contrato v1 congelado); con `options.convertPlanned` se
 * convierte desde `item.currency` (Ola 3 · F2) para comparar magnitudes
 * homogéneas.
 */
export async function getBudgetProgressForUser(
  userId: string,
  scope: BudgetProgressScope,
  baseCurrency?: string,
  options?: BudgetProgressOptions
): Promise<BudgetProgressForUser> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  const currency = resolveBaseCurrency(baseCurrency ?? user?.baseCurrency);

  const budget = await db.budget.findFirst({
    where: { userId },
    include: { items: { include: { category: true } } },
  });

  let from: string;
  let to: string;
  let scopeKind: 'month' | 'budget_period';

  if (scope.kind === 'month') {
    scopeKind = 'month';
    const [year, monthNumber] = scope.month.split('-').map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    from = `${scope.month}-01`;
    to = `${scope.month}-${String(lastDay).padStart(2, '0')}`;
  } else {
    scopeKind = 'budget_period';
    const range = budgetPeriodRange(
      budget ? toLocalDateString(budget.startDate) : null,
      budget ? toLocalDateString(budget.endDate) : null,
      scope.now
    );
    from = range.from;
    to = range.to;
  }

  const expenses = await db.transaction.findMany({
    where: {
      userId,
      type: 'expense',
      occurredOn: {
        gte: new Date(`${from}T00:00:00`),
        lte: new Date(`${to}T23:59:59`),
      },
    },
    select: { categoryId: true, amount: true, currency: true },
  });

  const spentByCategory = new Map<string, number>();
  for (const tx of expenses) {
    if (!tx.categoryId) continue;
    const value = convertAmount(tx.amount, tx.currency as CurrencyCode, currency);
    spentByCategory.set(tx.categoryId, (spentByCategory.get(tx.categoryId) ?? 0) + value);
  }

  // Ola 3 · F2: las tasas sólo se leen si el llamador opted-in a convertir
  // `planned` (el wire v1 no las toca — contrato congelado). Lectura pura de
  // la caché en BD; sin dato ⇒ estáticos `FX_RATES` (degradación visible en
  // el propio servicio FX, no se inventa una tasa histórica).
  const plannedRates =
    options?.convertPlanned === true
      ? (await getLatestCachedRates()) ?? FX_RATES
      : null;

  const items: BudgetProgressItem[] = budget
    ? budget.items
        .filter((item) => isCategoryAvailableToUser(item.category, userId))
        .map((item) => {
          const spent = spentByCategory.get(item.categoryId) ?? 0;
          const itemCurrency = isCurrencyCode(item.currency) ? item.currency : 'USD';
          const planned = plannedRates
            ? convertAmountWithRates(item.plannedAmount, itemCurrency, currency, plannedRates)
            : item.plannedAmount;
          return {
            category: item.category?.name || 'Unknown',
            categoryEs: item.category?.nameEs || item.category?.name || 'Unknown',
            icon: item.category?.icon || '📦',
            planned,
            spent,
            remaining: planned - spent,
            pct: planned > 0 ? (spent / planned) * 100 : 0,
            threshold: item.alertThresholdPct,
          };
        })
    : [];

  return { currency, period: { from, to, scope: scopeKind }, items };
}
