// Date utilities for Shikin — timezone-safe for America/Santo_Domingo

/** Rango de años aceptado por `parseLocalDate` (T1.5, ola 1). */
const MIN_YEAR = 1900;
const MAX_YEAR = 2999;

/** Último día del mes (1-based). `lastDayOfMonth(2026, 2)` → 28. */
function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * Valida un calendario real (T1.5): año 1900–2999, mes 1–12 y día
 * 1..último del mes (con bisiestos). Sin esto, `2026-02-30` hacía rollover
 * silencioso a marzo (`new Date('2026-02-30')` → 2 mar) y las filas basura
 * de un CSV se importaban como si fueran válidas.
 */
function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < MIN_YEAR || year > MAX_YEAR) return false;
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= lastDayOfMonth(year, month);
}

/** Date a las 12:00 LOCAL (mediodía: inmune a cambios de zona/horario). */
function noonLocal(year: number, month: number, day: number): Date {
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

/**
 * Desambigua las dos primeras partes de una fecha `A/B/AÑO`: si solo una
 * puede ser mes (≤ 12) y la otra no (> 12), gana la que puede ser mes;
 * si ambas son ≤ 12, por defecto DD/MM (LatAm/DO). El resultado se valida
 * después contra el calendario real (`isValidCalendarDate`).
 */
function resolveDayMonth(first: number, second: number): { month: number; day: number } {
  const isMonthFirst = first <= 12 && second > 12;
  return isMonthFirst
    ? { month: first, day: second }
    : { month: second, day: first };
}

/**
 * Parsea un par (mes, día) + año ya resueltos; `Date(NaN)` si el calendario
 * no es real (sin rollover silencioso).
 */
function toValidatedLocalDate(year: number, month: number, day: number): Date {
  return isValidCalendarDate(year, month, day) ? noonLocal(year, month, day) : new Date(NaN);
}

/**
 * Parse a date string as a LOCAL date set to noon LOCAL time (not UTC midnight).
 * This prevents the "off by one day" bug when the server is in UTC
 * but the user is in America/Santo_Domingo (UTC-4).
 *
 * Formatos aceptados (T1.5):
 * - `YYYY-MM-DD` (ISO, el más común en CSVs)
 * - `YYYY/MM/DD`
 * - `DD/MM/YYYY` o `MM/DD/YYYY` (se desambigua cuando una parte > 12;
 *   por defecto DD/MM para LatAm/DO)
 * - `DD-MM-YYYY` o `MM-DD-YYYY` (misma desambiguación)
 * - `DD/MM/YY`, `MM/DD/YY`, `DD-MM-YY` y `MM-DD-YY` (año de 2 dígitos ⇒ 20YY)
 *
 * **Sin rollover**: una fecha que casa con un patrón pero es calendaria­
 *icamente inválida (`2026-02-30`, `2026-13-01`, `32/01/2026`, `00/00/0000`,
 * año fuera de 1900–2999) devuelve `Date(NaN)` — NO se delega al fallback
 * `new Date()`, porque V8 la convertiría en un día del mes siguiente (p.ej.
 * `new Date('2026-02-30')` → 2 mar), que es justo el bug que esta tarea
 * elimina. Los consumidores de importación cuentan el NaN como fila
 * `skipped` (honestidad de datos: copy `import.invalid`/`import.bankInvalid`).
 *
 * Las cadenas que NO casan con ningún patrón siguen el fallback histórico
 * `new Date(dateStr)` (compatibilidad).
 */
export function parseLocalDate(dateStr: string): Date {
  const trimmed = dateStr.trim();

  // YYYY-MM-DD (ISO, most common from CSVs)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    return toValidatedLocalDate(parseInt(year, 10), parseInt(month, 10), parseInt(day, 10));
  }

  // YYYY/MM/DD
  const yearFirstMatch = trimmed.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (yearFirstMatch) {
    const [, year, month, day] = yearFirstMatch;
    return toValidatedLocalDate(parseInt(year, 10), parseInt(month, 10), parseInt(day, 10));
  }

  // DD/MM/YYYY | MM/DD/YYYY (disambiguate when one part > 12; default DD/MM for LatAm/DO)
  const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slashMatch) {
    const [, rawFirst, rawSecond, rawYear] = slashMatch;
    const { month, day } = resolveDayMonth(parseInt(rawFirst, 10), parseInt(rawSecond, 10));
    return toValidatedLocalDate(parseInt(rawYear, 10), month, day);
  }

  // DD-MM-YYYY | MM-DD-YYYY (misma desambiguación)
  const dashMatch = trimmed.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
  if (dashMatch) {
    const [, rawFirst, rawSecond, rawYear] = dashMatch;
    const { month, day } = resolveDayMonth(parseInt(rawFirst, 10), parseInt(rawSecond, 10));
    return toValidatedLocalDate(parseInt(rawYear, 10), month, day);
  }

  // DD/MM/YY | MM/DD/YY (año de 2 dígitos ⇒ 20YY; el lookahead evita
  // confundir un año de 4 dígitos con dos de 2)
  const shortYearSlashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})(?!\d)/);
  if (shortYearSlashMatch) {
    const [, rawFirst, rawSecond, rawYear] = shortYearSlashMatch;
    const { month, day } = resolveDayMonth(parseInt(rawFirst, 10), parseInt(rawSecond, 10));
    return toValidatedLocalDate(2000 + parseInt(rawYear, 10), month, day);
  }

  // DD-MM-YY | MM-DD-YY
  const shortYearDashMatch = trimmed.match(/^(\d{1,2})-(\d{1,2})-(\d{2})(?!\d)/);
  if (shortYearDashMatch) {
    const [, rawFirst, rawSecond, rawYear] = shortYearDashMatch;
    const { month, day } = resolveDayMonth(parseInt(rawFirst, 10), parseInt(rawSecond, 10));
    return toValidatedLocalDate(2000 + parseInt(rawYear, 10), month, day);
  }

  // Fallback: let JS try to parse it (cadenas que no casan con ningún patrón)
  const fallback = new Date(dateStr);
  if (!isNaN(fallback.getTime())) {
    // Set to noon to avoid timezone edge cases
    fallback.setHours(12, 0, 0, 0);
    return fallback;
  }

  return new Date(NaN); // Invalid date
}

