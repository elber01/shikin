import { formatRelativeDateSafe } from './date-utils';
import { type CurrencyCode } from './domain';

/**
 * `CurrencyCode` y su guard viven en `src/lib/finzen/domain.ts` (FUENTE
 * CANÓNICA — AGENTS.md §5). Aquí solo se RE-EXPORTAN para no romper los
 * ficheros que ya importan desde `currency.ts`.
 */
export type { CurrencyCode } from './domain';
export { CURRENCY_CODES, isCurrencyCode } from './domain';

export type Locale = 'es' | 'en';

export const CURRENCIES: Record<
  CurrencyCode,
  { symbol: string; name: string; decimals: number; color: string }
> = {
  USD: { symbol: '$', name: 'US Dollar', decimals: 2, color: 'var(--info)' },
  DOP: { symbol: 'RD$', name: 'Dominican Peso', decimals: 2, color: 'var(--warning)' },
  EUR: { symbol: '€', name: 'Euro', decimals: 2, color: 'var(--primary)' },
  USDT: { symbol: '₮', name: 'Tether', decimals: 2, color: 'var(--usdt)' },
  BTC: { symbol: '₿', name: 'Bitcoin', decimals: 8, color: 'var(--btc)' },
};

// Approximate static FX rates relative to USD (for demo only)
export const FX_RATES: Record<CurrencyCode, number> = {
  USD: 1,
  DOP: 60.5,
  EUR: 0.92,
  USDT: 1,
  BTC: 0.0000145, // 1 USD ≈ 0.0000145 BTC
};

/**
 * Conversión con un mapa de tasas INYECTADO (Ola 3 — spec
 * `docs/specs/fx-rates.md`). Las tasas son unidades por 1 USD; los cruces se
 * derivan vía USD. Función pura (la usan el servidor y el cliente).
 */
export function convertAmountWithRates(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: Record<CurrencyCode, number>
): number {
  if (from === to) return amount;
  const usd = amount / rates[from];
  return usd * rates[to];
}

/**
 * Conversión de montos. `rates` es **opcional y aditivo** (Ola 3): ausente ⇒
 * fallback a `FX_RATES` (comportamiento de hoy, byte-idéntico para los ~28
 * consumidores actuales); presente ⇒ tasas vivas inyectadas. `formatMoney` no
 * cambia (sólo formatea; no convierte).
 */
export function convertAmount(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: Record<CurrencyCode, number> = FX_RATES
): number {
  return convertAmountWithRates(amount, from, to, rates);
}

export function formatMoney(
  amount: number,
  currency: CurrencyCode,
  locale: Locale = 'es',
  opts?: { showSymbol?: boolean; compact?: boolean }
): string {
  const { showSymbol = true, compact = false } = opts ?? {};
  const meta = CURRENCIES[currency];
  const intlLocale = locale === 'es' ? 'es-DO' : 'en-US';

  if (compact && Math.abs(amount) >= 1000) {
    const formatted = new Intl.NumberFormat(intlLocale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(amount);
    return showSymbol ? `${meta.symbol}${formatted}` : formatted;
  }

  const formatted = new Intl.NumberFormat(intlLocale, {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  }).format(Math.abs(amount));

  const sign = amount < 0 ? '-' : '';
  if (!showSymbol) return `${sign}${formatted}`;
  return `${sign}${meta.symbol}${formatted}`;
}

export function formatDate(date: Date | string, locale: Locale = 'es'): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const intlLocale = locale === 'es' ? 'es-DO' : 'en-US';
  return new Intl.DateTimeFormat(intlLocale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatRelativeDate(
  date: Date | string,
  locale: Locale = 'es'
): string {
  // Use the safe version that never shows negative days
  return formatRelativeDateSafe(date, locale);
}
