import { describe, expect, it } from 'vitest';
import {
  buildRatesFromProviders,
  parseCoinGeckoPayload,
  parseErApiPayload,
} from '@/lib/services/fx-providers';

/**
 * Ola 3 — Fase 1: parsers PUROS de los proveedores FX (spec
 * `docs/specs/fx-rates.md` §8). Cero red: sólo se prueba el parseo de payloads
 * de ejemplo (válidos / inválidos / campos faltantes ⇒ `null`).
 */
describe('fx-providers — parseErApiPayload', () => {
  it('extrae DOP y EUR de un payload válido (base USD)', () => {
    const rates = parseErApiPayload({
      base: 'USD',
      rates: { USD: 1, DOP: 62.35, EUR: 0.92, GBP: 0.79 },
    });
    expect(rates).toEqual({ DOP: 62.35, EUR: 0.92 });
  });

  it('rechaza un payload que no es un objeto', () => {
    expect(parseErApiPayload(null)).toBeNull();
    expect(parseErApiPayload('nope')).toBeNull();
    expect(parseErApiPayload([1, 2, 3])).toBeNull();
  });

  it('rechaza un payload sin `rates` o con `rates` no-objeto', () => {
    expect(parseErApiPayload({ base: 'USD' })).toBeNull();
    expect(parseErApiPayload({ rates: 'nope' })).toBeNull();
    expect(parseErApiPayload({ rates: [] })).toBeNull();
  });

  it('rechaza cuando falta DOP o EUR', () => {
    expect(parseErApiPayload({ rates: { USD: 1, EUR: 0.92 } })).toBeNull();
    expect(parseErApiPayload({ rates: { USD: 1, DOP: 62.35 } })).toBeNull();
    expect(parseErApiPayload({ rates: {} })).toBeNull();
  });

  it('rechaza tasas no finitas, negativas o cero', () => {
    expect(parseErApiPayload({ rates: { DOP: 'mucho', EUR: 0.92 } })).toBeNull();
    expect(parseErApiPayload({ rates: { DOP: -1, EUR: 0.92 } })).toBeNull();
    expect(parseErApiPayload({ rates: { DOP: 0, EUR: 0.92 } })).toBeNull();
    expect(parseErApiPayload({ rates: { DOP: NaN, EUR: 0.92 } })).toBeNull();
    expect(parseErApiPayload({ rates: { DOP: Infinity, EUR: 0.92 } })).toBeNull();
    expect(parseErApiPayload({ rates: { DOP: 62.35, EUR: null } })).toBeNull();
  });
});

describe('fx-providers — parseCoinGeckoPayload', () => {
  it('extrae el precio de BTC en USD de un payload válido', () => {
    expect(parseCoinGeckoPayload({ bitcoin: { usd: 108000 } })).toBe(108000);
  });

  it('rechaza un payload que no es un objeto', () => {
    expect(parseCoinGeckoPayload(null)).toBeNull();
    expect(parseCoinGeckoPayload('nope')).toBeNull();
    expect(parseCoinGeckoPayload([])).toBeNull();
  });

  it('rechaza cuando falta `bitcoin` o `usd`', () => {
    expect(parseCoinGeckoPayload({})).toBeNull();
    expect(parseCoinGeckoPayload({ bitcoin: {} })).toBeNull();
    expect(parseCoinGeckoPayload({ bitcoin: 'nope' })).toBeNull();
  });

  it('rechaza precios no finitos, negativos o cero', () => {
    expect(parseCoinGeckoPayload({ bitcoin: { usd: 'mucho' } })).toBeNull();
    expect(parseCoinGeckoPayload({ bitcoin: { usd: -5 } })).toBeNull();
    expect(parseCoinGeckoPayload({ bitcoin: { usd: 0 } })).toBeNull();
    expect(parseCoinGeckoPayload({ bitcoin: { usd: NaN } })).toBeNull();
  });
});

describe('fx-providers — buildRatesFromProviders', () => {
  it('construye el mapa completo por 1 USD (USD/USDT fijados a 1, BTC derivado)', () => {
    const rates = buildRatesFromProviders({ DOP: 62.35, EUR: 0.92 }, 100000);
    expect(rates).toEqual({
      USD: 1,
      DOP: 62.35,
      EUR: 0.92,
      USDT: 1,
      BTC: 1 / 100000,
    });
  });

  it('el mapa cubre las 5 monedas del dominio con tasas positivas', () => {
    const rates = buildRatesFromProviders({ DOP: 60, EUR: 0.9 }, 50000);
    for (const value of Object.values(rates)) {
      expect(value).toBeGreaterThan(0);
      expect(Number.isFinite(value)).toBe(true);
    }
    expect(Object.keys(rates)).toHaveLength(5);
  });
});