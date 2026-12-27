/**
 * Normalización de la frontera cliente↔servidor (Fase 2 — convención 13).
 *
 * `loadData` (store) **no castea a ciegas** el JSON que llega de las rutas
 * internas: este módulo lo normaliza campo a campo con los **guards
 * canónicos** de `src/lib/finzen/domain.ts`.
 *
 * Reglas:
 * 1. `currency` inválida en BD ⇒ **fallback `'USD'`** (nunca `undefined` ⇒
 *    nunca `NaN`/`undefined` en `formatMoney`).
 * 2. `type` inválida ⇒ la fila se **descarta**. ⚠️ **Descarte silencioso para
 *    el usuario**: la fila desaparece del estado cliente y **solo** queda en el
 *    log saneado (el número de filas descartadas, sin ids ni datos
 *    personales): no hay toast, ni aviso, ni estado de error. El motivo es que
 *    una transacción cuyo tipo no se puede clasificar contaminaría los
 *    totales de ingresos/gastos y no se inventa un tipo. **Límite conocido:**
 *    `POST /api/transactions`, `PATCH /api/transactions/[id]` y
 *    `POST /api/restore` (rutas internas) **no validan** el `type` al
 *    escribir ⇒ pueden persistir una fila que luego se descarta aquí. El root
 *    cause (validar en la escritura) está **fuera de alcance** de la Fase 2:
 *    ver `docs/specs/client-data-model.md` §6.
 * 3. Cualquier otro campo con un tipo inesperado ⇒ la fila se **descarta**
 *    (no se fabrican datos).
 * 4. El módulo es **puro** (cero React / Next / Prisma) ⇒ se puede testear
 *    sin navegador.
 *
 * Verificación: `src/lib/finzen/__tests__/dto-normalize.test.ts`.
 */

import { CURRENCY_CODES, isCurrencyCode, isTransactionType } from './domain';
import type { CurrencyCode } from './domain';
import type {
  AccountDto,
  BudgetDto,
  BudgetItemDto,
  CategoryDto,
  RecurringRuleDto,
  TransactionDto,
} from '@/types/db';