/**
 * Convert a Date to a YYYY-MM-DD string using LOCAL date components.
 * This is the inverse of parseLocalDate.
 */
export function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Convert a Date to an ISO string that preserves the LOCAL date.
 * Sets time to noon UTC to avoid midnight timezone shifts.
 */
export function toStorageISOString(d: Date): string {
  // Use noon UTC to avoid any timezone shifting the date
  const year = d.getFullYear();
  const month = d.getMonth();
  const day = d.getDate();
  return new Date(Date.UTC(year, month, day, 12, 0, 0, 0)).toISOString();
}

/**
 * Format a relative date string that NEVER shows negative values.
 * If the date is in the future or today, returns "Hoy" / "Today".
 */
export function formatRelativeDateSafe(
  date: Date | string,
  locale: string = 'es'
): string {
  let d: Date;
  if (typeof date === 'string') {
    // Parse the stored date. If it's an ISO string, extract just the date part
    // to avoid timezone issues
    const datePart = date.split('T')[0];
    d = parseLocalDate(datePart);
  } else {
    d = new Date(date);
    d.setHours(12, 0, 0, 0); // Normalize to noon
  }

  const now = new Date();
  now.setHours(12, 0, 0, 0); // Normalize to noon for comparison

  const diffMs = now.getTime() - d.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (locale === 'es') {
    if (diffDays <= 0) return 'Hoy';
    if (diffDays === 1) return 'Ayer';
    if (diffDays < 7) return `Hace ${diffDays} días`;
    return new Intl.DateTimeFormat('es-DO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(d);
  }

  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

/**
 * Mes natural parseado desde su clave `YYYY-MM`.
 */
export interface ParsedMonth {
  /** Clave canónica `YYYY-MM`. */
  month: string;
  year: number;
  /** Índice 0-11 del mes. */
  monthIndex: number;
  /** Primer día del mes en hora LOCAL. */
  date: Date;
  /** Primer día (`YYYY-MM-DD`). */
  from: string;
  /** Último día (`YYYY-MM-DD`). */
  to: string;
}

/**
 * Parsea una clave de mes `YYYY-MM` (p.ej. `2026-11`).
 *
 * Función PURA y TOTAL: devuelve `null` si el valor no es un mes válido
 * (formato incorrecto o mes fuera de 1..12, p.ej. `2026-13`). Los endpoints
 * que la usan traducen ese `null` a `400 invalid_month`.
 */
export function parseMonthKey(value: string | null | undefined): ParsedMonth | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})$/.exec(value.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;

  const lastDay = new Date(year, month, 0).getDate();
  const monthKey = `${match[1]}-${match[2]}`;

  return {
    month: monthKey,
    year,
    monthIndex: month - 1,
    date: new Date(year, month - 1, 1, 0, 0, 0, 0),
    from: `${monthKey}-01`,
    to: `${monthKey}-${String(lastDay).padStart(2, '0')}`,
  };
}

/**
 * Normalize a category name for matching.
 * - Trims whitespace
 * - Removes extra spaces
 * - Converts to lowercase
 * - Removes accents (á → a, ñ → n)
 * - Removes trailing punctuation
 */
