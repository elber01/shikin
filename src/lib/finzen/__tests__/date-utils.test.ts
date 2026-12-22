import { describe, expect, it } from 'vitest';
import { parseLocalDate } from '@/lib/finzen/date-utils';

describe('parseLocalDate', () => {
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
});
