import type { Category, Prisma, Transaction } from '@prisma/client';
import { db } from '@/lib/db';
import { isCurrencyCode, isTransactionType } from '@/lib/finzen/domain';
import {
  getDefaultExpenseAccount,
  resolveAccountFromPayload,
  resolveCategoryByName,
  resolveFallbackCategoryForUser,
} from '@/lib/finzen/v1-helpers';
import type { TransactionUndoSnapshot } from '@/lib/finzen/undo';
import { validateDoubleEntry } from '@/lib/services/double-entry';
import {
  findAvailableCategoryForUser,
  findRealAccountForUser,
  isVirtualAccountId,
  listAvailableCategoriesForUser,
  listRealAccountsForUser,
  validateTransactionReferencesForUser,
} from '@/lib/services/reference-ownership';
import { issueUndoReceipt } from '@/lib/services/undo-receipt';
import { getRateForCurrency } from '@/lib/services/fx-service';
import type { TransactionRow } from '@/types/db';

export type DeleteTransactionErrorCode = 'not_found' | 'invalid_transaction';

export type DeleteTransactionResult =
  | { ok: true; deleted: TransactionUndoSnapshot; undoReceipt: string }
  | { ok: false; code: DeleteTransactionErrorCode; message: string };

// ─────────────────────────────────────────────────────────────────────────────
// Fase 1 — capa de servicios de transacciones (v1 + legacy)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Códigos de error que la CAPA DE SERVICIOS puede devolver. El adaptador HTTP
 * los traduce a status + body v1 (`{ success: false, error, message }`).
 * Todos son snake_case (contrato v1 congelado).
 */
export type ApiTransactionErrorCode =
  | 'invalid_amount'
  | 'invalid_currency'
  | 'invalid_date'
  | 'account_not_found'
  | 'no_account'
  | 'not_found';

export type LegacyTransactionErrorCode =
  | 'invalid_payload'
  | 'invalid_amount'
  | 'invalid_transaction'
  | 'internal_error';

export type TransactionServiceErrorCode = ApiTransactionErrorCode | LegacyTransactionErrorCode;

/** Fallo del servicio (unión discriminada). */
export type TransactionServiceFailure = {
  ok: false;
  code: TransactionServiceErrorCode;
  message: string;
  /** Nombre del campo del payload que provocó el error (si aplica). */
  field?: string;
};

/** Fallo del servicio en las rutas v1 (subconjunto del contrato v1). */
export type ApiTransactionFailure = {
  ok: false;
  code: ApiTransactionErrorCode;
  message: string;
  field?: string;
};

/** Fallo del servicio en la ruta legacy (contrato legacy). */
export type LegacyTransactionFailure = {
  ok: false;
  code: LegacyTransactionErrorCode;
  message: string;
};

/** Payload accepted por el registro de gastos/ingresos (API v1). */
export interface RecordTransactionPayload {
  amount?: unknown;
  currency?: unknown;
  category?: unknown;
  merchant?: unknown;
  description?: unknown;
  date?: unknown;
  account_id?: unknown;
  accountId?: unknown;
  account?: unknown;
}

/** Cuenta resuelta (forma pública). */
export interface ResolvedAccount {
  id: string;
  name: string;
  currency: string;
}

/** Shape público de un gasto/ingreso (el que ve la API v1). */
export interface ApiTransactionShape {
  id: string;
  amount: number;
  currency: string;
  category: string | null;
  merchant: string | null;
  description: string | null;
  date: string;
  account: ResolvedAccount | null;
  account_source: string | null;
}

/**
 * Shape público de la EDICIÓN (API v1). NO lleva `merchant` ni
 * `account_source`: el contrato PATCH está congelado.
 */
export interface ApiTransactionUpdateShape {
  id: string;
  amount: number;
  currency: string;
  category: string | null;
  description: string | null;
  date: string;
  account: ResolvedAccount | null;
}

export type RecordTransactionResult =
  | { ok: true; id: string; transaction: ApiTransactionShape }
  | ApiTransactionFailure;

export type UpdateTransactionResult =
  | { ok: true; id: string; transaction: ApiTransactionUpdateShape }
  | ApiTransactionFailure;

export type DeleteApiTransactionResult =
  | { ok: true; id: string; deleted: true }
  | ApiTransactionFailure;

/**
 * Modo del listado:
 * - `expense` → SOLO gastos (query de gastos; no lanza la de ingresos).
 * - `income`  → SOLO ingresos (query de ingresos; no lanza la de gastos).
 * - `both`    → gastos + ingresos (los dos listados v1).
 * - `legacy`  → SOLO el listado histórico (`transactions`).
 * - `all`     → los tres (uso interno/tests).
 */
export type ListTransactionsMode = 'expense' | 'income' | 'both' | 'legacy' | 'all';

/** Filtros de listado (v1 y legacy). */
export interface ListTransactionsFilters {
  limit?: number;
  /** Qué listados se necesitan (por defecto `both`: los dos v1). */
  mode?: ListTransactionsMode;
  /** `YYYY-MM` (v1). */
  month?: string | null;
  /** `income|expense|transfer|adjustment` (legacy). */
  type?: string | null;
  categoryId?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  search?: string | null;
}

export interface LegacyTransactionShape {
  id: string;
  type: string;
  amount: number;
  currency: string;
  description: string | null;
  date: string;
  categoryId: string | null;
  category: { name: string; nameEs: string | null; icon: string | null; color: string | null } | null;
  tags: string[];
  importSource: string | null;
}

export interface ApiTransactionListItem {
  id: string;
  amount: number;
  currency: string;
  category: string | null;
  description: string | null;
  date: string;
  account: ResolvedAccount | null;
}

export interface ListTransactionsResult {
  expenses: ApiTransactionListItem[];
  incomes: ApiTransactionListItem[];
  transactions: LegacyTransactionShape[];
}

/**
 * Elimina una transacción del usuario y devuelve el snapshot autoritativo
 * necesario para deshacer el borrado sin perder su ID ni sus campos.
 *
 * ESTE es el camino de undo de la UI (no el DELETE de la API v1): por eso
 * devuelve el snapshot + el recibo firmado.
 */
export async function deleteTransactionForUser(
  userId: string,
  id: string
): Promise<DeleteTransactionResult> {
  const existing = await db.transaction.findFirst({
    where: { id, userId },
  });

  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: 'Transaction not found or not owned by your user',
    };
  }

  if (!isTransactionType(existing.type) || !isCurrencyCode(existing.currency)) {
    return {
      ok: false,
      code: 'invalid_transaction',
      message: 'The transaction contains unsupported legacy values',
    };
  }

  const deleted: TransactionUndoSnapshot = {
    id: existing.id,
    type: existing.type,
    amount: existing.amount,
    currency: existing.currency,
    fromAccountId: existing.fromAccountId,
    toAccountId: existing.toAccountId,
    categoryId: existing.categoryId,
    description: existing.description,
    occurredOn: existing.occurredOn.toISOString(),
    tags: existing.tags,
    importSource: existing.importSource,
    createdAt: existing.createdAt.toISOString(),
    updatedAt: existing.updatedAt.toISOString(),
  };

  const undoReceipt = issueUndoReceipt(
    userId,
    'transaction',
    existing.id,
    deleted
  );

  await db.transaction.delete({ where: { id: existing.id } });

  return { ok: true, deleted, undoReceipt };
}

