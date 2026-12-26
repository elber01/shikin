'use client';

import { useId, useMemo, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CalendarDays, Target, Plus, Pencil, Trash2 } from 'lucide-react';
import { ApiError, useFinZenStore } from '@/store/finzen-store';
import { translations, type TranslationKey } from '@/lib/finzen/i18n';
import {
  convertAmount,
  formatMoney,
  CURRENCIES,
  CURRENCY_CODES,
  isCurrencyCode,
  type CurrencyCode,
} from '@/lib/finzen/currency';
import { localizedCategoryName, filterPeriodLabel } from '@/lib/finzen/localize';
import { categoryColorVar } from '@/lib/finzen/category-color';
import {
  applyTransactionFilters,
  EMPTY_TRANSACTION_FILTERS,
  type TransactionFilters,
} from '@/lib/finzen/transaction-filters';
import {
  budgetPeriodRange,
  budgetPeriodPresetRange,
  type BudgetPeriodPreset,
} from '@/lib/finzen/budget-period';
import { useViewNavigation } from '@/hooks/use-view-navigation';
import { toast } from 'sonner';
import { EmptyState } from '@/components/finzen/ui/empty-state';
import { IconButton } from '@/components/finzen/ui/icon-button';
import { ConfirmDelete } from '@/components/finzen/ui/confirm-delete';
import { ProgressBar } from '@/components/finzen/ui/progress-bar';
import { CrudDialog } from '@/components/finzen/ui/crud-dialog';
import { CategoryIcon } from '@/components/finzen/ui/category-icon';
import { useUndo } from '@/hooks/use-undo';

/** Presets de periodo del diálogo de presupuesto (Ola 3 · F7). */
const PERIOD_PRESETS: readonly BudgetPeriodPreset[] = ['thisMonth', 'nextMonth', 'quarter', 'semester'];
const PERIOD_PRESET_LABEL: Record<BudgetPeriodPreset, TranslationKey> = {
  thisMonth: 'budgets.presetThisMonth',
  nextMonth: 'budgets.presetNextMonth',
  quarter: 'budgets.presetQuarter',
  semester: 'budgets.presetSemester',
};

