import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FX_RATES } from '@/lib/finzen/currency';

/**
 * Ola 3 — Fase 1: `fx-service` contra un fake de BD EN MEMORIA + `fetch`
 * stubbeado (spec `docs/specs/fx-rates.md` §8). **Cero red real**: el `fetch`
 * global se sustituye en cada test. Se verifica la política de caché:
 * - snapshot de hoy vigente ⇒ se sirve SIN fetch (`cached`, no `stale`),
 * - sin snapshot + proveedores sanos ⇒ fetch + upsert del snapshot de hoy,
 * - sin snapshot + proveedores caídos ⇒ estáticos (`source: 'static'`),
 * - snapshot viejo + caídos ⇒ se sirve el viejo (`stale`, `cached`),
 * - TTL vencido + sanos ⇒ refresco,
 * - `getRateForCurrency` NUNCA fetcha y NUNCA lanza (fallo de BD ⇒ `null`).
 *
 * `src/lib/db.ts` REAL nunca se importa (fake con `vi.mock('@/lib/db')`).
 */

interface FakeSnapshot {
  date: string;
  rates: string;
  source: string;
  fetchedAt: Date;
}

const { snapshots, fakeDb, state } = vi.hoisted(() => {
  const snapshots: FakeSnapshot[] = [];
  const state = { failFindFirst: false };
  const fakeDb = {
    fxRateSnapshot: {
      findFirst: async (args?: { select?: { rates?: boolean } }) => {
        if (state.failFindFirst) throw new Error('db down');
        if (snapshots.length === 0) return null;
        const latest = [...snapshots].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
        if (args?.select?.rates) return { rates: latest.rates };
        return latest;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { date: string };
        create: FakeSnapshot;
        update: Partial<FakeSnapshot>;
      }) => {
        const existing = snapshots.find((s) => s.date === where.date);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row: FakeSnapshot = { ...create };
        snapshots.push(row);
        return row;
      },
    },
  };
  return { snapshots, fakeDb, state };
});

vi.mock('@/lib/db', () => ({ db: fakeDb }));

const {
  getFxRates,
  getRateForCurrency,
  getLatestCachedRates,
  utcDateKey,
  FX_SNAPSHOT_TTL_MS,
} = await import('@/lib/services/fx-service');

/** Stub de `fetch` que responde según el proveedor (URL). */
function stubFetch(fiat: unknown, coingecko: unknown): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.includes('er-api')) {
      return { ok: true, json: async () => fiat };
    }
    if (url.includes('coingecko')) {
      return { ok: true, json: async () => coingecko };
    }
    return { ok: false, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Stub de `fetch` que SIEMPRE falla (proveedor caído). */
function stubFetchDown(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, json: async () => ({}) }))
  );
}

beforeEach(() => {
  snapshots.length = 0;
  state.failFindFirst = false;
  vi.unstubAllGlobals();
});