// ─────────────────────────────────────────────────────────────────────────────
// Rutas internas de sesión — alta, listado y edición
// ─────────────────────────────────────────────────────────────────────────────

/** Payload histórico de `POST /api/transactions`. */
export interface InternalTransactionCreatePayload {
  type: string;
  amount?: number | string;
  currency?: string;
  fromAccountId?: string;
  toAccountId?: string;
  categoryId?: string | null;
  description?: string;
  occurredOn: string;
  tags?: string[] | string;
  importSource?: string;
  /**
   * FITID del OFX (T1.3, ola 1): si viene presente, el alta deduplica por
   * `(userId, fitid)` y rechaza el duplicado con `duplicate_transaction`
   * (código INTERNAL — la API pública v1 no lo expone; su contrato
   * congelado y el lock de 9 códigos no cambian). `null`/ausente = sin FITID
   * (el unique de SQLite permite NULOS múltiples: las filas sin FITID no
   * chocan entre sí). Spec: `SDD.md` §4.2.
   */
  fitid?: string | null;
}

/** Payload histórico de `PATCH /api/transactions/[id]`. */
export interface InternalTransactionUpdatePayload {
  type?: string;
  amount?: number | string;
  currency?: string;
  fromAccountId?: string;
  toAccountId?: string;
  categoryId?: string | null;
  description?: string;
  occurredOn?: string;
  tags?: string[] | string;
  importSource?: string;
}

export type InternalTransactionErrorCode =
  | 'invalid_amount'
  | 'invalid_payload'
  | 'not_found'
  /** T1.3: FITID ya existente para este usuario (dedup OFX). */
  | 'duplicate_transaction';

export type InternalTransactionFailure = {
  ok: false;
  code: InternalTransactionErrorCode;
  message: string;
};

export type InternalTransactionMutationResult =
  | { ok: true; transaction: Transaction }
  | InternalTransactionFailure;

/** Categorías realmente proyectables para este usuario (propias o globales). */
async function availableCategoryMapForUser(
  userId: string,
  categoryIds: readonly (string | null)[]
): Promise<Map<string, Category>> {
  const ids = categoryIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
  const categories = await listAvailableCategoriesForUser({ ids, userId });
  return new Map(categories.map((category) => [category.id, category]));
}

function internalReferenceFailure(
  reference: 'account' | 'category'
): InternalTransactionFailure {
  return {
    ok: false,
    code: 'not_found',
    message: reference === 'account' ? 'Account not found' : 'Category not found',
  };
}

/**
 * Paginación del listado interno (Ola 3 · F4 — spec `docs/specs/pagination.md`).
 *
 * La ruta interna clampa `limit` (1..5000) y `offset` (0..1_000_000) ANTES de
 * llamar; aquí solo se normaliza el caso degenerado (un llamador directo con
 * `NaN`/negativos cae al default en vez de producir `take: NaN` ⇒ 500 — fix
 * del latente `parseInt` NaN).
 */
export interface ListInternalTransactionsOptions {
  /** Tamaño de página (default 1000). */
  limit?: number;
  /** Desplazamiento sobre el orden estable (default 0). */
  offset?: number;
}

/** Default de página del listado interno (el mismo que la ruta aplica). */
export const INTERNAL_TRANSACTIONS_PAGE_LIMIT = 1000;

/**
 * Lista la forma histórica de `GET /api/transactions` (fila + `category`).
 * Una referencia heredada a una categoría inexistente o ajena se proyecta como
 * `category: null`; sus metadatos nunca se leen fuera del scope del usuario.
 *
 * Ola 3 · F4: ORDEN ESTABLE `occurredOn desc, id desc` (spec §6.1) — sin el
 * desempate determinista, dos filas con el mismo `occurredOn` (la regla en
 * imports) saltan o se duplican entre páginas de offset. La respuesta sigue
 * siendo un ARRAY PLANO (shape intacto; la paginación es aditiva).
 */
export async function listInternalTransactionsForUser(
  userId: string,
  options: ListInternalTransactionsOptions = {}
): Promise<TransactionRow[]> {
  const rawLimit = options.limit;
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.floor(rawLimit)
      : INTERNAL_TRANSACTIONS_PAGE_LIMIT;
  const rawOffset = options.offset;
  const offset =
    typeof rawOffset === 'number' && Number.isFinite(rawOffset) && rawOffset > 0
      ? Math.floor(rawOffset)
      : 0;

  const transactions = await db.transaction.findMany({
    where: { userId },
    orderBy: [{ occurredOn: 'desc' }, { id: 'desc' }],
    take: limit,
    skip: offset,
  });
  const categoryMap = await availableCategoryMapForUser(
    userId,
    transactions.map((transaction) => transaction.categoryId)
  );

  return transactions.map((transaction) => ({
    ...transaction,
    category: transaction.categoryId
      ? categoryMap.get(transaction.categoryId) ?? null
      : null,
  }));
}

/**
 * Conteo total de transacciones del usuario (Ola 3 · F4). Alimenta el estado
 * `transactionsTotal`/`transactionsHasMore` del store («Mostrando X de Y»
 * honesto + «Cargar más»). Ruta interna: `GET /api/transactions/count`.
 */
export async function countInternalTransactionsForUser(userId: string): Promise<number> {
  return db.transaction.count({ where: { userId } });
}

/**
 * Alta interna preservando el payload y los mensajes históricos. TODAS las
 * cuentas reales y la categoría se validan antes del único `create`.
 */
