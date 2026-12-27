'use client';

import { useId, useMemo, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Repeat,
  Plus,
  Pencil,
  Trash2,
  Pause,
  Play,
  TrendingUp,
  TrendingDown,
  ArrowLeftRight,
  RefreshCw,
} from 'lucide-react';
import { ApiError, useFinZenStore, type RecurringRule } from '@/store/finzen-store';
import { translations, type TranslationKey } from '@/lib/finzen/i18n';
import {
  CURRENCIES,
  CURRENCY_CODES,
  formatDate,
  formatMoney,
  isCurrencyCode,
  type CurrencyCode,
} from '@/lib/finzen/currency';
import { localizedCategoryName } from '@/lib/finzen/localize';
import {
  RECURRENCE_FREQUENCIES,
  isRecurrenceFrequency,
  type RecurrenceFrequency,
} from '@/lib/finzen/recurring';
import { toast } from 'sonner';
import { EmptyState } from '@/components/finzen/ui/empty-state';
import { IconButton } from '@/components/finzen/ui/icon-button';
import { ConfirmDelete } from '@/components/finzen/ui/confirm-delete';
import { CrudDialog } from '@/components/finzen/ui/crud-dialog';
import { CategoryIcon } from '@/components/finzen/ui/category-icon';

/** Frecuencia → clave i18n de su etiqueta localizada. */
const FREQUENCY_LABEL: Record<RecurrenceFrequency, TranslationKey> = {
  weekly: 'recurring.freqWeekly',
  biweekly: 'recurring.freqBiweekly',
  monthly: 'recurring.freqMonthly',
  quarterly: 'recurring.freqQuarterly',
  yearly: 'recurring.freqYearly',
};

/** Cuenta real seleccionable (excluye asientos virtuales income/expense y `x_*`). */
function isRealAccount(a: { id: string; accountType: string }): boolean {
  return a.accountType !== 'income' && a.accountType !== 'expense' && !a.id.startsWith('x_');
}

/** Clave i18n del mensaje de error según el código snake_case del servidor. */
function useRecurringErrorMapper() {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];
  return function mapError(err: unknown): string {
    if (err instanceof ApiError) {
      switch (err.code) {
        case 'not_found':
          return t['recurring.errorNotFound'];
        case 'invalid_payload':
          return t['recurring.errorInvalidPayload'];
        case 'invalid_amount':
          return t['recurring.errorInvalidAmount'];
        case 'invalid_currency':
          return t['recurring.errorInvalidCurrency'];
        case 'invalid_type':
          return t['recurring.errorInvalidType'];
        case 'invalid_frequency':
          return t['recurring.errorInvalidFrequency'];
        case 'invalid_date':
          return t['recurring.errorInvalidDate'];
        case 'invalid_category':
          return t['recurring.errorInvalidCategory'];
        case 'account_not_found':
          return t['recurring.errorAccountNotFound'];
        default:
          break;
      }
    }
    return t['recurring.operationFailed'];
  };
}

