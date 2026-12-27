import type { CurrencyCode } from './currency';
import { convertAmount, FX_RATES } from './currency';

/**
 * Compute net worth from a list of accounts.
 * - asset, investment, equity → ADD to net worth
 * - liability → SUBTRACT from net worth (uses absolute value of balance)
 * - income, expense → IGNORE (these are virtual category accounts, not real accounts)
 *
 * @param accounts Array of accounts with accountType, currentBalance, currency
 * @param baseCurrency The base currency to convert to
 * @param rates Tasas por 1 USD (Ola 3, aditivo): ausente ⇒ `FX_RATES` estáticas
 * @returns Net worth in base currency
 */
export function computeNetWorth(
  accounts: { accountType: string; currentBalance: number; currency: string }[],
  baseCurrency: CurrencyCode,
  rates: Record<CurrencyCode, number> = FX_RATES
): number {
  return accounts.reduce((sum, a) => {
    const converted = convertAmount(
      a.currentBalance,
      a.currency as CurrencyCode,
      baseCurrency,
      rates
    );
    switch (a.accountType) {
      case 'asset':
      case 'investment':
      case 'equity':
        return sum + converted;
      case 'liability':
        // Liabilities are stored as positive numbers representing debt.
        // Subtract the absolute value from net worth.
        return sum - Math.abs(converted);
      default:
        // income, expense — these are virtual, not real accounts
        return sum;
    }
  }, 0);
}

/**
 * Compute total assets (only asset + investment accounts).
 */
export function computeTotalAssets(
  accounts: { accountType: string; currentBalance: number; currency: string }[],
  baseCurrency: CurrencyCode,
  rates: Record<CurrencyCode, number> = FX_RATES
): number {
  return accounts
    .filter(a => a.accountType === 'asset' || a.accountType === 'investment')
    .reduce((sum, a) => sum + convertAmount(a.currentBalance, a.currency as CurrencyCode, baseCurrency, rates), 0);
}

/**
 * Compute total liabilities (only liability accounts).
 * Returns a positive number representing total debt.
 */
export function computeTotalLiabilities(
  accounts: { accountType: string; currentBalance: number; currency: string }[],
  baseCurrency: CurrencyCode,
  rates: Record<CurrencyCode, number> = FX_RATES
): number {
  return accounts
    .filter(a => a.accountType === 'liability')
    .reduce((sum, a) => sum + Math.abs(convertAmount(a.currentBalance, a.currency as CurrencyCode, baseCurrency, rates)), 0);
}

/**
 * Compute total equity (only equity accounts).
 * Equity ADDS to net worth (asset + investment + equity − liability).
 * Income/expense (virtual category accounts) are ignored, like in the rest
 * of the net-worth math.
 */
export function computeTotalEquity(
  accounts: { accountType: string; currentBalance: number; currency: string }[],
  baseCurrency: CurrencyCode,
  rates: Record<CurrencyCode, number> = FX_RATES
): number {
  return accounts
    .filter(a => a.accountType === 'equity')
    .reduce((sum, a) => sum + convertAmount(a.currentBalance, a.currency as CurrencyCode, baseCurrency, rates), 0);
}

// ────────────────────────────────────────────────────────────────────────
// Flujos mensuales & historia de net worth — datos REALES (sin placeholders)
// ────────────────────────────────────────────────────────────────────────

interface FlowTx {
  type: string;
  amount: number;
  currency: string;
  occurredOn: string | Date;
}

export interface MonthlyFlow {
  /** YYYY-MM */
  key: string;
  year: number;
  /** 0-11 */
  month: number;
  income: number;
  expenses: number;
  /** income - expenses */
  net: number;
}

/**
 * Flujos (income/expense convertidos a baseCurrency) agregados por mes natural,
 * para los últimos `months` meses terminando en `endMonth`/`endYear` inclusive.
 * Las transferencias entre cuentas reales no alteran el net worth → se ignoran.
 */