export async function createInternalTransactionForUser(
  userId: string,
  payload: InternalTransactionCreatePayload
): Promise<InternalTransactionMutationResult> {
  const amount = payload.amount;
  if (!amount || Number(amount) <= 0) {
    return { ok: false, code: 'invalid_amount', message: 'Invalid amount' };
  }

  const fromAccountId = payload.fromAccountId;
  const toAccountId = payload.toAccountId;
  if (!fromAccountId || !toAccountId) {
    return {
      ok: false,
      code: 'invalid_payload',
      message: 'Source and destination required',
    };
  }

  const categoryId = payload.categoryId || null;
  const references = await validateTransactionReferencesForUser(userId, {
    fromAccountId,
    toAccountId,
    categoryId,
  });
  if (!references.ok) return internalReferenceFailure(references.reference);

  // T1.3 (dedup OFX por FITID): normalizamos el FITID (cadena vacía ⇒ null)
  // y, si viene presente, comprobamos ANTES de escribir que no exista ya una
  // fila con el mismo `(userId, fitid)` — 0 escrituras en el camino de error.
  // El unique `@@unique([userId, fitid])` es la última línea de defensa
  // (carrera), pero el check previo da el código snake_case estable.
  const rawFitid = payload.fitid;
  const fitid = typeof rawFitid === 'string' && rawFitid.trim().length > 0 ? rawFitid.trim() : null;
  if (fitid !== null) {
    const existingFitid = await db.transaction.findFirst({
      where: { userId, fitid },
      select: { id: true },
    });
    if (existingFitid) {
      return {
        ok: false,
        code: 'duplicate_transaction',
        message: 'A transaction with this OFX FITID already exists',
      };
    }
  }

  const transaction = await db.transaction.create({
    data: {
      userId,
      type: payload.type,
      amount: Number(amount),
      currency: payload.currency || 'USD',
      fromAccountId,
      toAccountId,
      categoryId,
      description: payload.description || '',
      occurredOn: new Date(
        payload.occurredOn.includes('T')
          ? payload.occurredOn
          : payload.occurredOn + 'T12:00:00'
      ),
      tags: Array.isArray(payload.tags) ? payload.tags.join(',') : payload.tags || '',
      importSource: payload.importSource || 'manual',
      fitid,
    },
  });

  return { ok: true, transaction };
}

/**
 * Edición interna. El ESTADO FINAL se valida únicamente cuando cambia una
 * referencia; renombrar/editar campos de un asiento heredado no lo vuelve
 * inutilizable. Todo rechazo ocurre antes del `update` (0 escrituras).
 */