export function normalizeCategoryName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Remove accents
    .replace(/\s+/g, ' ') // Normalize spaces
    .replace(/[.,;:]+$/, '') // Remove trailing punctuation
    .trim();
}

/**
 * Default category aliases for fuzzy matching.
 * Maps common Spanish/English variations to canonical names.
 */
export const CATEGORY_ALIASES: Record<string, string> = {
  // Food
  'comida': 'Food', 'alimentacion': 'Food', 'alimentos': 'Food',
  'supermercado': 'Food', 'super': 'Food', 'groceries': 'Food',
  'restaurante': 'Food', 'restaurantes': 'Food', 'restaurant': 'Food',
  'cafe': 'Food', 'cafeteria': 'Food',
  // Housing
  'vivienda': 'Housing', 'casa': 'Housing', 'renta': 'Housing',
  'alquiler': 'Housing', 'rent': 'Housing', 'hipoteca': 'Housing',
  'mantenimiento': 'Housing', 'condominio': 'Housing',
  // Transport
  'transporte': 'Transport', 'transport': 'Transport',
  'gasolina': 'Transport', 'combustible': 'Transport', 'gas': 'Transport',
  'uber': 'Transport', 'taxi': 'Transport', 'bus': 'Transport',
  // Leisure
  'ocio': 'Leisure', 'entretenimiento': 'Leisure',
  'cine': 'Leisure', 'peliculas': 'Leisure', 'movies': 'Leisure',
  // Utilities
  'servicios': 'Utilities', 'utilities': 'Utilities',
  'luz': 'Utilities', 'electricidad': 'Utilities', 'electric': 'Utilities',
  'agua': 'Utilities', 'internet': 'Utilities', 'telefono': 'Utilities',
  // Health
  'salud': 'Health', 'health': 'Health',
  'medicamentos': 'Health', 'medico': 'Health', 'doctor': 'Health',
  'farmacia': 'Health', 'pharmacy': 'Health',
  // Shopping
  'compras': 'Shopping', 'shopping': 'Shopping',
  'ropa': 'Shopping', 'clothes': 'Shopping', 'tienda': 'Shopping',
  // Income
  'salario': 'Salary', 'salary': 'Salary', 'sueldo': 'Salary',
  'pago': 'Salary', 'nomina': 'Salary',
  'freelance': 'Freelance', 'independiente': 'Freelance',
  'ingreso pasivo': 'Passive Income', 'pasivo': 'Passive Income',
  'reembolso': 'Refund', 'refund': 'Refund', 'devolucion': 'Refund',
  // Investment
  'inversion': 'Investment', 'investment': 'Investment',
  'inversiones': 'Investment', 'crypto': 'Investment',
  'btc': 'Investment', 'bitcoin': 'Investment',
  // Other
  'otros': 'Other', 'other': 'Other', 'varios': 'Other',
  'gastos varios': 'Other',
};

/**
 * Try to match a category name to a known category.
 * Returns the category name if found, or null if no match.
 */
export function matchCategory(
  inputName: string,
  knownCategories: { name: string; nameEs?: string | null; nameEn?: string | null }[]
): string | null {
  const normalized = normalizeCategoryName(inputName);

  // 1. Exact match against known categories
  for (const cat of knownCategories) {
    if (normalizeCategoryName(cat.name) === normalized) return cat.name;
    if (cat.nameEs && normalizeCategoryName(cat.nameEs) === normalized) return cat.name;
    if (cat.nameEn && normalizeCategoryName(cat.nameEn) === normalized) return cat.name;
  }

  // 2. Alias lookup
  const aliased = CATEGORY_ALIASES[normalized];
  if (aliased) {
    for (const cat of knownCategories) {
      if (normalizeCategoryName(cat.name) === normalizeCategoryName(aliased)) return cat.name;
      if (cat.nameEs && normalizeCategoryName(cat.nameEs) === normalizeCategoryName(aliased)) return cat.name;
      if (cat.nameEn && normalizeCategoryName(cat.nameEn) === normalizeCategoryName(aliased)) return cat.name;
    }
  }

  // 3. Partial match (input starts with a known category name or vice versa)
  for (const cat of knownCategories) {
    const catNorm = normalizeCategoryName(cat.name);
    const catEsNorm = cat.nameEs ? normalizeCategoryName(cat.nameEs) : '';
    const catEnNorm = cat.nameEn ? normalizeCategoryName(cat.nameEn) : '';
    if (
      (catNorm.length >= 3 && (normalized.includes(catNorm) || catNorm.includes(normalized))) ||
      (catEsNorm.length >= 3 && (normalized.includes(catEsNorm) || catEsNorm.includes(normalized))) ||
      (catEnNorm.length >= 3 && (normalized.includes(catEnNorm) || catEnNorm.includes(normalized)))
    ) {
      return cat.name;
    }
  }

  return null; // No match found
}