export function computeMonthlyFlows(
  transactions: FlowTx[],
  baseCurrency: CurrencyCode,
  months: number,
  endYear: number,
  endMonth: number,
  rates: Record<CurrencyCode, number> = FX_RATES
): MonthlyFlow[] {
  const buckets = new Map<string, MonthlyFlow>();
  const flows: MonthlyFlow[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(endYear, endMonth - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const flow: MonthlyFlow = { key, year: d.getFullYear(), month: d.getMonth(), income: 0, expenses: 0, net: 0 };
    buckets.set(key, flow);
    flows.push(flow);
  }
  for (const tx of transactions) {
    if (tx.type !== 'income' && tx.type !== 'expense') continue;
    const d = new Date(tx.occurredOn);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const flow = buckets.get(key);
    if (!flow) continue; // fuera de la ventana
    const v = convertAmount(tx.amount, tx.currency as CurrencyCode, baseCurrency, rates);
    if (tx.type === 'income') flow.income += v;
    else flow.expenses += v;
  }
  for (const flow of flows) flow.net = flow.income - flow.expenses;
  return flows;
}

/**
 * Flujo del mes natural inmediatamente anterior al mes visualizado.
 * Una sola ventana de un mes evita comparar accidentalmente con dos meses atrás.
 */
export function computePreviousMonthlyFlow(
  transactions: FlowTx[],
  baseCurrency: CurrencyCode,
  viewYear: number,
  viewMonth: number,
  rates: Record<CurrencyCode, number> = FX_RATES
): MonthlyFlow {
  return computeMonthlyFlows(transactions, baseCurrency, 1, viewYear, viewMonth - 1, rates)[0];
}

/**
 * Reconstruye la historia del net worth hacia atrás a partir del valor actual:
 * netWorth(M) = netWorthActual − Σ flujos netos de los meses POSTERIORES a M.
 * Aproximación válida porque cada income/expense mueve cuentas reales
 * (double-entry) y las transferencias reales netean a cero.
 */
export function computeNetWorthHistory(
  currentNetWorth: number,
  flows: MonthlyFlow[]
): number[] {
  const history: number[] = [];
  let remaining = currentNetWorth;
  for (let i = flows.length - 1; i >= 0; i--) {
    history[i] = remaining;
    remaining -= flows[i].net;
  }
  return history;
}

/**
 * Variación porcentual mes-vs-mes-anterior.
 * `undefined` cuando no hay base de comparación (mes anterior = 0) —
 * mostrar "+0%" inventado engaña al usuario.
 */
export function computeDelta(current: number, previous: number): number | undefined {
  if (previous === 0) return undefined;
  return ((current - previous) / Math.abs(previous)) * 100;
}

// ────────────────────────────────────────────────────────────────────────
// Serie completa de patrimonio neto (Ola 3 · F6 — spec
// `docs/specs/net-worth-chart.md`)
// ────────────────────────────────────────────────────────────────────────

export interface NetWorthSeriesPoint {
  /** YYYY-MM */
  key: string;
  year: number;
  /** 0-11 */
  month: number;
  /** Patrimonio neto al cierre del mes, en la moneda base. */
  value: number;
  /**
   * El mes está en curso — el punto NO es un cierre y crece con el mes
   * (spec §6 regla 2: se marca como parcial, nunca se disfraza).
   */
  partial: boolean;
}

/**
 * Serie COMPLETA de la historia del net worth: desde el mes del primer
 * movimiento hasta el mes actual (parcial). Es la misma reconstrucción hacia
 * atrás de `computeNetWorthHistory`, extendida a todo el historial cargado.
 *
 * Honestidad (spec §4/§6):
 * - Sin transacciones ⇒ serie vacía — NUNCA se inventa historia.
 * - El último punto es `currentNetWorth` verbatim: quien llama pasa la MISMA
 *   cifra que muestra hoy (paridad estructural con `computeNetWorth`).
 * - Los meses sin flujos quedan planos (dato real: el net worth no se movió).
 * - Cada punto se valúa con las `rates` recibidas (tasas vigentes — límite
 *   declarado de la spec; no hay re-valuación histórica).
 *
 * Función pura: `now` se inyecta para que los tests sean deterministas.
 */
export function computeNetWorthSeries(
  transactions: FlowTx[],
  currentNetWorth: number,
  baseCurrency: CurrencyCode,
  rates: Record<CurrencyCode, number>,
  now: Date
): NetWorthSeriesPoint[] {
  if (transactions.length === 0) return [];
  let earliest = now;
  for (const tx of transactions) {
    const d = new Date(tx.occurredOn);
    if (d.getTime() < earliest.getTime()) earliest = d;
  }
  const monthsBack = Math.max(
    1,
    (now.getFullYear() - earliest.getFullYear()) * 12 +
      (now.getMonth() - earliest.getMonth()) +
      1
  );
  const flows = computeMonthlyFlows(
    transactions,
    baseCurrency,
    monthsBack,
    now.getFullYear(),
    now.getMonth(),
    rates
  );
  const history = computeNetWorthHistory(currentNetWorth, flows);
  return flows.map((flow, i) => ({
    key: flow.key,
    year: flow.year,
    month: flow.month,
    value: history[i],
    partial:
      i === flows.length - 1 &&
      flow.year === now.getFullYear() &&
      flow.month === now.getMonth(),
  }));
}