export async function updateInternalTransactionForUser(
  userId: string,
  id: string,
  payload: InternalTransactionUpdatePayload
): Promise<InternalTransactionMutationResult> {
  const existing = await db.transaction.findFirst({
    where: { id, userId },
  });
  if (!existing) {
    return { ok: false, code: 'not_found', message: 'Not found' };
  }

  const fromAccountId = payload.fromAccountId ?? existing.fromAccountId;
  const toAccountId = payload.toAccountId ?? existing.toAccountId;
  const categoryId = payload.categoryId ?? existing.categoryId;
  const referencesChanged =
    fromAccountId !== existing.fromAccountId ||
    toAccountId !== existing.toAccountId ||
    categoryId !== existing.categoryId;

  if (referencesChanged) {
    const references = await validateTransactionReferencesForUser(userId, {
      fromAccountId,
      toAccountId,
      categoryId,
    });
    if (!references.ok) return internalReferenceFailure(references.reference);
  }

  const transaction = await db.transaction.update({
    where: { id: existing.id },
    data: {
      type: payload.type ?? existing.type,
      amount: payload.amount !== undefined ? Number(payload.amount) : existing.amount,
      currency: payload.currency ?? existing.currency,
      fromAccountId,
      toAccountId,
      categoryId,
      description: payload.description ?? existing.description,
      occurredOn: payload.occurredOn ? new Date(payload.occurredOn) : existing.occurredOn,
      tags: Array.isArray(payload.tags)
        ? payload.tags.join(',')
        : payload.tags ?? existing.tags,
      importSource: payload.importSource ?? existing.importSource,
    },
  });

  return { ok: true, transaction };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de validación (reglas preservadas de los handlers v1)
// ─────────────────────────────────────────────────────────────────────────────

/** `amount` → número positivo (> 0). NaN o `<= 0` → `invalid_amount`. */
function parseAmount(raw: unknown): { ok: true; amount: number } | { ok: false; message: string } {
  const numAmount = Number(raw);
  if (raw === undefined || raw === null || Number.isNaN(numAmount) || numAmount <= 0) {
    return {
      ok: false,
      message: 'amount is required and must be a positive number',
    };
  }
  return { ok: true, amount: numAmount };
}

/**
 * `currency`: `DOP`|`USD` (case-insensitive) o `DOP` por defecto.
 * COMPORTAMIENTO HISTÓRICO: una moneda inválida NO es un error (se coerce a
 * `DOP`). No se corrige en esta fase (deuda documentada).
 */
function parseCurrency(raw: unknown): string {
  return typeof raw === 'string' && ['DOP', 'USD'].includes(raw.toUpperCase())
    ? raw.toUpperCase()
    : 'DOP';
}

/**
 * `date` ISO: `YYYY-MM-DD` → `T12:00:00` (hora local); un ISO con `T` se
 * respeta tal cual; una fecha inválida → `invalid_date`.
 */
function parseDate(raw: unknown): { ok: true; date: Date } | { ok: false; message: string } {
  if (!raw) return { ok: true, date: new Date() };

  let d: Date;
  if (typeof raw === 'string') {
    d = new Date(raw.includes('T') ? raw : `${raw}T12:00:00`);
  } else if (raw instanceof Date) {
    d = new Date(raw.getTime());
  } else if (typeof raw === 'number') {
    d = new Date(raw);
  } else {
    d = new Date(Number.NaN);
  }

  if (Number.isNaN(d.getTime())) {
    return {
      ok: false,
      message: 'date must be an ISO date string (YYYY-MM-DD)',
    };
  }
  return { ok: true, date: d };
}

/** Texto normalizado de un campo libre del payload (vacío si no hay). */
function textOrEmpty(value: unknown): string {
  if (!value) return '';
  return String(value).trim();
}

/**
 * `description` final: `merchant · description` (si ambos), si no solo el que
 * exista, si no el texto por defecto del tipo de operación.
 */
function buildDescription(
  merchant: unknown,
  description: unknown,
  fallback: 'External expense' | 'External income'
): { full: string; merchant: string | null; description: string | null } {
  const merchantStr = textOrEmpty(merchant);
  const descStr = textOrEmpty(description);
  const full = [merchantStr, descStr].filter(Boolean).join(' · ') || merchantStr || descStr || fallback;
  return {
    full,
    merchant: merchantStr || null,
    description: descStr || null,
  };
}

/** Nombre del campo de cuenta explícito que falló (para el mensaje). */
function accountFieldName(payload: {
  account_id?: unknown;
  accountId?: unknown;
  account?: unknown;
}): string {
  if (payload.account_id) return 'account_id';
  if (payload.accountId) return 'accountId';
  return 'account';
}

/** `YYYY-MM-DD` de una fecha (para el shape público). */
function toDateKey(date: Date): string {
  return date.toISOString().split('T')[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// Registro de gastos / ingresos (API v1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Opciones ADITIVAS del executor compartido (Incremento C2; spec
 * `docs/specs/telegram-agent.md` §6.5). Sin `options` el comportamiento v1 es
 * byte-idéntico (`tags`/`importSource` `'api_v1'`, `db` global, resolución
 * desde el payload).
 */
export interface RecordTransactionOptions {
  /**
   * Client de una transacción interactiva de Prisma: TODAS las consultas y la
   * única escritura del executor lo usan, así nada escapa de la tx del
   * llamador (§6.4). Default: el `db` global — el camino v1 intacto.
   */
  client?: Prisma.TransactionClient;
  /**
   * Metadatos de procedencia, cada campo con su default `'api_v1'`
   * (contrato v1 congelado). El piloto Telegram escribe `'telegram'` en
   * ambos (§6.5).
   */
  metadata?: { tags?: string; importSource?: string };
  /**
   * Referencias ya validadas por el llamador (la confirmación de un draft de
   * Telegram). Se RE-LEEN estrictamente con el `client` — la cuenta por
   * `{ id, userId }` y la categoría por disponibilidad propia o global
   * estricta (`userId: null` Y `isSystem: true`) — de modo que una referencia
   * desaparecida o ajena entre la validación previa y la escritura lanza
   * `ResolvedReferenceMissingError` y fuerza el rollback completo (§6.4.5).
   *
   * - Con `resolved.categoryId`: la categoría existe y el asiento respeta
   *   `direction` (la convención de doble entrada es la misma que v1; el
   *   `direction` de una categoría existente NO se fuerza — igual que en v1,
   *   la validación determinista del draft es la que rechaza la dirección
   *   incompatible con `category_not_found`).
   * - Sin `resolved.categoryId`: la categoría se resuelve por texto
   *   (`payload.category`) con fuzzy match + autocreación, ahora DENTRO de la
   *   tx (§6.4.2) — así Telegram puede usar una categoría nueva por texto.
   *
   * INVARIANTE (§6.5): `resolved` solo se acepta con `client`.
   */
  resolved?: { accountId: string; categoryId?: string };
}

/**
 * Excepción INTERNA del executor: una referencia `resolved` ya no existe (o ya
 * no está disponible para el usuario) en el momento de escribir. NUNCA se
 * expone en una respuesta v1/MCP/legacy: el camino v1 no pasa opciones (sus
 * manejadores siguen mapeando el resultado `{ ok: false }`), y el piloto
 * Telegram la captura para responder in-band con un código saneado
 * (`account_not_found` / `category_not_found`). La transacción interactiva de
 * Prisma hace rollback completo (0 escrituras). El mensaje NO incluye ids ni
 * metadatos de la fila faltante (saneado por diseño).
 */
export class ResolvedReferenceMissingError extends Error {
  readonly reference: 'account' | 'category';

  constructor(reference: 'account' | 'category') {
    super(
      reference === 'account'
        ? 'The resolved account no longer exists or is not available for this user'
        : 'The resolved category no longer exists or is not available for this user'
    );
    this.name = 'ResolvedReferenceMissingError';
    this.reference = reference;
  }
}

/**
 * Invariante §6.5 violado: `resolved` se pasó sin `client`. Es un error de
 * programación (solo el código interno construye `resolved`); se lanza ANTES
 * de cualquier consulta o escritura.
 */
export class ResolvedRequiresClientError extends Error {
  constructor() {
    super('The "resolved" option requires an interactive transaction client');
    this.name = 'ResolvedRequiresClientError';
  }
}

/**
 * Registra un GASTO (API v1).
 *
 * Doble entrada POR CONSTRUCCIÓN: `fromAccountId` = cuenta REAL,
 * `toAccountId` = `x_<categoryId>` (cuenta virtual de la categoría).
 *
 * Preserva EXACTAMENTE el comportamiento del handler `/api/v1/expenses`.
 */
export async function recordExpenseForUser(
  userId: string,
  payload: RecordTransactionPayload,
  options: RecordTransactionOptions = {}
): Promise<RecordTransactionResult> {
  return recordTransactionForUser(userId, payload, 'expense', options);
}

/**
 * Registra un INGRESO (API v1).
 *
 * Doble entrada POR CONSTRUCCIÓN (espejo del gasto): `fromAccountId` =
 * `x_<categoryId>` (virtual), `toAccountId` = cuenta REAL.
 */
export async function recordIncomeForUser(
  userId: string,
  payload: RecordTransactionPayload,
  options: RecordTransactionOptions = {}
): Promise<RecordTransactionResult> {
  return recordTransactionForUser(userId, payload, 'income', options);
}

/**
 * Implementación compartida de `recordExpenseForUser` / `recordIncomeForUser`.
 * Exportada para el confirmador del piloto Telegram, que elige la dirección a
 * partir del draft confirmado (spec §3.4/§6.4) usando las mismas opciones
 * aditivas.
 */
export async function recordTransactionForUser(
  userId: string,
  payload: RecordTransactionPayload,
  direction: 'expense' | 'income',
  options: RecordTransactionOptions = {}
): Promise<RecordTransactionResult> {
  // Invariante §6.5: `resolved` solo se acepta con `client` — los ids ya
  // validados solo son seguros dentro de la transacción interactiva. El
  // rechazo ocurre ANTES de cualquier consulta o escritura (0 escrituras).
  if (options.resolved && !options.client) {
    throw new ResolvedRequiresClientError();
  }

  // Todas las consultas y la única escritura usan ESTE client: el de la tx
  // interactiva del llamador (Telegram) o el `db` global (v1, intacto).
  const client = options.client ?? db;
  // 1. amount
  const amountResult = parseAmount(payload.amount);
  if (!amountResult.ok) {
    return { ok: false, code: 'invalid_amount', message: amountResult.message };
  }
  const numAmount = amountResult.amount;

  // 2. currency (DOP|USD, default DOP — coerción silenciosa histórica)
  const cur = parseCurrency(payload.currency);

  // 3. description
  const fallback = direction === 'expense' ? 'External expense' : 'External income';
  const desc = buildDescription(payload.merchant, payload.description, fallback);

  // 4. date
  const dateResult = parseDate(payload.date);
  if (!dateResult.ok) {
    return { ok: false, code: 'invalid_date', message: dateResult.message };
  }
  const occurredOn = dateResult.date;

  // 5. Categoría.
  //    - `resolved.categoryId`: RE-LECTURA estricta con el client — propia o
  //      global estricta (`userId: null` Y `isSystem: true`). Una categoría
  //      desaparecida o ajena lanza la excepción interna que fuerza el
  //      rollback completo (§6.4.5).
  //    - Sin `resolved.categoryId` (también con `resolved` presente): fuzzy
  //      match + autocreación de v1, ahora con el client — la categoría nueva
  //      nace DENTRO de la tx del llamador (§6.4.2).
  let cat: { id: string | null; created: boolean; name: string | null };
  if (options.resolved?.categoryId) {
    const category = await findAvailableCategoryForUser(
      { id: options.resolved.categoryId, userId },
      client
    );
    if (!category) throw new ResolvedReferenceMissingError('category');
    cat = { id: category.id, created: false, name: category.nameEs || category.name };
  } else {
    const categoryText = typeof payload.category === 'string' ? payload.category : undefined;
    cat = await resolveCategoryByName(userId, categoryText, direction, client);
  }

  // 6. Cuenta.
  //    - `resolved.accountId`: RE-LECTURA estricta por { id, userId } con el
  //      client (§6.4.2). Sin fallback al default — la referencia ya fue
  //      elegida y validada; desaparecida o ajena ⇒ excepción interna
  //      (rollback completo), nunca un asiento contra otra cuenta.
  //    - Sin `resolved`: PRIORIDAD v1 intacta — account_id > accountId >
  //      account > default. Una cuenta explícita que no existe →
  //      `account_not_found` (sin fallback).
  let acc: { id: string; name: string; currency: string } | null = null;
  let usedDefault = false;
  let source: 'account_id' | 'account' | null = null;

  if (options.resolved) {
    const account = await findRealAccountForUser(
      { id: options.resolved.accountId, userId },
      client
    );
    if (!account) throw new ResolvedReferenceMissingError('account');
    acc = account;
    source = 'account_id';
  } else {
    const { account: resolvedAcc, source: payloadSource } = await resolveAccountFromPayload(
      userId,
      {
        account_id: typeof payload.account_id === 'string' ? payload.account_id : undefined,
        accountId: typeof payload.accountId === 'string' ? payload.accountId : undefined,
        account: typeof payload.account === 'string' ? payload.account : undefined,
      },
      client
    );

    acc = resolvedAcc;
    source = payloadSource;
    if (!acc && source === null) {
      acc = await getDefaultExpenseAccount(userId, cur, client);
      usedDefault = true;
    }
    if (!acc) {
      const field = accountFieldName(payload);
      return {
        ok: false,
        code: 'account_not_found',
        message: `The "${field}" you provided doesn't exist or doesn't belong to your user.`,
        field,
      };
    }
    if (!acc && usedDefault) {
      // Rama INALCANZABLE (bug histórico conservado: el `if (!acc)` anterior ya
      // devuelve). Se mantiene para no cambiar el contrato v1 (deuda D8).
      return {
        ok: false,
        code: 'no_account',
        message:
          'No asset account found for this user. Open the app and create a checking account first, or pass the "account_id" field.',
      };
    }
  }

  // T1.1 (ola 1, decisión Q1-A del dueño): categoría vacía/ausente ⇒
  // categoría FALLBACK por usuario ("Sin categoría"/"Uncategorized") —
  // nunca `x_undefined` en el lado virtual. Se resuelve AQUÍ (después de la
  // validación de cuenta: los caminos de error no crean la fallback) y
  // ANTES de construir los lados. El 201 y el shape del payload son
  // idénticos; no hay código de error nuevo (el lock de 9 códigos no cambia).
  // Con `options.client` (Telegram) la fallback nace DENTRO de la tx.
  if (cat.id === null) {
    const fallback = await resolveFallbackCategoryForUser(userId, direction, client);
    cat = { id: fallback.id, created: fallback.created, name: fallback.name };
  }

  // 7. Doble entrada por construcción (idéntica en ambas rutas: la convención
  //    real ↔ `x_<categoryId>` es innegociable y `direction` fija los lados)
  // `cat.id` está garantizado no-null (paso 5 + fallback T1.1): el lado
  // virtual siempre es `x_<idReal>`.
  const virtualAccountId = `x_${cat.id}`;
  const fromAccountId = direction === 'expense' ? acc.id : virtualAccountId;
  const toAccountId = direction === 'expense' ? virtualAccountId : acc.id;

  // Ola 3 (spec `docs/specs/fx-rates.md` §3/§6): tasa FX guardada al escribir
  // el asiento. Las filas USD NO guardan tasa (la referencia es 1:1); el resto
  // lee la tasa vigente de la caché en BD. **La escritura NUNCA fetchea** (cero
  // red dentro de un registro): `getRateForCurrency` es una lectura de BD que
  // nunca lanza — sin dato ⇒ `fxRateUsd: null` y la fila se escribe igual.
  // Additivo: el contrato v1 (shape + códigos) no cambia (columna nullable).
  const fxRateUsd =
    cur !== 'USD' && isCurrencyCode(cur)
      ? await getRateForCurrency(cur)
      : null;

  const tx = await client.transaction.create({
    data: {
      userId,
      type: direction,
      amount: numAmount,
      currency: cur,
      fromAccountId,
      toAccountId,
      categoryId: cat.id,
      description: desc.full,
      occurredOn,
      tags: options.metadata?.tags ?? 'api_v1',
      importSource: options.metadata?.importSource ?? 'api_v1',
      fxRateUsd,
    },
    include: { category: true },
  });

  return {
    ok: true,
    id: tx.id,
    transaction: {
      id: tx.id,
      amount: tx.amount,
      currency: tx.currency,
      category: tx.category?.nameEs || tx.category?.name || cat.name || null,
      merchant: desc.merchant,
      description: desc.description,
      date: toDateKey(occurredOn),
      account: { id: acc.id, name: acc.name, currency: acc.currency },
      account_source: usedDefault ? 'default' : source,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Registro de TRANSFERENCIAS (executor compartido — aditivo, Ola 3 · F6)
// ─────────────────────────────────────────────────────────────────────────────

/** Payload de un asiento de transferencia (cuentas reales explícitas). */
export interface RecordTransferPayload {
  amount?: unknown;
  currency?: unknown;
  fromAccountId?: unknown;
  toAccountId?: unknown;
  description?: unknown;
  date?: unknown;
}

/**
 * Opciones ADITIVAS del registro de transferencias (mismo contrato que
 * `RecordTransactionOptions`, pero SIN `resolved`: las cuentas viajan en el
 * payload y el executor las RE-LEE estrictamente con el `client`).
 */
export interface RecordTransferOptions {
  /** Client de una transacción interactiva (default: el `db` global). */
  client?: Prisma.TransactionClient;
  /** Procedencia (`tags`/`importSource`); defaults `'api_v1'` (mismo patrón). */
  metadata?: { tags?: string; importSource?: string };
}

/**
 * Registra una TRANSFERENCIA entre dos cuentas REALES del usuario.
 *
 * **Aditivo** (Ola 3 · F6 — spec `docs/specs/recurring.md` §5): el executor
 * compartido hoy (`recordTransactionForUser`) solo materializa `expense` /
 * `income`; las recurrencias de tipo `transfer` necesitan el mismo guarantees
 * (doble entrada real ↔ real, validación de propiedad, stamp `fxRateUsd`,
 * procedencia) SIN tocar las rutas expense/income existentes — su contrato v1
 * queda byte-idéntico.
 *
 * Doble entrada POR CONSTRUCCIÓN: `fromAccountId` y `toAccountId` son cuentas
 * REALES (nunca `x_<categoryId>`); una transferencia no altera el net worth.
 * Las cuentas se re-leen estrictamente por `{ id, userId }` con el `client`:
 * una referencia desaparecida o ajena ⇒ `account_not_found` (0 escrituras).
 */
export async function recordTransferForUser(
  userId: string,
  payload: RecordTransferPayload,
  options: RecordTransferOptions = {}
): Promise<RecordTransactionResult> {
  const client = options.client ?? db;

  // 1. amount (> 0, finito) — mismo predicado que el camino v1.
  const amountResult = parseAmount(payload.amount);
  if (!amountResult.ok) {
    return { ok: false, code: 'invalid_amount', message: amountResult.message };
  }

  // 2. currency (misma coerción histórica DOP|USD que el executor).
  const cur = parseCurrency(payload.currency);

  // 3. date
  const dateResult = parseDate(payload.date);
  if (!dateResult.ok) {
    return { ok: false, code: 'invalid_date', message: dateResult.message };
  }

  // 4. Cuentas: ambas obligatorias, REALES (no virtuales) y del usuario. Se
  //    re-leen estrictamente con el `client` (anti-TOCTOU): alguna que falte o
  //    sea ajena ⇒ `account_not_found` ANTES de cualquier escritura.
  const fromId = typeof payload.fromAccountId === 'string' ? payload.fromAccountId.trim() : '';
  const toId = typeof payload.toAccountId === 'string' ? payload.toAccountId.trim() : '';
  if (!fromId || !toId) {
    return {
      ok: false,
      code: 'account_not_found',
      message: 'A transfer requires both fromAccountId and toAccountId',
    };
  }
  if (isVirtualAccountId(fromId) || isVirtualAccountId(toId)) {
    return {
      ok: false,
      code: 'account_not_found',
      message: 'A transfer moves money between two real accounts (never x_<categoryId>)',
    };
  }

  const [fromAcc, toAcc] = await Promise.all([
    findRealAccountForUser({ id: fromId, userId }, client),
    findRealAccountForUser({ id: toId, userId }, client),
  ]);
  if (!fromAcc || !toAcc) {
    return {
      ok: false,
      code: 'account_not_found',
      message: "One of the accounts doesn't exist or doesn't belong to your user.",
    };
  }

  // 5. Tasa FX guardada (lee caché en BD, NUNCA fetchea — spec fx-rates §6).
  const fxRateUsd =
    cur !== 'USD' && isCurrencyCode(cur) ? await getRateForCurrency(cur) : null;

  // 6. Descripción (la del payload, o un texto neutro; sin merchant en transfer).
  const description = textOrEmpty(payload.description) || 'Transfer';

  // 7. Escritura (doble entrada real ↔ real por construcción).
  const tx = await client.transaction.create({
    data: {
      userId,
      type: 'transfer',
      amount: amountResult.amount,
      currency: cur,
      fromAccountId: fromAcc.id,
      toAccountId: toAcc.id,
      categoryId: null,
      description,
      occurredOn: dateResult.date,
      tags: options.metadata?.tags ?? 'api_v1',
      importSource: options.metadata?.importSource ?? 'api_v1',
      fxRateUsd,
    },
  });

  return {
    ok: true,
    id: tx.id,
    transaction: {
      id: tx.id,
      amount: tx.amount,
      currency: tx.currency,
      category: null,
      merchant: null,
      description: tx.description,
      date: toDateKey(dateResult.date),
      account: { id: fromAcc.id, name: fromAcc.name, currency: fromAcc.currency },
      account_source: 'account_id',
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Edición / borrado (API v1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Edita un GASTO (API v1). Solo toca campos presentes en el payload.
 *
 * Al cambiar la categoría se reescribe el lado virtual (`toAccountId`), para
 * preservar la convención de doble entrada.
 */
export async function updateExpenseForUser(
  userId: string,
  id: string,
  payload: RecordTransactionPayload
): Promise<UpdateTransactionResult> {
  return updateApiTransactionForUser(userId, id, payload, 'expense');
}

/**
 * Edita un INGRESO (API v1). Al cambiar la categoría se reescribe el lado
 * virtual (`fromAccountId`).
 */
export async function updateIncomeForUser(
  userId: string,
  id: string,
  payload: RecordTransactionPayload
): Promise<UpdateTransactionResult> {
  return updateApiTransactionForUser(userId, id, payload, 'income');
}

/** Implementación compartida de la edición v1. */
async function updateApiTransactionForUser(
  userId: string,
  id: string,
  payload: RecordTransactionPayload,
  direction: 'expense' | 'income'
): Promise<UpdateTransactionResult> {
  // 1. Ownership: la fila debe ser del usuario Y del tipo esperado.
  const existing = await db.transaction.findFirst({
    where: { id, userId, type: direction },
  });
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: `${direction === 'expense' ? 'Expense' : 'Income'} not found or not owned by your user`,
    };
  }

  // 2. Datos a actualizar (solo los presentes en el payload).
  const data: Record<string, unknown> = {};

  if (payload.amount !== undefined) {
    const amountResult = parseAmount(payload.amount);
    if (!amountResult.ok) {
      return { ok: false, code: 'invalid_amount', message: 'amount must be a positive number' };
    }
    data.amount = amountResult.amount;
  }

  if (payload.currency !== undefined) {
    if (
      typeof payload.currency !== 'string' ||
      !['DOP', 'USD'].includes(payload.currency.toUpperCase())
    ) {
      return {
        ok: false,
        code: 'invalid_currency',
        message: 'currency must be "DOP" or "USD"',
      };
    }
    data.currency = payload.currency.toUpperCase();
  }

  if (payload.merchant !== undefined || payload.description !== undefined) {
    const fallback = direction === 'expense' ? 'External expense' : 'External income';
    const merchantStr =
      payload.merchant !== undefined
        ? String(payload.merchant).trim()
        : existing.description?.split(' · ')[0] || '';
    const descStr =
      payload.description !== undefined
        ? String(payload.description).trim()
        : existing.description?.split(' · ')[1] || '';
    data.description =
      [merchantStr, descStr].filter(Boolean).join(' · ') || merchantStr || descStr || fallback;
  }

  if (payload.date !== undefined) {
    const dateResult = parseDate(payload.date);
    if (!dateResult.ok) {
      return { ok: false, code: 'invalid_date', message: dateResult.message };
    }
    data.occurredOn = dateResult.date;
  }

  if (payload.category !== undefined) {
    const categoryText = typeof payload.category === 'string' ? payload.category : undefined;
    let cat = await resolveCategoryByName(userId, categoryText, direction);
    // T1.1 (ola 1, Q1-A): `category: ''`/ausente-tras-trim (o no-string) ⇒
    // categoría FALLBACK por usuario — el lado virtual se reescribe a
    // `x_<idReal>` de la fallback, NUNCA a `x_undefined`. Idempotente: la
    // segunda llamada reutiliza la misma categoría.
    if (cat.id === null) {
      const fallback = await resolveFallbackCategoryForUser(userId, direction);
      cat = { id: fallback.id, created: fallback.created, name: fallback.name };
    }
    data.categoryId = cat.id;
    // Doble entrada: el lado virtual se reescribe con la nueva categoría
    // (`cat.id` garantizado no-null tras el fallback T1.1).
    if (direction === 'expense') data.toAccountId = `x_${cat.id}`;
    else data.fromAccountId = `x_${cat.id}`;
  }

  if (
    payload.account_id !== undefined ||
    payload.accountId !== undefined ||
    payload.account !== undefined
  ) {
    const { account: resolvedAcc } = await resolveAccountFromPayload(userId, {
      account_id: typeof payload.account_id === 'string' ? payload.account_id : undefined,
      accountId: typeof payload.accountId === 'string' ? payload.accountId : undefined,
      account: typeof payload.account === 'string' ? payload.account : undefined,
    });
    if (!resolvedAcc) {
      const field = accountFieldName(payload);
      return {
        ok: false,
        code: 'account_not_found',
        message: `The "${field}" you provided doesn't exist or doesn't belong to your user.`,
        field,
      };
    }
    if (direction === 'expense') data.fromAccountId = resolvedAcc.id;
    else data.toAccountId = resolvedAcc.id;
  }

  const updated = await db.transaction.update({
    where: { id: existing.id },
    data,
  });

  // Proyecciones con scope: una referencia histórica ajena nunca expone
  // nombre/moneda de cuenta ni metadatos de categoría del otro usuario.
  const realAccountId = direction === 'expense' ? updated.fromAccountId : updated.toAccountId;
  const [acc, category] = await Promise.all([
    realAccountId && !isVirtualAccountId(realAccountId)
      ? findRealAccountForUser({ id: realAccountId, userId })
      : null,
    updated.categoryId
      ? findAvailableCategoryForUser({ id: updated.categoryId, userId })
      : null,
  ]);

  return {
    ok: true,
    id: updated.id,
    transaction: {
      id: updated.id,
      amount: updated.amount,
      currency: updated.currency,
      category: category?.nameEs || category?.name || null,
      description: updated.description,
      date: toDateKey(updated.occurredOn),
      account: acc ? { id: acc.id, name: acc.name, currency: acc.currency } : null,
    },
  };
}

/**
 * Borra un gasto/ingreso de la API v1 (físico, sin snapshot de undo: el undo
 * es una capacidad de la UI interna, no del contrato v1).
 */
export async function deleteApiTransactionForUser(
  userId: string,
  id: string,
  direction: 'expense' | 'income'
): Promise<DeleteApiTransactionResult> {
  const existing = await db.transaction.findFirst({
    where: { id, userId, type: direction },
    select: { id: true },
  });
  if (!existing) {
    return {
      ok: false,
      code: 'not_found',
      message: `${direction === 'expense' ? 'Expense' : 'Income'} not found or not owned by your user`,
    };
  }

  await db.transaction.delete({ where: { id: existing.id } });

  return { ok: true, id: existing.id, deleted: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Listado (API v1 + legacy)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lista transacciones del usuario.
 *
 * - `GET /api/v1/expenses|incomes` → `expenses` / `incomes` (shape v1).
 * - `GET /api/agent/transactions` → `transactions` (shape legacy).
 */
export async function listTransactionsForUser(
  userId: string,
  filters: ListTransactionsFilters = {}
): Promise<ListTransactionsResult> {
  const limit = filters.limit ?? 50;
  const mode = filters.mode ?? 'both';
  const month = filters.month && /^\d{4}-\d{2}$/.test(filters.month) ? filters.month : null;

  const v1Where: Record<string, unknown> = { userId };
  if (month) {
    const [y, m] = month.split('-').map(Number);
    const start = new Date(y, m - 1, 1, 0, 0, 0, 0);
    const end = new Date(y, m, 1, 0, 0, 0, 0);
    v1Where.occurredOn = { gte: start, lt: end };
  }

  // Cada listado lanza SOLO su query: `GET /api/v1/expenses` no consulta
  // ingresos (ni al revés). El OUTPUT no cambia.
  const wantsExpenses = mode === 'expense' || mode === 'both' || mode === 'all';
  const wantsIncomes = mode === 'income' || mode === 'both' || mode === 'all';
  const wantsLegacy = mode === 'legacy' || mode === 'all';

  const [expenses, incomes] = await Promise.all([
    wantsExpenses
      ? db.transaction.findMany({
          where: { ...v1Where, type: 'expense' },
          orderBy: { occurredOn: 'desc' },
          take: limit,
        })
      : [],
    wantsIncomes
      ? db.transaction.findMany({
          where: { ...v1Where, type: 'income' },
          orderBy: { occurredOn: 'desc' },
          take: limit,
        })
      : [],
  ]);

  // Cuentas reales de ambos listados (expense → fromAccountId, income → toAccountId).
  const accountIds = Array.from(
    new Set(
      [...expenses.map((t) => t.fromAccountId), ...incomes.map((t) => t.toAccountId)].filter(
        (id) => !id.startsWith('x_')
      )
    )
  );
  const accounts = await listRealAccountsForUser({ ids: accountIds, userId });
  const acctMap = new Map(accounts.map((a) => [a.id, a]));

  const shapeExpense = (t: (typeof expenses)[number]): ApiTransactionListItem => {
    const acct = acctMap.get(t.fromAccountId);
    const category = t.categoryId ? categoryMap.get(t.categoryId) : undefined;
    return {
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      category: category?.nameEs || category?.name || null,
      description: t.description,
      date: toDateKey(t.occurredOn),
      account: acct ? { id: acct.id, name: acct.name, currency: acct.currency } : null,
    };
  };

  const shapeIncome = (t: (typeof incomes)[number]): ApiTransactionListItem => {
    const acct = acctMap.get(t.toAccountId);
    const category = t.categoryId ? categoryMap.get(t.categoryId) : undefined;
    return {
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      category: category?.nameEs || category?.name || null,
      description: t.description,
      date: toDateKey(t.occurredOn),
      account: acct ? { id: acct.id, name: acct.name, currency: acct.currency } : null,
    };
  };

  // ── Legacy (`GET /api/agent/transactions`): filtros propios ──
  const legacyWhere: Record<string, unknown> = { userId };
  if (filters.type) legacyWhere.type = filters.type;
  if (filters.categoryId) legacyWhere.categoryId = filters.categoryId;
  if (filters.fromDate || filters.toDate) {
    const occurredOn: Record<string, Date> = {};
    if (filters.fromDate) occurredOn.gte = new Date(filters.fromDate + 'T12:00:00');
    if (filters.toDate) occurredOn.lte = new Date(filters.toDate + 'T23:59:59');
    legacyWhere.occurredOn = occurredOn;
  }
  if (filters.search) legacyWhere.description = { contains: filters.search };

  const legacyTxs = wantsLegacy
    ? await db.transaction.findMany({
        where: legacyWhere,
        orderBy: { occurredOn: 'desc' },
        take: limit,
      })
    : [];

  const categoryMap = await availableCategoryMapForUser(userId, [
    ...expenses.map((transaction) => transaction.categoryId),
    ...incomes.map((transaction) => transaction.categoryId),
    ...legacyTxs.map((transaction) => transaction.categoryId),
  ]);

  const transactions: LegacyTransactionShape[] = legacyTxs.map((tx) => {
    const category = tx.categoryId ? categoryMap.get(tx.categoryId) : undefined;
    return {
      id: tx.id,
      type: tx.type,
      amount: tx.amount,
      currency: tx.currency,
      description: tx.description,
      date: toDateKey(tx.occurredOn),
      categoryId: tx.categoryId,
      category: category
        ? {
            name: category.name,
            nameEs: category.nameEs,
            icon: category.icon,
            color: category.color,
          }
        : null,
      tags: tx.tags ? tx.tags.split(',') : [],
      importSource: tx.importSource,
    };
  });

  return {
    expenses: expenses.map(shapeExpense),
    incomes: incomes.map(shapeIncome),
    transactions,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy `POST /api/agent/transactions` (raw)
// ─────────────────────────────────────────────────────────────────────────────

/** Payload crudo del POST legacy (el agente manda las cuentas explícitas). */
export interface RawTransactionPayload {
  type?: string;
  amount?: number | string;
  currency?: string;
  fromAccountId?: string;
  toAccountId?: string;
  categoryId?: string;
  description?: string;
  date?: string;
  tags?: string[] | string;
}

export type RecordRawTransactionResult =
  | {
      ok: true;
      id: string;
      type: string;
      amount: number;
      currency: string;
      description: string;
      date: string;
      category: { name: string; nameEs: string | null; icon: string | null } | null;
    }
  | LegacyTransactionFailure;

/**
 * Registra una transacción CRUDA (legacy `POST /api/agent/transactions`).
 *
 * El legacy manda `fromAccountId`/`toAccountId` explícitos: el servicio
 * resuelve el destino y **aplica el guard de doble entrada**
 * (`validateDoubleEntry`) — la regla vive en `src/lib/services/double-entry.ts`,
 * nunca en el handler.
 */
export async function recordRawTransactionForUser(
  userId: string,
  payload: RawTransactionPayload
): Promise<RecordRawTransactionResult> {
  // 1. Payload mínimo
  if (!payload.type || payload.amount === undefined || payload.amount === null || !payload.fromAccountId) {
    return {
      ok: false,
      code: 'invalid_payload',
      message: 'type, amount and fromAccountId are required',
    };
  }

  // 2. Amount (positivo).
  //
  //    PREDICADO HISTÓRICO (se conserva EXACTAMENTE): `Number(amount) <= 0`.
  //    Con `amount: "abc"` → `NaN` → `NaN <= 0` es `false` → el guard NO
  //    rechaza → `db.transaction.create({ amount: NaN })` lanza → `catch` →
  //    `500 internal_error` (0 filas), igual que antes de la Fase 1.
  //
  //    El camino v1 (`recordExpenseForUser`/`recordIncomeForUser`) usa un
  //    predicado DISTINTO y CONGELADO: `Number.isNaN(amount) || amount <= 0`
  //    → `422 invalid_amount`. OJO: el v1 NO comprueba que el número sea
  //    FINITO, así que `Infinity` sigue colándose en v1 (comportamiento
  //    histórico, idéntico al previo a la Fase 1).
  //
  //    NO se deben unificar ni "arreglar" estos predicados sin una decisión
  //    EXPLÍCITA de Edwin: el contrato v1 está congelado (y el legacy
  //    también). Un cambio aquí alteraría status y/o código de error.
  const numAmount = Number(payload.amount);
  if (numAmount <= 0) {
    return { ok: false, code: 'invalid_amount', message: 'amount must be positive' };
  }

  // 3. Moneda: la del payload, si no la `baseCurrency` del usuario, si no USD.
  const userRecord = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  const currency = payload.currency || userRecord?.baseCurrency || 'USD';

  // 4. Fecha (sin validación: una fecha inválida falla al escribir → 500).
  const dateStr = payload.date || new Date().toISOString().split('T')[0];
  const occurredOn = dateStr.includes('T')
    ? new Date(dateStr)
    : new Date(dateStr + 'T12:00:00');

  // 5. Cuentas + guard de doble entrada
  const categoryId = payload.categoryId ?? null;
  const virtualAccountId = categoryId ? `x_${categoryId}` : null;
  // Un destino vacío conserva la resolución histórica de gasto: se materializa
  // la cuenta virtual de la categoría, nunca una referencia real vacía.
  const resolvedToAccountId =
    payload.toAccountId ||
    (payload.type === 'expense' && virtualAccountId ? virtualAccountId : payload.fromAccountId);

  const doubleEntryViolation = validateDoubleEntry({
    type: payload.type,
    categoryId,
    fromAccountId: payload.fromAccountId,
    toAccountId: payload.toAccountId,
    resolvedToAccountId,
  });
  if (doubleEntryViolation) {
    return {
      ok: false,
      code: doubleEntryViolation.error,
      message: doubleEntryViolation.message,
    };
  }

  // 6. Propiedad de TODAS las referencias reales y de la categoría. Una fila
  //    inexistente o ajena se proyecta con el mismo código ya existente; el
  //    mensaje no incluye ids, nombres ni ningún metadato de la otra fila.
  const references = await validateTransactionReferencesForUser(userId, {
    fromAccountId: payload.fromAccountId,
    toAccountId: resolvedToAccountId,
    categoryId,
  });
  if (!references.ok) {
    return {
      ok: false,
      code: 'invalid_transaction',
      message:
        references.reference === 'account'
          ? 'Account not found or not available for this user'
          : 'Category not found or not available for this user',
    };
  }

  // 7. Escritura
  try {
    const transaction = await db.transaction.create({
      data: {
        userId,
        type: payload.type,
        amount: numAmount,
        currency,
        fromAccountId: payload.fromAccountId,
        toAccountId: resolvedToAccountId,
        categoryId: categoryId || null,
        description: payload.description || '',
        occurredOn,
        tags: Array.isArray(payload.tags)
          ? payload.tags.join(',')
          : typeof payload.tags === 'string'
            ? payload.tags
            : '',
        importSource: 'api',
      },
      include: { category: true },
    });

    return {
      ok: true,
      id: transaction.id,
      type: transaction.type,
      amount: transaction.amount,
      currency: transaction.currency,
      description: transaction.description ?? '',
      date: toDateKey(transaction.occurredOn),
      category: transaction.category
        ? {
            name: transaction.category.name,
            nameEs: transaction.category.nameEs,
            icon: transaction.category.icon,
          }
        : null,
    };
  } catch {
    return {
      ok: false,
      code: 'internal_error',
      message: 'Could not create the transaction',
    };
  }
}
