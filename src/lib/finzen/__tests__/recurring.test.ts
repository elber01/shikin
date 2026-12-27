import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CATCH_UP_CAP,
  dateKeyToUtcNoon,
  dueDates,
  hasMoreDueDates,
  isRecurrenceFrequency,
  isRecurrenceStatus,
  isRecurringType,
  isValidDateKey,
  nextOccurrence,
  occurrenceAt,
  utcDateKey,
} from '@/lib/finzen/recurring';

/**
 * Ola 3 · F6 — motor PURO de recurrencias (spec `docs/specs/recurring.md` §8).
 *
 * Locks:
 * - Cálculo de vencimientos por frecuencia (semanal/quincenal/mensual/
 *   trimestral/anual) con **clamp a fin de mes** (31-ene ⇒ 28/29-feb) y
 *   29-feb → 28-feb al anualizar.
 * - `nextOccurrence`: estrictamente después; ancla cuando `after` le precede;
 *   `null` con frecuencia/ancla/after inválidos (función total).
 * - `dueDates`: desde `nextRunAt` hasta `now`, respetando `endDate` y con
 *   **catch-up acotado** (tope por pasada).
 * - Guards totales de frecuencia/tipo/estado y validación de clave de fecha.
 */

describe('recurring — guards totales', () => {
  it('isRecurrenceFrequency solo admite el enum', () => {
    expect(isRecurrenceFrequency('weekly')).toBe(true);
    expect(isRecurrenceFrequency('biweekly')).toBe(true);
    expect(isRecurrenceFrequency('monthly')).toBe(true);
    expect(isRecurrenceFrequency('quarterly')).toBe(true);
    expect(isRecurrenceFrequency('yearly')).toBe(true);
    expect(isRecurrenceFrequency('daily')).toBe(false);
    expect(isRecurrenceFrequency('')).toBe(false);
    expect(isRecurrenceFrequency(null)).toBe(false);
    expect(isRecurrenceFrequency(42)).toBe(false);
  });

  it('isRecurringType admite income/expense/transfer pero NO adjustment', () => {
    expect(isRecurringType('income')).toBe(true);
    expect(isRecurringType('expense')).toBe(true);
    expect(isRecurringType('transfer')).toBe(true);
    expect(isRecurringType('adjustment')).toBe(false);
    expect(isRecurringType('nope')).toBe(false);
  });

  it('isRecurrenceStatus solo admite active/paused', () => {
    expect(isRecurrenceStatus('active')).toBe(true);
    expect(isRecurrenceStatus('paused')).toBe(true);
    expect(isRecurrenceStatus('ended')).toBe(false);
  });

  it('isValidDateKey valida calendario real (sin rollover silencioso)', () => {
    expect(isValidDateKey('2026-01-15')).toBe(true);
    expect(isValidDateKey('2024-02-29')).toBe(true); // bisiesto
    expect(isValidDateKey('2026-02-28')).toBe(true);
    expect(isValidDateKey('2026-02-29')).toBe(false); // no bisiesto
    expect(isValidDateKey('2026-02-30')).toBe(false); // no existe
    expect(isValidDateKey('2026-13-01')).toBe(false); // mes inválido
    expect(isValidDateKey('2026-01-32')).toBe(false); // día inválido
    expect(isValidDateKey('2026-1-5')).toBe(false); // sin ceros
    expect(isValidDateKey('nope')).toBe(false);
    expect(isValidDateKey(null)).toBe(false);
  });
});

describe('recurring — dateKeyToUtcNoon / utcDateKey', () => {
  it('round-trip clave ↔ mediodía UTC', () => {
    const key = '2026-03-15';
    const noon = dateKeyToUtcNoon(key);
    expect(noon.getUTCHours()).toBe(12);
    expect(utcDateKey(noon)).toBe(key);
  });

  it('clave inválida ⇒ Date(NaN)', () => {
    expect(Number.isNaN(dateKeyToUtcNoon('2026-02-30').getTime())).toBe(true);
  });
});

