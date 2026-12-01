/**
 * Motor de alertas — ÚNICA implementación de las 5 reglas (Fase 1).
 * ------------------------------------------------------------------
 * Módulo PURO: cero React, cero Next, cero Prisma, cero base de datos.
 * Lo consumen:
 *   - el cliente (`src/hooks/use-alerts.ts`) → `computeAlerts()`
 *   - el servidor (`src/lib/services/alerts-service.ts`) → `computeAlerts()`
 *   - la ruta legacy (`/api/agent/summary`) → `toLegacyAlerts()`
 *
 * Es un PUERTO LÍNEA A LÍNEA del motor que vivía dentro de
 * `src/hooks/use-alerts.ts` (antes de la Fase 1): mismos ids, mismos tipos,
 * mismas severidades y mismos textos. Los ids/títulos/mensajes son CONTRATO
 * VISIBLE (los usa la UI) → solo cambian si se actualiza su test de paridad.
 *
 * La política de periodo del presupuesto es un PARÁMETRO (`budgetScope`):
 *   - `reference_month` → el mes de referencia (comportamiento visible actual
 *     del cliente y de la ruta legacy).
 *   - `budget_period`   → el periodo PROPIO del presupuesto
 *     (`budgetPeriodRange`), que usan los sucesores v1.
 * No hay dos implementaciones: solo un parámetro.
 */

import { budgetPeriodRange } from '@/lib/finzen/budget-period';
import { convertAmount, type CurrencyCode } from '@/lib/finzen/currency';
import { toLocalDateString } from '@/lib/finzen/date-utils';

// ─────────────────────────────────────────────────────────────
// Tipos del motor
// ─────────────────────────────────────────────────────────────

export type AlertType =
  | 'budget_threshold'
  | 'expense_spike'
  | 'savings_suggestion'
  | 'cash_flow_forecast'
  | 'unusual_transaction';

export type AlertSeverity = 'info' | 'warning' | 'critical';

/** Política de periodo del presupuesto (D6). */
export type AlertBudgetScope = 'reference_month' | 'budget_period';

/** Transacción (forma mínima que necesita el motor). */
export interface AlertEngineTransaction {
  id: string;
  type: string;
  amount: number;
  currency: string;
  categoryId: string | null;
  description: string | null;
  occurredOn: string | Date;
}

/** Categoría (forma mínima que necesita el motor). */
export interface AlertEngineCategory {
  id: string;
  name: string;
  nameEs: string | null;
}

/** Partida de presupuesto (forma mínima que necesita el motor). */
export interface AlertEngineBudgetItem {
  id: string;
  categoryId: string;
  plannedAmount: number;
  alertThresholdPct: number;
}

/** Presupuesto (forma mínima que necesita el motor). */
export interface AlertEngineBudget {
  id: string;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  items: AlertEngineBudgetItem[];
}

/** Entrada del motor. */
export interface AlertEngineInput {
  transactions: AlertEngineTransaction[];
  budget: AlertEngineBudget | null;
  categories: AlertEngineCategory[];
  baseCurrency: CurrencyCode;
  /** Fecha de referencia (mes de referencia de las reglas). */
  referenceDate: Date;
  /** Política de periodo del presupuesto. Por defecto `reference_month`. */
  budgetScope?: AlertBudgetScope;
}

// ─────────────────────────────────────────────────────────────
// `data` discriminado (para que la proyección legacy NO dependa de parsear textos)
// ─────────────────────────────────────────────────────────────

export interface BudgetThresholdAlertData {
  kind: 'budget_threshold';
  itemId: string;
  categoryId: string;
  /** Nombre CANÓNICO (`name`) — lo usa la proyección legacy. */
  categoryName: string;
  /** Etiqueta visible (`nameEs || name`) — la que usan los títulos. */
  categoryLabel: string;
  pct: number;
  spent: number;
  planned: number;
  threshold: number;
}

export interface ExpenseSpikeAlertData {
  kind: 'expense_spike';
  categoryId: string;
  categoryName: string;
  categoryLabel: string;
  pctIncrease: number;
  avg: number;
  current: number;
}

export interface SavingsSuggestionAlertData {
  kind: 'savings_suggestion';
  income: number;
  expenses: number;
  savingsRatio: number;
}

