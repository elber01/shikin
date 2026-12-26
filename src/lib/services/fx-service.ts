/**
 * Servicio de tasas FX en vivo (Ola 3 — Fase 1; spec `docs/specs/fx-rates.md`).
 *
 * La **caché vive en BD** (`FxRateSnapshot`, 1 fila por fecha UTC) — NUNCA en
 * memoria: las lambdas serverless no la comparten (misma lección que el rate
 * limit compartido 11-A0). Política de frescura:
 *
 * 1. Último snapshot vigente (TTL 12 h sobre `fetchedAt`) ⇒ se sirve SIN fetch
 *    (`cached: true`, `stale: false`).
 * 2. Vencido o inexistente ⇒ fetch de los proveedores (fiat + crypto, 5 s cada
 *    uno). Éxito ⇒ upsert de la fila de hoy (`date` unique) y se sirve
 *    (`cached: false`, `stale: false`).
 * 3. Fetch fallido ⇒ el último snapshot AUNQUE SEA VIEJO (`stale: true`).
 * 4. Sin snapshot ⇒ estáticos `FX_RATES` (`source: 'static'`, `stale: true`).
 *
 * **Best-effort por diseño:** un fallo de proveedor NUNCA produce un 5xx — se
 * sirve el mejor dato disponible y `source` lo deja visible (spec §3).
 *
 * **La escritura NUNCA fetchea:** `getRateForCurrency` (el que usa el executor
 * de transacciones para stampar `Transaction.fxRateUsd`) es una lectura de BD
 * pura — sin red, sin fetch, y **nunca lanza** (fallo ⇒ `null`; la fila se
 * escribe igual, spec §6 regla 2).
 *
 * Log saneado: sólo `{ scope, source, reason }` — jamás tasas crudas, URLs con
 * credenciales ni el mensaje crudo del error (spec §6 regla 6).
 */

import { db } from '@/lib/db';
import { CURRENCY_CODES, type CurrencyCode } from '@/lib/finzen/domain';
import { FX_RATES } from '@/lib/finzen/currency';
import {
  buildRatesFromProviders,
  fetchBtcUsdPrice,
  fetchFiatRates,
} from '@/lib/services/fx-providers';

/** Procedencia honesta del dato servido (spec §3). */
export type FxSource = 'er_api' | 'coingecko' | 'static';

/** TTL de la caché: 12 horas sobre `fetchedAt` del snapshot. */
export const FX_SNAPSHOT_TTL_MS = 12 * 60 * 60 * 1000;

/** Resultado de la lectura de tasas (contrato de `GET /api/fx/rates`). */
export interface FxRatesResult {
  /** Fecha UTC del snapshot servido (`YYYY-MM-DD`). */
  date: string;
  /** Unidades de cada moneda por 1 USD (mapa completo). */
  rates: Record<CurrencyCode, number>;
  /** Momento en que se obtuvo/produjo el dato (ISO). */
  fetchedAt: string;
  /** Procedencia del dato. */
  source: FxSource;
  /** `true` al servir un snapshot viejo o el fallback estático (degradado). */
  stale: boolean;
  /** `true` si se sirvió una fila de BD sin fetchar (spec §3). */
  cached: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `YYYY-MM-DD` (UTC) de una fecha. */
export function utcDateKey(date: Date): string {
  return date.toISOString().split('T')[0];
}

/** Normaliza la columna `source` de una fila (valor desconocido ⇒ 'static'). */
function asSource(value: string): FxSource {
  return value === 'er_api' || value === 'coingecko' || value === 'static'
    ? value
    : 'static';
}

/**
 * Parsea el JSON `rates` de un snapshot. EXIGE las 5 monedas con número finito
 * positivo: una fila incompleta/corrupta es inservible ⇒ `null` (se degrada a
 * fetch/estáticos en vez de servir un mapa roto).
 */
function parseStoredRates(json: string): Record<CurrencyCode, number> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const rates = {} as Record<CurrencyCode, number>;
  for (const code of CURRENCY_CODES) {
    const value = parsed[code];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }
    rates[code] = value;
  }
  return rates;
}

/** Log saneado de degradación FX: sólo ámbito, fuente y motivo. */
function logFxDegradation(source: string, reason: string): void {
  console.warn('[shikin:fx]', { scope: 'fx', source, reason });
}

/**
 * Intenta refrescar la caché desde los proveedores. Exige AMBAS piernas (fiat
 * + crypto): un snapshot vivo debe ser un mapa completo de una sola
 * procedencia. Éxito ⇒ upsert idempotente de la fila de hoy (`date` unique) y
 * resultado servible; cualquier fallo ⇒ `null` (el llamador degrada).
 */
