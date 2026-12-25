'use client';

import { useState, useRef } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableHeader, TableHead, TableRow, TableBody, TableCell } from '@/components/ui/table';
import { Building2, Upload, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { useFinZenStore, type TransactionType } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';
import { formatMoney, formatDate, type CurrencyCode } from '@/lib/finzen/currency';
import { parseLocalDate, toLocalDateString, toStorageISOString, matchCategory } from '@/lib/finzen/date-utils';
import { parseCSVLine } from '@/lib/finzen/csv';
import { parseOfxStatement } from '@/lib/finzen/ofx';
import { BANK_PRESETS, autoMapColumns, parseBankAmount, type BankPreset } from '@/lib/finzen/bank-presets';
import { detectFileCurrency, resolveRowCurrency } from '@/lib/finzen/import-currency';
import { localizedPair } from '@/lib/finzen/localize';
import { EmptyState } from '@/components/finzen/ui/empty-state';
import { CrudDialog } from '@/components/finzen/ui/crud-dialog';
import { useUndo } from '@/hooks/use-undo';
import type { ImportBatchUndoSnapshot } from '@/lib/finzen/undo';

interface ParsedBankTx {
  date: string;
  amount: number;
  type: 'income' | 'expense';
  description: string;
  fitid: string | null;
  /**
   * T1.2: valor CRUDO de la columna `currency` del CSV (null si no hay
   * columna mapeada; siempre null en OFX — el flujo OFX usa `CURDEF` a nivel
   * de archivo con su aviso existente). La resolución por fila se hace en el
   * preview y el commit con `resolveRowCurrency(rawCurrency, cuentaDestino)`.
   */
  rawCurrency: string | null;
}

type Step = 'bank' | 'upload' | 'mapping' | 'preview' | 'done';

function extractOfxFitids(tags: string | null | undefined, accountId: string, out: Set<string>) {
  if (!tags) return;
  for (const raw of tags.split(',')) {
    const tag = raw.trim();
    if (tag.startsWith('ofx:')) {
      out.add(`${accountId}|${tag}`);
    }
  }
}

export function BankImportFlow() {
  const store = useFinZenStore();
  const { locale, accounts, categories, baseCurrency, transactions, addTransaction } = store;
  const t = translations[locale];
  const { offerUndo } = useUndo();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>('bank');
  const [preset, setPreset] = useState<BankPreset | null>(null);
  const [isOfx, setIsOfx] = useState(false);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [parsed, setParsed] = useState<ParsedBankTx[]>([]);
  const [ofxCurrency, setOfxCurrency] = useState<string | null>(null);
  const [targetAccountId, setTargetAccountId] = useState('');
  const [counts, setCounts] = useState({ imported: 0, duplicates: 0, skipped: 0 });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const MAP_FIELDS = [
    { key: 'date', label: t['common.date'], required: true },
    { key: 'amount', label: t['common.amount'], required: false },
    { key: 'debit', label: t['bank.debit'], required: false },
    { key: 'credit', label: t['bank.credit'], required: false },
    { key: 'description', label: t['common.description'], required: false },
    { key: 'type', label: t['common.type'], required: false },
    // T1.2: columna OPCIONAL de moneda del archivo (si trae un código válido,
    // es la fuente primaria; si no, la moneda de la cuenta destino).
    { key: 'currency', label: t['common.currency'], required: false },
  ];

  function reset() {
    setStep('bank'); setPreset(null); setIsOfx(false); setOfxCurrency(null); setHeaders([]); setRows([]);
    setMapping({}); setParsed([]); setCounts({ imported: 0, duplicates: 0, skipped: 0 });
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function handleOpenChange(o: boolean) {
    setOpen(o);
    if (!o) setTimeout(reset, 200);
  }

  function openWizard() {
    if (accounts.length === 0) { toast.error(t['bank.createAccountFirst']); return; }
    reset(); setTargetAccountId(accounts[0].id); setOpen(true);
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const text = String(ev.target?.result ?? '');
        const noTx = () => toast.error(t['bank.noTransactions']);
        if (/\.(ofx|qfx)$/i.test(file.name) || /OFXHEADER|<OFX|STMTTRN/i.test(text)) {
          const stmt = parseOfxStatement(text);
          if (stmt.transactions.length === 0) { noTx(); return; }
          setParsed(stmt.transactions.map(tx => ({
            date: tx.date,
            amount: Math.abs(tx.amount),
            type: tx.amount < 0 ? 'expense' as const : 'income' as const,
            description: tx.description,
            fitid: tx.fitid,
            // T1.2: OFX no trae moneda por fila (usa `CURDEF` a nivel de
            // archivo → `ofxCurrency`, con su aviso de divergencia existente).
            rawCurrency: null,
          })));
          setIsOfx(true); setOfxCurrency(stmt.currency); setStep('preview');
          return;
        }
        if (!preset) { toast.error(t['bank.selectBank']); return; }
        const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
        if (lines.length < 2) { noTx(); return; }
        let headerIdx = 0;
        let hdrs: string[] | null = null;
        const candidates = lines.slice(0, 5);
        for (let i = 0; i < candidates.length; i++) {
          const cand = parseCSVLine(candidates[i]);
          const m = autoMapColumns(cand, preset);
          if (m.date && (m.amount || m.debit || m.credit)) { headerIdx = i; hdrs = cand; break; }
        }
        const fileHeaders = hdrs ?? parseCSVLine(lines[0]);
        const dataRows = lines.slice(headerIdx + 1).map(line => {
          const v = parseCSVLine(line);
          const r: Record<string, string> = {};
          fileHeaders.forEach((h, i) => { r[h] = v[i] ?? ''; });
          return r;
        });
        if (dataRows.length === 0) { noTx(); return; }
        setHeaders(fileHeaders); setRows(dataRows);
        setMapping(autoMapColumns(fileHeaders, preset));
        setIsOfx(false); setOfxCurrency(null); setStep('mapping');
      } catch { toast.error(t['bank.processError']); }
    };
    reader.readAsText(file);
  }

  function handleContinueToPreview() {
    if (!preset) return;
    const result: ParsedBankTx[] = [];
    for (const row of rows) {
      const dateStr = mapping.date ? row[mapping.date] : '';
      if (!dateStr) continue;
      const d = parseLocalDate(dateStr);
      if (isNaN(d.getTime())) continue;
      let type: 'income' | 'expense' | null = null;
      let amount = 0;
      if (mapping.debit && mapping.credit) {
        const creditVal = parseBankAmount(row[mapping.credit], preset.decimalComma);
        const debitVal = parseBankAmount(row[mapping.debit], preset.decimalComma);
        if (creditVal != null) { type = 'income'; amount = Math.abs(creditVal); }
        else if (debitVal != null) { type = 'expense'; amount = Math.abs(debitVal); }
      } else if (mapping.amount) {
        const v = parseBankAmount(row[mapping.amount], preset.decimalComma);
        if (v != null) { amount = Math.abs(v); type = v < 0 ? 'expense' : 'income'; }
      }
      if (!type || amount <= 0) continue;
      if (mapping.type && row[mapping.type]) {
        const tv = row[mapping.type].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (tv.includes('ingreso') || tv.includes('income') || tv.includes('abono') || tv.includes('credit')) type = 'income';
        else if (tv.includes('gasto') || tv.includes('expense') || tv.includes('retiro') || tv.includes('debito') || tv.includes('cargo')) type = 'expense';
      }
      const description = (mapping.description ? (row[mapping.description] || '') : '').trim() || t['bank.defaultDescription'];
      // T1.2: el valor CRUDO de la columna de moneda viaja con la fila; se
      // resuelve por fila en el commit (`resolveRowCurrency`).
      const rawCurrency = mapping.currency ? (row[mapping.currency] ?? null) : null;
      result.push({ date: toLocalDateString(d), amount, type, description, fitid: null, rawCurrency });
    }
    if (result.length === 0) { toast.error(t['bank.noValidTransactions']); return; }
    setParsed(result); setStep('preview');
  }

  const previewData = step === 'preview' && parsed.length > 0 ? (() => {
    const sorted = parsed.map(p => p.date).sort();
    const income = parsed.filter(p => p.type === 'income').length;
    const existing = new Set<string>();
    const existingFitids = new Set<string>();
    // T1.3: FITID persistido en la columna `fitid` (filas OFX nuevas). El
    // set por TAGS (`ofx:<fitid>`) se conserva para el histórico importado
    // antes de T1.3 (esas filas solo tienen el FITID en tags).
    const existingColumnFitids = new Set<string>();
    transactions.forEach(tx => {
      const datePart = tx.occurredOn.split('T')[0];
      const realAccountId = tx.type === 'income' ? tx.toAccountId : tx.fromAccountId;
      existing.add(`${datePart}|${tx.amount}|${(tx.description || '').toLowerCase().trim()}|${realAccountId}`);
      extractOfxFitids(tx.tags, realAccountId, existingFitids);
      if (tx.fitid) existingColumnFitids.add(tx.fitid);
    });
    let duplicates = 0;
    const seen = new Set<string>();
    const seenFitids = new Set<string>();
    for (const p of parsed) {
      const fitidKey = p.fitid ? `${targetAccountId}|ofx:${p.fitid}` : null;
      const key = `${p.date}|${p.amount}|${p.description.toLowerCase().trim()}|${targetAccountId}`;
      const isDup =
        (fitidKey && (existingFitids.has(fitidKey) || seenFitids.has(fitidKey))) ||
        (p.fitid !== null && existingColumnFitids.has(p.fitid)) ||
        existing.has(key) ||
        seen.has(key);
      if (isDup) duplicates++;
      else {
        seen.add(key);
        if (fitidKey) seenFitids.add(fitidKey);
        if (p.fitid !== null) existingColumnFitids.add(p.fitid);
      }
    }
    return { min: sorted[0], max: sorted[sorted.length - 1], income, expense: parsed.length - income, duplicates };
  })() : null;

  const targetCurrency = (accounts.find(a => a.id === targetAccountId)?.currency ?? baseCurrency) as CurrencyCode;
  // T1.2: moneda del ARCHIVO CSV (primera celda válida de la columna mapeada;
  // null = el archivo no trae moneda reconocible). OFX conserva su `CURDEF`
  // (`ofxCurrency`) con el aviso existente. La moneda por fila se resuelve en
  // el commit con `resolveRowCurrency(rawCurrency, targetCurrency)`.
  const csvFileCurrency = !isOfx ? detectFileCurrency(parsed.map((p) => p.rawCurrency)) : null;

  async function handleCommit() {
    if (!targetAccountId) { toast.error(t['common.selectAccount']); return; }
    const currency = (accounts.find(a => a.id === targetAccountId)?.currency ?? baseCurrency) as CurrencyCode;
    let imported = 0, duplicates = 0;
    let skipped = isOfx ? 0 : Math.max(0, rows.length - parsed.length);
    const importBatchId = `bank_${preset?.key ?? 'generic'}_${Date.now()}`;
    const importedRows: ImportBatchUndoSnapshot['transactions'] = [];
    const existingTxKeys = new Set<string>();
    const existingFitids = new Set<string>();
    // T1.3: FITID de la columna `fitid` (pre-check rápido contra lo ya
    // cargado en el store; el servidor deduplica por (userId, fitid) y el
    // 409 `duplicate_transaction` se cuenta como skip — ver el catch).
    const existingColumnFitids = new Set<string>();
    transactions.forEach(tx => {
      const datePart = tx.occurredOn.split('T')[0];
      const realAccountId = tx.type === 'income' ? tx.toAccountId : tx.fromAccountId;
      existingTxKeys.add(`${datePart}|${tx.amount}|${(tx.description || '').toLowerCase().trim()}|${realAccountId}`);
      extractOfxFitids(tx.tags, realAccountId, existingFitids);
      if (tx.fitid) existingColumnFitids.add(tx.fitid);
    });
    for (const p of parsed) {
      const d = parseLocalDate(p.date);
      const dateKey = toLocalDateString(d);
      const fitidKey = p.fitid ? `${targetAccountId}|ofx:${p.fitid}` : null;
      const txKey = `${dateKey}|${p.amount}|${p.description.toLowerCase().trim()}|${targetAccountId}`;
      if (
        (fitidKey && existingFitids.has(fitidKey)) ||
        (p.fitid !== null && existingColumnFitids.has(p.fitid)) ||
        existingTxKeys.has(txKey)
      ) { duplicates++; continue; }
      existingTxKeys.add(txKey);
      if (fitidKey) existingFitids.add(fitidKey);
      if (p.fitid !== null) existingColumnFitids.add(p.fitid);
      let categoryId: string | undefined;
      const matched = matchCategory(p.description, categories);
      if (matched) {
        const found = categories.find(c => c.name === matched);
        if (found) categoryId = found.id;
      }
      try {
        const virtualAccountId = categoryId ? `x_${categoryId}` : 'x_uncategorized';
        const tags = p.fitid ? [importBatchId, `ofx:${p.fitid}`] : [importBatchId];
        // T1.3: el FITID viaja en el payload (columna `fitid`); el servidor
        // lo persiste y deduplica por (userId, fitid).
        // T1.2: moneda por fila — la del archivo si trae un código válido,
        // si no la de la cuenta destino (decisión 8.3 / Q2-A). Nunca convierte.
        const rowCurrency = resolveRowCurrency(p.rawCurrency, currency);
        const created = await addTransaction({ type: p.type as TransactionType, amount: p.amount, currency: rowCurrency, fromAccountId: p.type === 'income' ? virtualAccountId : targetAccountId, toAccountId: p.type === 'expense' ? virtualAccountId : targetAccountId, categoryId, description: p.description, occurredOn: toStorageISOString(d), tags, importSource: 'bank', fitid: p.fitid });
        importedRows.push({
          id: created.id,
          updatedAt: created.updatedAt,
          tags: created.tags,
          importSource: 'bank',
        });
        imported++;
      } catch {
        // T1.3: el 409 `duplicate_transaction` del servidor (dedup por FITID
        // — p.ej. fila creada en otra pestaña/dispositivo entre el pre-check
        // y el commit) cae aquí y cuenta como skip; la UI de skips ya existe
        // (`import.bankInvalid`). El resto de errores también (histórico).
        skipped++;
      }
    }
    setCounts({ imported, duplicates, skipped });
    setStep('done');
    let msg = `${imported} ${t['import.bankImported']}, ${duplicates} ${t['import.bankDuplicates']}`;
    if (skipped > 0) msg += `, ${skipped} ${t['import.bankInvalid']}`;
    if (importedRows.length > 0) {
      const snapshot: ImportBatchUndoSnapshot = {
        batchId: importBatchId,
        transactions: importedRows,
      };
      try {
        const receipt = await store.issueImportBatchUndoReceipt(snapshot);
        offerUndo(
          { kind: 'import_batch', snapshot, receipt },
          msg
        );
      } catch {
        // Sin recibo válido del servidor no se ofrece deshacer.
        toast.success(msg);
      }
    } else {
      toast.success(msg);
    }
  }

  const dialogTitle = step === 'bank' ? t['import.bankChoose']
    : step === 'upload' ? t['import.bankUpload']
    : step === 'mapping' ? t['import.bankMapColumns']
    : step === 'preview' ? t['import.bankPreview']
    : t['import.bank'];

  return (
    <>
      <Card className="p-0 overflow-hidden hover:border-primary/40 transition-colors">
        <button
          type="button"
          onClick={openWizard}
          className="w-full h-full p-5 text-left cursor-pointer hover:bg-surface-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <div className="w-12 h-12 rounded-xl bg-income/10 flex items-center justify-center mb-3"><Building2 className="w-6 h-6 text-income" /></div>
          <div className="text-base font-semibold">{t['import.bank']}</div>
          <div className="text-xs text-muted-foreground mt-1">{t['import.bankDesc']}</div>
          <div className="flex gap-1.5 mt-3"><span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-surface-2">CSV</span><span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-surface-2">OFX</span><span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-surface-2">QFX</span></div>
        </button>
      </Card>
      <CrudDialog
        open={open}
        onOpenChange={handleOpenChange}
        title={dialogTitle}
        maxWidth="lg"
        contentClassName="max-h-[90vh] overflow-y-auto scroll-area"
      >
        <input ref={fileInputRef} type="file" accept=".csv,.ofx,.qfx,.txt,text/csv" className="hidden" onChange={handleFileSelect} />
        {step === 'bank' && (
          <div className="space-y-2 mt-2">
            {BANK_PRESETS.map(b => (
              <button
                key={b.key}
                type="button"
                className="w-full p-4 border border-border rounded-lg hover:bg-surface-2 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                onClick={() => { setPreset(b); setStep('upload'); }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-semibold">{b.key === 'generic' ? t['import.bankOther'] : localizedPair(b.name, b.nameEn, locale)}</div>
                  <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-surface shrink-0">{b.key === 'generic' ? 'CSV · OFX' : 'CSV'}</span>
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">{localizedPair(b.hint, b.hintEn, locale)}</div>
              </button>
            ))}
          </div>
        )}
        {step === 'upload' && preset && (
          <div className="space-y-4 mt-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full border-2 border-dashed border-border rounded-lg p-8 text-center cursor-pointer hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <EmptyState
                surface="plain"
                icon={<Upload className="w-8 h-8 mx-auto text-muted-foreground mb-2" />}
                titleAs="p"
                titleClassName="text-sm font-medium mb-0"
                title={localizedPair(preset.name, preset.nameEn, locale)}
                description={t['import.bankUploadHint']}
                descriptionClassName="text-xs text-muted-foreground mt-1 mb-0 max-w-none mx-0"
              />
            </button>
          </div>
        )}
        {step === 'mapping' && (
          <div className="space-y-4 mt-2">
            <div className="text-sm text-muted-foreground">{t['bank.rows'].replace('{n}', String(rows.length))}</div>
            <div className="space-y-3">
              {MAP_FIELDS.map(f => (
                <div key={f.key} className="grid grid-cols-2 gap-3 items-center">
                  <div className="text-sm font-medium">{f.label}{f.required && <span className="text-expense ml-1">*</span>}</div>
                  <Select value={mapping[f.key] ?? ''} onValueChange={v => setMapping(m => ({ ...m, [f.key]: v }))}>
                    <SelectTrigger className="h-11"><SelectValue placeholder="—" /></SelectTrigger>
                    <SelectContent>{headers.map(h => <SelectItem key={h} value={h}>{h}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              ))}
            </div>
            <Button className="w-full h-11" disabled={!mapping.date || (!mapping.amount && !(mapping.debit && mapping.credit))} onClick={handleContinueToPreview}>{t['bank.continue']}</Button>
          </div>
        )}
        {step === 'preview' && previewData && (
          <div className="space-y-4 mt-2">
            <div className="flex flex-wrap gap-1.5">
              <span className="text-xs px-2 py-1 rounded-md bg-surface-2">{parsed.length} {t['import.bankDetected']}</span>
              <span className="text-xs px-2 py-1 rounded-md bg-surface-2">{t['import.bankRange']}: {formatDate(parseLocalDate(previewData.min), locale)} → {formatDate(parseLocalDate(previewData.max), locale)}</span>
              <span className="text-xs px-2 py-1 rounded-md bg-income-soft text-income">{previewData.income} {t['bank.income']}</span>
              <span className="text-xs px-2 py-1 rounded-md bg-expense-soft text-expense">{previewData.expense} {t['bank.expenses']}</span>
              {isOfx && <span className="text-xs px-2 py-1 rounded-md bg-surface-2">{t['import.bankOfxAuto']}</span>}
              {isOfx && ofxCurrency && ofxCurrency !== targetCurrency && (
                <span className="text-xs px-2 py-1 rounded-md bg-warning-soft text-warning">
                  {t['bank.currencyMismatch'].replace('{from}', ofxCurrency).replace('{to}', targetCurrency)}
                </span>
              )}
              {/* T1.2: chip de moneda del archivo CSV + aviso de divergencia
                  (mismo copy `bank.currencyMismatch` que el flujo OFX). */}
              {!isOfx && csvFileCurrency && (
                <span className="text-xs px-2 py-1 rounded-md bg-surface-2">
                  {t['import.bankFileCurrency']}: {csvFileCurrency}
                </span>
              )}
              {!isOfx && csvFileCurrency && csvFileCurrency !== targetCurrency && (
                <span className="text-xs px-2 py-1 rounded-md bg-warning-soft text-warning">
                  {t['bank.currencyMismatch'].replace('{from}', csvFileCurrency).replace('{to}', targetCurrency)}
                </span>
              )}
              {previewData.duplicates > 0 && <span className="text-xs px-2 py-1 rounded-md bg-warning-soft text-warning">{previewData.duplicates} {t['import.bankDuplicates']}</span>}
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">{t['common.date']}</TableHead>
                  <TableHead className="text-xs">{t['common.description']}</TableHead>
                  <TableHead className="text-xs text-right">{t['common.amount']}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parsed.slice(0, 8).map((p, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs">{formatDate(parseLocalDate(p.date), locale)}</TableCell>
                    <TableCell className="text-xs max-w-[220px] truncate">{p.description}</TableCell>
                    <TableCell className={`text-xs text-right tabular-nums ${p.type === 'income' ? 'text-income' : 'text-expense'}`}>{p.type === 'income' ? '+' : '−'}{formatMoney(p.amount, resolveRowCurrency(p.rawCurrency, targetCurrency), locale)}</TableCell>
                  </TableRow>
                ))}
                {parsed.length > 8 && (
                  <TableRow><TableCell colSpan={3} className="text-xs text-muted-foreground text-center">+{parsed.length - 8} {t['common.more']}</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground">{t['import.bankTarget']}</Label>
              <Select value={targetAccountId} onValueChange={setTargetAccountId}>
                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{accounts.map(a => <SelectItem key={a.id} value={a.id}>{a.name} ({a.currency})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button className="w-full h-11" disabled={!targetAccountId} onClick={handleCommit}>{t['import.bankImport']}</Button>
          </div>
        )}
        {step === 'done' && (
          <div className="space-y-4 mt-2 text-center py-4">
            <div className="w-16 h-16 rounded-full bg-income/10 flex items-center justify-center mx-auto"><CheckCircle2 className="w-8 h-8 text-income" /></div>
            <h3 className="text-lg font-semibold">{t['common.importCompleted']}</h3>
            <div className="bg-surface-2 rounded-lg p-4 text-sm space-y-1 max-w-sm mx-auto text-left">
              <div className="flex justify-between"><span className="text-muted-foreground">{t['import.bankImported']}:</span><span className="font-semibold text-income">{counts.imported}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">{t['import.bankDuplicates']}:</span><span>{counts.duplicates}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">{t['import.bankInvalid']}:</span><span>{counts.skipped}</span></div>
            </div>
            <Button className="h-11" onClick={() => handleOpenChange(false)}>{t['common.close']}</Button>
          </div>
        )}
      </CrudDialog>
    </>
  );
}