/** Resultado de una normalización: los elementos válidos + cuántos se descartaron. */
export interface NormalizeResult<T> {
  items: T[];
  discarded: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** String obligatorio (la fila se descarta si no lo es). */
function reqString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** String opcional (nullable). */
function optString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Número finito obligatorio. */
function reqNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Número finito opcional (nullable): ausente o mal tipado ⇒ `null`. */
function optNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Booleano obligatorio. */
function reqBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// ─────────────────────────────────────────────────────────────────────────────
// CUENTAS
// ─────────────────────────────────────────────────────────────────────────────

/** Normaliza una fila de cuenta (`GET /api/accounts`). */
export function normalizeAccount(raw: unknown): AccountDto | null {
  if (!isRecord(raw)) return null;

  const id = reqString(raw.id);
  const name = reqString(raw.name);
  const accountType = reqString(raw.accountType);
  const currentBalance = reqNumber(raw.currentBalance);
  const userId = reqString(raw.userId);
  const createdAt = reqString(raw.createdAt);
  const updatedAt = reqString(raw.updatedAt);
  if (
    id === null ||
    name === null ||
    accountType === null ||
    currentBalance === null ||
    userId === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }

  return {
    id,
    name,
    accountType,
    subType: optString(raw.subType),
    // Fallback canónico: una moneda inválida NUNCA deja de ser una moneda.
    currency: isCurrencyCode(raw.currency) ? raw.currency : 'USD',
    currentBalance,
    // Ola 3 (schema): saldo de apertura del ledger. No es obligatorio en el
    // wire: una fila ausente/legacy toma el default del schema (0).
    openingBalance: reqNumber(raw.openingBalance) ?? 0,
    institution: optString(raw.institution),
    lastFour: optString(raw.lastFour),
    userId,
    createdAt,
    updatedAt,
  };
}

/** Normaliza la lista de cuentas. */
export function normalizeAccounts(raw: unknown): NormalizeResult<AccountDto> {
  const items: AccountDto[] = [];
  let discarded = 0;
  for (const entry of asArray(raw)) {
    const normalized = normalizeAccount(entry);
    if (normalized) items.push(normalized);
    else discarded++;
  }
  return { items, discarded };
}

// ─────────────────────────────────────────────────────────────────────────────
// CATEGORÍAS
// ─────────────────────────────────────────────────────────────────────────────

/** Normaliza una fila de categoría (`GET /api/categories`). */
export function normalizeCategory(raw: unknown): CategoryDto | null {
  if (!isRecord(raw)) return null;

  const id = reqString(raw.id);
  const name = reqString(raw.name);
  const direction = reqString(raw.direction);
  const isSystem = reqBoolean(raw.isSystem);
  const sortOrder = reqNumber(raw.sortOrder);
  const createdAt = reqString(raw.createdAt);
  if (
    id === null ||
    name === null ||
    direction === null ||
    isSystem === null ||
    sortOrder === null ||
    createdAt === null
  ) {
    return null;
  }

  return {
    id,
    userId: optString(raw.userId),
    name,
    nameEs: optString(raw.nameEs),
    nameEn: optString(raw.nameEn),
    icon: optString(raw.icon),
    color: optString(raw.color),
    direction,
    isSystem,
    sortOrder,
    createdAt,
  };
}

/** Normaliza la lista de categorías. */
export function normalizeCategories(raw: unknown): NormalizeResult<CategoryDto> {
  const items: CategoryDto[] = [];
  let discarded = 0;
  for (const entry of asArray(raw)) {
    const normalized = normalizeCategory(entry);
    if (normalized) items.push(normalized);
    else discarded++;
  }
  return { items, discarded };
}

// ─────────────────────────────────────────────────────────────────────────────
// TRANSACCIONES
// ─────────────────────────────────────────────────────────────────────────────

/** Normaliza una fila de transacción (`GET /api/transactions`). */
export function normalizeTransaction(raw: unknown): TransactionDto | null {
  if (!isRecord(raw)) return null;

  const id = reqString(raw.id);
  const amount = reqNumber(raw.amount);
  const fromAccountId = reqString(raw.fromAccountId);
  const toAccountId = reqString(raw.toAccountId);
  const occurredOn = reqString(raw.occurredOn);
  const tags = reqString(raw.tags);
  const createdAt = reqString(raw.createdAt);
  const updatedAt = reqString(raw.updatedAt);
  if (
    id === null ||
    amount === null ||
    fromAccountId === null ||
    toAccountId === null ||
    occurredOn === null ||
    tags === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }

  // Un `type` que no es del dominio ⇒ la fila se descarta (no se inventa).
  // ⚠️ Es un DESCARTE SILENCIOSO: la fila no llega al estado cliente y el
  // usuario no ve ninguna señal (solo el log saneado de `loadData`). Ver el
  // docstring del módulo y `docs/specs/client-data-model.md` §6.
  if (!isTransactionType(raw.type)) return null;

  const category = raw.category === undefined ? undefined : normalizeCategory(raw.category);

  return {
    id,
    userId: optString(raw.userId) ?? undefined,
    type: raw.type,
    amount,
    currency: isCurrencyCode(raw.currency) ? raw.currency : 'USD',
    fromAccountId,
    toAccountId,
    categoryId: optString(raw.categoryId),
    category: category ?? null,
    description: optString(raw.description),
    occurredOn,
    tags,
    importSource: optString(raw.importSource),
    // T1.3: FITID del OFX (nullable; ausente en filas no-OFX o legacies).
    fitid: optString(raw.fitid),
    // Ola 3 (schema): tasa FX guardada al escribir el asiento (nullable;
    // `null` en filas USD o previas a la Ola 3).
    fxRateUsd: optNumber(raw.fxRateUsd),
    createdAt,
    updatedAt,
  };
}

/** Normaliza la lista de transacciones. */
export function normalizeTransactions(raw: unknown): NormalizeResult<TransactionDto> {
  const items: TransactionDto[] = [];
  let discarded = 0;
  for (const entry of asArray(raw)) {
    const normalized = normalizeTransaction(entry);
    if (normalized) items.push(normalized);
    else discarded++;
  }
  return { items, discarded };
}

// ─────────────────────────────────────────────────────────────────────────────
// PRESUPUESTOS
// ─────────────────────────────────────────────────────────────────────────────

/** Normaliza una partida de presupuesto. */
export function normalizeBudgetItem(raw: unknown): BudgetItemDto | null {
  if (!isRecord(raw)) return null;

  const id = reqString(raw.id);
  const budgetId = reqString(raw.budgetId);
  const categoryId = reqString(raw.categoryId);
  const plannedAmount = reqNumber(raw.plannedAmount);
  const alertThresholdPct = reqNumber(raw.alertThresholdPct);
  if (
    id === null ||
    budgetId === null ||
    categoryId === null ||
    plannedAmount === null ||
    alertThresholdPct === null
  ) {
    return null;
  }

  const category = raw.category === undefined ? undefined : normalizeCategory(raw.category);

  return {
    id,
    budgetId,
    categoryId,
    plannedAmount,
    // Ola 3 (schema): moneda del planificado. Misma política que el resto de
    // la frontera: una moneda inválida/ausente NUNCA deja de ser una moneda
    // (fallback canónico 'USD', el default del schema).
    currency: isCurrencyCode(raw.currency) ? raw.currency : 'USD',
    alertThresholdPct,
    // `createdAt` es opcional: la ruta `/api/budgets/[budgetId]/items` no lo devuelve.
    createdAt: reqString(raw.createdAt) ?? undefined,
    category: category ?? null,
  };
}

/** Normaliza un presupuesto (`GET /api/budgets`). */
export function normalizeBudget(raw: unknown): BudgetDto | null {
  if (!isRecord(raw)) return null;

  const id = reqString(raw.id);
  const name = reqString(raw.name);
  const period = reqString(raw.period);
  const startDate = reqString(raw.startDate);
  const endDate = reqString(raw.endDate);
  const userId = reqString(raw.userId);
  const createdAt = reqString(raw.createdAt);
  if (
    id === null ||
    name === null ||
    period === null ||
    startDate === null ||
    endDate === null ||
    userId === null ||
    createdAt === null
  ) {
    return null;
  }

  const items: BudgetItemDto[] = [];
  for (const entry of asArray(raw.items)) {
    const normalized = normalizeBudgetItem(entry);
    if (normalized) items.push(normalized);
  }

  return {
    id,
    userId,
    name,
    period,
    startDate,
    endDate,
    items,
    createdAt,
  };
}

/** Normaliza la lista de presupuestos. */
export function normalizeBudgets(raw: unknown): NormalizeResult<BudgetDto> {
  const items: BudgetDto[] = [];
  let discarded = 0;
  for (const entry of asArray(raw)) {
    const normalized = normalizeBudget(entry);
    if (normalized) items.push(normalized);
    else discarded++;
  }
  return { items, discarded };
}

// ─────────────────────────────────────────────────────────────────────────────
// RECURRENTES (Ola 3 · F6 — `GET /api/recurring`)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Normaliza una regla recurrente (`GET /api/recurring`). Misma política que el
 * resto de la frontera: una `currency` inválida NUNCA deja de ser una moneda
 * (fallback canónico `'USD'`); los campos obligatorios ausentes/mal tipados
 * descartan la fila (no se fabrican datos). `type`/`frequency`/`status` viajan
 * como string abierto (los guards canónicos viven en `recurring.ts` y el
 * servicio los valida al escribir); aquí solo se tip echa la forma JSON.
 */
export function normalizeRecurringRule(raw: unknown): RecurringRuleDto | null {
  if (!isRecord(raw)) return null;

  const id = reqString(raw.id);
  const userId = reqString(raw.userId);
  const name = reqString(raw.name);
  const type = reqString(raw.type);
  const amount = reqNumber(raw.amount);
  const frequency = reqString(raw.frequency);
  const anchorDate = reqString(raw.anchorDate);
  const nextRunAt = reqString(raw.nextRunAt);
  const status = reqString(raw.status);
  const createdAt = reqString(raw.createdAt);
  const updatedAt = reqString(raw.updatedAt);
  if (
    id === null ||
    userId === null ||
    name === null ||
    type === null ||
    amount === null ||
    frequency === null ||
    anchorDate === null ||
    nextRunAt === null ||
    status === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }

  return {
    id,
    userId,
    name,
    type,
    amount,
    // Fallback canónico: una moneda inválida nunca deja de ser una moneda.
    currency: isCurrencyCode(raw.currency) ? raw.currency : 'USD',
    categoryId: optString(raw.categoryId),
    fromAccountId: optString(raw.fromAccountId),
    toAccountId: optString(raw.toAccountId),
    description: optString(raw.description),
    frequency,
    anchorDate,
    endDate: optString(raw.endDate),
    nextRunAt,
    lastRunAt: optString(raw.lastRunAt),
    status,
    createdAt,
    updatedAt,
  };
}

/** Normaliza la lista de reglas recurrentes. */
export function normalizeRecurringRules(raw: unknown): NormalizeResult<RecurringRuleDto> {
  const items: RecurringRuleDto[] = [];
  let discarded = 0;
  for (const entry of asArray(raw)) {
    const normalized = normalizeRecurringRule(entry);
    if (normalized) items.push(normalized);
    else discarded++;
  }
  return { items, discarded };
}

// ─────────────────────────────────────────────────────────────────────────────
// TASAS FX (Ola 3 — `GET /api/fx/rates`)
// ─────────────────────────────────────────────────────────────────────────────

/** Payload de tasas FX ya normalizado (lo que consume el store). */
export interface FxRatesDto {
  /** Fecha UTC del snapshot (`YYYY-MM-DD`). */
  date: string;
  /** Unidades de cada moneda por 1 USD (mapa completo). */
  rates: Record<CurrencyCode, number>;
  /** Momento en que se obtuvo/produjo el dato (ISO). */
  fetchedAt: string;
  /** Procedencia del dato ('er_api' | 'coingecko' | 'static' — string abierto). */
  source: string;
  /** Degradado: snapshot viejo o fallback estático. */
  stale: boolean;
  /** Servido desde la caché en BD sin fetchar. */
  cached: boolean;
}

/**
 * Normaliza el payload de `GET /api/fx/rates`. EXIGE el mapa completo (las 5
 * monedas con número finito positivo) y los campos de procedencia: un payload
 * incompleto/corrupto ⇒ `null` (el store conserva las tasas estáticas
 * `FX_RATES` en vez de inyectar un mapa roto — nunca se fabrican datos).
 */
export function normalizeFxRates(raw: unknown): FxRatesDto | null {
  if (!isRecord(raw)) return null;

  const date = reqString(raw.date);
  const fetchedAt = reqString(raw.fetchedAt);
  const source = reqString(raw.source);
  const stale = reqBoolean(raw.stale);
  const cached = reqBoolean(raw.cached);
  if (
    date === null ||
    fetchedAt === null ||
    source === null ||
    stale === null ||
    cached === null
  ) {
    return null;
  }

  if (!isRecord(raw.rates)) return null;
  const rates = {} as Record<CurrencyCode, number>;
  for (const code of CURRENCY_CODES) {
    const value = raw.rates[code];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }
    rates[code] = value;
  }

  return { date, rates, fetchedAt, source, stale, cached };
}
