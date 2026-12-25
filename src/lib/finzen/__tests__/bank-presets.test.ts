import { describe, expect, it } from 'vitest';
import { BANK_PRESETS, autoMapColumns, normalizeHeader, type BankPreset } from '@/lib/finzen/bank-presets';

/**
 * T1.2 (ola 1) — `autoMapColumns` con la columna OPCIONAL de moneda.
 *
 * El plan T1.2 pedía "extender los 33 fixtures existentes" de autoMapColumns:
 * NO existen fixtures de autoMapColumns en el repo (verificado 24-dic-2026 —
 * grep de `autoMapColumns` en `*.test.ts` = 0). Se crean fixtures focales:
 * mapeo de moneda por preset + regresión de los campos históricos.
 */

const presetByKey = (key: string): BankPreset => {
  const preset = BANK_PRESETS.find((p) => p.key === key);
  if (!preset) throw new Error(`preset ausente: ${key}`);
  return preset;
};

describe('autoMapColumns — columna de moneda (T1.2)', () => {
  const currencyHeaders = ['Moneda', 'Currency', 'Tipo de moneda', 'Tipo moneda', 'MONEDA', 'tipo de moneda'];

  for (const preset of BANK_PRESETS) {
    it(`el preset "${preset.key}" mapea la columna de moneda cuando existe`, () => {
      for (const header of currencyHeaders) {
        const mapping = autoMapColumns(['Fecha', 'Monto', header], preset);
        expect(mapping.currency, `header "${header}"`).toBe(header);
      }
    });

    it(`el preset "${preset.key}" NO inventa moneda cuando el archivo no trae columna`, () => {
      const mapping = autoMapColumns(['Fecha', 'Monto', 'Descripción'], preset);
      expect(mapping.currency).toBeUndefined();
      // Los campos históricos siguen mapeando (regresión).
      expect(mapping.date).toBe('Fecha');
    });
  }

  it('un header "tipo" NO se mapea como moneda (guard de colisión)', () => {
    for (const preset of BANK_PRESETS) {
      const mapping = autoMapColumns(['Fecha', 'Monto', 'Tipo'], preset);
      expect(mapping.currency, preset.key).toBeUndefined();
    }
  });

  it('mapea fecha/moneda juntos y conserva los campos históricos (bpd)', () => {
    const bpd = presetByKey('bpd');
    const mapping = autoMapColumns(
      ['Fecha Movimiento', 'Descripción', 'Retiro', 'Depósito', 'Monto', 'Moneda'],
      bpd
    );
    expect(mapping.date).toBe('Fecha Movimiento');
    expect(mapping.description).toBe('Descripción');
    expect(mapping.amount).toBe('Monto');
    expect(mapping.currency).toBe('Moneda');
  });

  it('el preset generic mapea currency en inglés', () => {
    const generic = presetByKey('generic');
    const mapping = autoMapColumns(['Date', 'Description', 'Amount', 'Currency'], generic);
    expect(mapping.currency).toBe('Currency');
    expect(mapping.date).toBe('Date');
    expect(mapping.amount).toBe('Amount');
  });
});

describe('normalizeHeader — base de los aliases de moneda', () => {
  it('minúsculas + sin acentos', () => {
    expect(normalizeHeader('Tipo de Moneda')).toBe('tipo de moneda');
    expect(normalizeHeader('MONEDA')).toBe('moneda');
    expect(normalizeHeader('  Currency  ')).toBe('currency');
  });
});