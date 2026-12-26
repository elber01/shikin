/**
 * Servicio de reconciliación de saldos (Ola 3 · F3 — spec
 * `docs/specs/reconciliation.md`).
 *
 * Compara el saldo manual de cada cuenta (`Account.currentBalance` — ajuste
 * directo, contrato intacto) contra el saldo **derivado del ledger**
 * (`Account.openingBalance` + entradas − salidas) y expone la diferencia.
 * **Nunca recálculo silencioso**: este servicio solo LEE y proyecta — alinear
 * es una escritura explícita del dueño que pasa por `updateAccountForUser`
 * (spec §6 regla 4).
 *
 * Scoping (Incremento B): todas las lecturas llevan `userId` en el `where` —
 * una cuenta de otro usuario jamás aparece en la proyección.
 *
 * Tasas FX: la conversión de movimientos en otra moneda usa SOLO la caché en
 * BD (`getLatestCachedRates` — nunca fetchea, misma política de lectura que
 * analytics/presupuestos) con fallback a las estáticas `FX_RATES`. Una tasa
 * aproximada queda documentada como tal (spec §6): la reconciliación exacta
 * es por moneda.
 */

import { db } from '@/lib/db';
import { FX_RATES, convertAmountWithRates } from '@/lib/finzen/currency';
import { isCurrencyCode, type CurrencyCode } from '@/lib/finzen/domain';
import {
  computeDerivedBalance,
  computeReconciliationDelta,
  isVirtualAccountId,
  lastMovementAt,
  ledgerSideForAccount,
  toLedgerMovement,
  type LedgerMovement,
} from '@/lib/finzen/reconcile';
import { getLatestCachedRates } from '@/lib/services/fx-service';

/** Fila de la proyección reconciliada de UNA cuenta. */
export interface ReconciliationAccountEntry {
  accountId: string;
  name: string;
  /** Moneda de la cuenta (guard canónico; inválida en BD ⇒ `'USD'`). */
  currency: CurrencyCode;
  /** Saldo manual (ajuste directo — la fuente del patrimonio hasta Q-OLA3-REC-1). */
  currentBalance: number;
  /** Saldo derivado del ledger: `openingBalance` + entradas − salidas. */
  derivedBalance: number;
  /** `currentBalance − derivedBalance`, redondeado a los decimales de la moneda. */
  delta: number;
  /** Fecha (ISO) del último asiento que toca la cuenta; `null` sin historial. */
  lastTransactionAt: string | null;
  /** Cantidad de asientos que mueven la cuenta (0 ⇒ `derivedBalance === openingBalance`). */
  movementCount: number;
}

/** Proyección reconciliada completa (contrato de `GET /api/reconciliation`). */
export interface ReconciliationResult {
  generatedAt: string;
  accounts: ReconciliationAccountEntry[];
}

/**
 * Proyección reconciliada de las cuentas del usuario.
 *
 * - Quedan FUERA las cuentas virtuales `income`/`expense` (no son patrimonio
 *   — `computeNetWorth` ya las ignora; spec §5) y cualquier id `x_*` (defensa:
 *   la convención nunca materializa esas filas, pero el filtro es barato).
 * - Sin historial ⇒ `derivedBalance === openingBalance` honestamente (no se
 *   inventa actividad; spec §6 regla 6).
 */
export async function getReconciliationForUser(
  userId: string
): Promise<ReconciliationResult> {
  // 1. Cuentas reales del usuario (scope Incremento B), excluidas las
  //    virtuales de tipo income/expense y los ids `x_*`.
  const accounts = await db.account.findMany({
    where: {
      userId,
      accountType: { notIn: ['income', 'expense'] },
      NOT: { id: { startsWith: 'x_' } },
    },
    orderBy: [{ accountType: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      name: true,
      accountType: true,
      currency: true,
      currentBalance: true,
      openingBalance: true,
    },
  });

  const accountIds = accounts.map((a) => a.id);
  const generatedAt = new Date().toISOString();

  if (accountIds.length === 0) {
    return { generatedAt, accounts: [] };
  }

  // 2. Asientos que tocan alguna de esas cuentas (scope por userId). Se
  //    resuelven los movimientos en UNA pasada (O(n)) con la misma regla de
  //    doble entrada del módulo puro (`ledgerSideForAccount`).
  const accountIdSet = new Set(accountIds);
  const transactions = await db.transaction.findMany({
    where: {
      userId,
      OR: [
        { fromAccountId: { in: accountIds } },
        { toAccountId: { in: accountIds } },
      ],
    },
    select: {
      type: true,
      amount: true,
      currency: true,
      fromAccountId: true,
      toAccountId: true,
      occurredOn: true,
    },
    orderBy: { occurredOn: 'asc' },
  });

  const movementsByAccount = new Map<string, LedgerMovement[]>();
  for (const tx of transactions) {
    for (const accountId of [tx.fromAccountId, tx.toAccountId]) {
      if (!accountIdSet.has(accountId)) continue;
      if (isVirtualAccountId(accountId)) continue;
      const side = ledgerSideForAccount(tx, accountId);
      if (!side) continue;
      const movement = toLedgerMovement(tx, side);
      if (!movement) continue;
      const list = movementsByAccount.get(accountId);
      if (list) list.push(movement);
      else movementsByAccount.set(accountId, [movement]);
    }
  }

  // 3. Tasas: solo caché en BD (la lectura NUNCA fetchea — spec fx-rates);
  //    sin dato ⇒ estáticas del repo. Conversión inyectada al módulo puro.
  const rates = (await getLatestCachedRates()) ?? FX_RATES;
  const convert = (amount: number, from: CurrencyCode, to: CurrencyCode) =>
    convertAmountWithRates(amount, from, to, rates);

  // 4. Proyección por cuenta.
  const entries = accounts.map((account) => {
    const currency: CurrencyCode = isCurrencyCode(account.currency)
      ? account.currency
      : 'USD';
    const movements = movementsByAccount.get(account.id) ?? [];
    const derivedBalance = computeDerivedBalance(
      account.openingBalance,
      movements,
      currency,
      convert
    );
    return {
      accountId: account.id,
      name: account.name,
      currency,
      currentBalance: account.currentBalance,
      derivedBalance,
      delta: computeReconciliationDelta(account.currentBalance, derivedBalance, currency),
      lastTransactionAt: lastMovementAt(movements),
      movementCount: movements.length,
    };
  });

  return { generatedAt, accounts: entries };
}
