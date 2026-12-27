'use client';

import { useId, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/finzen/ui/empty-state';
import { cn } from '@/lib/utils';
import { translations, type TranslationKey } from '@/lib/finzen/i18n';
import { formatMoney, type CurrencyCode, type Locale } from '@/lib/finzen/currency';
import { computeDelta } from '@/lib/finzen/finance';

/**
 * Gráfica interactiva de patrimonio neto (Ola 3 · F6).
 * Spec canónica: `docs/specs/net-worth-chart.md`.
 *
 * Honestidad (AGENTS.md §5/§7, spec §4/§6):
 * - La serie llega lista desde `computeNetWorthSeries` (ledger real); la
 *   componente NO reimplementa la fórmula contable (una sola verdad).
 * - Sin transacciones ⇒ estado vacío honesto; un solo punto ⇒ tarjeta de
 *   tendencia, NUNCA una línea (una línea con un punto sería mentir).
 * - El mes actual se marca como parcial; las tasas vigentes se declaran.
 * - La gráfica es `role="img"` + `aria-label` i18n con datos reales; los
 *   sectores NO son interactivos (regla 10-U4) — el rango son botones reales
 *   con `aria-pressed` y efecto real sobre la serie.
 */

/** Rango visible — estado local de la componente, NO del store (spec §2). */
type ChartRange = '3m' | '6m' | '1y' | 'all';

interface RangeDef {
  id: ChartRange;
  /** Ventana en meses; `Infinity` ⇒ todo el historial. */
  months: number;
  labelKey: TranslationKey;
}

const RANGE_DEFS: readonly RangeDef[] = [
  { id: '3m', months: 3, labelKey: 'netWorthChart.range3m' },
  { id: '6m', months: 6, labelKey: 'netWorthChart.range6m' },
  { id: '1y', months: 12, labelKey: 'netWorthChart.range1y' },
  { id: 'all', months: Number.POSITIVE_INFINITY, labelKey: 'netWorthChart.rangeAll' },
];

export interface NetWorthChartPoint {
  /** Etiqueta del mes ya localizada (p. ej. «ene 26»). */
  label: string;
  /** Patrimonio neto al cierre del mes, en la moneda base. */
  value: number;
  /** El mes está en curso — el punto no es un cierre (spec §6 regla 2). */
  partial?: boolean;
}

interface NetWorthChartProps {
  points: NetWorthChartPoint[];
  currency: CurrencyCode;
  locale: Locale;
  /** `false` ⇒ Skeleton (convención de estados de carga). */
  hasLoaded: boolean;
  /** Acción del estado vacío: registrar el primer movimiento. */
  onRecordFirst?: () => void;
}

/** Formato del delta para el resumen accesible (el verbo lleva la dirección). */
function formatDeltaPct(delta: number): string {
  return Math.abs(delta) < 10 ? delta.toFixed(1) : String(Math.round(delta));
}

/**
 * Frase honesta del delta del periodo: `undefined` (sin base de comparación,
 * p. ej. el primer punto vale 0) se declara, nunca se inventa un "+0%".
 */
function deltaSentence(delta: number | undefined, t: Record<TranslationKey, string>): string {
  if (delta === undefined) return t['netWorthChart.ariaDeltaNone'];
  if (delta === 0) return t['netWorthChart.ariaDeltaFlat'];
  const pct = formatDeltaPct(Math.abs(delta));
  return delta > 0
    ? t['netWorthChart.ariaDeltaUp'].replace('{delta}', pct)
    : t['netWorthChart.ariaDeltaDown'].replace('{delta}', pct);
}

export function NetWorthChart({
  points,
  currency,
  locale,
  hasLoaded,
  onRecordFirst,
}: NetWorthChartProps) {
  const t = translations[locale];
  const [range, setRange] = useState<ChartRange>('1y');
  const gradientId = `nw-area-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  const rangeDef = RANGE_DEFS.find((r) => r.id === range) ?? RANGE_DEFS[2];

  // Slice visible del rango seleccionado (efecto real: la serie cambia).
  const visible = useMemo(() => {
    if (!Number.isFinite(rangeDef.months)) return points;
    return points.slice(-rangeDef.months);
  }, [points, rangeDef]);

  const last = visible.length > 0 ? visible[visible.length - 1] : undefined;

  // Resumen accesible (spec §7): rango + valor actual + delta REAL del periodo.
  const ariaLabel = useMemo(() => {
    if (!last) return t['netWorthChart.emptyTitle'];
    const value = formatMoney(last.value, currency, locale);
    if (visible.length < 2) {
      return `${t['netWorthChart.title']}. ${value}.`;
    }
    const delta = computeDelta(last.value, visible[0].value);
    return t['netWorthChart.ariaSummary']
      .replace('{range}', t[rangeDef.labelKey])
      .replace('{value}', value)
      .replace('{delta}', deltaSentence(delta, t));
  }, [visible, last, rangeDef, t, currency, locale]);

  // El mes actual crece con el mes: se declara, no se disfraza de cierre.
  const partialNote = last?.partial
    ? `${last.label}: ${t['netWorthChart.partialMonth']}`
    : null;

  if (!hasLoaded) {
    return (
      <Card className="p-5 shadow-card" aria-busy="true">
        <Skeleton className="h-6 w-52 mb-4" />
        <Skeleton className="h-56 w-full rounded-xl" />
      </Card>
    );
  }

  if (points.length === 0) {
    return (
      <Card className="p-5 shadow-card">
        <h2 className="text-lg font-semibold mb-2">{t['netWorthChart.title']}</h2>
        <EmptyState
          surface="plain"
          titleAs="p"
          title={t['netWorthChart.emptyTitle']}
          description={t['netWorthChart.emptyHint']}
          action={
            onRecordFirst
              ? { label: t['dashboard.emptyRecordTransaction'], onClick: onRecordFirst }
              : undefined
          }
        />
      </Card>
    );
  }

  return (
    <Card className="p-5 shadow-card">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <h2 className="text-lg font-semibold">{t['netWorthChart.title']}</h2>
        <div
          role="group"
          aria-label={t['netWorthChart.rangeGroup']}
          className="inline-flex items-center gap-0.5 rounded-md border border-border bg-surface-2 p-0.5"
        >
          {RANGE_DEFS.map((def) => (
            <button
              key={def.id}
              type="button"
              aria-pressed={range === def.id}
              onClick={() => setRange(def.id)}
              className={cn(
                'h-11 min-h-11 px-3 rounded text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                range === def.id
                  ? 'bg-surface text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {t[def.labelKey]}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 1 && last ? (
        // Un solo punto = tarjeta de tendencia, NUNCA una línea (spec §4:
        // «una línea con un punto sería mentir»).
        <div className="h-56 flex flex-col items-center justify-center gap-1 text-center">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t['dashboard.netWorth']}
          </span>
          <span className="text-2xl font-bold tabular-nums break-words">
            {formatMoney(last.value, currency, locale)}
          </span>
          {last.partial && (
            <span className="text-xs text-muted-foreground">
              {last.label} · {t['netWorthChart.partialMonth']}
            </span>
          )}
        </div>
      ) : (
        <div className="h-56 sm:h-64 w-full">
          <div className="h-full w-full" role="img" aria-label={ariaLabel}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={visible} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.25} />
                    <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  axisLine={false}
                  tickLine={false}
                  interval="preserveStartEnd"
                  minTickGap={24}
                  height={30}
                  tickFormatter={(label: string) =>
                    last?.partial && label === last.label ? `${label} *` : label
                  }
                />
                <YAxis
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  axisLine={false}
                  tickLine={false}
                  width={56}
                  tickFormatter={(v: number) =>
                    formatMoney(v, currency, locale, { compact: true })
                  }
                />
                <Tooltip
                  contentStyle={{
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                  labelStyle={{ color: 'var(--muted-foreground)' }}
                  labelFormatter={(label: string) =>
                    last?.partial && label === last.label
                      ? `${label} · ${t['netWorthChart.partialMonth']}`
                      : label
                  }
                  formatter={(v: number) => [
                    formatMoney(v, currency, locale),
                    t['dashboard.netWorth'],
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="var(--primary)"
                  strokeWidth={2}
                  fill={`url(#${gradientId})`}
                  dot={false}
                  activeDot={{
                    r: 4,
                    fill: 'var(--primary)',
                    stroke: 'var(--surface)',
                    strokeWidth: 2,
                  }}
                  // Sin animación: `prefers-reduced-motion` respetado por
                  // construcción (spec §7) y animar no es dato.
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <p className="mt-2 text-xs text-muted-foreground">
        {partialNote
          ? `${partialNote} · ${t['netWorthChart.currentRatesNote']}`
          : t['netWorthChart.currentRatesNote']}
      </p>
    </Card>
  );
}