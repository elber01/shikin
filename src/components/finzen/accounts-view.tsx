'use client';

import { useCallback, useEffect, useId, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Wallet, CreditCard, Banknote, Bitcoin, Coins, PiggyBank, Plus, Building2, Pencil, Trash2, Scale } from 'lucide-react';
import { ApiError, useFinZenStore } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';
import { CURRENCIES, formatMoney, convertAmount, formatDate, type CurrencyCode } from '@/lib/finzen/currency';
import { isCurrencyCode } from '@/lib/finzen/domain';
import {
  computeDerivedBalance,
  computeReconciliationDelta,
  isVirtualAccountId,
  lastMovementAt,
  ledgerMovementsForAccount,
  type ConvertAmountFn,
} from '@/lib/finzen/reconcile';
import { computeNetWorth, computeTotalAssets, computeTotalLiabilities } from '@/lib/finzen/finance';
import { localizedPair } from '@/lib/finzen/localize';
import { EMPTY_TRANSACTION_FILTERS } from '@/lib/finzen/transaction-filters';
import { useViewNavigation } from '@/hooks/use-view-navigation';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { EmptyState } from '@/components/finzen/ui/empty-state';
import { IconButton } from '@/components/finzen/ui/icon-button';
import { ConfirmDelete } from '@/components/finzen/ui/confirm-delete';
import { CurrencySelect } from '@/components/finzen/ui/currency-select';
import { CrudDialog } from '@/components/finzen/ui/crud-dialog';
import { useUndo } from '@/hooks/use-undo';

const SUB_TYPE_META: Record<string, { icon: typeof Wallet; label: string; labelEs: string }> = {
  checking: { icon: Wallet, label: 'Checking', labelEs: 'Cuenta corriente' },
  savings: { icon: PiggyBank, label: 'Savings', labelEs: 'Ahorros' },
  credit_card: { icon: CreditCard, label: 'Credit Card', labelEs: 'Tarjeta de crédito' },
  cash: { icon: Banknote, label: 'Cash', labelEs: 'Efectivo' },
  crypto_wallet: { icon: Bitcoin, label: 'Crypto Wallet', labelEs: 'Billetera cripto' },
  investment: { icon: Coins, label: 'Investment', labelEs: 'Inversión' },
  loan: { icon: Building2, label: 'Loan', labelEs: 'Préstamo' },
};
const SUB_TYPES = Object.keys(SUB_TYPE_META);

/**
 * Fondo translúcido del icono de cuenta.
 *
 * `color-mix(in oklab, currentColor 8%, transparent)` y NO `${m2.color}15`:
 * `CURRENCIES[].color` es una `var()` (p. ej. `var(--info)`) y un sufijo alpha
 * pegado a una `var()` (`var(--info)15`) NO es CSS válido — el navegador lo
 * descarta y el fondo nunca se pintaba. 8% ≈ el 0x15 (21/255) que se intentaba.
 */
const CURRENCY_ICON_BG = 'color-mix(in oklab, currentColor 8%, transparent)';

// ─────────────────────────────────────────────────────────────────────────────
// Conciliación (Ola 3 · F3 — spec `docs/specs/reconciliation.md`)
// ─────────────────────────────────────────────────────────────────────────────

/** Fila de la proyección reconciliada (`GET /api/reconciliation`). */
interface ReconEntry {
  accountId: string;
  name: string;
  currency: CurrencyCode;
  currentBalance: number;
  derivedBalance: number;
  delta: number;
  lastTransactionAt: string | null;
  movementCount: number;
}

/**
 * Normaliza el payload de `/api/reconciliation` SIN castear a ciegas (misma
 * política que `dto-normalize`): una fila con campos ausentes o mal tipados
 * se descarta — nunca se renderiza con `undefined`.
 */
