/**
 * Reconciliación de saldos (Ola 3 · F3 — spec `docs/specs/reconciliation.md`).
 * ---------------------------------------------------------------------------
 * Módulo PURO (cero React / Next / Prisma): calcula el saldo **derivado del
 * ledger** de una cuenta — `openingBalance` + Σ entradas − Σ salidas — a
 * partir de los asientos existentes (doble entrada real ↔ `x_<categoryId>`).
 *
 * Semántica de la doble entrada (convención 11-A0 / `double-entry.ts`):
 * - `expense`  ⇒ cuenta REAL (from) sale −; el destino `x_<categoryId>` es
 *   virtual y NUNCA se reconcilia.
 * - `income`   ⇒ cuenta REAL (to) entra +; el origen `x_<categoryId>` es
 *   virtual y NUNCA se reconcilia.
 * - `transfer` ⇒ − en from, + en to (ambas reales): mueve saldos por cuenta
 *   sin alterar el patrimonio (invariante de `docs/specs/double-entry.md`).
 * - `adjustment` ⇒ − en from real, + en to real: es exactamente el material
 *   con el que ledger y saldo manual pueden reconciliarse.
 *
 * La conversión de monedas es **inyectada** (`ConvertAmountFn`): el módulo no
 * fetchea tasas ni depende de Prisma — el llamador (servidor con la caché FX
 * en BD, o el cliente con las tasas del store) decide las tasas. Aproximación
 * documentada (spec §6): un movimiento en otra moneda se valúa con la tasa
 * vigente; la reconciliación exacta es por moneda.
 */

import { isCurrencyCode, isTransactionType } from './domain';
import type { CurrencyCode, TransactionType } from './domain';
import { CURRENCIES } from './currency';

/** Prefijo de las cuentas virtuales de categoría (`x_<categoryId>`). */
const VIRTUAL_ACCOUNT_PREFIX = 'x_';

/** ¿Es una cuenta virtual de categoría? (nunca se reconcilia — no es patrimonio). */
export function isVirtualAccountId(accountId: string): boolean {
  return accountId.startsWith(VIRTUAL_ACCOUNT_PREFIX);
}

/** Un movimiento del ledger ya resuelto para UNA cuenta. */
export interface LedgerMovement {
  /** Monto del asiento, SIEMPRE positivo (el signo lo lleva `side`). */
  amount: number;
  /** Moneda del asiento (guard canónico; inválida ⇒ la fila no entra). */
  currency: CurrencyCode;
  /** Tipo del asiento (metadata; el signo lo determina `side`). */
  type: TransactionType;
  /** Efecto en la cuenta: `in` suma, `out` resta. */
  side: 'in' | 'out';
  /** Fecha del asiento (ISO string; `Date` se normaliza a ISO). */
  occurredOn: string;
}

/** Entrada mínima que necesita el ledger de una fila de transacción. */
export interface LedgerTransactionInput {
  type: string;
  amount: number;
  currency: string;
  fromAccountId: string;
  toAccountId: string;
  occurredOn: string | Date;
}

/** Función de conversión inyectada (unidades → moneda destino). */
export type ConvertAmountFn = (
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode
) => number;

/**
 * Lado del asiento (`'in' | 'out'`) para `accountId`, o `null` si la cuenta
 * no participa o es virtual:
 * - cuenta virtual `x_*` ⇒ `null` (los asientos reales ↔ virtuales SÍ tocan
 *   la cuenta real del otro lado; la virtual nunca se reconcilia).
 * - `fromAccountId === toAccountId` (auto-transferencia) ⇒ `null`: el efecto
 *   neto es cero para todos.
 * - `fromAccountId === accountId` ⇒ `'out'`; `toAccountId === accountId` ⇒
 *   `'in'`; otra cuenta ⇒ `null`.
 */
export function ledgerSideForAccount(
  tx: Pick<LedgerTransactionInput, 'fromAccountId' | 'toAccountId'>,
  accountId: string
): 'in' | 'out' | null {
  if (isVirtualAccountId(accountId)) return null;
  if (tx.fromAccountId === tx.toAccountId) return null;
  if (tx.fromAccountId === accountId) return 'out';
  if (tx.toAccountId === accountId) return 'in';
  return null;
}