describe('recurring — occurrenceAt (ancla + n·frecuencia)', () => {
  it('mensual con clamp a fin de mes (31-ene ⇒ 28-feb en no bisiesto)', () => {
    const anchor = { y: 2026, m: 1, d: 31 };
    expect(occurrenceAt(anchor, 'monthly', 0)).toBe('2026-01-31');
    expect(occurrenceAt(anchor, 'monthly', 1)).toBe('2026-02-28');
    expect(occurrenceAt(anchor, 'monthly', 2)).toBe('2026-03-31');
    expect(occurrenceAt(anchor, 'monthly', 3)).toBe('2026-04-30');
  });

  it('mensual en año bisiesto (31-ene ⇒ 29-feb)', () => {
    const anchor = { y: 2024, m: 1, d: 31 };
    expect(occurrenceAt(anchor, 'monthly', 1)).toBe('2024-02-29');
  });

  it('anual: 29-feb ⇒ 28-feb en no bisiesto, 29-feb en bisiesto', () => {
    const anchor = { y: 2024, m: 2, d: 29 };
    expect(occurrenceAt(anchor, 'yearly', 0)).toBe('2024-02-29');
    expect(occurrenceAt(anchor, 'yearly', 1)).toBe('2025-02-28');
    expect(occurrenceAt(anchor, 'yearly', 2)).toBe('2026-02-28');
    expect(occurrenceAt(anchor, 'yearly', 3)).toBe('2027-02-28');
    expect(occurrenceAt(anchor, 'yearly', 4)).toBe('2028-02-29');
  });

  it('semanal (+7) y quincenal (+14)', () => {
    const anchor = { y: 2026, m: 1, d: 1 };
    expect(occurrenceAt(anchor, 'weekly', 0)).toBe('2026-01-01');
    expect(occurrenceAt(anchor, 'weekly', 1)).toBe('2026-01-08');
    expect(occurrenceAt(anchor, 'weekly', 5)).toBe('2026-02-05');
    expect(occurrenceAt(anchor, 'biweekly', 1)).toBe('2026-01-15');
    expect(occurrenceAt(anchor, 'biweekly', 3)).toBe('2026-02-12'); // +42 días
  });

  it('trimestral (+3 meses con clamp)', () => {
    const anchor = { y: 2026, m: 1, d: 31 };
    expect(occurrenceAt(anchor, 'quarterly', 0)).toBe('2026-01-31');
    expect(occurrenceAt(anchor, 'quarterly', 1)).toBe('2026-04-30');
    expect(occurrenceAt(anchor, 'quarterly', 2)).toBe('2026-07-31');
  });
});

describe('recurring — nextOccurrence', () => {
  it('primera ocurrencia estrictamente después de `after`', () => {
    expect(nextOccurrence('2026-01-15', 'monthly', '2026-01-15')).toBe('2026-02-15');
    expect(nextOccurrence('2026-01-15', 'monthly', '2026-01-20')).toBe('2026-02-15');
    expect(nextOccurrence('2026-01-01', 'weekly', '2026-01-01')).toBe('2026-01-08');
    expect(nextOccurrence('2026-01-15', 'quarterly', '2026-01-15')).toBe('2026-04-15');
    expect(nextOccurrence('2026-01-15', 'yearly', '2026-01-15')).toBe('2027-01-15');
  });

  it('con clamp: 31-ene → 28-feb → 31-mar', () => {
    expect(nextOccurrence('2026-01-31', 'monthly', '2026-01-31')).toBe('2026-02-28');
    expect(nextOccurrence('2026-01-31', 'monthly', '2026-02-28')).toBe('2026-03-31');
  });

  it('`after` anterior al ancla ⇒ el ancla es la primera ocurrencia', () => {
    expect(nextOccurrence('2026-01-31', 'monthly', '2026-01-15')).toBe('2026-01-31');
    expect(nextOccurrence('2026-06-01', 'yearly', '2020-01-01')).toBe('2026-06-01');
  });

  it('función total: entrada inválida ⇒ null', () => {
    expect(nextOccurrence('2026-01-15', 'daily', '2026-01-15')).toBeNull();
    expect(nextOccurrence('2026-02-30', 'monthly', '2026-01-15')).toBeNull();
    expect(nextOccurrence('2026-01-15', 'monthly', 'nope')).toBeNull();
  });

  it('salto grande (varios años) sin bucle infinito', () => {
    // anchor 2020, after 2030: debe encontrar 2030-x sin iterar 120+ veces.
    const next = nextOccurrence('2020-03-10', 'monthly', '2030-03-10');
    expect(next).toBe('2030-04-10');
  });
});

