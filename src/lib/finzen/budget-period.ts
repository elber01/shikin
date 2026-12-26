import { toLocalDateString } from '@/lib/finzen/date-utils';
import { isIsoDate, monthKeyRange } from '@/lib/finzen/transaction-filters';

/**
 * Periodo de un presupuesto (convención 10-U4).
 *
 * Un presupuesto puede ABARCAR varios meses (`startDate` … `endDate`). El
 * importe gastado (`spent`) y el destino del drill-down deben usar SIEMPRE
 * el MISMO rango: si el número mostrado fuera el de un solo mes y el destino
 * el de todo el presupuesto, el usuario vería cifras que no cuadran
 * (AGENTS.md §5 — "Presupuestos: el destino usa el mismo periodo que el
 * cálculo del gasto mostrado").
 *
 * Módulo PURO: sin React, sin DOM, sin Next, sin Prisma.
 */

/** Rango inclusivo de fechas (`YYYY-MM-DD`). */
export interface BudgetPeriodRange {
  /** Límite inferior (inclusivo). */
  from: string;
  /** Límite superior (inclusivo). */
  to: string;
}

/**
 * Extrae la FECHA DE CALENDARIO (`YYYY-MM-DD`) de un valor de fecha.
 *
 * Se usa la parte de calendario del valor guardado (los presupuestos se
 * guardan como `YYYY-MM-DD` o como ISO con hora): el periodo de un
 * presupuesto es un rango de DÍAS, no un instante.
 *
 * Exportada (Ola 3 · F7): la valida el servicio de presupuestos antes de
 * escribir un periodo — una fecha que no existe en el calendario
 * (`2026-02-30`) devuelve `null`.
 */
export function extractCalendarDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  return isIsoDate(iso) ? iso : null;
}

/**
 * Rango (inclusivo) que ABARCA el presupuesto.
 *
 * - `startDate` y `endDate` válidos y coherentes (`endDate >= startDate`) →
 *   rango COMPLETO (un presupuesto multi-mes muestra el gasto de todo su
 *   periodo, no solo el del primer mes).
 * - `endDate` ausente, inválido o anterior a `startDate` → fallback SEGURO:
 *   el mes natural de `startDate`.
 * - sin `startDate` (o inválido) → el mes natural de `now`.
 */
export function budgetPeriodRange(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  now: Date
): BudgetPeriodRange {
  const from = extractCalendarDate(startDate);
  const to = extractCalendarDate(endDate);

  // Rango completo: el presupuesto abarca varios meses (o uno).
  if (from && to && to >= from) return { from, to };

  // Fallback: el mes natural del inicio (mismo comportamiento que antes).
  if (from) {
    const month = monthKeyRange(from.slice(0, 7));
    if (month) return month;
  }

  // Fallback final: el mes actual.
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const month = monthKeyRange(monthKey);
  return month ?? { from: toLocalDateString(now), to: toLocalDateString(now) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Presets de periodo (Ola 3 · F7 — spec `docs/specs/budgets.md` §6 regla 10)
// ─────────────────────────────────────────────────────────────────────────────

/** Presets de periodo del diálogo de presupuestos (excl. `custom`: se escribe). */
export type BudgetPeriodPreset = 'thisMonth' | 'nextMonth' | 'quarter' | 'semester';

/** Clave `YYYY-MM` de un mes (`monthIndex` 0-based). */
function monthKeyOf(year: number, monthIndex: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

/** Rango del mes natural (`monthIndex` 0-based); la clave siempre es válida. */
function naturalMonthRange(year: number, monthIndex: number): BudgetPeriodRange {
  const key = monthKeyOf(year, monthIndex);
  // `monthKeyRange` sólo falla con una clave mal formada (imposible aquí);
  // el fallback hace la función TOTAL sin lanzar.
  return monthKeyRange(key) ?? { from: `${key}-01`, to: `${key}-01` };
}

/**
 * Rango (inclusivo) de un preset de periodo, relativo a `now`:
 *
 * - `thisMonth` → el mes natural de `now`.
 * - `nextMonth` → el mes siguiente (cruza año sin problema).
 * - `quarter` → el trimestre CALENDARIO de `now` (Ene–Mar, Abr–Jun,
 *   Jul–Sep, Oct–Dic).
 * - `semester` → el semestre CALENDARIO de `now` (Ene–Jun, Jul–Dic).
 *
 * Módulo PURO (mismo fichero que `budgetPeriodRange`): lo consumen el
 * diálogo de la UI y sus tests. El rango resultante SIEMPRE cumple
 * `to >= from` y cae dentro de meses naturales reales (incl. bisiestos:
 * `monthKeyRange` resuelve 29-feb).
 */
export function budgetPeriodPresetRange(
  preset: BudgetPeriodPreset,
  now: Date
): BudgetPeriodRange {
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-based

  if (preset === 'thisMonth') return naturalMonthRange(year, month);
  if (preset === 'nextMonth') {
    const next = new Date(year, month + 1, 1);
    return naturalMonthRange(next.getFullYear(), next.getMonth());
  }

  const firstMonth =
    preset === 'quarter' ? Math.floor(month / 3) * 3 : Math.floor(month / 6) * 6;
  const lastMonth = firstMonth + (preset === 'quarter' ? 2 : 5);

  return {
    from: naturalMonthRange(year, firstMonth).from,
    to: naturalMonthRange(year, lastMonth).to,
  };
}
