import { describe, expect, it } from 'vitest';
import { parseLocalDate } from '@/lib/finzen/date-utils';

/**
 * T1.5 (ola 1) — fechas robustas en `parseLocalDate`.
 *
 * Dos familias de pruebas:
 * 1. **Paridad**: las entradas válidas de hoy se comportan byte-idéntico
 *    (mismo día/mes/año/hora que antes del fix).
 * 2. **Robustez**: formatos nuevos (`DD-MM-YYYY`, `YYYY/MM/DD`, años de
 *    2 dígitos) y rechazo SIN ROLLOVER de fechas inexistentes
 *    (`2026-02-30` ya NO puede convertirse en 2 de marzo).
 *
 * Control negativo: si se revierte el fix (dejar que `new Date()` haga
 * rollover), los casos de rechazo fallan — `new Date('2026-02-30')` produce
 * 2026-03-02 en V8, no NaN.
 */
describe('parseLocalDate — paridad (comportamiento histórico intacto)', () => {
  it('interpreta ISO YYYY-MM-DD al mediodía local', () => {
    const d = parseLocalDate('2026-12-22');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(22);
    expect(d.getHours()).toBe(12);
  });

  it('interpreta DD/MM/YYYY inequívoco cuando el primer segmento > 12', () => {
    const d = parseLocalDate('25/11/2026');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(10);
    expect(d.getDate()).toBe(25);
  });

  it('interpreta MM/DD/YYYY inequívoco cuando el segundo segmento > 12', () => {
    const d = parseLocalDate('11/25/2026');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(10);
    expect(d.getDate()).toBe(25);
  });

  it('mantiene DD/MM/YYYY por defecto cuando ambos segmentos <= 12', () => {
    const d = parseLocalDate('05/11/2026');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(10);
    expect(d.getDate()).toBe(5);
  });

  it('acepta meses/días de 1 dígito en formato ISO', () => {
    const d = parseLocalDate('2026-1-5');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(0);
    expect(d.getDate()).toBe(5);
    expect(d.getHours()).toBe(12);
  });

  it('tolera espacios alrededor de la cadena', () => {
    const d = parseLocalDate('  2026-12-22  ');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(22);
  });

  it('bisiesto 29-feb es válido; no bisiesto 29-feb es NaN', () => {
    const leap = parseLocalDate('2024-02-29');
    expect(leap.getFullYear()).toBe(2024);
    expect(leap.getMonth()).toBe(1);
    expect(leap.getDate()).toBe(29);

    const nonLeap = parseLocalDate('2026-02-29');
    expect(isNaN(nonLeap.getTime())).toBe(true);
  });
});

describe('parseLocalDate — formatos nuevos (T1.5)', () => {
  it('DD-MM-YYYY', () => {
    const d = parseLocalDate('23-09-2026');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(23);
    expect(d.getHours()).toBe(12);
  });

  it('MM-DD-YYYY inequívoco (segundo segmento > 12)', () => {
    const d = parseLocalDate('09-25-2026');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(25);
  });

  it('DD-MM-YYYY por defecto cuando ambos <= 12', () => {
    const d = parseLocalDate('05-11-2026');
    expect(d.getMonth()).toBe(10);
    expect(d.getDate()).toBe(5);
  });

  it('YYYY/MM/DD', () => {
    const d = parseLocalDate('2026/09/23');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(23);
    expect(d.getHours()).toBe(12);
  });

  it('DD/MM/YY (año 2 dígitos ⇒ 20YY)', () => {
    const d = parseLocalDate('23/09/26');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(23);
  });

  it('MM/DD/YY inequívoco (segundo segmento > 12)', () => {
    const d = parseLocalDate('09/25/26');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(25);
  });

  it('DD-MM-YY', () => {
    const d = parseLocalDate('23-09-26');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(23);
  });
});

describe('parseLocalDate — rechazo sin rollover (T1.5)', () => {
  const invalid = [
    '2026-02-30', // febrero nunca tiene 30 días (V8 lo rolleaba a 2 mar)
    '2026-13-01', // mes 13 no existe
    '2026-00-10', // mes 0 no existe
    '2026-10-00', // día 0 no existe
    '32/01/2026', // día 32 no existe
    '00/00/0000', // todo cero
    '02/30/2026', // 30 febrero (MM/DD con segundo segmento > 12)
    '2026/02/30', // mismo caso en YYYY/MM/DD
    '32-01-2026', // día 32 en guiones
    '02-30-2026', // 30 febrero en guiones
    '30/02/26', // 30 febrero no existe (año 2 dígitos)
    '1899-12-31', // año fuera de rango (mínimo 1900)
    '3000-01-01', // año fuera de rango (máximo 2999)
  ];

  for (const value of invalid) {
    it(`rechaza sin rollover: ${value}`, () => {
      const d = parseLocalDate(value);
      expect(isNaN(d.getTime())).toBe(true);
    });
  }

  it('control negativo explícito: el rollover de V8 es el bug que se elimina', () => {
    // Si alguien "simplifica" el fix delegando en new Date(), este test falla:
    // V8 convierte 2026-02-30 en 2026-03-02 (rollover silencioso).
    const rollover = new Date('2026-02-30');
    expect(rollover.getMonth()).toBe(2); // marzo — basura aceptada
    expect(isNaN(parseLocalDate('2026-02-30').getTime())).toBe(true); // ahora NaN
  });

  it('cadenas sin patrón conocido siguen el fallback histórico de new Date()', () => {
    // Compatibilidad: texto que no casa con ningún patrón se delega a JS.
    const d = parseLocalDate('December 22, 2026');
    expect(isNaN(d.getTime())).toBe(false);
    expect(d.getFullYear()).toBe(2026);
  });
});