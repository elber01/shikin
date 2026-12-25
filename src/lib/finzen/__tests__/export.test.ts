import { describe, expect, it } from 'vitest';
import {
  buildExportRows,
  exportTransactionsCsv,
  exportTransactionsJson,
  prependCsvBom,
  type ExportContext,
  type ExportRow,
} from '@/lib/finzen/export';

/**
 * P1 — Export de transacciones (convención 10-U0).
 *
 * El CSV conserva el header histórico y el escapado RFC 4180; el JSON de
 * respaldo conserva `id`, `tags` e `importSource` VERBATIM (los usa
 * `POST /api/restore`).
 */
const CTX: ExportContext = {
  categories: [{ id: 'cat-1', name: 'Comida', nameEs: 'Comida', nameEn: 'Food' }],
  accounts: [{ id: 'acc-1', name: 'Cuenta corriente' }],
  locale: 'es',
  baseCurrency: 'DOP',
};

function row(overrides: Partial<ExportRow> = {}): ExportRow {
  return {
    id: 'tx-1',
    type: 'expense',
    amount: 100,
    currency: 'DOP',
    occurredOn: '2026-11-15T10:00:00.000Z',
    description: 'Cena',
    categoryId: 'cat-1',
    fromAccountId: 'acc-1',
    toAccountId: 'x_cat-1',
    tags: 'manual,extra',
    importSource: 'csv',
    ...overrides,
  };
}

describe('exportTransactionsCsv', () => {
  it('emite el header exacto', () => {
    const csv = exportTransactionsCsv([row()], CTX);
    expect(csv.split('\n')[0]).toBe(
      'Date,Type,Amount,Currency,Description,Category,Account'
    );
  });

  it('serializa una fila con las celdas de texto entrecomilladas', () => {
    const csv = exportTransactionsCsv([row()], CTX);
    expect(csv.split('\n')[1]).toBe(
      '2026-11-15,expense,100,DOP,"Cena","Comida","Cuenta corriente"'
    );
  });

  it('escapa las comillas internas según RFC 4180 ("" doubling)', () => {
    const csv = exportTransactionsCsv([row({ description: 'Cafe "El Rincon"' })], CTX);
    expect(csv).toContain('"Cafe ""El Rincon"""');
  });

  it('una celda con comas y saltos de línea no rompe las columnas', () => {
    // T1.4: los saltos de línea INTERNOS ya no se conservan (se sanitizan a
    // espacio), así que cada transacción ocupa exactamente una línea física.
    const csv = exportTransactionsCsv([row({ description: 'a,b\nc"d' })], CTX);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('Date,Type,Amount,Currency,Description,Category,Account');
    expect(lines).toHaveLength(2); // cabecera + 1 fila (sin salto interno)
    expect(csv).toContain('"a,b c""d"');
  });

  it('sin categoría o cuenta deja la celda vacía', () => {
    const csv = exportTransactionsCsv(
      [row({ categoryId: null, fromAccountId: 'x_cat-9', toAccountId: 'x_cat-9' })],
      CTX
    );
    expect(csv.split('\n')[1]).toBe('2026-11-15,expense,100,DOP,"Cena","",""');
  });

  it('neutraliza formula injection en celdas CSV (=, +, -, @)', () => {
    const csv = exportTransactionsCsv(
      [row({ description: '=SUM(A1:A2)' })],
      CTX
    );
    expect(csv.split('\n')[1]).toContain('"\'=SUM(A1:A2)"');
  });

  // ---- T1.4 (ola 1): sanitización de caracteres de control ----

  it('T1.4: sanitiza saltos de línea y tabuladores internos a espacios', () => {
    const csv = exportTransactionsCsv(
      [row({ description: 'linea1\nlinea2\tlinea3' })],
      CTX
    );
    expect(csv).toContain('"linea1 linea2 linea3"');
    // Una sola fila física por transacción (el \n interno ya no existe).
    expect(csv.split('\n')).toHaveLength(2);
  });

  it('T1.4: sanitiza \\r, \\x00 y \\x7F internos', () => {
    const csv = exportTransactionsCsv(
      [row({ description: 'a\rb\x00c\u007Fd' })],
      CTX
    );
    expect(csv).toContain('"a b c d"');
    expect(csv).not.toContain('\r');
    expect(csv).not.toContain('\x00');
    expect(csv).not.toContain('\u007F');
  });

  it('T1.4: el prefijo anti-injection sobrevive a la sanitización (=\\n...)', () => {
    // Un valor que empieza con `=` y lleva \n después: el apóstrofo se aplica
    // sobre el valor ORIGINAL y el \n se sanitiza, sin perder la mitigación.
    const csv = exportTransactionsCsv(
      [row({ description: '=CMD|c\nx' })],
      CTX
    );
    expect(csv.split('\n')[1]).toContain('"\'=CMD|c x"');
  });

  it('T1.4: CONTROL NEGATIVO — sin la sanitización el \\n rompería la fila', () => {
    // Demostración del bug que elimina T1.4: un CSV ingenuo que NO sanitiza
    // parte la celda en dos líneas al hacer split('\n').
    const unsanitized = `"a,b\nc""d"`; // lo que producía el código viejo
    expect(unsanitized.split('\n')).toHaveLength(2); // fila partida (basura)
    // Con la sanitización actual, esto NO ocurre:
    const csv = exportTransactionsCsv([row({ description: 'a,b\nc"d' })], CTX);
    expect(csv.split('\n')).toHaveLength(2); // cabecera + 1 fila
  });
});