function parseReconAccounts(raw: unknown): ReconEntry[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const accounts = (raw as { accounts?: unknown }).accounts;
  if (!Array.isArray(accounts)) return [];
  const out: ReconEntry[] = [];
  for (const entry of accounts) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.accountId !== 'string' || typeof e.name !== 'string') continue;
    if (
      typeof e.currentBalance !== 'number' ||
      !Number.isFinite(e.currentBalance) ||
      typeof e.derivedBalance !== 'number' ||
      !Number.isFinite(e.derivedBalance) ||
      typeof e.delta !== 'number' ||
      !Number.isFinite(e.delta)
    ) {
      continue;
    }
    if (!isCurrencyCode(e.currency)) continue;
    out.push({
      accountId: e.accountId,
      name: e.name,
      currency: e.currency,
      currentBalance: e.currentBalance,
      derivedBalance: e.derivedBalance,
      delta: e.delta,
      lastTransactionAt: typeof e.lastTransactionAt === 'string' ? e.lastTransactionAt : null,
      movementCount:
        typeof e.movementCount === 'number' && Number.isFinite(e.movementCount)
          ? e.movementCount
          : 0,
    });
  }
  return out;
}

export function AccountsView() {
  const { accounts, locale, baseCurrency, transactions, fxRates, demoMode, hasLoaded, addAccount, updateAccount, deleteAccount } = useFinZenStore();
  const t = translations[locale];
  const { offerUndo } = useUndo();
  const navigate = useViewNavigation();
  const nameInputId = useId();
  const accountTypeSelectId = useId();
  const subTypeSelectId = useId();
  const currencySelectId = useId();
  const balanceInputId = useId();
  const openingBalanceInputId = useId();
  const institutionInputId = useId();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [subType, setSubType] = useState('checking');
  const [accountType, setAccountType] = useState('asset');
  const [currency, setCurrency] = useState<CurrencyCode>(baseCurrency as CurrencyCode);
  const [balance, setBalance] = useState('');
  const [openingBalance, setOpeningBalance] = useState('');
  const [institution, setInstitution] = useState('');

  // Conciliación (F3): la proyección del SERVIDOR es la verdad (el ledger se
  // deriva de TODOS los asientos, no solo de los ~1000 que trae el store).
  const [reconAccounts, setReconAccounts] = useState<ReconEntry[] | null>(null);
  const [reconLoading, setReconLoading] = useState(true);
  const [reconFailed, setReconFailed] = useState(false);
  const [aligningId, setAligningId] = useState<string | null>(null);

  function resetForm() { setName(''); setSubType('checking'); setAccountType('asset'); setCurrency(baseCurrency as CurrencyCode); setBalance(''); setOpeningBalance(''); setInstitution(''); }
  function openCreate() { resetForm(); setEditingId(null); setCreateOpen(true); }
  function openEdit(id: string) {
    const a = accounts.find(x => x.id === id); if (!a) return;
    setEditingId(id); setName(a.name); setSubType(a.subType || 'checking');
    setAccountType(a.accountType || 'asset');
    setCurrency(a.currency as CurrencyCode); setBalance(String(a.currentBalance));
    setOpeningBalance(String(a.openingBalance ?? 0));
    setInstitution(a.institution || ''); setCreateOpen(true);
  }
  function closeDialog() { setCreateOpen(false); setEditingId(null); setTimeout(resetForm, 200); }

  const loadReconciliation = useCallback(async () => {
    setReconLoading(true);
    setReconFailed(false);
    // Demo (fixtures en cliente, cero red): la proyección se DERIVA en
    // cliente con el módulo puro — mismas reglas de doble entrada, datos de
    // los fixtures (no inventados).
    if (demoMode) {
      const convert: ConvertAmountFn = (amount, from, to) => convertAmount(amount, from, to, fxRates);
      const entries = accounts
        .filter((a) => a.accountType !== 'income' && a.accountType !== 'expense' && !isVirtualAccountId(a.id))
        .map((a) => {
          const movements = ledgerMovementsForAccount(transactions, a.id);
          const derivedBalance = computeDerivedBalance(a.openingBalance, movements, a.currency, convert);
          return {
            accountId: a.id,
            name: a.name,
            currency: a.currency,
            currentBalance: a.currentBalance,
            derivedBalance,
            delta: computeReconciliationDelta(a.currentBalance, derivedBalance, a.currency),
            lastTransactionAt: lastMovementAt(movements),
            movementCount: movements.length,
          } satisfies ReconEntry;
        });
      setReconAccounts(entries);
      setReconLoading(false);
      return;
    }
    // Con sesión, la proyección del SERVIDOR es la verdad: el ledger se
    // deriva de TODOS los asientos (el store solo trae los últimos ~1000).
    try {
      const res = await fetch('/api/reconciliation', { cache: 'no-store' });
      if (!res.ok) {
        setReconFailed(true);
        setReconAccounts(null);
      } else {
        const data: unknown = await res.json();
        setReconAccounts(parseReconAccounts(data));
      }
    } catch {
      setReconFailed(true);
      setReconAccounts(null);
    } finally {
      setReconLoading(false);
    }
  }, [demoMode, accounts, transactions, fxRates]);

  // Ola 3 · F3 — carga (y re-deriva tras cambios de cuentas/asientos). La
  // proyección solo se calcula con una carga completa exitosa (`hasLoaded`).
  useEffect(() => {
    if (!hasLoaded) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos remotos (mismo patrón que api-key-manager)
    void loadReconciliation();
  }, [hasLoaded, loadReconciliation]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) { toast.error(t['common.nameRequired']); return; }
    const base = { name: name.trim(), subType, accountType, currency, currentBalance: Number(balance.replace(',', '.')) || 0, institution: institution.trim() || undefined };
    // `openingBalance` solo se edita en cuentas existentes (el alta nace con
    // su saldo actual como punto de partida).
    const payload = editingId
      ? { ...base, openingBalance: Number(openingBalance.replace(',', '.')) || 0 }
      : base;
    try {
      if (editingId) {
        await updateAccount(editingId, payload);
        toast.success(t['accounts.updated']);
        // La proyección depende de openingBalance/currentBalance: se
        // re-deriva en el servidor tras cada guardado (honestidad > cacheo).
        void loadReconciliation();
      }
      else { await addAccount(payload); toast.success(t['accounts.created']); }
      closeDialog();
    } catch (err) { toast.error(String(err).replace('Error: ', '')); }
  }

  /**
   * «Fijar saldo derivado» (F3): alinea el saldo manual con el ledger con
   * una escritura EXPLÍCITA (`currentBalance = derivedBalance`) — nunca un
   * recálculo silencioso (spec §6 regla 4). La fila local se actualiza de
   * forma optimista; el store ya refleja la respuesta del servidor.
   */
  async function handleAlign(entry: ReconEntry) {
    setAligningId(entry.accountId);
    try {
      await updateAccount(entry.accountId, { currentBalance: entry.derivedBalance });
      setReconAccounts((prev) =>
        prev
          ? prev.map((e) =>
              e.accountId === entry.accountId
                ? { ...e, currentBalance: e.derivedBalance, delta: 0 }
                : e
            )
          : prev
      );
      toast.success(t['recon.updated']);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t['recon.updateFailed'].replace('{message}', msg));
    } finally {
      setAligningId(null);
    }
  }

  async function handleDelete(id: string) {
    try {
      const { snapshot, undoReceipt } = await deleteAccount(id);
      offerUndo(
        { kind: 'account', snapshot, receipt: undoReceipt },
        t['undo.deleted.account']
      );
    } catch (err) {
      // El 409 de "cuenta con historial" llega con código + número de
      // transacciones: el mensaje va en el idioma del usuario, no en inglés.
      if (err instanceof ApiError && err.code === 'account_has_transactions') {
        toast.error(
          t['accounts.errorHasTransactions'].replace('{n}', String(err.transactionCount ?? 0))
        );
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t['accounts.deleteFailed'].replace('{message}', msg));
    }
  }

  const totalByCurrency = accounts.reduce((m, a) => {
    const val = a.accountType === 'liability' ? -Math.abs(a.currentBalance) : a.currentBalance;
    m.set(a.currency, (m.get(a.currency) ?? 0) + val);
    return m;
  }, new Map<string, number>());
  const netWorth = computeNetWorth(accounts, baseCurrency as CurrencyCode);
  const totalAssets = computeTotalAssets(accounts, baseCurrency as CurrencyCode);
  const totalLiabilities = computeTotalLiabilities(accounts, baseCurrency as CurrencyCode);

  function renderForm() {
    return (
      <>
        <div className="space-y-2">
          <Label htmlFor={nameInputId} className="text-xs text-muted-foreground">
            {t['accounts.name']}
          </Label>
          <Input id={nameInputId} value={name} onChange={e => setName(e.target.value)} placeholder={t['accounts.namePlaceholder']} className="h-11" required />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor={accountTypeSelectId} className="text-xs text-muted-foreground">
              {t['accounts.type']}
            </Label>
            <Select value={accountType} onValueChange={setAccountType}>
              <SelectTrigger id={accountTypeSelectId} className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="asset">{t['accounts.asset']}</SelectItem>
                <SelectItem value="liability">{t['accounts.liability']}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor={subTypeSelectId} className="text-xs text-muted-foreground">
              {t['accounts.subtype']}
            </Label>
            <Select value={subType} onValueChange={setSubType}>
              <SelectTrigger id={subTypeSelectId} className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>{SUB_TYPES.map(st => { const m = SUB_TYPE_META[st]; const Ic = m.icon; return (
                <SelectItem key={st} value={st}><span className="flex items-center gap-2"><Ic className="w-4 h-4" />{localizedPair(m.labelEs, m.label, locale)}</span></SelectItem>
              ); })}</SelectContent>
            </Select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <CurrencySelect
              id={currencySelectId}
              value={currency}
              onChange={setCurrency}
              label={t['common.currency']}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            <Label htmlFor={balanceInputId} className="text-xs text-muted-foreground">
              {accountType === 'liability' ? t['accounts.debtAmount'] : t['accounts.balance']}
            </Label>
            <Input id={balanceInputId} type="text" inputMode="decimal" value={balance} onChange={e => setBalance(e.target.value.replace(/[^\d.,-]/g, ''))} placeholder="0.00" className="h-11 font-mono text-right" />
          </div>
          <div className="space-y-2">
            <Label htmlFor={institutionInputId} className="text-xs text-muted-foreground">
              {t['accounts.institution']}
            </Label>
            <Input id={institutionInputId} value={institution} onChange={e => setInstitution(e.target.value)} placeholder={t['common.optional']} className="h-11" />
          </div>
        </div>
        {/* Ola 3 · F3: el saldo de apertura del ledger solo se edita en cuentas
            existentes (el alta nace con su saldo como punto de partida). */}
        {editingId && (
          <div className="space-y-2">
            <Label htmlFor={openingBalanceInputId} className="text-xs text-muted-foreground">
              {t['recon.openingBalance']}
            </Label>
            <Input
              id={openingBalanceInputId}
              type="text"
              inputMode="decimal"
              value={openingBalance}
              onChange={e => setOpeningBalance(e.target.value.replace(/[^\d.,-]/g, ''))}
              placeholder="0.00"
              className="h-11 font-mono text-right"
            />
            <p className="text-xs text-muted-foreground">{t['recon.openingHint']}</p>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-xl sm:text-2xl font-bold">{t['nav.accounts']}</h1>
        <Button size="sm" className="h-11 min-h-11" onClick={openCreate}><Plus className="w-4 h-4 mr-1" />{t['accounts.new']}</Button>
      </div>
      <CrudDialog
        open={createOpen}
        onOpenChange={o => { if (!o) closeDialog(); }}
        title={editingId ? t['accounts.edit'] : t['accounts.create']}
        submitLabel={editingId ? t['common.saveChanges'] : t['accounts.create']}
        onSubmit={handleSave}
      >
        {renderForm()}
      </CrudDialog>
      <Card className="p-5 bg-gradient-to-br from-surface to-surface-2">
        <div className="text-xs text-muted-foreground uppercase tracking-wide">{t['dashboard.netWorth']}</div>
        <div className="text-3xl sm:text-4xl font-bold tabular-nums mt-1">{formatMoney(netWorth, baseCurrency as CurrencyCode, locale)}</div>
        <div className="text-xs text-muted-foreground mt-1">{t['accounts.totalIn']} {baseCurrency}</div>
        {/* Assets vs Liabilities breakdown */}
        {totalLiabilities > 0 && (
          <div className="flex flex-wrap gap-3 mt-3 text-xs">
            <span className="px-2 py-1 rounded-md bg-income-soft text-income">
              {t['accounts.assets']}: {formatMoney(totalAssets, baseCurrency as CurrencyCode, locale, { compact: true })}
            </span>
            <span className="px-2 py-1 rounded-md bg-expense-soft text-expense">
              {t['accounts.liabilities']}: −{formatMoney(totalLiabilities, baseCurrency as CurrencyCode, locale, { compact: true })}
            </span>
          </div>
        )}
        {totalByCurrency.size > 0 && (
          <div className="flex flex-wrap gap-2 mt-3">
            {Array.from(totalByCurrency.entries()).map(([cur, amt]) => { const m = CURRENCIES[cur as CurrencyCode]; return (
              <span key={cur} className="text-xs px-2 py-1 rounded-md bg-surface-2 flex items-center gap-1.5">
                <span style={{ color: m.color }}>{m.symbol}</span><span className="tabular-nums font-medium">{formatMoney(amt, cur as CurrencyCode, locale, { compact: true })}</span><span className="text-muted-foreground">{cur}</span>
              </span>); })}
          </div>)}
      </Card>
      {accounts.length === 0 ? (
        <EmptyState
          icon={
            <div className="w-14 h-14 rounded-2xl bg-surface-2 flex items-center justify-center mx-auto mb-3">
              <Building2 className="w-7 h-7 text-muted-foreground" />
            </div>
          }
          title={t['accounts.emptyTitle']}
          description={t['accounts.emptyHint']}
          action={{
            label: t['accounts.create'],
            onClick: openCreate,
            icon: <Plus className="w-4 h-4 mr-1" />,
          }}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {accounts.map(a => {
            const meta = SUB_TYPE_META[a.subType || 'checking'] || SUB_TYPE_META.checking;
            const Ic = meta.icon; const m2 = CURRENCIES[a.currency as CurrencyCode];
            const isLiability = a.accountType === 'liability';
            const isNeg = isLiability || a.currentBalance < 0;
            const displayBalance = isLiability ? -Math.abs(a.currentBalance) : a.currentBalance;
            const linkedTx = transactions.filter(tx => tx.fromAccountId === a.id || tx.toAccountId === a.id).length;
            return (
              <Card key={a.id} className="p-4 hover:border-primary/30 transition-colors">
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: CURRENCY_ICON_BG, color: m2.color }}><Ic className="w-5 h-5" /></div>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          navigate('transactions', {
                            filters: { ...EMPTY_TRANSACTION_FILTERS, accountId: a.id },
                          })
                        }
                        aria-label={t['drilldown.accountToTransactions']
                          .replace('{account}', a.name)
                          .replace(
                            '{amount}',
                            formatMoney(displayBalance, a.currency as CurrencyCode, locale)
                          )
                          .replace('{period}', t['drilldown.allTime'])}
                        className="text-sm font-semibold rounded-md px-1 py-2 hover:bg-surface-2 transition-colors text-left min-h-11 max-w-full"
                      >
                        {a.name}
                      </button>
                      <div className="text-xs text-muted-foreground">{localizedPair(meta.labelEs, meta.label, locale)}{a.lastFour && ` · •••• ${a.lastFour}`}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <IconButton
                      icon={<Pencil className="w-4 h-4" />}
                      label={t['a11y.edit']}
                      onClick={() => openEdit(a.id)}
                    />
                    <ConfirmDelete
                      trigger={
                        <IconButton
                          icon={<Trash2 className="w-4 h-4" />}
                          label={t['a11y.delete']}
                          variant="danger"
                        />
                      }
                      title={t['accounts.deleteTitle']}
                      description={
                        linkedTx > 0
                          ? t['accounts.deleteWithTx'].replace('{n}', String(linkedTx))
                          : t['accounts.deleteConfirm'].replace('{name}', a.name)
                      }
                      confirmLabel={t['common.delete']}
                      cancelLabel={t['common.cancel']}
                      onConfirm={() => {
                        void handleDelete(a.id);
                      }}
                      disabled={linkedTx > 0}
                    />
                  </div>
                </div>
                <div className="flex items-end justify-between">
                  <div><div className="text-xs text-muted-foreground">{isLiability ? t['accounts.debt'] : t['dashboard.netWorth']}</div><div className={cn('text-lg sm:text-xl font-bold tabular-nums', isNeg && 'text-expense')} style={!isNeg ? { color: m2.color } : undefined}>{formatMoney(displayBalance, a.currency as CurrencyCode, locale)}</div></div>
                  <span className="text-xs text-muted-foreground">{a.currency}</span>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {/* Ola 3 · F3 — Conciliación (spec `docs/specs/reconciliation.md`): el
          delta es INFORMACIÓN (nunca alerta roja, spec §6 regla 3) y alinear
          es una escritura explícita del dueño — nunca un recálculo
          silencioso. El patrimonio sigue usando el saldo manual. */}
      {accounts.length > 0 && (
        <Card className="p-5">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center shrink-0">
              <Scale className="w-4 h-4 text-muted-foreground" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">{t['recon.title']}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">{t['recon.hint']}</p>
            </div>
          </div>
          <div className="mt-4">
            {reconLoading ? (
              <div className="space-y-3" aria-hidden="true">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : reconFailed ? (
              <div role="alert" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg bg-warning-soft text-warning px-3 py-3">
                <span className="text-xs">{t['recon.error']}</span>
                <Button variant="outline" size="sm" className="h-11 min-h-11" onClick={() => { void loadReconciliation(); }}>
                  {t['recon.retry']}
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {(reconAccounts ?? []).map(entry => {
                  const aligned = entry.delta === 0;
                  const deltaText = entry.delta > 0
                    ? `+${formatMoney(entry.delta, entry.currency, locale)}`
                    : formatMoney(entry.delta, entry.currency, locale);
                  const deltaColor = entry.delta > 0 ? 'text-income' : entry.delta < 0 ? 'text-expense' : 'text-muted-foreground';
                  const useLedgerAria = t['recon.useLedgerAria']
                    .replace('{account}', entry.name)
                    .replace('{amount}', formatMoney(entry.derivedBalance, entry.currency, locale))
                    .replace('{delta}', deltaText);
                  const bodyText = t['recon.useLedgerBody']
                    .replace('{name}', entry.name)
                    .replace('{current}', formatMoney(entry.currentBalance, entry.currency, locale))
                    .replace('{derived}', formatMoney(entry.derivedBalance, entry.currency, locale));
                  return (
                    <div key={entry.accountId} className="py-3 flex flex-col lg:flex-row lg:items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium truncate">{entry.name}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {entry.lastTransactionAt
                            ? t['recon.lastMovement'].replace('{date}', formatDate(entry.lastTransactionAt, locale))
                            : t['recon.noMovements']}
                          {' · '}
                          {t['recon.movements'].replace('{n}', String(entry.movementCount))}
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-3 sm:gap-6 lg:flex lg:items-center">
                        <div className="min-w-0 text-right">
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{t['recon.currentBalance']}</div>
                          <div className="text-sm font-semibold tabular-nums break-words">{formatMoney(entry.currentBalance, entry.currency, locale)}</div>
                        </div>
                        <div className="min-w-0 text-right">
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{t['recon.derivedBalance']}</div>
                          <div className="text-sm font-semibold tabular-nums break-words">{formatMoney(entry.derivedBalance, entry.currency, locale)}</div>
                        </div>
                        <div className="min-w-0 text-right">
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{t['recon.delta']}</div>
                          <div className={cn('text-sm font-semibold tabular-nums break-words', deltaColor)}>{deltaText}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 lg:justify-end">
                        <span
                          role="status"
                          className={cn(
                            'text-xs px-2 py-1 rounded-md whitespace-nowrap',
                            aligned ? 'bg-income-soft text-income' : 'bg-warning-soft text-warning'
                          )}
                        >
                          {aligned ? t['recon.aligned'] : t['recon.deviated']}
                        </span>
                        {!aligned && (
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-11 min-h-11 px-3 text-xs"
                                aria-label={useLedgerAria}
                                disabled={aligningId === entry.accountId}
                              >
                                {t['recon.useLedger']}
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t['recon.useLedgerTitle']}</AlertDialogTitle>
                                <AlertDialogDescription>{bodyText}</AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>{t['common.cancel']}</AlertDialogCancel>
                                <AlertDialogAction onClick={() => { void handleAlign(entry); }}>
                                  {t['recon.useLedger']}
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