describe('getFxRates — política de caché', () => {
  it('sirve el snapshot de hoy vigente SIN fetchar (cached, no stale)', async () => {
    const today = utcDateKey(new Date());
    snapshots.push({
      date: today,
      rates: JSON.stringify({ USD: 1, DOP: 61, EUR: 0.91, USDT: 1, BTC: 0.00001 }),
      source: 'er_api',
      fetchedAt: new Date(), // recién obtenido ⇒ dentro del TTL
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await getFxRates();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.cached).toBe(true);
    expect(result.stale).toBe(false);
    expect(result.source).toBe('er_api');
    expect(result.rates.DOP).toBe(61);
    expect(result.date).toBe(today);
  });

  it('sin snapshot fetcha los proveedores, guarda el snapshot de hoy y lo sirve', async () => {
    stubFetch({ base: 'USD', rates: { USD: 1, DOP: 62.5, EUR: 0.9 } }, { bitcoin: { usd: 100000 } });

    const result = await getFxRates();

    expect(result.source).toBe('er_api');
    expect(result.stale).toBe(false);
    expect(result.cached).toBe(false);
    expect(result.rates.USD).toBe(1);
    expect(result.rates.DOP).toBe(62.5);
    expect(result.rates.EUR).toBe(0.9);
    expect(result.rates.USDT).toBe(1);
    expect(result.rates.BTC).toBeCloseTo(1 / 100000, 12);

    // Quedó guardado el snapshot de hoy (idempotente por `date` unique).
    const today = utcDateKey(new Date());
    const saved = snapshots.find((s) => s.date === today);
    expect(saved).toBeDefined();
    expect(saved!.source).toBe('er_api');
  });

  it('sin snapshot y con proveedores caídos sirve los estáticos (source static, stale)', async () => {
    stubFetchDown();

    const result = await getFxRates();

    expect(result.source).toBe('static');
    expect(result.stale).toBe(true);
    expect(result.cached).toBe(false);
    expect(result.rates).toEqual(FX_RATES);
  });

  it('con snapshot viejo y proveedores caídos sirve el viejo (stale, cached)', async () => {
    snapshots.push({
      date: '2026-12-01',
      rates: JSON.stringify({ USD: 1, DOP: 58, EUR: 0.88, USDT: 1, BTC: 0.00002 }),
      source: 'er_api',
      fetchedAt: new Date(Date.now() - FX_SNAPSHOT_TTL_MS - 60_000), // viejo
    });
    stubFetchDown();

    const result = await getFxRates();

    expect(result.stale).toBe(true);
    expect(result.cached).toBe(true);
    expect(result.source).toBe('er_api');
    expect(result.rates.DOP).toBe(58);
    expect(result.date).toBe('2026-12-01');
  });

  it('con TTL vencido y proveedores sanos refresca el snapshot (no stale, no cached)', async () => {
    snapshots.push({
      date: '2026-12-01',
      rates: JSON.stringify({ USD: 1, DOP: 58, EUR: 0.88, USDT: 1, BTC: 0.00002 }),
      source: 'er_api',
      fetchedAt: new Date(Date.now() - FX_SNAPSHOT_TTL_MS - 60_000),
    });
    stubFetch({ rates: { DOP: 63, EUR: 0.93 } }, { bitcoin: { usd: 90000 } });

    const result = await getFxRates();

    expect(result.stale).toBe(false);
    expect(result.cached).toBe(false);
    expect(result.rates.DOP).toBe(63);
    expect(result.rates.BTC).toBeCloseTo(1 / 90000, 12);
    const today = utcDateKey(new Date());
    expect(snapshots.find((s) => s.date === today)).toBeDefined();
  });

  it('un snapshot con rates corruptos se degrada a fetch (no sirve un mapa roto)', async () => {
    snapshots.push({
      date: utcDateKey(new Date()),
      rates: '{json-rot0',
      source: 'er_api',
      fetchedAt: new Date(),
    });
    stubFetch({ rates: { DOP: 60, EUR: 0.9 } }, { bitcoin: { usd: 80000 } });

    const result = await getFxRates();

    expect(result.source).toBe('er_api');
    expect(result.stale).toBe(false);
    expect(result.rates.DOP).toBe(60);
  });
});

describe('getRateForCurrency — lectura de caché sin red', () => {
  it('devuelve la tasa del último snapshot', async () => {
    snapshots.push({
      date: '2026-12-20',
      rates: JSON.stringify({ USD: 1, DOP: 61.5, EUR: 0.91, USDT: 1, BTC: 0.000015 }),
      source: 'er_api',
      fetchedAt: new Date(),
    });
    await expect(getRateForCurrency('DOP')).resolves.toBe(61.5);
    await expect(getRateForCurrency('BTC')).resolves.toBe(0.000015);
    await expect(getRateForCurrency('USD')).resolves.toBe(1);
  });

  it('sin snapshot ⇒ null', async () => {
    await expect(getRateForCurrency('DOP')).resolves.toBeNull();
  });

  it('JSON de rates corrupto ⇒ null', async () => {
    snapshots.push({
      date: '2026-12-20',
      rates: '{invalid',
      source: 'er_api',
      fetchedAt: new Date(),
    });
    await expect(getRateForCurrency('DOP')).resolves.toBeNull();
  });

  it('NUNCA fetcha: la escritura de transacciones lee solo la caché', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    snapshots.push({
      date: '2026-12-20',
      rates: JSON.stringify({ USD: 1, DOP: 61.5, EUR: 0.91, USDT: 1, BTC: 0.000015 }),
      source: 'er_api',
      fetchedAt: new Date(),
    });

    await getRateForCurrency('DOP');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un fallo de BD ⇒ null (nunca lanza — la escritura no puede romper por FX)', async () => {
    state.failFindFirst = true;
    await expect(getRateForCurrency('DOP')).resolves.toBeNull();
  });
});

describe('getLatestCachedRates — mapa completo de solo lectura (Ola 3 · F2)', () => {
  it('devuelve el mapa del último snapshot (las 5 monedas)', async () => {
    snapshots.push({
      date: '2026-12-20',
      rates: JSON.stringify({ USD: 1, DOP: 61.5, EUR: 0.91, USDT: 1, BTC: 0.000015 }),
      source: 'er_api',
      fetchedAt: new Date(),
    });

    await expect(getLatestCachedRates()).resolves.toEqual({
      USD: 1,
      DOP: 61.5,
      EUR: 0.91,
      USDT: 1,
      BTC: 0.000015,
    });
  });

  it('un snapshot VIEJO se sirve igual (la frescura la gestiona `getFxRates`)', async () => {
    snapshots.push({
      date: '2020-01-01',
      rates: JSON.stringify({ USD: 1, DOP: 50, EUR: 0.8, USDT: 1, BTC: 0.00001 }),
      source: 'er_api',
      fetchedAt: new Date(Date.now() - FX_SNAPSHOT_TTL_MS * 10), // muy viejo
    });

    const rates = await getLatestCachedRates();
    expect(rates?.DOP).toBe(50);
  });

  it('sin snapshot ⇒ null (el llamador degrada a estáticos)', async () => {
    await expect(getLatestCachedRates()).resolves.toBeNull();
  });

  it('JSON de rates corrupto ⇒ null (no sirve un mapa roto)', async () => {
    snapshots.push({
      date: '2026-12-20',
      rates: '{invalid',
      source: 'er_api',
      fetchedAt: new Date(),
    });

    await expect(getLatestCachedRates()).resolves.toBeNull();
  });

  it('un snapshot INCOMPLETO (falta una moneda) ⇒ null', async () => {
    snapshots.push({
      date: '2026-12-20',
      rates: JSON.stringify({ USD: 1, DOP: 61.5 }),
      source: 'er_api',
      fetchedAt: new Date(),
    });

    await expect(getLatestCachedRates()).resolves.toBeNull();
  });

  it('NUNCA fetchea: es una lectura de caché pura (cero red)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    snapshots.push({
      date: '2026-12-20',
      rates: JSON.stringify({ USD: 1, DOP: 61.5, EUR: 0.91, USDT: 1, BTC: 0.000015 }),
      source: 'er_api',
      fetchedAt: new Date(),
    });

    await getLatestCachedRates();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un fallo de BD ⇒ null (nunca lanza)', async () => {
    state.failFindFirst = true;
    await expect(getLatestCachedRates()).resolves.toBeNull();
  });
});