describe('recurring — dueDates', () => {
  const rule = (over: Partial<Parameters<typeof dueDates>[0]> = {}) => ({
    anchorDate: '2026-01-15',
    frequency: 'monthly',
    nextRunAt: dateKeyToUtcNoon('2026-01-15'),
    ...over,
  });

  it('genera las ocurrencias desde nextRunAt hasta now (inclusive)', () => {
    const dates = dueDates(rule(), '2026-03-20');
    expect(dates).toEqual(['2026-01-15', '2026-02-15', '2026-03-15']);
  });

  it('sin vencimientos (nextRunAt en el futuro) ⇒ []', () => {
    const dates = dueDates(
      { anchorDate: '2026-06-15', frequency: 'monthly', nextRunAt: dateKeyToUtcNoon('2026-06-15') },
      '2026-03-20'
    );
    expect(dates).toEqual([]);
  });

  it('catch-up acotado: tope por pasada (excedente no se consume)', () => {
    const many = {
      anchorDate: '2025-01-15',
      frequency: 'monthly' as const,
      nextRunAt: dateKeyToUtcNoon('2025-01-15'),
    };
    // 13 ocurrencias vencidas (2025-01 … 2026-01), tope 3.
    const dates = dueDates(many, '2026-01-20', 3);
    expect(dates).toEqual(['2025-01-15', '2025-02-15', '2025-03-15']);
    expect(dates).toHaveLength(3);
  });

  it('tope por defecto = DEFAULT_CATCH_UP_CAP', () => {
    expect(DEFAULT_CATCH_UP_CAP).toBe(24);
    const many = {
      anchorDate: '2020-01-15',
      frequency: 'monthly' as const,
      nextRunAt: dateKeyToUtcNoon('2020-01-15'),
    };
    // Décadas de ocurrencias vencidas; el tope limita la pasada.
    const dates = dueDates(many, '2026-01-20');
    expect(dates).toHaveLength(DEFAULT_CATCH_UP_CAP);
    expect(dates[0]).toBe('2020-01-15');
  });

  it('respeta endDate (no materializa vencimientos posteriores)', () => {
    const dates = dueDates(
      rule({ endDate: '2026-03-01' }),
      '2026-05-01'
    );
    expect(dates).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('frecuencia inválida ⇒ []', () => {
    expect(dueDates(rule({ frequency: 'daily' }), '2026-03-20')).toEqual([]);
  });

  it('ancla inválida ⇒ []', () => {
    expect(dueDates(rule({ anchorDate: '2026-02-30' }), '2026-03-20')).toEqual([]);
  });

  it('nextRunAt anterior al ancla se trata como el ancla', () => {
    const dates = dueDates(
      {
        anchorDate: '2026-02-15',
        frequency: 'monthly',
        nextRunAt: dateKeyToUtcNoon('2026-01-15'), // anterior al ancla
      },
      '2026-03-20'
    );
    expect(dates).toEqual(['2026-02-15', '2026-03-15']);
  });

  it('acepta nextRunAt como string ISO', () => {
    const dates = dueDates(
      {
        anchorDate: '2026-01-15',
        frequency: 'monthly',
        nextRunAt: dateKeyToUtcNoon('2026-01-15').toISOString(),
      },
      '2026-02-20'
    );
    expect(dates).toEqual(['2026-01-15', '2026-02-15']);
  });
});

describe('recurring — hasMoreDueDates', () => {
  it('hay más vencimientos <= now después de `afterKey`', () => {
    const rule = { anchorDate: '2025-01-15', frequency: 'monthly' as const };
    expect(hasMoreDueDates(rule, '2025-03-15', '2026-01-20')).toBe(true);
  });

  it('no hay más (el siguiente cae después de now)', () => {
    const rule = { anchorDate: '2026-01-15', frequency: 'monthly' as const };
    expect(hasMoreDueDates(rule, '2026-03-15', '2026-03-20')).toBe(false);
  });

  it('respeta endDate (el siguiente cae después del fin ⇒ no hay más)', () => {
    const rule = { anchorDate: '2026-01-15', frequency: 'monthly' as const, endDate: '2026-02-28' };
    expect(hasMoreDueDates(rule, '2026-02-15', '2026-05-01')).toBe(false);
  });

  it('frecuencia inválida ⇒ false', () => {
    expect(hasMoreDueDates({ anchorDate: '2026-01-15', frequency: 'daily' }, '2026-01-15', '2026-03-01')).toBe(
      false
    );
  });
});