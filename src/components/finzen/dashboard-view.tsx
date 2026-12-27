'use client';

import { useMemo, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertTriangle,
  Lightbulb,
  TrendingUp,
  TrendingDown,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useFinZenStore } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';
import {
  convertAmount,
  formatMoney,
  type CurrencyCode,
} from '@/lib/finzen/currency';
import {
  computeNetWorth,
  computeMonthlyFlows,
  computePreviousMonthlyFlow,
  computeNetWorthHistory,
  computeNetWorthSeries,
  computeDelta,
  type MonthlyFlow,
} from '@/lib/finzen/finance';
import { intlLocale, localizedCategoryName, localizedPair, filterPeriodLabel } from '@/lib/finzen/localize';
import { categoryColorVar } from '@/lib/finzen/category-color';
import {
  EMPTY_TRANSACTION_FILTERS,
  monthKeyRange,
  type TransactionFilters,
} from '@/lib/finzen/transaction-filters';
import { KpiCard } from '@/components/finzen/kpi-card';
import { NetWorthChart } from '@/components/finzen/net-worth-chart';
import { StatGrid } from '@/components/finzen/ui/stat-grid';
import { EmptyState } from '@/components/finzen/ui/empty-state';
import { TransactionRow } from '@/components/finzen/transaction-row';
import { useAlerts } from '@/hooks/use-alerts';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { useViewNavigation } from '@/hooks/use-view-navigation';

/**
 * Token del icono de alerta por severidad.
 *
 * El fondo translúcido usa `color-mix(in oklab, currentColor N%, transparent)`:
 * un sufijo alpha pegado a una `var()` (`var(--expense)20`) NO es CSS válido —
 * el navegador lo descarta y el fondo nunca se pintaba. `currentColor` resuelve
 * al `color` del propio elemento (el token de la severidad), así que el fondo
 * es siempre una mezcla del mismo color, sin repetir tokens ni usar HEX.
 */
const ALERT_ICON_COLOR = {
  critical: 'var(--expense)',
  warning: 'var(--warning)',
  info: 'var(--info)',
} as const;

/** 12% ≈ el 0x20 (alpha 32/255) que se intentaba con el sufijo inválido. */
const ALERT_ICON_BG = 'color-mix(in oklab, currentColor 12%, transparent)';

