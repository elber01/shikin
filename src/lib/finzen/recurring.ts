/**
 * Motor de recurrencias — módulo PURO (Ola 3 · F6; spec
 * `docs/specs/recurring.md`).
 *
 * Cero React / Next / Prisma / BD: solo aritmética de calendario determinista
 * (UTC) y guards. Lo consumen:
 * - el servicio `src/lib/services/recurring-service.ts` (motor perezoso), y
 * - los tests del motor (`src/lib/finzen/__tests__/recurring.test.ts`).
 *
 * Convenciones de fecha (determinismo entre lambdas/serverless):
 * - Las claves de fecha son `YYYY-MM-DD` **calendario real** (validadas).
 * - `nextRunAt` / `lastRunAt` / `scheduledFor` se almacenan como `Date` al
 *   **mediodía UTC** del día (`Date.UTC(y, m-1, d, 12)`) — misma convención
 *   anti-desfase que `toStorageISOString` en `date-utils.ts`, pero en UTC
 *   (el motor corre en lambdas; no depende de la zona del servidor).
 * - Los vencimientos son `anchorDate + n·frequency` (n = 0, 1, 2, …). El
 *   ancla **nunca se mueve** (es el ancla, no el último run — spec §6 regla 3).
 * - Clamp a fin de mes: los meses sin ese día se resuelven al último día del
 *   mes (31-ene ⇒ 28/29-feb; 29-feb + 1 año ⇒ 28-feb). Spec §6 regla 3.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Enums del dominio de recurrencia (guards totales, mismo patrón que domain.ts)
// ─────────────────────────────────────────────────────────────────────────────

/** Frecuencias admitidas por una regla recurrente. */
export const RECURRENCE_FREQUENCIES = [
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'yearly',
] as const;

/** Frecuencia canónica (derivada de `RECURRENCE_FREQUENCIES`). */
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

/** ¿La frecuencia es una del enum? (guard total, `unknown` → `false`). */
export function isRecurrenceFrequency(value: unknown): value is RecurrenceFrequency {
  return (
    typeof value === 'string' &&
    (RECURRENCE_FREQUENCIES as readonly string[]).includes(value)
  );
}

/**
 * Tipos de asiento que puede materializar una regla recurrente. Es un
 * **subconjunto** de `TransactionType` (`src/lib/finzen/domain.ts`): una
 * recurrencia no crea `adjustment`. Se declara aquí (no se reutiliza el enum
 * completo) para que el guard rechace `adjustment` en una regla.
 */
export const RECURRING_TYPES = ['income', 'expense', 'transfer'] as const;

/** Tipo de regla recurrente canónico. */
export type RecurringType = (typeof RECURRING_TYPES)[number];

/** ¿El tipo es válido para una regla recurrente? (guard total). */
export function isRecurringType(value: unknown): value is RecurringType {
  return (
    typeof value === 'string' && (RECURRING_TYPES as readonly string[]).includes(value)
  );
}

/** Estados de una regla (spec §6 regla 6: pausar ≠ borrar). */
export const RECURRENCE_STATUSES = ['active', 'paused'] as const;
export type RecurrenceStatus = (typeof RECURRENCE_STATUSES)[number];

