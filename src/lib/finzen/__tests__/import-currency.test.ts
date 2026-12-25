import { describe, expect, it } from 'vitest';
import { detectFileCurrency, resolveRowCurrency } from '@/lib/finzen/import-currency';
import type { CurrencyCode } from '@/lib/finzen/domain';

/**
 * T1.2 (ola 1, Q2-A) — moneda por fila en importaciones.
 *
 * Contrato:
 * - código válido del archivo (case-insensitive, con espacios) ⇒ gana;
 * - vacío/ausente/inválido ⇒ fallback (cuenta destino ?? baseCurrency);
 * - NUNCA convierte (la FX viva es la ola 3).
 *
 * Control negativo: las aserciones de fallback con valor inválido y la de
 * normalización de mayúsculas fallan contra implementaciones ingenuas
 * (confiar en el valor crudo ⇒ 'XYZ' colaría; case-sensitive ⇒ 'usd'
 * perdería la moneda del archivo).
 */

const VALID: CurrencyCode[] = ['USD', 'DOP', 'EUR', 'USDT', 'BTC'];

describe('resolveRowCurrency — monedas válidas', () => {
  for (const code of VALID) {
    it(`acepta ${code} tal cual`, () => {
      expect(resolveRowCurrency(code, 'DOP')).toBe(code);
    });
  }

  it('normaliza mayúsculas (los archivos usan usd/Usd)', () => {
    expect(resolveRowCurrency('usd', 'DOP')).toBe('USD');
    expect(resolveRowCurrency('Usd', 'DOP')).toBe('USD');
    expect(resolveRowCurrency('eur', 'USD')).toBe('EUR');
    expect(resolveRowCurrency('usdt', 'BTC')).toBe('USDT');
  });

  it('tolera espacios alrededor del código', () => {
    expect(resolveRowCurrency('  DOP  ', 'USD')).toBe('DOP');
    expect(resolveRowCurrency('\tUSD\n', 'EUR')).toBe('USD');
  });

  it('el valor del archivo gana sobre el fallback (no convierte)', () => {
    // Fallback USD + archivo DOP ⇒ DOP (la moneda del archivo es primaria).
    expect(resolveRowCurrency('DOP', 'USD')).toBe('DOP');
  });
});

describe('resolveRowCurrency — vacío/inválido ⇒ fallback honesto', () => {
  it('vacío, blank, null y undefined caen al fallback', () => {
    expect(resolveRowCurrency('', 'USD')).toBe('USD');
    expect(resolveRowCurrency('   ', 'DOP')).toBe('DOP');
    expect(resolveRowCurrency(null, 'EUR')).toBe('EUR');
    expect(resolveRowCurrency(undefined, 'BTC')).toBe('BTC');
  });

  it('un código inexistente cae al fallback (nunca se interpola)', () => {
    expect(resolveRowCurrency('XYZ', 'DOP')).toBe('DOP');
    expect(resolveRowCurrency('MXX', 'USD')).toBe('USD');
  });

  it('texto con acentos/símbolos no es moneda válida (cae al fallback)', () => {
    // 'DÓP' no es un código soportado: caer al fallback es honesto; inventar
    // la equivalencia sería una conversión silenciosa.
    expect(resolveRowCurrency('DÓP', 'USD')).toBe('USD');
    expect(resolveRowCurrency('RD$', 'DOP')).toBe('DOP');
    expect(resolveRowCurrency('peso mexicano', 'USD')).toBe('USD');
  });

  it('CONTROL NEGATIVO: un valor inválido NO puede colarse como moneda', () => {
    // Una implementación ingenua (`return rawValue as CurrencyCode`) colaría
    // 'XYZ' ⇒ formatMoney/convertAmount producirían NaN aguas abajo. Esta
    // aserción es precisamente lo que esa implementación rompería.
    const result = resolveRowCurrency('XYZ', 'DOP');
    expect(VALID).toContain(result);
    expect(result).toBe('DOP');
  });
});

describe('detectFileCurrency — moneda a nivel de archivo (chip/aviso)', () => {
  it('devuelve la primera celda válida', () => {
    expect(detectFileCurrency([null, '', 'usd', 'DOP'])).toBe('USD');
    expect(detectFileCurrency(['DOP', 'USD'])).toBe('DOP');
  });

  it('null si ninguna celda trae una moneda reconocible', () => {
    expect(detectFileCurrency([null, '', '   '])).toBeNull();
    expect(detectFileCurrency(['XYZ', 'RD$'])).toBeNull();
    expect(detectFileCurrency([])).toBeNull();
  });
});