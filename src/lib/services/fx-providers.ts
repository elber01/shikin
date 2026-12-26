/**
 * Proveedores de tasas FX en vivo (Ola 3 — Fase 1; spec `docs/specs/fx-rates.md`).
 *
 * Módulo **puro** (cero Prisma / cero Next): sólo `fetch` + parsers. La caché
 * en BD y la política de frescura viven en `fx-service.ts`; aquí sólo se
 * obtiene el dato crudo del proveedor externo.
 *
 * Fuentes (decisión del plan — la spec fija que "los nombres y el orden de
 * proveedores los fija la implementación"):
 * - **Fiat (DOP, EUR):** `open.er-api.com/v6/latest/USD` — gratis, **sin API
 *   key**, base USD. `USD` y `USDT` NO se fetchean: USD es la referencia (1:1)
 *   y USDT es un stablecoin fijado a 1 (hecho de dominio, no del proveedor).
 * - **Crypto (BTC):** `api.coingecko.com/api/v3/simple/price` — el servicio
 *   deriva `fxRateUsd(BTC) = 1 / btcUsd`.
 *
 * Reglas de la spec (§6):
 * - **Timeout 5 s por fetch**; cualquier fallo ⇒ `ok: false` con un `reason`
 *   SANEADO (`network`/`timeout`/`http`/`parse`) — jamás el mensaje crudo.
 * - **Ningún secret en el código** (los endpoints elegidos no requieren key).
 * - Los parsers son **totales**: payload inválido / campo faltante ⇒ `null`.
 */

import { type CurrencyCode } from '@/lib/finzen/domain';

/** Tasas fiat que produce el proveedor de fiat (USD/USDT los fija el servicio). */
export interface FiatRates {
  /** Unidades de DOP por 1 USD. */
  DOP: number;
  /** Unidades de EUR por 1 USD. */
  EUR: number;
}

/** Motivo SANEADO de un fallo de proveedor (nunca el mensaje crudo del error). */
export type FxProviderFailure = 'network' | 'timeout' | 'http' | 'parse';

/** Resultado de un fetch: dato u motivo saneado (unión discriminada). */
export type FxFetchOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; reason: FxProviderFailure };

/** Timeout por fetch (ms) — spec §2: "Timeout 5 s por fetch". */
const FETCH_TIMEOUT_MS = 5000;

const ER_API_URL = 'https://open.er-api.com/v6/latest/USD';
const COINGECKO_URL =
  'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Número finito y estrictamente positivo (una tasa ≤ 0 o no finita es basura). */
function toPositiveFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/**
 * Parsea el payload de ER API (`{ rates: { DOP, EUR, … } }`, base USD).
 * Total: cualquier forma inesperada o campo faltante/inválido ⇒ `null`.
 */
export function parseErApiPayload(raw: unknown): FiatRates | null {
  if (!isRecord(raw)) return null;
  const rates = raw.rates;
  if (!isRecord(rates)) return null;
  const dop = toPositiveFinite(rates.DOP);
  const eur = toPositiveFinite(rates.EUR);
  if (dop === null || eur === null) return null;
  return { DOP: dop, EUR: eur };
}

/**
 * Parsea el payload de CoinGecko (`{ bitcoin: { usd: <precio> } }`).
 * Devuelve el precio de 1 BTC en USD o `null` si el payload es inválido.
 */
export function parseCoinGeckoPayload(raw: unknown): number | null {
  if (!isRecord(raw)) return null;
  const bitcoin = raw.bitcoin;
  if (!isRecord(bitcoin)) return null;
  return toPositiveFinite(bitcoin.usd);
}

type FetchJsonResult =
  | { ok: true; json: unknown }
  | { ok: false; reason: FxProviderFailure };

/**
 * `fetch` con timeout (AbortController) que NUNCA lanza: cualquier fallo se
 * degrada a un `reason` saneado. El `AbortError` del timeout se distingue del
 * fallo de red genérico.
 */
async function fetchJson(url: string): Promise<FetchJsonResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return { ok: false, reason: 'http' };
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return { ok: false, reason: 'parse' };
    }
    return { ok: true, json };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return { ok: false, reason: isAbort ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

/** Obtiene las tasas fiat (DOP, EUR) de ER API. Nunca lanza. */
export async function fetchFiatRates(): Promise<FxFetchOutcome<FiatRates>> {
  const result = await fetchJson(ER_API_URL);
  if (!result.ok) return result;
  const rates = parseErApiPayload(result.json);
  if (!rates) return { ok: false, reason: 'parse' };
  return { ok: true, value: rates };
}

/** Obtiene el precio de 1 BTC en USD de CoinGecko. Nunca lanza. */
export async function fetchBtcUsdPrice(): Promise<FxFetchOutcome<number>> {
  const result = await fetchJson(COINGECKO_URL);
  if (!result.ok) return result;
  const usd = parseCoinGeckoPayload(result.json);
  if (usd === null) return { ok: false, reason: 'parse' };
  return { ok: true, value: usd };
}

/**
 * Mapa de tasas completo (unidades por 1 USD) a partir de los dos proveedores.
 * `USD` y `USDT` se fijan a 1 (referencia + stablecoin); `BTC` se deriva como
 * `1 / btcUsd`. Devuelve `null` si falta cualquier pierna (el snapshot vivo
 * exige un mapa completo y de una sola procedencia — ver `fx-service.ts`).
 */
export function buildRatesFromProviders(
  fiat: FiatRates,
  btcUsd: number
): Record<CurrencyCode, number> {
  return {
    USD: 1,
    DOP: fiat.DOP,
    EUR: fiat.EUR,
    USDT: 1,
    BTC: 1 / btcUsd,
  };
}