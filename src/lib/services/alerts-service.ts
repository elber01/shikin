/**
 * Alerts service — carga los datos del usuario y ejecuta el motor PURO.
 * ------------------------------------------------------------------
 * Fase 1 (convención 12 — SDD §5): el motor de las 5 reglas vive UNA sola vez
 * en `src/lib/finzen/alerts.ts` (puro). Este servicio solo carga datos (BD +
 * scoping por `userId`) y se los pasa al motor.
 *
 * El cliente (`src/hooks/use-alerts.ts`) consume el MISMO motor ⇒ cliente y
 * servidor no pueden divergir.
 */

import { db } from '@/lib/db';
import {
  computeAlerts,
  type Alert,
  type AlertBudgetScope,
  type AlertEngineInput,
} from '@/lib/finzen/alerts';
import type { CurrencyCode } from '@/lib/finzen/currency';

const CURRENCY_CODES = ['USD', 'DOP', 'EUR', 'USDT', 'BTC'] as const;

function isCurrencyCode(value: string): value is CurrencyCode {
  return CURRENCY_CODES.includes(value as CurrencyCode);
}

export interface AlertsForUserOptions {
  /** Fecha de referencia (mes de referencia de las reglas). */
  referenceDate?: Date;
  /**
   * Política de periodo del presupuesto (D6):
   * - `reference_month` (por defecto) → el mes de referencia (cliente + legacy).
   * - `budget_period` → el periodo propio del presupuesto (sucesores v1).
   */
  budgetScope?: AlertBudgetScope;
}

export interface AlertsForUser {
  alerts: Alert[];
  currency: CurrencyCode;
  referenceDate: Date;
  budgetScope: AlertBudgetScope;
}

/**
 * Calcula las alertas del usuario en el servidor.
 *
 * Carga:
 * - `user.baseCurrency` (la moneda de conversión).
 * - el presupuesto con sus partidas y categorías.
 * - las categorías (las propias del usuario y las de SISTEMA: el cliente las
 *   tiene en el store y una partida puede apuntar a una categoría de sistema;
 *   excluirlas haría divergir el título de la alerta).
 * - TODAS las transacciones del usuario (la regla 5 usa el promedio histórico
 *   de la categoría).
 */
export async function getAlertsForUser(
  userId: string,
  options: AlertsForUserOptions = {}
): Promise<AlertsForUser> {
  const referenceDate = options.referenceDate ?? new Date();
  const budgetScope: AlertBudgetScope = options.budgetScope ?? 'reference_month';

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  const currency: CurrencyCode =
    user?.baseCurrency && isCurrencyCode(user.baseCurrency) ? user.baseCurrency : 'USD';

  const budget = await db.budget.findFirst({
    where: { userId },
    include: { items: { include: { category: true } } },
  });

  const categories = await db.category.findMany({
    where: { OR: [{ userId }, { userId: null }] },
    select: { id: true, name: true, nameEs: true },
  });

  const transactions = await db.transaction.findMany({
    where: { userId },
    select: {
      id: true,
      type: true,
      amount: true,
      currency: true,
      categoryId: true,
      description: true,
      occurredOn: true,
    },
  });

  const input: AlertEngineInput = {
    transactions: transactions.map((tx) => ({
      id: tx.id,
      type: tx.type,
      amount: tx.amount,
      currency: tx.currency,
      categoryId: tx.categoryId,
      description: tx.description,
      occurredOn: tx.occurredOn,
    })),
    budget: budget
      ? {
          id: budget.id,
          startDate: budget.startDate,
          endDate: budget.endDate,
          items: budget.items.map((item) => ({
            id: item.id,
            categoryId: item.categoryId,
            plannedAmount: item.plannedAmount,
            alertThresholdPct: item.alertThresholdPct,
          })),
        }
      : null,
    categories: categories.map((cat) => ({
      id: cat.id,
      name: cat.name,
      nameEs: cat.nameEs,
    })),
    baseCurrency: currency,
    referenceDate,
    budgetScope,
  };

  return {
    alerts: computeAlerts(input),
    currency,
    referenceDate,
    budgetScope,
  };
}