/**
 * Convierte una fila de transacción en movimiento de ledger. Devuelve `null`
 * cuando la fila no es utilizable — misma política honesta que
 * `normalizeTransaction`: una fila corrupta (monto no finito, tipo o moneda
 * fuera del dominio) **no entra** en el ledger (no se inventan datos ni se
 * envenena la suma).
 */
export function toLedgerMovement(
  tx: LedgerTransactionInput,
  side: 'in' | 'out'
): LedgerMovement | null {
  if (!Number.isFinite(tx.amount)) return null;
  if (!isTransactionType(tx.type)) return null;
  if (!isCurrencyCode(tx.currency)) return null;
  return {
    amount: tx.amount,
    currency: tx.currency,
    type: tx.type,
    side,
    occurredOn:
      tx.occurredOn instanceof Date
        ? tx.occurredOn.toISOString()
        : tx.occurredOn,
  };
}

/**
 * Movimientos del ledger de UNA cuenta a partir de sus transacciones
 * (camino puro — lo usan los tests y cualquier consumidor sin BD).
 */
export function ledgerMovementsForAccount(
  transactions: ReadonlyArray<LedgerTransactionInput>,
  accountId: string
): LedgerMovement[] {
  const movements: LedgerMovement[] = [];
  for (const tx of transactions) {
    const side = ledgerSideForAccount(tx, accountId);
    if (!side) continue;
    const movement = toLedgerMovement(tx, side);
    if (movement) movements.push(movement);
  }
  return movements;
}

/**
 * Saldo derivado del ledger: `openingBalance` + Σ entradas − Σ salidas, en la
 * moneda de la cuenta. Los movimientos en OTRA moneda se convierten con la
 * función inyectada (tasas F1; aproximación documentada en la spec §6).
 *
 * Pura: no fetchea, no lee BD, no redondea — el llamador decide el redondeo
 * (`computeReconciliationDelta`) y las tasas.
 */
export function computeDerivedBalance(
  openingBalance: number,
  movements: ReadonlyArray<LedgerMovement>,
  accountCurrency: CurrencyCode,
  convert: ConvertAmountFn
): number {
  let balance = openingBalance;
  for (const movement of movements) {
    const signed = movement.side === 'in' ? movement.amount : -movement.amount;
    balance +=
      movement.currency === accountCurrency
        ? signed
        : convert(signed, movement.currency, accountCurrency);
  }
  return balance;
}

/**
 * Delta de reconciliación `currentBalance − derivedBalance`, redondeado a los
 * decimales de la moneda: el ruido binario del float (p. ej.
 * `0.1 + 0.2 = 0.30000000000000004`) no debe pintar una desviación de
 * "$0.00" como cuenta desviada. `delta === 0` ⇒ reconciliada; `> 0` ⇒ el
 * saldo manual va por delante del ledger; `< 0` ⇒ por detrás.
 */
export function computeReconciliationDelta(
  currentBalance: number,
  derivedBalance: number,
  currency: CurrencyCode
): number {
  const decimals = CURRENCIES[currency]?.decimals ?? 2;
  const factor = 10 ** decimals;
  const rounded = Math.round((currentBalance - derivedBalance) * factor) / factor;
  // Normaliza el −0 (residuo binario redondeado): una cuenta conciliada
  // declara delta `0`, jamás `-0`.
  return rounded === 0 ? 0 : rounded;
}

/**
 * Fecha (ISO) del ÚLTIMO movimiento de la lista; `null` si no hay ninguno
 * (una cuenta sin historial declara `lastTransactionAt: null` — no se
 * inventa actividad, spec §6 regla 6).
 */
export function lastMovementAt(
  movements: ReadonlyArray<LedgerMovement>
): string | null {
  let last: string | null = null;
  let lastTime = -Infinity;
  for (const movement of movements) {
    const time = new Date(movement.occurredOn).getTime();
    if (Number.isFinite(time) && time >= lastTime) {
      lastTime = time;
      last = movement.occurredOn;
    }
  }
  return last;
}