/** ¿El estado es válido? (guard total). */
export function isRecurrenceStatus(value: unknown): value is RecurrenceStatus {
  return (
    typeof value === 'string' &&
    (RECURRENCE_STATUSES as readonly string[]).includes(value)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Aritmética de calendario (UTC, sin dependencias)
// ─────────────────────────────────────────────────────────────────────────────

interface DateKeyParts {
  y: number;
  m: number; // 1-12
  d: number; // 1-31
}

/** Rango de años aceptado (mismo techo que `date-utils.ts`). */
const MIN_YEAR = 1900;
const MAX_YEAR = 2999;

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDateKey(p: DateKeyParts): string {
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

/**
 * Valida una clave `YYYY-MM-DD` de calendario REAL (año 1900–2999, mes 1–12,
 * día 1..último del mes con bisiestos). Sin rollover silencioso: `2026-02-30`
 * es inválida (no se delega a `new Date`, que la convertía en 2-mar).
 */
export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < MIN_YEAR || y > MAX_YEAR) return false;
  if (m < 1 || m > 12) return false;
  return d >= 1 && d <= lastDayOfMonth(y, m);
}

function parseDateKey(value: string): DateKeyParts | null {
  if (!isValidDateKey(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  return { y, m, d };
}

/** Comparación léxica de dos claves `YYYY-MM-DD` (orden de calendario). */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `Date` al mediodía UTC de una clave `YYYY-MM-DD`. */
export function dateKeyToUtcNoon(key: string): Date {
  const p = parseDateKey(key);
  if (!p) return new Date(NaN);
  return new Date(Date.UTC(p.y, p.m - 1, p.d, 12, 0, 0, 0));
}

/** Clave `YYYY-MM-DD` (UTC) de un `Date`. */
export function utcDateKey(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Clave `YYYY-MM-DD` (UTC) de un `now` inyectable (`Date` o string ISO/clave). */
function toDateKey(now: Date | string): string | null {
  if (typeof now === 'string') {
    if (isValidDateKey(now)) return now;
    const parsed = new Date(now);
    if (Number.isNaN(parsed.getTime())) return null;
    return utcDateKey(parsed);
  }
  if (Number.isNaN(now.getTime())) return null;
  return utcDateKey(now);
}

/** Suma `days` días a una fecha (aritmética UTC, sin DST). */
function addDaysUtc(p: DateKeyParts, days: number): DateKeyParts {
  const base = Date.UTC(p.y, p.m - 1, p.d);
  const next = new Date(base + days * 86_400_000);
  return {
    y: next.getUTCFullYear(),
    m: next.getUTCMonth() + 1,
    d: next.getUTCDate(),
  };
}

/**
 * Suma `months` meses con **clamp a fin de mes**: el día se recorta al último
 * día del mes destino (31-ene + 1 mes ⇒ 28/29-feb; 29-feb + 12 meses ⇒
 * 28-feb en año no bisiesto). Spec §6 regla 3.
 */
function addMonthsClamped(p: DateKeyParts, months: number): DateKeyParts {
  const total = p.m - 1 + months; // 0-based month index
  const y = p.y + Math.floor(total / 12);
  const m = (total % 12) + 1; // 1-12
  const d = Math.min(p.d, lastDayOfMonth(y, m));
  return { y, m, d };
}

/** Paso de meses por frecuencia (0 para las basadas en días). */
function monthsPerStep(freq: RecurrenceFrequency): number {
  switch (freq) {
    case 'monthly':
      return 1;
    case 'quarterly':
      return 3;
    case 'yearly':
      return 12;
    default:
      return 0; // weekly / biweekly
  }
}

function daysPerStep(freq: RecurrenceFrequency): number {
  switch (freq) {
    case 'weekly':
      return 7;
    case 'biweekly':
      return 14;
    default:
      return 0;
  }
}

/**
 * Ocurrencia n de la regla: `anchor + n·frequency` (n = 0 ⇒ el ancla).
 * Con clamp a fin de mes para las frecuencias de meses.
 */
export function occurrenceAt(
  anchor: DateKeyParts,
  freq: RecurrenceFrequency,
  n: number
): string {
  const dayStep = daysPerStep(freq);
  if (dayStep > 0) {
    return formatDateKey(addDaysUtc(anchor, dayStep * n));
  }
  return formatDateKey(addMonthsClamped(anchor, monthsPerStep(freq) * n));
}

/** Días entre dos claves (UTC). */
function daysBetween(a: DateKeyParts, b: DateKeyParts): number {
  return Math.round(
    (Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000
  );
}

/**
 * Estimación (cota inferior razonable) del índice n de la ocurrencia más
 * cercana a `after`. Se usa como punto de partida para no iterar desde n=0
 * cuando el ancla está lejos (la corrección final la hace el bucle).
 */
function estimateIndex(a: DateKeyParts, after: DateKeyParts, freq: RecurrenceFrequency): number {
  const dayStep = daysPerStep(freq);
  if (dayStep > 0) {
    return Math.max(0, Math.floor(daysBetween(a, after) / dayStep));
  }
  const monthDiff = (after.y - a.y) * 12 + (after.m - a.m);
  return Math.max(0, Math.floor(monthDiff / monthsPerStep(freq)));
}

/** Tope de iteraciones del buscador (cota dura anti-bucle; ~340 años mensual). */
const SEARCH_ITERATIONS = 4096;

/**
 * Primera ocurrencia **estrictamente después** de `afterKey`.
 *
 * - Frecuencia/ancla/`after` inválidos ⇒ `null` (función total, nunca lanza).
 * - `afterKey` anterior al ancla ⇒ el ancla es la primera ocurrencia.
 * - Las frecuencias de mes aplican clamp (31-ene ⇒ 28/29-feb).
 */
export function nextOccurrence(
  anchorDate: string,
  frequency: string,
  afterKey: string
): string | null {
  const freq = isRecurrenceFrequency(frequency) ? frequency : null;
  if (!freq) return null;
  const anchor = parseDateKey(anchorDate);
  if (!anchor) return null;
  const after = parseDateKey(afterKey);
  if (!after) return null;

  if (compareKeys(afterKey, anchorDate) < 0) return anchorDate;

  const estimate = estimateIndex(anchor, after, freq);
  // Se parte un par de índices por debajo de la estimación (el clamp desplaza
  // días, nunca meses) y se itera hacia arriba hasta la primera > after.
  let n = Math.max(0, estimate - 2);
  for (let i = 0; i < SEARCH_ITERATIONS; i++, n++) {
    const occ = occurrenceAt(anchor, freq, n);
    if (compareKeys(occ, afterKey) > 0) return occ;
  }
  return null;
}

/**
 * Primera ocurrencia **mayor o igual** a `startKey` (el ancla si `startKey`
 * le precede). Autocura posiciones de calendario no-ocurrencia. La usa el
 * servicio para recalcular `nextRunAt` al cambiar ancla/frecuencia (la
 * edición NO rellena historial: el calendario reanuda "de hoy en adelante").
 */
export function occurrenceOnOrAfter(
  anchorDate: string,
  frequency: string,
  startKey: string
): string | null {
  const freq = isRecurrenceFrequency(frequency) ? frequency : null;
  if (!freq) return null;
  return firstOccurrenceAtOrAfter(anchorDate, freq, startKey);
}

/**
 * Primera ocurrencia **mayor o igual** a `startKey` (el ancla si `startKey`
 * le precede). Autocura posiciones de calendario no-ocurrencia.
 */
function firstOccurrenceAtOrAfter(
  anchorDate: string,
  freq: RecurrenceFrequency,
  startKey: string
): string | null {
  const anchor = parseDateKey(anchorDate);
  const start = parseDateKey(startKey);
  if (!anchor || !start) return null;
  if (compareKeys(startKey, anchorDate) <= 0) return anchorDate;

  const estimate = estimateIndex(anchor, start, freq);
  let n = Math.max(0, estimate - 2);
  for (let i = 0; i < SEARCH_ITERATIONS; i++, n++) {
    const occ = occurrenceAt(anchor, freq, n);
    if (compareKeys(occ, startKey) >= 0) return occ;
  }
  return null;
}

/** Forma mínima de regla que necesita el motor de vencimientos. */
export interface RecurringDueRule {
  /** Ancla del calendario (`YYYY-MM-DD`). */
  anchorDate: string;
  /** Frecuencia (string abierto; se valida con `isRecurrenceFrequency`). */
  frequency: string;
  /** Posición del calendario (default: el ancla). */
  nextRunAt?: Date | string | null;
  /** Fin opcional (`YYYY-MM-DD`); los vencimientos posteriores no se materializan. */
  endDate?: string | null;
}

/** Tope de catch-up por pasada y por regla (parametrizable; ver spec Q-OLA3-REC-1). */
export const DEFAULT_CATCH_UP_CAP = 24;

/**
 * Fechas vencidas de una regla: ocurrencias desde su posición de calendario
 * (`nextRunAt`, o el ancla) hasta `now` (inclusive), respetando `endDate` y
 * con tope `cap` por pasada (catch-up acotado — spec §6 regla 4).
 *
 * - Frecuencia/ancla/`now` inválidos ⇒ `[]`.
 * - El excedente **no se consume**: `nextRunAt` solo avanza hasta la última
 *   fecha devuelta, así que la siguiente pasada retoma el resto (spec §6
 *   regla 4: "deja el resto para la siguiente pasada").
 */
export function dueDates(
  rule: RecurringDueRule,
  now: Date | string,
  cap: number = DEFAULT_CATCH_UP_CAP
): string[] {
  const freq = isRecurrenceFrequency(rule.frequency) ? rule.frequency : null;
  if (!freq) return [];
  const anchor = parseDateKey(rule.anchorDate);
  if (!anchor) return [];
  const nowKey = toDateKey(now);
  if (!nowKey) return [];

  const safeCap =
    Number.isInteger(cap) && cap > 0 ? Math.min(cap, 1000) : DEFAULT_CATCH_UP_CAP;

  // Posición de partida: la fecha (UTC) de `nextRunAt`, o el ancla.
  let startKey = rule.anchorDate;
  if (rule.nextRunAt !== undefined && rule.nextRunAt !== null) {
    const runDate =
      typeof rule.nextRunAt === 'string' ? new Date(rule.nextRunAt) : rule.nextRunAt;
    if (runDate instanceof Date && !Number.isNaN(runDate.getTime())) {
      const runKey = utcDateKey(runDate);
      // Un `nextRunAt` anterior al ancla se trata como el ancla (primera
      // ocurrencia): el ancla nunca se mueve.
      startKey = compareKeys(runKey, rule.anchorDate) < 0 ? rule.anchorDate : runKey;
    }
  }

  const endKey = rule.endDate && isValidDateKey(rule.endDate) ? rule.endDate : null;

  const result: string[] = [];
  let cursor = firstOccurrenceAtOrAfter(rule.anchorDate, freq, startKey);
  while (cursor !== null && result.length < safeCap) {
    if (compareKeys(cursor, nowKey) > 0) break; // futura ⇒ aún no vence
    if (endKey !== null && compareKeys(cursor, endKey) > 0) break; // pasó el fin
    result.push(cursor);
    cursor = nextOccurrence(rule.anchorDate, freq, cursor);
  }
  return result;
}

/**
 * ¿Quedan vencimientos pendientes más allá de `afterKey` (todavía <= `now`)?
 * Alimenta el resumen del motor (`capped`): el excedente del tope se
 * materializa en la siguiente pasada (spec §6 regla 4).
 */
export function hasMoreDueDates(
  rule: RecurringDueRule,
  afterKey: string,
  now: Date | string
): boolean {
  const freq = isRecurrenceFrequency(rule.frequency) ? rule.frequency : null;
  if (!freq) return false;
  const nowKey = toDateKey(now);
  if (!nowKey) return false;
  const next = nextOccurrence(rule.anchorDate, freq, afterKey);
  if (next === null) return false;
  if (rule.endDate && isValidDateKey(rule.endDate) && compareKeys(next, rule.endDate) > 0) {
    return false;
  }
  return compareKeys(next, nowKey) <= 0;
}