export function BudgetsView() {
  const { budget, transactions, categories, locale, baseCurrency, fxRates, addBudgetItem, updateBudgetItem, deleteBudgetItem, createBudget, updateBudget } = useFinZenStore();
  const t = translations[locale];
  const { offerUndo } = useUndo();
  const navigate = useViewNavigation();
  const categorySelectId = useId();
  const plannedAmountInputId = useId();
  const itemCurrencySelectId = useId();
  const alertThresholdInputId = useId();
  const budgetNameInputId = useId();
  const periodFromInputId = useId();
  const periodToInputId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState('');
  const [plannedAmount, setPlannedAmount] = useState('');
  // Ola 3 · F2: moneda del planificado de la partida (default: baseCurrency).
  const [itemCurrency, setItemCurrency] = useState<CurrencyCode>('USD');
  const [alertThreshold, setAlertThreshold] = useState('80');
  // Ola 3 · F7: diálogo del presupuesto (nombre + periodo multi-mes).
  const [budgetDialogOpen, setBudgetDialogOpen] = useState(false);
  const [budgetName, setBudgetName] = useState('');
  const [periodPreset, setPeriodPreset] = useState<BudgetPeriodPreset | 'custom'>('thisMonth');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');

  function openCreate() {
    setEditingItemId(null); setCategoryId(''); setPlannedAmount(''); setAlertThreshold('80'); setItemCurrency(baseCurrency); setDialogOpen(true);
  }
  function openEdit(itemId: string) {
    const item = budget?.items.find(i => i.id === itemId);
    if (!item) return;
    setEditingItemId(itemId);
    setCategoryId(item.categoryId);
    setPlannedAmount(String(item.plannedAmount));
    setAlertThreshold(String(item.alertThresholdPct));
    setItemCurrency(item.currency);
    setDialogOpen(true);
  }
  function closeDialog() { setDialogOpen(false); setEditingItemId(null); }

  /** Traduce el código snake_case del servidor a un mensaje en el idioma del usuario. */
  function budgetErrorMessage(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.code === 'not_found') return t['budgets.errorNotFound'];
      if (err.code === 'invalid_category') return t['budgets.errorInvalidCategory'];
      if (err.code === 'invalid_amount') return t['budgets.errorInvalidAmount'];
      if (err.code === 'invalid_currency') return t['budgets.errorInvalidCurrency'];
      if (err.code === 'invalid_period') return t['budgets.errorInvalidPeriod'];
    }
    return t['budgets.operationFailed'];
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!categoryId) { toast.error(t['budgets.selectCategory']); return; }
    const amount = Number(plannedAmount.replace(',', '.'));
    if (!amount || amount <= 0) { toast.error(t['budgets.invalidAmount']); return; }
    const threshold = Math.min(100, Math.max(1, parseInt(alertThreshold) || 80));
    try {
      if (editingItemId && budget) {
        await updateBudgetItem(budget.id, editingItemId, { plannedAmount: amount, alertThresholdPct: threshold, currency: itemCurrency });
        toast.success(t['budgets.updated']);
      } else {
        if (budget && budget.items.some(i => i.categoryId === categoryId)) { toast.error(t['budgets.duplicate']); return; }
        await addBudgetItem({ categoryId, plannedAmount: amount, alertThresholdPct: threshold, currency: itemCurrency });
        toast.success(t['budgets.added']);
      }
      closeDialog();
    } catch (err) { toast.error(budgetErrorMessage(err)); }
  }

  async function handleDelete(itemId: string) {
    try {
      const { snapshot, undoReceipt } = await deleteBudgetItem(itemId);
      offerUndo(
        { kind: 'budget_item', snapshot, receipt: undoReceipt },
        t['undo.deleted.budgetItem']
      );
    } catch {
      toast.error(t['budgets.deleteFailed']);
    }
  }

  /**
   * Periodo ÚNICO del presupuesto (convención 10-U4): el MISMO rango se usa en
   * el cálculo de `spent` y en el destino del drill-down. Si divergieran, el
   * usuario vería un gasto que no corresponde al periodo del destino.
   *
   * Un presupuesto que ABARCA varios meses usa su rango COMPLETO
   * (`startDate`…`endDate`): el importe mostrado refleja todo el presupuesto.
   * Si `endDate` falta o es incoherente, cae al mes natural de `startDate`.
   */
  const budgetRange = useMemo(() => {
    const now = new Date();
    return budgetPeriodRange(budget?.startDate, budget?.endDate, now);
  }, [budget]);
  const budgetPeriodLabel = filterPeriodLabel(budgetRange.from, budgetRange.to, locale);

  // ─────────────────────────────────────────────────────────────────────────
  // Diálogo del presupuesto (Ola 3 · F7): nombre + periodo multi-mes.
  // El rango se preselecciona con un preset o se escribe a mano; la
  // validación `endDate >= startDate` es client-side (el servidor la vuelve
  // a validar ⇒ `422 invalid_period`).
  // ─────────────────────────────────────────────────────────────────────────

  /** ¿El rango actual coincide con algún preset (relativo a `now`)? */
  function matchPeriodPreset(
    from: string,
    to: string,
    now: Date
  ): BudgetPeriodPreset | 'custom' {
    for (const preset of PERIOD_PRESETS) {
      const range = budgetPeriodPresetRange(preset, now);
      if (range.from === from && range.to === to) return preset;
    }
    return 'custom';
  }

  function openBudgetDialog() {
    const now = new Date();
    setBudgetName(budget?.name ?? '');
    if (budget) {
      // Precarga el rango EFFECTIVO (el mismo que muestra la vista).
      setPeriodFrom(budgetRange.from);
      setPeriodTo(budgetRange.to);
      setPeriodPreset(matchPeriodPreset(budgetRange.from, budgetRange.to, now));
    } else {
      const range = budgetPeriodPresetRange('thisMonth', now);
      setPeriodFrom(range.from);
      setPeriodTo(range.to);
      setPeriodPreset('thisMonth');
    }
    setBudgetDialogOpen(true);
  }

  function applyPeriodPreset(preset: BudgetPeriodPreset) {
    const range = budgetPeriodPresetRange(preset, new Date());
    setPeriodFrom(range.from);
    setPeriodTo(range.to);
    setPeriodPreset(preset);
  }

  async function handleBudgetSave(e: React.FormEvent) {
    e.preventDefault();
    // Validación client-side: ambas fechas presentes y coherentes.
    if (!periodFrom || !periodTo || periodTo < periodFrom) {
      toast.error(t['budgets.errorInvalidPeriod']);
      return;
    }
    const name = budgetName.trim();
    try {
      if (budget) {
        await updateBudget(budget.id, {
          name: name || undefined,
          startDate: periodFrom,
          endDate: periodTo,
        });
        toast.success(t['budgets.budgetUpdated']);
      } else {
        await createBudget({
          name: name || undefined,
          startDate: periodFrom,
          endDate: periodTo,
        });
        toast.success(t['budgets.budgetCreated']);
      }
      setBudgetDialogOpen(false);
    } catch (err) {
      toast.error(budgetErrorMessage(err));
    }
  }

  // Ritmo del periodo (0..100) cuando hoy cae dentro del rango del presupuesto.
  const periodPacePct = useMemo(() => {
    if (!budgetRange.from || !budgetRange.to) return undefined;
    const [fy, fm, fd] = budgetRange.from.split('-').map(Number);
    const [ty, tm, td] = budgetRange.to.split('-').map(Number);
    const start = new Date(fy, fm - 1, fd, 0, 0, 0, 0).getTime();
    const end = new Date(ty, tm - 1, td, 23, 59, 59, 999).getTime();
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0).getTime();
    if (todayStart < start || todayStart > end || end <= start) return undefined;
    const totalDays = Math.max(1, Math.round((end - start) / 86400000));
    const elapsedDays = Math.min(totalDays, Math.max(1, Math.floor((todayStart - start) / 86400000) + 1));
    return (elapsedDays / totalDays) * 100;
  }, [budgetRange]);
  const paceLabel =
    periodPacePct !== undefined
      ? t['budgets.paceLabel'].replace('{pct}', String(Math.round(periodPacePct)))
      : undefined;

  const items = useMemo(() => {
    if (!budget) return [];
    return budget.items.map(item => {
      const cat = categories.find(c => c.id === item.categoryId);
      // El MISMO rango y la MISMA función que aplica el destino del drill-down:
      // el número mostrado y el destino del drill-down no pueden divergir.
      const spentTx = applyTransactionFilters(
        transactions,
        {
          ...EMPTY_TRANSACTION_FILTERS,
          categoryId: item.categoryId,
          type: 'expense',
          from: budgetRange.from,
          to: budgetRange.to,
        },
        { categoryActive: true, accountActive: false }
      );
      // Ola 3 · F2: `spent` Y `planned` se convierten a la `baseCurrency` con
      // LAS MISMAS tasas — las vivas de la caché FX del store (fallback
      // estático si `loadData` no pudo fetchear) ⇒ magnitudes homogéneas.
      const spent = spentTx.reduce((s, tx) => s + convertAmount(tx.amount, tx.currency, baseCurrency, fxRates), 0);
      const planned = convertAmount(item.plannedAmount, item.currency, baseCurrency, fxRates);
      const pct = planned > 0 ? (spent / planned) * 100 : 0;
      return { ...item, category: cat, spent, planned, pct, remaining: planned - spent };
    });
  }, [budget, transactions, categories, baseCurrency, fxRates, budgetRange]);

  /**
   * Drill-down a Transacciones con el MISMO periodo del presupuesto y el
   * MISMO tipo que usa el cálculo de `spent` (SOLO gastos): así el conjunto
   * que se abre es EXACTAMENTE el que se suma (igualdad estructural, no por
   * convención de datos).
   */
  function drillDownToTransactions(next: Partial<TransactionFilters>) {
    navigate('transactions', {
      filters: {
        ...EMPTY_TRANSACTION_FILTERS,
        from: budgetRange.from,
        to: budgetRange.to,
        ...next,
      },
    });
  }

  const totals = useMemo(() => { const s = items.reduce((a, i) => a + i.spent, 0); const p = items.reduce((a, i) => a + i.planned, 0); return { spent: s, planned: p, pct: p > 0 ? (s / p) * 100 : 0 }; }, [items]);
  const availableCategories = categories.filter(c => c.direction === 'expense' && !(budget?.items || []).some(i => i.categoryId === c.id));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold">{t['budgets.title']}</h1>
          {budget && (
            // Ola 3 · F7: el rango del presupuesto es visible (derivado del
            // MISMO `budgetPeriodRange` que usa el cálculo y el drill-down).
            <p className="text-xs text-muted-foreground mt-0.5">{budgetPeriodLabel}</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" className="h-11 min-h-11" onClick={openBudgetDialog}>
            <CalendarDays className="w-4 h-4 mr-1" />{t['budgets.period']}
          </Button>
          <Button size="sm" className="h-11 min-h-11" onClick={openCreate} disabled={availableCategories.length === 0 && !editingItemId}><Plus className="w-4 h-4 mr-1" />{t['budgets.new']}</Button>
        </div>
      </div>
      {items.length > 0 && (
        <Card className="p-5">
          <div className="flex items-center justify-between mb-2"><span className="text-sm font-medium">{t['budgets.overall']}</span><span className="text-sm tabular-nums">{formatMoney(totals.spent, baseCurrency as CurrencyCode, locale)} / {formatMoney(totals.planned, baseCurrency as CurrencyCode, locale)}</span></div>
          <ProgressBar
            value={totals.pct}
            tone="auto"
            size="md"
            markerPct={periodPacePct}
            markerLabel={paceLabel}
          />
          <div className="flex items-center justify-between text-xs text-muted-foreground mt-1.5">
            <span>{totals.pct.toFixed(0)}% {t['budgets.spent']}</span>
            {paceLabel && <span className="tabular-nums">{paceLabel}</span>}
          </div>
        </Card>
      )}
      {items.length === 0 ? (
        <EmptyState
          icon={
            <div className="w-14 h-14 rounded-2xl bg-surface-2 flex items-center justify-center mx-auto mb-3">
              <Target className="w-7 h-7 text-muted-foreground" />
            </div>
          }
          title={t['budgets.emptyTitle']}
          description={t['budgets.emptyHint']}
          action={{
            label: t['budgets.new'],
            onClick: openCreate,
            disabled: availableCategories.length === 0,
            icon: <Plus className="w-4 h-4 mr-1" />,
          }}
        />
      ) : (
        <Card className="px-4 py-1 divide-y divide-border">
          {items.map(item => {
            const isOver = item.pct > 100; const isAppr = item.pct >= item.alertThresholdPct && !isOver;
            return (
              <div key={item.id} className="py-3.5">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <CategoryIcon category={item.category} variant="bare" />
                    <button
                      type="button"
                      onClick={() =>
                        drillDownToTransactions({ categoryId: item.categoryId, type: 'expense' })
                      }
                      aria-label={t['drilldown.categoryToTransactions']
                        .replace(
                          '{category}',
                          item.category ? localizedCategoryName(item.category, locale) : '—'
                        )
                        .replace(
                          '{amount}',
                          formatMoney(item.spent, baseCurrency as CurrencyCode, locale)
                        )
                        .replace('{period}', budgetPeriodLabel)}
                      className="text-sm font-medium truncate rounded-md px-1 py-2 hover:bg-surface-2 transition-colors text-left min-h-11 min-w-0"
                    >
                      {item.category ? localizedCategoryName(item.category, locale) : '—'}
                    </button>
                    {(isOver || isAppr) && <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full shrink-0" style={{ background: isOver ? 'var(--expense-soft)' : 'var(--warning-soft)', color: isOver ? 'var(--expense)' : 'var(--warning)' }}>{isOver ? t['budgets.overBudget'] : t['budgets.approaching']}</span>}</div>
                  <div className="flex items-center gap-1 shrink-0">
                    <IconButton
                      icon={<Pencil className="w-3.5 h-3.5" />}
                      label={t['a11y.edit']}
                      onClick={() => openEdit(item.id)}
                    />
                    <ConfirmDelete
                      trigger={
                        <IconButton
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          label={t['a11y.delete']}
                          variant="danger"
                        />
                      }
                      title={t['budgets.deleteTitle']}
                      description={t['budgets.deleteBody']}
                      confirmLabel={t['budgets.delete']}
                      cancelLabel={t['budgets.cancel']}
                      onConfirm={() => {
                        void handleDelete(item.id);
                      }}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between mb-1.5"><span className="text-xs tabular-nums text-muted-foreground">{formatMoney(item.spent, baseCurrency as CurrencyCode, locale)} / {formatMoney(item.planned, baseCurrency as CurrencyCode, locale)}</span><span className="text-xs tabular-nums text-muted-foreground">{item.pct.toFixed(0)}%</span></div>
                <ProgressBar
                  value={item.pct}
                  tone={
                    isOver ? 'expense' : isAppr ? 'warning' : categoryColorVar(item.category?.color)
                  }
                  size="sm"
                  markerPct={periodPacePct}
                  markerLabel={paceLabel}
                />
                <div className="flex items-center justify-between mt-1.5 text-xs"><span className="text-muted-foreground">{t['budgets.alertAt']} {item.alertThresholdPct}%</span><span className="tabular-nums" style={{ color: isOver ? 'var(--expense)' : 'var(--muted-foreground)' }}>{isOver ? `${t['budgets.overBudget']} ${t['budgets.by']} ${formatMoney(Math.abs(item.remaining), baseCurrency as CurrencyCode, locale)}` : `${formatMoney(item.remaining, baseCurrency as CurrencyCode, locale)} ${t['budgets.left']}`}</span></div>
              </div>
            );
          })}
        </Card>
      )}
      <CrudDialog
        open={dialogOpen}
        onOpenChange={o => { if (!o) closeDialog(); }}
        title={editingItemId ? t['budgets.editItem'] : t['budgets.newItem']}
        submitLabel={editingItemId ? t['budgets.saveChanges'] : t['budgets.add']}
        onSubmit={handleSave}
      >
        <div className="space-y-2">
          <Label htmlFor={categorySelectId} className="text-xs text-muted-foreground">
            {t['budgets.category']}
          </Label>
          <Select value={categoryId} onValueChange={setCategoryId} disabled={editingItemId !== null}>
            <SelectTrigger id={categorySelectId} className="h-11"><SelectValue placeholder="—" /></SelectTrigger>
            <SelectContent>
              {(editingItemId ? categories.filter(c => c.direction === 'expense') : availableCategories).map(c => (
                <SelectItem key={c.id} value={c.id}><span className="flex items-center gap-2"><span>{c.icon}</span>{localizedCategoryName(c, locale)}</span></SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor={plannedAmountInputId} className="text-xs text-muted-foreground">
              {t['budgets.amount']}
            </Label>
            <div className="relative">
              <Input id={plannedAmountInputId} type="text" inputMode="decimal" value={plannedAmount} onChange={e => setPlannedAmount(e.target.value.replace(/[^\d.,]/g, ''))} placeholder="0.00" className="h-11 font-mono text-right pr-12" required />
              {/* Ola 3 · F2: el símbolo es el de la moneda de la partida. */}
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-muted-foreground">{CURRENCIES[itemCurrency].symbol}</span>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor={alertThresholdInputId} className="text-xs text-muted-foreground">
              {t['budgets.alertPct']}
            </Label>
            <Input id={alertThresholdInputId} type="number" min="1" max="100" value={alertThreshold} onChange={e => setAlertThreshold(e.target.value)} className="h-11 font-mono text-right" />
          </div>
        </div>
        {/* Ola 3 · F2: moneda del planificado (default: baseCurrency del usuario). */}
        <div className="space-y-2">
          <Label htmlFor={itemCurrencySelectId} className="text-xs text-muted-foreground">
            {t['budgets.currency']}
          </Label>
          <Select
            value={itemCurrency}
            onValueChange={(value) => {
              if (isCurrencyCode(value)) setItemCurrency(value);
            }}
          >
            <SelectTrigger id={itemCurrencySelectId} className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CURRENCY_CODES.map((code) => (
                <SelectItem key={code} value={code}>
                  {code} — {CURRENCIES[code].symbol}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CrudDialog>
      {/* Ola 3 · F7 — diálogo del presupuesto: nombre + periodo multi-mes. */}
      <CrudDialog
        open={budgetDialogOpen}
        onOpenChange={o => { if (!o) setBudgetDialogOpen(false); }}
        title={budget ? t['budgets.editBudget'] : t['budgets.newBudget']}
        submitLabel={budget ? t['budgets.saveChanges'] : t['budgets.new']}
        onSubmit={handleBudgetSave}
      >
        <div className="space-y-2">
          <Label htmlFor={budgetNameInputId} className="text-xs text-muted-foreground">
            {t['budgets.budgetName']}
          </Label>
          <Input
            id={budgetNameInputId}
            type="text"
            value={budgetName}
            onChange={e => setBudgetName(e.target.value)}
            placeholder="—"
            className="h-11"
          />
        </div>
        <div className="space-y-2">
          <span className="text-xs text-muted-foreground">{t['budgets.period']}</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t['budgets.period']}>
            {PERIOD_PRESETS.map(preset => (
              <Button
                key={preset}
                type="button"
                variant={periodPreset === preset ? 'default' : 'outline'}
                aria-pressed={periodPreset === preset}
                className="h-11 min-h-11 px-3 text-xs"
                onClick={() => applyPeriodPreset(preset)}
              >
                {t[PERIOD_PRESET_LABEL[preset]]}
              </Button>
            ))}
            <Button
              type="button"
              variant={periodPreset === 'custom' ? 'default' : 'outline'}
              aria-pressed={periodPreset === 'custom'}
              className="h-11 min-h-11 px-3 text-xs"
              onClick={() => setPeriodPreset('custom')}
            >
              {t['budgets.presetCustom']}
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor={periodFromInputId} className="text-xs text-muted-foreground">
                {t['budgets.periodFrom']}
              </Label>
              <Input
                id={periodFromInputId}
                type="date"
                value={periodFrom}
                onChange={e => { setPeriodFrom(e.target.value); setPeriodPreset('custom'); }}
                className="h-11"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={periodToInputId} className="text-xs text-muted-foreground">
                {t['budgets.periodTo']}
              </Label>
              <Input
                id={periodToInputId}
                type="date"
                value={periodTo}
                onChange={e => { setPeriodTo(e.target.value); setPeriodPreset('custom'); }}
                className="h-11"
                required
              />
            </div>
          </div>
        </div>
      </CrudDialog>
    </div>
  );
}