export function RecurringView() {
  const {
    recurring,
    categories,
    accounts,
    locale,
    baseCurrency,
    addRecurringRule,
    updateRecurringRule,
    deleteRecurringRule,
    runDueRecurring,
  } = useFinZenStore();
  const t = translations[locale];
  const mapError = useRecurringErrorMapper();

  const nameId = useId();
  const amountId = useId();
  const currencyId = useId();
  const typeId = useId();
  const categoryId = useId();
  const fromAccountId = useId();
  const toAccountId = useId();
  const frequencyId = useId();
  const anchorDateId = useId();
  const endDateId = useId();
  const descriptionId = useId();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);

  // Estado del formulario (crear/editar).
  const [name, setName] = useState('');
  const [type, setType] = useState<string>('expense');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<CurrencyCode>('USD');
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formFromAccountId, setFormFromAccountId] = useState('');
  const [formToAccountId, setFormToAccountId] = useState('');
  const [frequency, setFrequency] = useState<string>('monthly');
  const [anchorDate, setAnchorDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [description, setDescription] = useState('');

  const realAccounts = useMemo(() => accounts.filter(isRealAccount), [accounts]);

  /** Categorías disponibles para el tipo seleccionado (direction coincide). */
  const typeCategories = useMemo(
    () => categories.filter((c) => c.direction === type),
    [categories, type]
  );

  function todayKey(): string {
    const now = new Date();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${m}-${d}`;
  }

  function openCreate() {
    setEditingId(null);
    setName('');
    setType('expense');
    setAmount('');
    setCurrency(baseCurrency);
    setFormCategoryId('');
    setFormFromAccountId('');
    setFormToAccountId('');
    setFrequency('monthly');
    setAnchorDate(todayKey());
    setEndDate('');
    setDescription('');
    setDialogOpen(true);
  }

  function openEdit(rule: RecurringRule) {
    setEditingId(rule.id);
    setName(rule.name);
    setType(rule.type);
    setAmount(String(rule.amount));
    setCurrency(isCurrencyCode(rule.currency) ? rule.currency : baseCurrency);
    setFormCategoryId(rule.categoryId ?? '');
    setFormFromAccountId(rule.fromAccountId ?? '');
    setFormToAccountId(rule.toAccountId ?? '');
    setFrequency(rule.frequency);
    setAnchorDate(rule.anchorDate);
    setEndDate(rule.endDate ?? '');
    setDescription(rule.description ?? '');
    setDialogOpen(true);
  }

  function closeDialog() {
    setDialogOpen(false);
    setEditingId(null);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t['recurring.errorInvalidPayload']);
      return;
    }
    const parsedAmount = Number(amount.replace(',', '.'));
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      toast.error(t['recurring.invalidAmount']);
      return;
    }
    if (!anchorDate) {
      toast.error(t['recurring.invalidDate']);
      return;
    }
    if (endDate && endDate < anchorDate) {
      toast.error(t['recurring.invalidDate']);
      return;
    }

    const isTransfer = type === 'transfer';
    if (!isTransfer && !formCategoryId) {
      toast.error(t['recurring.selectCategory']);
      return;
    }
    if (type === 'expense' && !formFromAccountId) {
      toast.error(t['recurring.selectAccount']);
      return;
    }
    if (type === 'income' && !formToAccountId) {
      toast.error(t['recurring.selectAccount']);
      return;
    }
    if (isTransfer && (!formFromAccountId || !formToAccountId)) {
      toast.error(t['recurring.selectAccount']);
      return;
    }
    if (isTransfer && formFromAccountId === formToAccountId) {
      toast.error(t['recurring.selectAccount']);
      return;
    }

    const input = {
      name: trimmedName,
      type,
      amount: parsedAmount,
      currency,
      frequency,
      anchorDate,
      endDate: endDate || null,
      description: description.trim() || null,
      categoryId: isTransfer ? null : formCategoryId || null,
      fromAccountId:
        type === 'expense' || isTransfer ? formFromAccountId || null : null,
      toAccountId: type === 'income' || isTransfer ? formToAccountId || null : null,
    };

    try {
      if (editingId) {
        await updateRecurringRule(editingId, input);
        toast.success(t['recurring.updated']);
      } else {
        await addRecurringRule(input);
        toast.success(t['recurring.created']);
      }
      closeDialog();
    } catch (err) {
      toast.error(mapError(err));
    }
  }

  async function handleTogglePause(rule: RecurringRule) {
    const next = rule.status === 'active' ? 'paused' : 'active';
    try {
      await updateRecurringRule(rule.id, { status: next });
      toast.success(next === 'paused' ? t['recurring.pausedMsg'] : t['recurring.resumedMsg']);
    } catch (err) {
      toast.error(mapError(err));
    }
  }

  async function handleDelete(rule: RecurringRule) {
    try {
      await deleteRecurringRule(rule.id);
      toast.success(t['recurring.deleted']);
    } catch (err) {
      // Error específico de borrado (la regla puede haber desaparecido entre
      // el render y la acción); nunca el texto crudo del servidor.
      toast.error(
        err instanceof ApiError && err.code === 'not_found'
          ? t['recurring.errorNotFound']
          : t['recurring.deleteFailed']
      );
    }
  }

  async function handleProcessDue() {
    setProcessing(true);
    try {
      const summary = await runDueRecurring();
      if (!summary) {
        toast.error(t['recurring.processFailed']);
        return;
      }
      if (summary.created > 0) {
        toast.success(
          t['recurring.processed'].replace('{created}', String(summary.created))
        );
        if (summary.capped > 0) toast.info(t['recurring.cappedNote']);
      } else {
        toast.info(t['recurring.processedNone']);
      }
    } finally {
      setProcessing(false);
    }
  }

  /** Subtítulo de la fila: categoría o cuentas + frecuencia localizada. */
  function rowSubtitle(rule: RecurringRule): string {
    const freqLabel = isRecurrenceFrequency(rule.frequency)
      ? t[FREQUENCY_LABEL[rule.frequency]]
      : rule.frequency;
    if (rule.type === 'transfer') {
      const from = accounts.find((a) => a.id === rule.fromAccountId);
      const to = accounts.find((a) => a.id === rule.toAccountId);
      const pair = `${from?.name ?? '—'} → ${to?.name ?? '—'}`;
      return `${pair} · ${freqLabel}`;
    }
    const cat = categories.find((c) => c.id === rule.categoryId);
    const acct =
      rule.type === 'expense'
        ? accounts.find((a) => a.id === rule.fromAccountId)
        : accounts.find((a) => a.id === rule.toAccountId);
    const parts = [cat ? localizedCategoryName(cat, locale) : null, acct?.name ?? null].filter(
      Boolean
    );
    return [...parts, freqLabel].join(' · ');
  }

  function typeIcon(rule: RecurringRule) {
    if (rule.type === 'income') {
      return <TrendingUp className="w-4 h-4" style={{ color: 'var(--income)' }} />;
    }
    if (rule.type === 'expense') {
      return <TrendingDown className="w-4 h-4" style={{ color: 'var(--expense)' }} />;
    }
    return <ArrowLeftRight className="w-4 h-4 text-muted-foreground" />;
  }

  function amountColor(rule: RecurringRule): string {
    if (rule.type === 'income') return 'var(--income)';
    if (rule.type === 'expense') return 'var(--expense)';
    return 'var(--muted-foreground)';
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold">{t['recurring.title']}</h1>
          <p className="text-xs text-muted-foreground mt-0.5 max-w-prose">{t['recurring.hint']}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-11 min-h-11"
            onClick={() => void handleProcessDue()}
            disabled={processing}
            aria-busy={processing}
          >
            <RefreshCw className={processing ? 'w-4 h-4 mr-1 animate-spin' : 'w-4 h-4 mr-1'} />
            {processing ? t['recurring.processing'] : t['recurring.processDue']}
          </Button>
          <Button
            size="sm"
            className="h-11 min-h-11"
            onClick={openCreate}
            disabled={realAccounts.length === 0}
          >
            <Plus className="w-4 h-4 mr-1" />
            {t['recurring.new']}
          </Button>
        </div>
      </div>

      {recurring.length === 0 ? (
        <EmptyState
          icon={
            <div className="w-14 h-14 rounded-2xl bg-surface-2 flex items-center justify-center mx-auto mb-3">
              <Repeat className="w-7 h-7 text-muted-foreground" />
            </div>
          }
          title={t['recurring.emptyTitle']}
          description={t['recurring.emptyHint']}
          action={{
            label: t['recurring.new'],
            onClick: openCreate,
            disabled: realAccounts.length === 0,
            icon: <Plus className="w-4 h-4 mr-1" />,
          }}
        />
      ) : (
        <Card className="px-4 py-1 divide-y divide-border">
          {recurring.map((rule) => {
            const paused = rule.status === 'paused';
            return (
              <div key={rule.id} className="py-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="w-9 h-9 rounded-full bg-surface-2 flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    {typeIcon(rule)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-medium truncate">{rule.name}</span>
                      <span
                        className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                        style={
                          paused
                            ? { background: 'var(--warning-soft)', color: 'var(--warning)' }
                            : { background: 'var(--income-soft)', color: 'var(--income)' }
                        }
                      >
                        {paused ? t['recurring.paused'] : t['recurring.active']}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      {rowSubtitle(rule)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                  <div className="text-right hidden sm:block">
                    <div
                      className="text-sm font-semibold tabular-nums break-words"
                      style={{ color: amountColor(rule) }}
                    >
                      {formatMoney(
                        rule.amount,
                        isCurrencyCode(rule.currency) ? rule.currency : 'USD',
                        locale
                      )}
                    </div>
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {t['recurring.nextRun']}: {formatDate(rule.nextRunAt, locale)}
                    </div>
                    {/* Honestidad: cuándo se materializó por última vez (o nunca). */}
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {t['recurring.lastRun']}:{' '}
                      {rule.lastRunAt
                        ? formatDate(rule.lastRunAt, locale)
                        : t['recurring.never']}
                    </div>
                  </div>
                  {/* Monto en móvil (el bloque de la derecha se oculta en xs). */}
                  <div
                    className="text-sm font-semibold tabular-nums sm:hidden"
                    style={{ color: amountColor(rule) }}
                  >
                    {formatMoney(
                      rule.amount,
                      isCurrencyCode(rule.currency) ? rule.currency : 'USD',
                      locale
                    )}
                  </div>
                  <div className="flex items-center gap-0.5">
                    <IconButton
                      icon={paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                      label={
                        paused
                          ? t['recurring.resumeAria'].replace('{name}', rule.name)
                          : t['recurring.pauseAria'].replace('{name}', rule.name)
                      }
                      title={paused ? t['recurring.resume'] : t['recurring.pause']}
                      onClick={() => void handleTogglePause(rule)}
                      ariaPressed={paused}
                    />
                    <IconButton
                      icon={<Pencil className="w-3.5 h-3.5" />}
                      label={t['a11y.edit']}
                      onClick={() => openEdit(rule)}
                    />
                    <ConfirmDelete
                      trigger={
                        <IconButton
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          label={t['a11y.delete']}
                          variant="danger"
                        />
                      }
                      title={t['recurring.deleteTitle']}
                      description={t['recurring.deleteBody']}
                      confirmLabel={t['recurring.delete']}
                      cancelLabel={t['recurring.cancel']}
                      onConfirm={() => {
                        void handleDelete(rule);
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </Card>
      )}

      <CrudDialog
        open={dialogOpen}
        onOpenChange={(o) => {
          if (!o) closeDialog();
        }}
        title={editingId ? t['recurring.edit'] : t['recurring.new']}
        submitLabel={editingId ? t['recurring.saveChanges'] : t['recurring.add']}
        onSubmit={handleSave}
        maxWidth="md"
        contentClassName="max-h-[90vh] overflow-y-auto"
      >
        <div className="space-y-2">
          <Label htmlFor={nameId} className="text-xs text-muted-foreground">
            {t['recurring.name']}
          </Label>
          <Input
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t['recurring.namePlaceholder']}
            className="h-11"
            required
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor={typeId} className="text-xs text-muted-foreground">
              {t['recurring.type']}
            </Label>
            <Select
              value={type}
              onValueChange={(value) => {
                setType(value);
                // Al cambiar el tipo, limpiamos selecciones no aplicables.
                if (value === 'transfer') setFormCategoryId('');
              }}
            >
              <SelectTrigger id={typeId} className="h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="expense">{t['recurring.typeExpense']}</SelectItem>
                <SelectItem value="income">{t['recurring.typeIncome']}</SelectItem>
                <SelectItem value="transfer">{t['recurring.typeTransfer']}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor={frequencyId} className="text-xs text-muted-foreground">
              {t['recurring.frequency']}
            </Label>
            <Select
              value={frequency}
              onValueChange={(value) => {
                if (isRecurrenceFrequency(value)) setFrequency(value);
              }}
            >
              <SelectTrigger id={frequencyId} className="h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RECURRENCE_FREQUENCIES.map((f) => (
                  <SelectItem key={f} value={f}>
                    {t[FREQUENCY_LABEL[f]]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor={amountId} className="text-xs text-muted-foreground">
              {t['recurring.amount']}
            </Label>
            <div className="relative">
              <Input
                id={amountId}
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))}
                placeholder="0.00"
                className="h-11 font-mono text-right pr-12"
                required
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-muted-foreground">
                {CURRENCIES[currency].symbol}
              </span>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor={currencyId} className="text-xs text-muted-foreground">
              {t['recurring.currency']}
            </Label>
            <Select
              value={currency}
              onValueChange={(value) => {
                if (isCurrencyCode(value)) setCurrency(value);
              }}
            >
              <SelectTrigger id={currencyId} className="h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCY_CODES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {code} — {CURRENCIES[code].symbol}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {type !== 'transfer' && (
          <div className="space-y-2">
            <Label htmlFor={categoryId} className="text-xs text-muted-foreground">
              {t['recurring.category']}
            </Label>
            <Select value={formCategoryId} onValueChange={setFormCategoryId}>
              <SelectTrigger id={categoryId} className="h-11">
                <SelectValue placeholder="—" />
              </SelectTrigger>
              <SelectContent>
                {typeCategories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    <span className="flex items-center gap-2">
                      <CategoryIcon category={c} variant="bare" />
                      {localizedCategoryName(c, locale)}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {type !== 'income' && (
          <div className="space-y-2">
            <Label htmlFor={fromAccountId} className="text-xs text-muted-foreground">
              {type === 'transfer' ? t['recurring.fromAccount'] : t['recurring.account']}
            </Label>
            <Select value={formFromAccountId} onValueChange={setFormFromAccountId}>
              <SelectTrigger id={fromAccountId} className="h-11">
                <SelectValue placeholder="—" />
              </SelectTrigger>
              <SelectContent>
                {realAccounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {type !== 'expense' && (
          <div className="space-y-2">
            <Label htmlFor={toAccountId} className="text-xs text-muted-foreground">
              {type === 'transfer' ? t['recurring.toAccount'] : t['recurring.account']}
            </Label>
            <Select value={formToAccountId} onValueChange={setFormToAccountId}>
              <SelectTrigger id={toAccountId} className="h-11">
                <SelectValue placeholder="—" />
              </SelectTrigger>
              <SelectContent>
                {realAccounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor={anchorDateId} className="text-xs text-muted-foreground">
              {t['recurring.anchorDate']}
            </Label>
            <Input
              id={anchorDateId}
              type="date"
              value={anchorDate}
              onChange={(e) => setAnchorDate(e.target.value)}
              className="h-11"
              required
            />
            <p className="text-[11px] text-muted-foreground">{t['recurring.anchorHint']}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={endDateId} className="text-xs text-muted-foreground">
              {t['recurring.endDate']}
            </Label>
            <Input
              id={endDateId}
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-11"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor={descriptionId} className="text-xs text-muted-foreground">
            {t['recurring.description']}
          </Label>
          <Input
            id={descriptionId}
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t['recurring.descriptionPlaceholder']}
            className="h-11"
          />
        </div>
      </CrudDialog>
    </div>
  );
}