export interface CashFlowForecastAlertData {
  kind: 'cash_flow_forecast';
  income: number;
  projectedExpenses: number;
  projectedBalance: number;
}

export interface UnusualTransactionAlertData {
  kind: 'unusual_transaction';
  transactionId: string;
  categoryId: string;
  categoryName: string;
  categoryLabel: string;
  amount: number;
  avg: number;
  multiplier: number;
}

export type AlertData =
  | BudgetThresholdAlertData
  | ExpenseSpikeAlertData
  | SavingsSuggestionAlertData
  | CashFlowForecastAlertData
  | UnusualTransactionAlertData;

/** Alerta canónica (la que ve la UI y la que devuelve la API v1). */
export interface Alert {
  id: string;
  type: AlertType;
  severity: AlertSeverity;
  titleEs: string;
  titleEn: string;
  messageEs: string;
  messageEn: string;
  data: AlertData;
}

/** Alerta legacy: shape histórico `{ severity, message }` (2 tipos). */
export interface LegacyAlert {
  severity: 'critical' | 'warning';
  message: string;
}

// ─────────────────────────────────────────────────────────────
// Helpers internos
// ─────────────────────────────────────────────────────────────

/** Fecha de calendario (`YYYY-MM-DD`) de un valor de fecha. */
function calendarDay(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : toLocalDateString(value);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** Categoría por id (o `undefined`). */
function findCategory(
  categories: AlertEngineCategory[],
  categoryId: string
): AlertEngineCategory | undefined {
  return categories.find(c => c.id === categoryId);
}

/** Etiqueta visible de una categoría (`nameEs || name`, o `—` si no existe). */
function categoryLabel(categories: AlertEngineCategory[], categoryId: string): string {
  const cat = findCategory(categories, categoryId);
  return cat ? (cat.nameEs || cat.name) : '—';
}

/** Nombre canónico de una categoría (`name`, o `Unknown` si no existe). */
function canonicalCategoryName(categories: AlertEngineCategory[], categoryId: string): string {
  const cat = findCategory(categories, categoryId);
  return (cat && cat.name) || 'Unknown';
}

// ─────────────────────────────────────────────────────────────
// Motor
// ─────────────────────────────────────────────────────────────

/**
 * Calcula las 5 reglas de alerta.
 *
 * @param input datos del usuario (transacciones, presupuesto, categorías)
 * @returns alertas canónicas, en el MISMO orden que las produce el motor
 *          histórico del cliente: presupuesto → pico → ahorro → pronóstico →
 *          transacción inusual.
 */
export function computeAlerts(input: AlertEngineInput): Alert[] {
  const alerts: Alert[] = [];
  const baseCur = input.baseCurrency;
  const now = input.referenceDate;
  const thisMonth = now.getMonth();
  const thisYear = now.getFullYear();
  const budgetScope: AlertBudgetScope = input.budgetScope ?? 'reference_month';

  // Helper: get transactions for a specific month
  const txsForMonth = (month: number, year: number) =>
    input.transactions.filter(tx => {
      const d = new Date(tx.occurredOn);
      return d.getMonth() === month && d.getFullYear() === year;
    });

  // Helper: sum expenses by category for a month (in base currency)
  const expensesByCategory = (month: number, year: number): Map<string, number> => {
    const map = new Map<string, number>();
    txsForMonth(month, year)
      .filter(tx => tx.type === 'expense' && tx.categoryId)
      .forEach(tx => {
        const v = convertAmount(tx.amount, tx.currency as CurrencyCode, baseCur);
        map.set(tx.categoryId!, (map.get(tx.categoryId!) ?? 0) + v);
      });
    return map;
  };

  // Helper: sum expenses by category inside an INCLUSIVE date range
  // (`YYYY-MM-DD` → `YYYY-MM-DD`). Solo se usa con `budget_period`.
  const expensesByDateRange = (from: string, to: string): Map<string, number> => {
    const map = new Map<string, number>();
    input.transactions
      .filter(tx => tx.type === 'expense' && tx.categoryId)
      .forEach(tx => {
        const day = calendarDay(tx.occurredOn);
        if (!day || day < from || day > to) return;
        const v = convertAmount(tx.amount, tx.currency as CurrencyCode, baseCur);
        map.set(tx.categoryId!, (map.get(tx.categoryId!) ?? 0) + v);
      });
    return map;
  };

  // ── RULE 1: Budget Threshold
  // Alert when a budget item's spent exceeds its alertThresholdPct
  if (input.budget) {
    const budgetRange =
      budgetScope === 'budget_period'
        ? budgetPeriodRange(
            calendarDay(input.budget.startDate),
            calendarDay(input.budget.endDate),
            now
          )
        : null;

    const currentExpenses = budgetRange
      ? expensesByDateRange(budgetRange.from, budgetRange.to)
      : expensesByCategory(thisMonth, thisYear);

    input.budget.items.forEach(item => {
      const spent = currentExpenses.get(item.categoryId) ?? 0;
      const pct = item.plannedAmount > 0 ? (spent / item.plannedAmount) * 100 : 0;
      const catName = categoryLabel(input.categories, item.categoryId);

      if (pct >= 100) {
        alerts.push({
          id: `budget_over_${item.id}`,
          type: 'budget_threshold',
          severity: 'critical',
          titleEs: `${catName}: presupuesto excedido`,
          titleEn: `${catName}: budget exceeded`,
          messageEs: `Has gastado ${pct.toFixed(0)}% del presupuesto (${spent.toFixed(0)} de ${item.plannedAmount.toFixed(0)}).`,
          messageEn: `You've spent ${pct.toFixed(0)}% of budget (${spent.toFixed(0)} of ${item.plannedAmount.toFixed(0)}).`,
          data: {
            kind: 'budget_threshold',
            itemId: item.id,
            categoryId: item.categoryId,
            categoryName: canonicalCategoryName(input.categories, item.categoryId),
            categoryLabel: catName,
            pct,
            spent,
            planned: item.plannedAmount,
            threshold: item.alertThresholdPct,
          },
        });
      } else if (pct >= item.alertThresholdPct) {
        alerts.push({
          id: `budget_warn_${item.id}`,
          type: 'budget_threshold',
          severity: 'warning',
          titleEs: `${catName}: ${pct.toFixed(0)}% del presupuesto`,
          titleEn: `${catName}: ${pct.toFixed(0)}% of budget`,
          messageEs: `Te queda ${(item.plannedAmount - spent).toFixed(0)} para este mes.`,
          messageEn: `You have ${(item.plannedAmount - spent).toFixed(0)} left this month.`,
          data: {
            kind: 'budget_threshold',
            itemId: item.id,
            categoryId: item.categoryId,
            categoryName: canonicalCategoryName(input.categories, item.categoryId),
            categoryLabel: catName,
            pct,
            spent,
            planned: item.plannedAmount,
            threshold: item.alertThresholdPct,
          },
        });
      }
    });
  }

  // ── RULE 2: Expense Spike
  // Compare current month's spending in each category vs. the 3-month average
  // Alert if current month spending is >50% above the 3-month average
  const currentExpenses = expensesByCategory(thisMonth, thisYear);
  const last3MonthsExpenses = new Map<string, number[]>();
  for (let i = 1; i <= 3; i++) {
    const d = new Date(thisYear, thisMonth - i, 1);
    const m = d.getMonth();
    const y = d.getFullYear();
    const exp = expensesByCategory(m, y);
    exp.forEach((val, catId) => {
      if (!last3MonthsExpenses.has(catId)) last3MonthsExpenses.set(catId, []);
      last3MonthsExpenses.get(catId)!.push(val);
    });
  }

  currentExpenses.forEach((currentSpent, catId) => {
    const history = last3MonthsExpenses.get(catId) || [];
    if (history.length < 2) return; // Need at least 2 months of history
    const avg = history.reduce((a, b) => a + b, 0) / history.length;
    if (avg < 100) return; // Skip tiny categories
    const pctIncrease = ((currentSpent - avg) / avg) * 100;
    if (pctIncrease > 50) {
      const catName = categoryLabel(input.categories, catId);
      alerts.push({
        id: `spike_${catId}`,
        type: 'expense_spike',
        severity: 'warning',
        titleEs: `Pico de gasto en ${catName}`,
        titleEn: `Spending spike in ${catName}`,
        messageEs: `Gastaste ${pctIncrease.toFixed(0)}% más que el promedio de los últimos 3 meses (promedio: ${avg.toFixed(0)}, actual: ${currentSpent.toFixed(0)}).`,
        messageEn: `You spent ${pctIncrease.toFixed(0)}% more than the 3-month average (avg: ${avg.toFixed(0)}, current: ${currentSpent.toFixed(0)}).`,
        data: {
          kind: 'expense_spike',
          categoryId: catId,
          categoryName: canonicalCategoryName(input.categories, catId),
          categoryLabel: catName,
          pctIncrease,
          avg,
          current: currentSpent,
        },
      });
    }
  });

  // ── RULE 3: Savings Suggestion
  // If savings ratio this month < 10%, show suggestion
  const monthTx = txsForMonth(thisMonth, thisYear);
  let monthIncome = 0;
  let monthExpenses = 0;
  monthTx.forEach(tx => {
    const v = convertAmount(tx.amount, tx.currency as CurrencyCode, baseCur);
    if (tx.type === 'income') monthIncome += v;
    else if (tx.type === 'expense') monthExpenses += v;
  });
  const savingsRatio = monthIncome > 0 ? ((monthIncome - monthExpenses) / monthIncome) * 100 : 0;

  if (monthIncome > 0 && savingsRatio < 10) {
    alerts.push({
      id: 'savings_low',
      type: 'savings_suggestion',
      severity: monthIncome > 0 && monthExpenses >= monthIncome ? 'critical' : 'warning',
      titleEs: savingsRatio < 0 ? 'Gastos superan ingresos' : 'Ratio de ahorro bajo',
      titleEn: savingsRatio < 0 ? 'Expenses exceed income' : 'Low savings ratio',
      messageEs: savingsRatio < 0
        ? `Tus gastos (${monthExpenses.toFixed(0)}) superan tus ingresos (${monthIncome.toFixed(0)}) este mes.`
        : `Tu ratio de ahorro es ${savingsRatio.toFixed(1)}%. Considera reducir gastos para ahorrar al menos 10%.`,
      messageEn: savingsRatio < 0
        ? `Your expenses (${monthExpenses.toFixed(0)}) exceed your income (${monthIncome.toFixed(0)}) this month.`
        : `Your savings ratio is ${savingsRatio.toFixed(1)}%. Consider reducing spending to save at least 10%.`,
      data: {
        kind: 'savings_suggestion',
        income: monthIncome,
        expenses: monthExpenses,
        savingsRatio,
      },
    });
  }

  // ── RULE 4: Cash Flow Forecast
  // Project end-of-month balance based on current spending rate
  if (monthExpenses > 0 && now.getDate() > 5) {
    const daysElapsed = now.getDate();
    const daysInMonth = new Date(thisYear, thisMonth + 1, 0).getDate();
    const dailyRate = monthExpenses / daysElapsed;
    const projectedExpenses = dailyRate * daysInMonth;
    const projectedBalance = monthIncome - projectedExpenses;

    if (projectedBalance < 0) {
      alerts.push({
        id: 'forecast_negative',
        type: 'cash_flow_forecast',
        severity: 'critical',
        titleEs: 'Pronóstico: saldo negativo a fin de mes',
        titleEn: 'Forecast: negative balance by month-end',
        messageEs: `Al ritmo actual, proyectas gastar ${projectedExpenses.toFixed(0)} y ganar ${monthIncome.toFixed(0)}, con un déficit de ${Math.abs(projectedBalance).toFixed(0)}.`,
        messageEn: `At current rate, you'll spend ${projectedExpenses.toFixed(0)} and earn ${monthIncome.toFixed(0)}, with a deficit of ${Math.abs(projectedBalance).toFixed(0)}.`,
        data: {
          kind: 'cash_flow_forecast',
          income: monthIncome,
          projectedExpenses,
          projectedBalance,
        },
      });
    } else if (projectedBalance < monthIncome * 0.1 && projectedBalance > 0) {
      alerts.push({
        id: 'forecast_tight',
        type: 'cash_flow_forecast',
        severity: 'info',
        titleEs: 'Pronóstico: mes ajustado',
        titleEn: 'Forecast: tight month ahead',
        messageEs: `Al ritmo actual, terminarás el mes con solo ${projectedBalance.toFixed(0)} de margen.`,
        messageEn: `At current rate, you'll end the month with only ${projectedBalance.toFixed(0)} of margin.`,
        data: {
          kind: 'cash_flow_forecast',
          income: monthIncome,
          projectedExpenses,
          projectedBalance,
        },
      });
    }
  }

  // ── RULE 5: Unusual Transaction
  // Alert if a single transaction is >3x the average for that category
  const currentMonthExpenses = monthTx.filter(tx => tx.type === 'expense' && tx.categoryId);
  const categoryAverages = new Map<string, number>();

  // Compute all-time average per category
  const categoryTotals = new Map<string, { sum: number; count: number }>();
  input.transactions
    .filter(tx => tx.type === 'expense' && tx.categoryId)
    .forEach(tx => {
      const v = convertAmount(tx.amount, tx.currency as CurrencyCode, baseCur);
      const existing = categoryTotals.get(tx.categoryId!) || { sum: 0, count: 0 };
      categoryTotals.set(tx.categoryId!, { sum: existing.sum + v, count: existing.count + 1 });
    });
  categoryTotals.forEach((val, catId) => {
    categoryAverages.set(catId, val.sum / val.count);
  });

  // Check this month's transactions for anomalies
  const alertedCats = new Set<string>();
  currentMonthExpenses.forEach(tx => {
    if (!tx.categoryId || alertedCats.has(tx.categoryId)) return;
    const avg = categoryAverages.get(tx.categoryId);
    if (!avg || avg < 50) return; // Skip small categories
    const amount = convertAmount(tx.amount, tx.currency as CurrencyCode, baseCur);
    if (amount > avg * 3) {
      const catName = categoryLabel(input.categories, tx.categoryId);
      alertedCats.add(tx.categoryId);
      alerts.push({
        id: `unusual_${tx.id}`,
        type: 'unusual_transaction',
        severity: 'info',
        titleEs: `Transacción inusual en ${catName}`,
        titleEn: `Unusual transaction in ${catName}`,
        messageEs: `"${tx.description}" (${amount.toFixed(0)}) es ${(amount / avg).toFixed(1)}x el promedio de la categoría (${avg.toFixed(0)}).`,
        messageEn: `"${tx.description}" (${amount.toFixed(0)}) is ${(amount / avg).toFixed(1)}x the category average (${avg.toFixed(0)}).`,
        data: {
          kind: 'unusual_transaction',
          transactionId: tx.id,
          categoryId: tx.categoryId,
          categoryName: canonicalCategoryName(input.categories, tx.categoryId),
          categoryLabel: catName,
          amount,
          avg,
          multiplier: amount / avg,
        },
      });
    }
  });

  return alerts;
}

// ─────────────────────────────────────────────────────────────
// Proyección legacy (`{ severity, message }`, 2 tipos)
// ─────────────────────────────────────────────────────────────

/**
 * Proyecta las alertas canónicas al shape histórico de la ruta legacy
 * `/api/agent/summary`: SOLO `budget_threshold` y `savings_suggestion`, con
 * severidad `critical|warning` (nunca `info`) y los mensajes byte a byte
 * idénticos a los que emitía la ruta antes de la Fase 1.
 *
 * El shape legacy NO cambia (SDD §5 convención 12).
 */
export function toLegacyAlerts(alerts: Alert[]): LegacyAlert[] {
  const legacy: LegacyAlert[] = [];

  for (const alert of alerts) {
    if (alert.data.kind === 'budget_threshold') {
      const data = alert.data;
      if (data.pct >= 100) {
        legacy.push({
          severity: 'critical',
          message: `${data.categoryName}: budget exceeded (${data.pct.toFixed(0)}%)`,
        });
      } else {
        legacy.push({
          severity: 'warning',
          message: `${data.categoryName}: approaching limit (${data.pct.toFixed(0)}%)`,
        });
      }
      continue;
    }

    if (alert.data.kind === 'savings_suggestion') {
      legacy.push({
        severity: 'warning',
        message: `Savings ratio is ${alert.data.savingsRatio.toFixed(1)}% (below 10%)`,
      });
    }
  }

  return legacy;
}