export function DashboardView() {
  const { transactions, accounts, categories, locale, baseCurrency, fxRates, hasLoaded, setAddSheetOpen, setEditingTransactionId, loading } =
    useFinZenStore();
  const t = translations[locale];
  const alerts = useAlerts();
  const isMobile = useIsMobile();
  const navigate = useViewNavigation();

  function handleEditTx(id: string) {
    setEditingTransactionId(id);
    setAddSheetOpen(true);
  }

  // Dashboard month selector — allows viewing any month
  const [selectedMonth, setSelectedMonth] = useState<string>(''); // YYYY-MM, empty = current month
  const viewDate = selectedMonth
    ? new Date(parseInt(selectedMonth.split('-')[0]), parseInt(selectedMonth.split('-')[1]) - 1, 1)
    : new Date();
  // Primitivos derivados — deps estables para los memos de abajo
  const viewYear = viewDate.getFullYear();
  const viewMonth = viewDate.getMonth();

  // ── Drill-down (convención 10-U4): el destino es SIEMPRE `?view=transactions`
  //    con filtros en la URL. El periodo del drill-down es el mes que se está
  //    viendo (el MISMO que usa los KPIs y el donut).
  const viewMonthKey = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`;
  const viewRange = monthKeyRange(viewMonthKey);
  const viewPeriodLabel = filterPeriodLabel(viewRange?.from ?? null, viewRange?.to ?? null, locale);

  function shiftViewMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    const now = new Date();
    if (next.getFullYear() === now.getFullYear() && next.getMonth() === now.getMonth()) {
      setSelectedMonth('');
      return;
    }
    setSelectedMonth(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`);
  }

  const formattedViewMonth = new Intl.DateTimeFormat(intlLocale(locale), {
    month: 'short',
    year: 'numeric',
  }).format(viewDate);

  function drillDownToTransactions(next: Partial<TransactionFilters>) {
    navigate('transactions', {
      filters: { ...EMPTY_TRANSACTION_FILTERS, ...next },
    });
  }

  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return t['dashboard.greeting.morning'];
    if (h < 18) return t['dashboard.greeting.afternoon'];
    return t['dashboard.greeting.evening'];
  }, [t]);

  // ── KPIs del mes seleccionado (en moneda base) + mes anterior para deltas reales
  const { totals, prevTotals } = useMemo(() => {
    // computeMonthlyFlows es la única fuente de verdad de los flujos por mes.
    const current = computeMonthlyFlows(transactions, baseCurrency, 1, viewYear, viewMonth)[0];
    const previous = computePreviousMonthlyFlow(transactions, baseCurrency, viewYear, viewMonth);
    const toTotals = (flow: MonthlyFlow) => {
      const savings = flow.income - flow.expenses;
      return {
        income: flow.income,
        expenses: flow.expenses,
        savings,
        ratio: flow.income > 0 ? (savings / flow.income) * 100 : 0,
      };
    };
    return { totals: toTotals(current), prevTotals: toTotals(previous) };
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- viewDate deriva de new Date() (impuro), el compiler no puede preservar
  }, [transactions, viewYear, viewMonth, baseCurrency]);

  // Net worth = sum of all account balances (converted to base currency).
  // Con `fxRates` del store (Ola 3 · F1): el hero y la gráfica de evolución
  // se valúan con las MISMAS tasas — el último punto de la serie es este
  // número verbatim (paridad estructural, spec net-worth-chart §8).
  const netWorth = useMemo(
    () => computeNetWorth(accounts, baseCurrency as CurrencyCode, fxRates),
    [accounts, baseCurrency, fxRates]
  );

  // ── Historia REAL del net worth (12 meses): reconstruida hacia atrás desde el
  // valor actual restando los flujos netos de cada mes. Sin placeholders.
  // Siempre relativa al mes actual — el monto del hero es el net worth ACTUAL.
  const netWorthHistory = useMemo(() => {
    const now = new Date();
    const flows = computeMonthlyFlows(transactions, baseCurrency, 12, now.getFullYear(), now.getMonth(), fxRates);
    return computeNetWorthHistory(netWorth, flows);
  }, [transactions, baseCurrency, netWorth, fxRates]);

  const netWorthDelta = computeDelta(netWorthHistory[11], netWorthHistory[10]);

  // ── Serie COMPLETA del net worth (Ola 3 · F6 — spec
  // docs/specs/net-worth-chart.md): la misma reconstrucción del sparkline,
  // extendida desde el mes del primer movimiento hasta el mes actual (parcial).
  // Sin placeholders: los meses sin flujos quedan planos (dato real).
  const netWorthSeries = useMemo(
    () =>
      computeNetWorthSeries(
        transactions,
        netWorth,
        baseCurrency as CurrencyCode,
        fxRates,
        new Date()
      ),
    [transactions, netWorth, baseCurrency, fxRates]
  );

  // Etiquetas de mes localizadas para la gráfica (mismo patrón que el cash
  // flow: los flujos se calculan en su propio memo y aquí solo se rotulan).
  const netWorthPoints = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(intlLocale(locale), {
      month: 'short',
      year: '2-digit',
    });
    return netWorthSeries.map((p) => ({
      label: fmt.format(new Date(p.year, p.month, 1)),
      value: p.value,
      partial: p.partial,
    }));
  }, [netWorthSeries, locale]);

  // ── Deltas reales mes-vs-mes-anterior (undefined si no hay base de comparación)
  const incomeDelta = computeDelta(totals.income, prevTotals.income);
  const expensesDelta = computeDelta(totals.expenses, prevTotals.expenses);
  const ratioDelta = computeDelta(totals.ratio, prevTotals.ratio);
  const formatDelta = (d: number | undefined) =>
    d === undefined ? undefined : `${d >= 0 ? '+' : ''}${Math.abs(d) < 10 ? d.toFixed(1) : Math.round(d)}%`;

  // ── Expense distribution by category (this month, in base currency)
  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of transactions) {
      if (tx.type !== 'expense' || !tx.categoryId) continue;
      const d = new Date(tx.occurredOn);
      if (d.getMonth() !== viewMonth || d.getFullYear() !== viewYear) continue;
      const converted = convertAmount(tx.amount, tx.currency, baseCurrency);
      map.set(tx.categoryId, (map.get(tx.categoryId) ?? 0) + converted);
    }
    const result = Array.from(map.entries())
      .map(([catId, amount]) => {
        const cat = categories.find((c) => c.id === catId);
        return {
          categoryId: catId,
          name: cat ? localizedCategoryName(cat, locale) : t['common.other'],
          value: amount,
          color: categoryColorVar(cat?.color),
          icon: cat?.icon ?? '📦',
        };
      })
      .sort((a, b) => b.value - a.value);
    return result;
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- idem: deps derivan de new Date()
  }, [transactions, viewYear, viewMonth, categories, baseCurrency, locale, t]);

  // ── Cash flow chart data — 12 meses (6 en móvil), computed from real transactions
  // Los flujos se calculan en su propio memo (como en reports-view) para que el
  // React Compiler pueda preservar ambas memos sinmemorizar un array mutado.
  const cashFlowFlows = useMemo(() => {
    const monthsBack = isMobile ? 6 : 12;
    return computeMonthlyFlows(
      transactions,
      baseCurrency as CurrencyCode,
      monthsBack,
      viewYear,
      viewMonth
    );
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- viewDate deriva de new Date() (impuro), el compiler no puede preservar
  }, [transactions, viewYear, viewMonth, baseCurrency, isMobile]);

  const cashFlowData = useMemo(() => {
    const intl = intlLocale(locale);
    return cashFlowFlows.map((flow) => ({
      month: new Intl.DateTimeFormat(intl, { month: 'short' }).format(
        new Date(flow.year, flow.month, 1)
      ),
      income: flow.income,
      expenses: flow.expenses,
    }));
  }, [cashFlowFlows, locale]);

  // ── Recent transactions (top 5)
  const recent = [...transactions]
    .sort((a, b) => new Date(b.occurredOn).getTime() - new Date(a.occurredOn).getTime())
    .slice(0, 5);

  // [UX fix, auditoría P2-8] Mientras cargan los datos (login o recarga), mostrar
  // skeletons en lugar del estado vacío — evita el susto de "perdí mis datos".
  // (Colocado tras TODOS los hooks para respetar rules-of-hooks.)
  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label={t['a11y.loadingPanel']}>
        <div className="space-y-2">
          <Skeleton className="h-8 w-44" />
          <Skeleton className="h-4 w-28" />
        </div>
        <Skeleton className="h-36 w-full rounded-xl" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
        </div>
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Greeting header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{greeting}</h1>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center rounded-md border border-border bg-surface h-11 min-h-11">
            <button
              type="button"
              onClick={() => shiftViewMonth(-1)}
              aria-label={t['common.prevMonth']}
              className="h-11 min-h-11 min-w-11 inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-2 rounded-l-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-medium capitalize tabular-nums min-w-[84px] text-center">
              {formattedViewMonth}
            </span>
            <button
              type="button"
              onClick={() => shiftViewMonth(1)}
              aria-label={t['common.nextMonth']}
              className="h-11 min-h-11 min-w-11 inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-surface-2 rounded-r-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          {selectedMonth && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setSelectedMonth('')}
              className="h-11 min-h-11 text-xs"
            >
              {t['common.today']}
            </Button>
          )}
          <Button type="button" onClick={() => setAddSheetOpen(true)} className="h-11 min-h-11">
            + {t['nav.add']}
          </Button>
        </div>
      </div>

      {/* Empty state — no accounts yet */}
      {accounts.length === 0 && transactions.length === 0 ? (
        <EmptyState
          className="shadow-card"
          titleAs="h2"
          titleClassName="text-xl font-bold mb-2"
          icon={
            <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto mb-4">
              <span className="text-3xl">👋</span>
            </div>
          }
          title={t['auth.welcome']}
          description={t['dashboard.emptyHint']}
          descriptionClassName="mb-5 max-w-md"
          action={{
            label: t['dashboard.emptyCreateAccount'],
            onClick: () => navigate('accounts'),
          }}
          secondaryAction={
            accounts.length > 0
              ? {
                  label: t['dashboard.emptyRecordTransaction'],
                  onClick: () => setAddSheetOpen(true),
                }
              : undefined
          }
        />
      ) : (
        <>
          {/* Hero: Net Worth — variante gradiente, sparkline con historia real de 12 meses */}
          <KpiCard
            label={t['dashboard.netWorth']}
            amount={formatMoney(netWorth, baseCurrency, locale)}
            delta={formatDelta(netWorthDelta)}
            deltaDirection={
              netWorthDelta === undefined
                ? 'neutral'
                : netWorthDelta >= 0
                ? 'up'
                : 'down'
            }
            deltaTone={netWorthDelta === undefined || netWorthDelta >= 0 ? 'positive' : 'negative'}
            size="hero"
            sparkData={transactions.length > 0 ? netWorthHistory : undefined}
            sparklineLabel={t['a11y.chart.netWorthTrend']}
            color="primary"
            variant="gradient"
          />

          {/* Three KPI cards — deltas reales vs mes anterior.
              Los agregados COMPUESTOS (patrimonio neto, ratio de ahorro) NO son
              clicables: no hay un destino real detrás (convención 10-U4). */}
          <StatGrid scale="md">
            <KpiCard
              label={t['dashboard.income']}
              labelAction={
                <button
                  type="button"
                  onClick={() =>
                    drillDownToTransactions({
                      type: 'income',
                      from: viewRange?.from ?? null,
                      to: viewRange?.to ?? null,
                    })
                  }
                  aria-label={t['drilldown.incomeToTransactions']
                    .replace('{amount}', formatMoney(totals.income, baseCurrency as CurrencyCode, locale))
                    .replace('{period}', viewPeriodLabel)}
                  className="inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground transition-colors text-left min-h-11 py-1 group"
                >
                  <span>{t['dashboard.income']}</span>
                  <ChevronRight className="w-3.5 h-3.5 opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all" />
                </button>
              }
              amount={formatMoney(totals.income, baseCurrency, locale)}
              delta={formatDelta(incomeDelta)}
              deltaDirection={incomeDelta === undefined ? 'neutral' : incomeDelta >= 0 ? 'up' : 'down'}
              deltaTone={incomeDelta === undefined ? 'neutral' : incomeDelta >= 0 ? 'positive' : 'negative'}
              color="income"
            />
            <KpiCard
              label={t['dashboard.expenses']}
              labelAction={
                <button
                  type="button"
                  onClick={() =>
                    drillDownToTransactions({
                      type: 'expense',
                      from: viewRange?.from ?? null,
                      to: viewRange?.to ?? null,
                    })
                  }
                  aria-label={t['drilldown.expenseToTransactions']
                    .replace('{amount}', formatMoney(totals.expenses, baseCurrency as CurrencyCode, locale))
                    .replace('{period}', viewPeriodLabel)}
                  className="inline-flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground transition-colors text-left min-h-11 py-1 group"
                >
                  <span>{t['dashboard.expenses']}</span>
                  <ChevronRight className="w-3.5 h-3.5 opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all" />
                </button>
              }
              amount={formatMoney(totals.expenses, baseCurrency, locale)}
              delta={formatDelta(expensesDelta)}
              deltaDirection={expensesDelta === undefined ? 'neutral' : expensesDelta >= 0 ? 'up' : 'down'}
              // Gastar más = flecha arriba pero tono negativo
              deltaTone={expensesDelta === undefined ? 'neutral' : expensesDelta >= 0 ? 'negative' : 'positive'}
              color="expense"
            />
            <KpiCard
              label={t['dashboard.savingsRatio']}
              amount={`${totals.ratio.toFixed(1)}%`}
              delta={formatDelta(ratioDelta)}
              deltaDirection={ratioDelta === undefined ? 'neutral' : ratioDelta >= 0 ? 'up' : 'down'}
              deltaTone={ratioDelta === undefined ? 'neutral' : ratioDelta >= 0 ? 'positive' : 'negative'}
              color="income"
              suffix={t['dashboard.savingsTarget']}
            />
          </StatGrid>

          {/* Evolución del patrimonio neto (Ola 3 · F6) — serie REAL del
              ledger (no un sparkline decorativo) con selector de rango.
              Spec: docs/specs/net-worth-chart.md. */}
          <NetWorthChart
            points={netWorthPoints}
            currency={baseCurrency}
            locale={locale}
            hasLoaded={hasLoaded}
            onRecordFirst={() => setAddSheetOpen(true)}
          />

          {/* Cash flow chart */}
          <Card className="p-5 shadow-card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">{t['dashboard.cashFlow']}</h2>
              <span className="text-xs text-muted-foreground">
                {t['common.lastMonths'].replace('{n}', String(cashFlowData.length))}
              </span>
            </div>
            <div className="h-56 sm:h-64 w-full overflow-x-auto scroll-area">
              <div
                className="h-full min-w-0"
                role="img"
                aria-label={t['a11y.chart.cashFlow'].replace('{n}', String(cashFlowData.length))}
              >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={cashFlowData} barGap={2}>
                  <XAxis
                    dataKey="month"
                    tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                    axisLine={false}
                    tickLine={false}
                    interval={0}
                    height={30}
                  />
                  <YAxis
                    tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
                    axisLine={false}
                    tickLine={false}
                    width={50}
                    tickFormatter={(v: number) => formatMoney(v, baseCurrency, locale, { compact: true })}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--surface-2)' }}
                    contentStyle={{
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                    formatter={(v: number) => formatMoney(v, baseCurrency, locale)}
                  />
                  <Bar dataKey="income" fill="var(--income)" radius={[4, 4, 0, 0]} maxBarSize={32} />
                  <Bar dataKey="expenses" fill="var(--expense)" radius={[4, 4, 0, 0]} maxBarSize={32} />
                </BarChart>
              </ResponsiveContainer>
              </div>
            </div>
            <div className="flex gap-4 mt-2 text-xs">
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm" style={{ background: 'var(--income)' }} />
                {t['dashboard.income']}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm" style={{ background: 'var(--expense)' }} />
                {t['dashboard.expenses']}
              </span>
            </div>
          </Card>

          {/* Distribution + Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Expense distribution donut */}
            <Card className="p-5 shadow-card">
              <h2 className="text-lg font-semibold mb-4">{t['dashboard.expenseDistribution']}</h2>
              {categoryBreakdown.length > 0 ? (
                <>
                  <div className="h-48 relative">
                    <div
                      className="h-full w-full"
                      role="img"
                      aria-label={t['a11y.chart.expenseDistribution']}
                    >
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={categoryBreakdown}
                          dataKey="value"
                          nameKey="name"
                          innerRadius={55}
                          outerRadius={80}
                          paddingAngle={2}
                          stroke="none"
                        >
                          {categoryBreakdown.map((entry, i) => (
                            <Cell key={i} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={{
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            borderRadius: 8,
                            fontSize: 12,
                          }}
                          formatter={(v: number) => formatMoney(v, baseCurrency, locale)}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                    </div>
                    <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                      <span className="text-xs text-muted-foreground">{t['dashboard.expenses']}</span>
                      <span className="text-xl font-bold tabular-nums">
                        {formatMoney(totals.expenses, baseCurrency, locale, { compact: true })}
                      </span>
                    </div>
                  </div>
                  <div className="mt-3 space-y-1">
                    {categoryBreakdown.slice(0, 6).map((c) => (
                      <button
                        key={c.categoryId}
                        type="button"
                        onClick={() =>
                          drillDownToTransactions({
                            categoryId: c.categoryId,
                            // El importe de la leyenda suma SOLO gastos → el
                            // destino acota por tipo (mismo conjunto abierto
                            // que el número mostrado).
                            type: 'expense',
                            from: viewRange?.from ?? null,
                            to: viewRange?.to ?? null,
                          })
                        }
                        aria-label={t['drilldown.categoryToTransactions']
                          .replace('{category}', c.name)
                          .replace(
                            '{amount}',
                            formatMoney(c.value, baseCurrency as CurrencyCode, locale)
                          )
                          .replace('{period}', viewPeriodLabel)}
                        className="w-full flex items-center gap-2 text-xs rounded-md px-1 py-2 hover:bg-surface-2 transition-colors text-left min-h-11"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ background: c.color }}
                        />
                        <span className="flex-1 truncate">
                          {c.icon} {c.name}
                        </span>
                        <span className="tabular-nums text-muted-foreground">
                          {((c.value / totals.expenses) * 100).toFixed(0)}%
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="h-48 flex items-center justify-center text-sm text-muted-foreground">
                  {t['transactions.noTransactions']}
                </div>
              )}
            </Card>

            {/* Alerts */}
            <Card className="p-5 shadow-card">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-semibold">
                  {t['dashboard.alerts']} ({alerts.length})
                </h2>
              </div>
              {alerts.length > 0 ? (
                <div className="divide-y divide-border">
                  {alerts.map((alert) => {
                    const Icon =
                      alert.severity === 'critical'
                        ? AlertTriangle
                        : alert.type === 'cash_flow_forecast'
                        ? TrendingDown
                        : alert.type === 'expense_spike'
                        ? TrendingUp
                        : Lightbulb;
                    const tone = ALERT_ICON_COLOR[alert.severity];
                    return (
                      <div
                        key={alert.id}
                        className="flex items-start gap-3 py-3 first:pt-1 last:pb-1"
                      >
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                          style={{ background: ALERT_ICON_BG, color: tone }}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium">
                            {localizedPair(alert.titleEs, alert.titleEn, locale)}
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5">
                            {localizedPair(alert.messageEs, alert.messageEn, locale)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-8 text-center text-sm text-muted-foreground">
                  {t['dashboard.noAlerts']}
                </div>
              )}
            </Card>
          </div>

          {/* Recent transactions */}
          <Card className="p-5 shadow-card">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-lg font-semibold">{t['dashboard.recentTransactions']}</h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate('transactions')}
                className="text-primary"
              >
                {t['dashboard.viewAll']}
                <ArrowRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
            {recent.length > 0 ? (
              <div className="space-y-0.5">
                {recent.map((tx) => (
                  <TransactionRow key={tx.id} tx={tx} onEdit={handleEditTx} />
                ))}
              </div>
            ) : (
              <div className="py-8 text-center text-sm text-muted-foreground">
                {t['transactions.noTransactions']}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