async function refreshSnapshotFromProviders(
  today: string
): Promise<FxRatesResult | null> {
  const [fiat, btc] = await Promise.all([fetchFiatRates(), fetchBtcUsdPrice()]);

  if (!fiat.ok) {
    logFxDegradation('er_api', fiat.reason);
    return null;
  }
  if (!btc.ok) {
    logFxDegradation('coingecko', btc.reason);
    return null;
  }

  const rates = buildRatesFromProviders(fiat.value, btc.value);
  const fetchedAt = new Date();

  try {
    await db.fxRateSnapshot.upsert({
      where: { date: today },
      create: {
        date: today,
        rates: JSON.stringify(rates),
        source: 'er_api',
        fetchedAt,
      },
      update: {
        rates: JSON.stringify(rates),
        source: 'er_api',
        fetchedAt,
      },
    });
  } catch {
    // El upsert puede chocar (carrera entre lambdas, BD inestable): el dato ya
    // se obtuvo, se sirve igual (la caché se refresca en el próximo intento).
    logFxDegradation('er_api', 'snapshot_write_failed');
  }

  return {
    date: today,
    rates,
    fetchedAt: fetchedAt.toISOString(),
    source: 'er_api',
    stale: false,
    cached: false,
  };
}

/**
 * Tasas FX vigentes con caché en BD (contrato de `GET /api/fx/rates`).
 * Best-effort: jamás lanza por un proveedor caído — degrada a snapshot viejo o
 * estáticos y lo deja visible en `source`/`stale`.
 */
export async function getFxRates(): Promise<FxRatesResult> {
  const today = utcDateKey(new Date());

  // La caché es la autoridad: último snapshot disponible (cualquier fecha). Un
  // fallo de BD degrada a estáticos (nunca 5xx — spec §3).
  const latest = await db.fxRateSnapshot
    .findFirst({ orderBy: { date: 'desc' }, take: 1 })
    .catch(() => null);

  // 1. Snapshot vigente (TTL 12 h) ⇒ se sirve sin fetch.
  if (latest) {
    const ageMs = Date.now() - latest.fetchedAt.getTime();
    if (ageMs <= FX_SNAPSHOT_TTL_MS) {
      const rates = parseStoredRates(latest.rates);
      if (rates) {
        return {
          date: latest.date,
          rates,
          fetchedAt: latest.fetchedAt.toISOString(),
          source: asSource(latest.source),
          stale: false,
          cached: true,
        };
      }
      // Fila corrupta ⇒ se intenta refrescar (paso 2).
    }
  }

  // 2. Vencido/inexistente/corrupto ⇒ fetch de proveedores.
  const refreshed = await refreshSnapshotFromProviders(today);
  if (refreshed) return refreshed;

  // 3. Fetch fallido ⇒ último snapshot aunque sea viejo (stale).
  if (latest) {
    const rates = parseStoredRates(latest.rates);
    if (rates) {
      return {
        date: latest.date,
        rates,
        fetchedAt: latest.fetchedAt.toISOString(),
        source: asSource(latest.source),
        stale: true,
        cached: true,
      };
    }
  }

  // 4. Sin dato ⇒ estáticos del repo (fallback degradado, visible vía source).
  return {
    date: today,
    rates: { ...FX_RATES },
    fetchedAt: new Date().toISOString(),
    source: 'static',
    stale: true,
    cached: false,
  };
}

/**
 * Tasa vigente de una moneda LEYENDO SÓLO la caché en BD — **nunca fetchea**
 * (la escritura de transacciones jamás hace red: spec §6 regla 2) y **nunca
 * lanza** (el executor la usa para stampar `fxRateUsd`; cualquier fallo ⇒
 * `null` y la fila se escribe igual).
 *
 * Devuelve la mejor tasa disponible (el último snapshot, aun si está viejo):
 * una tasa aproximada es más honesta que re-valuar con la de hoy, y `null`
 * queda reservado para "sin dato" (el reporte histórico lo marca aproximado).
 */
export async function getRateForCurrency(
  currency: CurrencyCode
): Promise<number | null> {
  try {
    const latest = await db.fxRateSnapshot.findFirst({
      orderBy: { date: 'desc' },
      take: 1,
      select: { rates: true },
    });
    if (!latest) return null;
    const rates = parseStoredRates(latest.rates);
    if (!rates) return null;
    const rate = rates[currency];
    return typeof rate === 'number' && Number.isFinite(rate) && rate > 0
      ? rate
      : null;
  } catch {
    // Lectura de caché: un fallo degrada a `null`, nunca rompe la escritura.
    return null;
  }
}

/**
 * Último mapa COMPLETO de tasas desde la caché en BD — **nunca fetchea** y
 * **nunca lanza** (sin dato o BD caída ⇒ `null`).
 *
 * Contrapartida de solo lectura de `getFxRates` para consumidores que NO deben
 * disparar red (analytics/valuaciones de presupuesto, Ola 3 · F2): refrescar
 * la caché es trabajo del endpoint de tasas (`GET /api/fx/rates`), no de una
 * lectura. El llamador degrada a `FX_RATES` cuando recibe `null` (misma
 * política degradada que el paso 4 de `getFxRates`).
 */
export async function getLatestCachedRates(): Promise<
  Record<CurrencyCode, number> | null
> {
  try {
    const latest = await db.fxRateSnapshot.findFirst({
      orderBy: { date: 'desc' },
      take: 1,
      select: { rates: true },
    });
    if (!latest) return null;
    return parseStoredRates(latest.rates);
  } catch {
    // Lectura de caché: un fallo degrada a `null`, nunca rompe la lectura.
    return null;
  }
}