describe('prependCsvBom (T1.4 — helper puro, sin DOM)', () => {
  it('prepende el BOM UTF-8 cuando falta', () => {
    expect(prependCsvBom('Date,Type')).toBe('\uFEFFDate,Type');
  });

  it('no duplica el BOM si ya está presente', () => {
    expect(prependCsvBom('\uFEFFDate,Type')).toBe('\uFEFFDate,Type');
  });

  it('maneja contenido vacío', () => {
    expect(prependCsvBom('')).toBe('\uFEFF');
  });
});

describe('exportTransactionsJson', () => {
  it('conserva id, tags e importSource VERBATIM (compatibilidad con /api/restore)', () => {
    const json = exportTransactionsJson([row()], CTX);
    const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe('tx-1');
    expect(parsed[0].tags).toBe('manual,extra');
    expect(parsed[0].importSource).toBe('csv');
  });

  it('preserva un array de tags tal cual (sin convertirlo a CSV)', () => {
    const json = exportTransactionsJson([row({ tags: ['a', 'b'] })], CTX);
    const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
    expect(parsed[0].tags).toEqual(['a', 'b']);
  });

  it('preserva importSource null', () => {
    const json = exportTransactionsJson([row({ importSource: null })], CTX);
    const parsed = JSON.parse(json) as Array<Record<string, unknown>>;
    expect(parsed[0].importSource).toBeNull();
  });

  it('con envelope, los metadatos quedan junto a las transacciones', () => {
    const json = exportTransactionsJson([row()], CTX, {
      exportedAt: '2026-11-15T00:00:00.000Z',
      filterApplied: { dateFilter: 'all', categoryFilter: 'all', search: '' },
    });
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed.exportedAt).toBe('2026-11-15T00:00:00.000Z');
    expect(parsed.filterApplied).toEqual({
      dateFilter: 'all',
      categoryFilter: 'all',
      search: '',
    });
    expect(Array.isArray(parsed.transactions)).toBe(true);
  });
});

describe('buildExportRows', () => {
  it('resuelve la categoría y la cuenta por nombre localizado', () => {
    const rows = buildExportRows([row()], CTX);
    expect(rows[0].category).toBe('Comida');
    expect(rows[0].account).toBe('Cuenta corriente');
    expect(rows[0].date).toBe('2026-11-15');
  });
});
