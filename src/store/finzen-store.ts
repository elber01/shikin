'use client';

import { create } from 'zustand';
import { toast } from 'sonner';
import { FX_RATES, type Locale } from '@/lib/finzen/currency';
import { isCurrencyCode, type CurrencyCode } from '@/lib/finzen/domain';
import { buildDemoFixtures } from '@/lib/finzen/demo-fixtures';
import { translations } from '@/lib/finzen/i18n';
import {
  normalizeAccounts,
  normalizeBudgets,
  normalizeCategories,
  normalizeFxRates,
  normalizeRecurringRules,
  normalizeTransactions,
} from '@/lib/finzen/dto-normalize';
import type { ViewKey } from '@/lib/finzen/views';
import type {
  AccountUndoSnapshot,
  BudgetItemUndoSnapshot,
  CategoryUndoSnapshot,
  TransactionUndoSnapshot,
  UndoCommand,
  UndoDeletion,
  ImportBatchUndoSnapshot,
} from '@/lib/finzen/undo';
import type {
  AccountDto,
  AccountInput,
  AccountPatch,
  BudgetDto,
  BudgetItemDto,
  BudgetItemPatch,
  CategoryDto,
  CategoryInput,
  CategoryPatch,
  RecurringRuleDto,
  RecurringRuleInput,
  RecurringRulePatch,
  TransactionDto,
  TransactionInput,
  TransactionPatch,
} from '@/types/db';

// La fuente de verdad del union de vistas es `src/lib/finzen/views.ts`
// (convención 10-U2). Aquí solo se re-exporta para no romper los imports
// existentes (`@/store/finzen-store`).
export type { ViewKey } from '@/lib/finzen/views';

/** Tamaño de página para paginación de transacciones (Ola 3 · F4). */
const TRANSACTIONS_PAGE_LIMIT = 1000;

/**
 * El tipo de transacción es el enum canónico del dominio
 * (`src/lib/finzen/domain.ts`); se re-exporta para no romper los imports.
 */
export type { TransactionType } from '@/lib/finzen/domain';

// ─────────────────────────────────────────────────────────────────────────────
// Frontera de tipos cliente↔servidor (Fase 2 — convención 13)
// ─────────────────────────────────────────────────────────────────────────────
//
// Los tipos del store son ALIAS de los DTOs DERIVADOS de `prisma/schema.prisma`
// (`src/types/db.ts` → `Prisma.XGetPayload` + `Jsonify`). El drift
// store↔Prisma deja de ser posible por construcción: `src/types/db.assert.ts`
// hace fallar `tsc --noEmit` si el schema y los DTO divergen.
//
// Se re-exportan con los MISMOS nombres públicos para no romper los 28
// ficheros que importan desde `@/store/finzen-store`.
export type Category = CategoryDto;
export type Account = AccountDto;
export type Transaction = TransactionDto;
export type BudgetItem = BudgetItemDto;
export type Budget = BudgetDto;
export type RecurringRule = RecurringRuleDto;
export type {
  AccountInput,
  AccountPatch,
  BudgetItemPatch,
  CategoryInput,
  CategoryPatch,
  RecurringRuleInput,
  RecurringRulePatch,
  TransactionInput,
  TransactionPatch,
};

export interface UserPreferences {
  preferredLang?: Locale;
  baseCurrency?: CurrencyCode;
  theme?: 'light' | 'dark' | 'system';
}

export interface PendingUndo {
  id: string;
  command: UndoCommand;
  toastId: string | number;
  expiresAt: number;
  status: 'ready' | 'restoring';
}

/**
 * Metadatos de procedencia de las tasas FX (Ola 3 — spec
 * `docs/specs/fx-rates.md` §6 regla 5): toda tasa servida declara su fuente.
 * `fetchedAt: null` = todavía no se ha obtenido ningún dato (el fallback
 * estático `FX_RATES` no tiene fecha de actualización real — no se inventa).
 */
export interface FxMeta {
  fetchedAt: string | null;
  source: string;
  stale: boolean;
}

/**
 * Resumen de una pasada del motor de recurrencias (Ola 3 · F6). Espeja el
 * `RunDueSummary` del servicio (definido aquí para no arrastrar tipos de
 * servidor al bundle del cliente).
 */
export interface RecurringRunDueSummary {
  created: number;
  skipped: number;
  rulesProcessed: number;
  capped: number;
}

type NormalizedTransactionPatch = Omit<TransactionPatch, 'tags'> & { tags?: string };

interface FinZenState {
  // User settings
  locale: Locale;
  baseCurrency: CurrencyCode;
  themePref: 'light' | 'dark' | 'system';

  // Demo en vivo sin login (T2.3, ola 2 — Q3 opción A: fixtures en cliente,
  // escrituras bloqueadas, cero red). `startDemo`/`exitDemo` administran el
  // modo; `loadData` en demo carga fixtures (nunca fetch).
  demoMode: boolean;

  // UI state
  activeView: ViewKey;
  addSheetOpen: boolean;
  sidebarCollapsed: boolean;
  editingTransactionId: string | null;
  loading: boolean;
  /** Hubo al menos una carga completa exitosa (incluso con colecciones vacías). */
  hasLoaded: boolean;
  /** Error de carga inicial o refresco; nunca contiene texto crudo del servidor. */
  loadError: 'load_failed' | null;
  /** Command palette (⌘K / Ctrl+K) — UI pura, sin contrato de API. */
  commandPaletteOpen: boolean;
  /** Diálogo de ayuda de atajos — UI pura. */
  shortcutsDialogOpen: boolean;
  /** Único undo pendiente; solo vive en memoria. */
  pendingUndo: PendingUndo | null;

  // Server data
  transactions: Transaction[];
  accounts: Account[];
  categories: Category[];
  budget: Budget | null;

  // Ola 3 · F6 — reglas de transacciones recurrentes (spec
  // `docs/specs/recurring.md`). `loadData` las carga; el motor perezoso
  // (`runDueRecurring`) las refresca tras materializar vencimientos.
  recurring: RecurringRuleDto[];

  // Ola 3 · F4 — paginación real (spec `docs/specs/pagination.md`):
  // `transactions` contiene la PRIMERA página (limit 1000) y `loadMoreTransactions`
  // acumula las siguientes. `transactionsTotal` es el conteo en BD
  // (`/api/transactions/count`); `transactionsHasMore` es la bandera honesta
  // del botón «Cargar más»; `loadingMoreTransactions` cubre aria-busy/disable.
  transactionsTotal: number;
  transactionsHasMore: boolean;
  loadingMoreTransactions: boolean;

  // Ola 3 — tasas FX (caché en BD vía `/api/fx/rates`; fallback estático
  // `FX_RATES`). `loadData` las fetchea de forma tolerante: un fallo NUNCA
  // bloquea la carga (se conservan las tasas previas / estáticas).
  fxRates: Record<CurrencyCode, number>;
  fxMeta: FxMeta;

  // Actions
  setLocale: (l: Locale) => void;
  setBaseCurrency: (c: CurrencyCode) => void;
  setThemePref: (t: 'light' | 'dark' | 'system') => void;
  setActiveView: (v: ViewKey) => void;
  setAddSheetOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setEditingTransactionId: (id: string | null) => void;
  setLoading: (loading: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setShortcutsDialogOpen: (open: boolean) => void;
  setPendingUndo: (pendingUndo: PendingUndo | null) => void;

  // Demo (T2.3): entrar/salir del modo demo con fixtures.
  startDemo: () => void;
  exitDemo: () => void;

  // Data actions (server-synced)
  loadData: () => Promise<boolean>;
  /** Ola 3 · F4: pide la página siguiente y la ACUMULA dedupeando por id. */
  loadMoreTransactions: () => Promise<void>;
  addTransaction: (tx: TransactionInput) => Promise<Transaction>;
  updateTransaction: (id: string, patch: TransactionPatch) => Promise<void>;
  deleteTransaction: (id: string) => Promise<UndoDeletion<TransactionUndoSnapshot>>;
  addAccount: (account: AccountInput) => Promise<Account>;
  updateAccount: (id: string, patch: AccountPatch) => Promise<void>;
  deleteAccount: (id: string) => Promise<UndoDeletion<AccountUndoSnapshot>>;
  addBudgetItem: (item: {
    categoryId: string;
    plannedAmount: number;
    alertThresholdPct?: number;
    /** Ola 3 · F2: moneda del planificado (def del servidor: `USD`). */
    currency?: CurrencyCode;
  }) => Promise<void>;
  updateBudgetItem: (
    budgetId: string,
    itemId: string,
    patch: BudgetItemPatch
  ) => Promise<void>;
  deleteBudgetItem: (id: string) => Promise<UndoDeletion<BudgetItemUndoSnapshot>>;
  /** Ola 3 · F7: crea un presupuesto (con periodo opcional). */
  createBudget: (input: {
    name?: string;
    period?: string;
    startDate?: string;
    endDate?: string;
  }) => Promise<Budget>;
  /** Ola 3 · F7: edita nombre/periodo de un presupuesto existente. */
  updateBudget: (
    budgetId: string,
    patch: { name?: string; startDate?: string; endDate?: string }
  ) => Promise<void>;
  // Ola 3 · F6 — CRUD de reglas recurrentes (mutar ⇒ el servidor responde la
  // fila autoritativa; sin optimismo complejo) + motor perezoso.
  addRecurringRule: (input: RecurringRuleInput) => Promise<RecurringRuleDto>;
  updateRecurringRule: (id: string, patch: RecurringRulePatch) => Promise<void>;
  deleteRecurringRule: (id: string) => Promise<void>;
  /**
   * Motor perezoso: materializa los vencimientos atrasados (fire-and-forget
   * tras `loadData` y bajo demanda). Si materializó asientos (`created > 0`),
   * refresca transacciones + conteo en silencio; siempre refresca la lista de
   * reglas (cambiaron `nextRunAt`/`lastRunAt`/`status`). Best-effort: un fallo
   * NUNCA bloquea la carga de datos. Devuelve el resumen de la pasada (o
   * `null` en demo / fallo) para que la acción explícita dé feedback honesto.
   */
  runDueRecurring: () => Promise<RecurringRunDueSummary | null>;
  addCategory: (cat: CategoryInput) => Promise<Category>;
  updateCategory: (id: string, patch: CategoryPatch) => Promise<void>;
  deleteCategory: (id: string) => Promise<UndoDeletion<CategoryUndoSnapshot>>;
  issueImportBatchUndoReceipt: (
    snapshot: ImportBatchUndoSnapshot
  ) => Promise<string>;
  updatePreferences: (prefs: UserPreferences) => Promise<void>;
  resetStore: () => void;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Body de error que devuelve la API interna. */
interface ApiErrorBody {
  error?: string;
  message?: string;
  code?: string;
  transactionCount?: number;
}

/**
 * Error de API con el código snake_case del servidor y sus datos extra
 * (p. ej. el 409 `account_has_transactions` con el número de transacciones).
 * La UI decide qué mensaje mostrar según `code`, no según el texto del
 * servidor (que siempre viene en inglés).
 */
export class ApiError extends Error {
  readonly code?: string;
  readonly transactionCount?: number;

  constructor(message: string, code?: string, transactionCount?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.transactionCount = transactionCount;
  }
}

/**
 * Error de escritura bloqueada en modo demo (T2.3, ola 2 — Q3 opción A).
 * El `message` es el copy localizado de "solo lectura" (lo muestra el
 * `String(err)` de los catch de la UI como descripción).
 */
export class DemoModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DemoModeError';
  }
}

/**
 * Guard central de la demo (T2.3): en `demoMode` NINGÚN mutador toca el
 * estado ni la red — toast localizado DEDUPLICADO (mismo `id` de sonner:
 * N intentos = 1 toast, sin spam en importaciones de N filas) +
 * `DemoModeError`. Se llama al inicio de `apiFetch` (red cero) y de los
 * mutadores optimistas (antes de cualquier `set`, sin flicker).
 */
function assertNotDemoMode(): void {
  const state = useFinZenStore.getState();
  if (!state.demoMode) return;
  const message = translations[state.locale]['demo.readOnly'];
  toast.info(message, { id: 'demo-readonly' });
  throw new DemoModeError(message);
}

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  // T2.3: la demo NUNCA toca la red (guard defensivo de última línea).
  assertNotDemoMode();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });
  if (!res.ok) {
    const raw: unknown = await res.json().catch(() => ({}));
    const body: ApiErrorBody = isRecord(raw)
      ? {
          error: typeof raw.error === 'string' ? raw.error : undefined,
          message: typeof raw.message === 'string' ? raw.message : undefined,
          code: typeof raw.code === 'string' ? raw.code : undefined,
          transactionCount:
            typeof raw.transactionCount === 'number' ? raw.transactionCount : undefined,
        }
      : {};
    const inferredCode =
      body.error && /^[a-z0-9_]+$/.test(body.error) ? body.error : undefined;
    throw new ApiError(
      body.message || body.error || 'Request failed',
      body.code || inferredCode,
      body.transactionCount
    );
  }
  return (await res.json()) as T;
}

function isLocale(value: unknown): value is Locale {
  return value === 'es' || value === 'en';
}

function isTheme(value: unknown): value is 'light' | 'dark' | 'system' {
  return value === 'light' || value === 'dark' || value === 'system';
}

function normalizeTags(tags: string | string[] | undefined): string {
  if (Array.isArray(tags)) return tags.join(',');
  return tags ?? '';
}

interface MeResponse {
  preferredLang?: string;
  baseCurrency?: string;
  theme?: string;
}

interface DeleteEnvelope<T> {
  success: true;
  deleted: T;
  undoReceipt: string;
}

interface ImportBatchReceiptEnvelope {
  success: true;
  undoReceipt: string;
}

/** Payload de `GET /api/transactions/count` (Ola 3 · F4). */
interface TransactionsCountResponse {
  count: number;
}

export const useFinZenStore = create<FinZenState>((set, get) => ({
  // Settings
  locale: 'es',
  baseCurrency: 'USD',
  themePref: 'system',

  // Demo (T2.3)
  demoMode: false,

  // UI
  activeView: 'dashboard',
  addSheetOpen: false,
  sidebarCollapsed: false,
  editingTransactionId: null,
  // [UX] Empieza en true: cubre desde el primer render hasta que loadData
  // resuelve — evita el flash de "¡Bienvenido! $0.00" con datos existentes.
  loading: true,
  hasLoaded: false,
  loadError: null,
  commandPaletteOpen: false,
  shortcutsDialogOpen: false,
  pendingUndo: null,

  // Data
  transactions: [],
  accounts: [],
  categories: [],
  budget: null,

  // Ola 3 · F6 — recurrentes: arranca vacío (loadData lo carga).
  recurring: [],

  // Ola 3 · F4 — paginación: sin datos no hay total ni páginas pendientes.
  transactionsTotal: 0,
  transactionsHasMore: false,
  loadingMoreTransactions: false,

  // Ola 3 — tasas FX: arrancan con el fallback estático (sin fecha de
  // actualización real: `fetchedAt: null`, no se inventa).
  fxRates: { ...FX_RATES },
  fxMeta: { fetchedAt: null, source: 'static', stale: true },

  // UI Actions
  setLocale: (l) => set({ locale: l }),
  setBaseCurrency: (c) => set({ baseCurrency: c }),
  setThemePref: (t) => set({ themePref: t }),
  setActiveView: (v) => set({ activeView: v }),
  setAddSheetOpen: (open) => set({ addSheetOpen: open }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setEditingTransactionId: (id) => set({ editingTransactionId: id }),
  setLoading: (loading) => set({ loading }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setShortcutsDialogOpen: (open) => set({ shortcutsDialogOpen: open }),
  setPendingUndo: (pendingUndo) => set({ pendingUndo }),

  // ── Demo en vivo sin login (T2.3, ola 2 — Q3 opción A) ──
  // Fixtures EN CLIENTE: cero servidor, cero estado compartido, cero riesgo
  // de contaminación entre visitantes. Las escrituras están bloqueadas por
  // `assertNotDemoMode` (toast + DemoModeError). Recargar/cerrar la pestaña
  // reinicia la demo por diseño (estado efímero en memoria).
  startDemo: () => {
    if (get().demoMode) return;
    const fixtures = buildDemoFixtures();
    set({
      demoMode: true,
      transactions: fixtures.transactions,
      accounts: fixtures.accounts,
      categories: fixtures.categories,
      budget: fixtures.budget,
      // Ola 3 · F6: la demo no tiene reglas recurrentes (empty state honesto).
      recurring: [],
      // Ola 3 · F4: las fixtures están COMPLETAS en memoria — nada que paginar.
      transactionsTotal: fixtures.transactions.length,
      transactionsHasMore: false,
      loadingMoreTransactions: false,
      // Ola 3: la demo NUNCA fetchea tasas — siempre estáticas (sin fecha).
      fxRates: { ...FX_RATES },
      fxMeta: { fetchedAt: null, source: 'static', stale: true },
      loading: false,
      hasLoaded: true,
      loadError: null,
      pendingUndo: null,
    });
  },

  exitDemo: () => {
    if (!get().demoMode) return;
    const pending = get().pendingUndo;
    if (pending) toast.dismiss(pending.toastId);
    set({
      demoMode: false,
      transactions: [],
      accounts: [],
      categories: [],
      budget: null,
      recurring: [],
      transactionsTotal: 0,
      transactionsHasMore: false,
      loadingMoreTransactions: false,
      fxRates: { ...FX_RATES },
      fxMeta: { fetchedAt: null, source: 'static', stale: true },
      loading: true,
      hasLoaded: false,
      loadError: null,
      pendingUndo: null,
    });
  },

  // Load all data from API
  loadData: async () => {
    // T2.3: en modo demo loadData carga FIXTURES (cero fetch — la demo nunca
    // toca la red; el guard de `apiFetch` es la última línea de defensa).
    if (get().demoMode) {
      const fixtures = buildDemoFixtures();
      set({
        transactions: fixtures.transactions,
        accounts: fixtures.accounts,
        categories: fixtures.categories,
        budget: fixtures.budget,
        // Ola 3 · F6: la demo no tiene reglas recurrentes.
        recurring: [],
        // Ola 3: la demo nunca fetchea tasas FX — estáticas (sin fecha).
        fxRates: { ...FX_RATES },
        fxMeta: { fetchedAt: null, source: 'static', stale: true },
        loading: false,
        hasLoaded: true,
        loadError: null,
      });
      return true;
    }
    // Inicio/reintento: conserva tanto los datos como el histórico de éxito.
    // Así un refresco nunca sustituye datos válidos por un empty state.
    set({ loading: true, loadError: null });
    try {
      // El JSON de las rutas internas llega como `unknown`: se NORMALIZA con
      // los guards canónicos (`src/lib/finzen/domain.ts`) en vez de castear a
      // ciegas. Una `currency` inválida en BD cae a 'USD' (nunca `undefined`
      // ⇒ nunca `NaN` en `formatMoney`).
      const [
        rawAccounts,
        rawTransactions,
        rawCategories,
        rawBudgets,
        me,
        rawFx,
        rawCount,
        rawRecurring,
      ] = await Promise.all([
        apiFetch<unknown>('/api/accounts'),
        apiFetch<unknown>('/api/transactions'),
        apiFetch<unknown>('/api/categories'),
        apiFetch<unknown>('/api/budgets'),
        apiFetch<MeResponse>('/api/me'),
        // Ola 3 — tasas FX: best-effort. Un fallo (red, 4xx/5xx) NUNCA
        // bloquea `loadData`: se degradan a `null` y el estado conserva las
        // tasas previas / el fallback estático `FX_RATES`.
        apiFetch<unknown>('/api/fx/rates').catch(() => null),
        // Ola 3 · F4 — paginación: conteo total en PARALELO (misma sesión y
        // misma BD que las demás lecturas; un fallo falla la carga y conserva
        // los datos previos — mismo contrato de refresco que las colecciones,
        // nunca un «todo cargado» falso).
        apiFetch<TransactionsCountResponse>('/api/transactions/count'),
        // Ola 3 · F6 — reglas recurrentes (colección de primera clase: un
        // fallo falla la carga, igual que las demás colecciones).
        apiFetch<unknown>('/api/recurring'),
      ]);

      const accounts = normalizeAccounts(rawAccounts);
      const transactions = normalizeTransactions(rawTransactions);
      const categories = normalizeCategories(rawCategories);
      const budgets = normalizeBudgets(rawBudgets);
      const fx = normalizeFxRates(rawFx);
      const recurring = normalizeRecurringRules(rawRecurring);
      // El conteo se normaliza con guard (no se castea a ciegas): un payload
      // malformado cae al default honesto (total = cargadas, sin más páginas).
      const totalCount =
        typeof rawCount?.count === 'number' && Number.isFinite(rawCount.count) && rawCount.count >= 0
          ? Math.floor(rawCount.count)
          : transactions.items.length;

      // Log SANEADO: solo el número de filas descartadas (sin datos personales).
      //
      // ⚠️ El descarte es SILENCIOSO para el usuario: una fila inválida (p. ej.
      // una transacción con `type` fuera del dominio) **no entra en el estado**
      // y no produce toast, aviso ni error visible — solo este contador. Las
      // rutas internas `POST /api/transactions`, `PATCH /api/transactions/[id]`
      // y `POST /api/restore` no validan el `type` al escribir, así que pueden
      // persistir una fila que aquí se descarta (límite conocido; el root cause
      // queda fuera de la Fase 2 — ver `docs/specs/client-data-model.md` §6).
      const discarded =
        accounts.discarded +
        transactions.discarded +
        categories.discarded +
        budgets.discarded +
        recurring.discarded;
      if (discarded > 0) {
        console.warn('[finzen] Filas descartadas por formato inválido:', discarded);
      }

      set({
        accounts: accounts.items,
        transactions: transactions.items,
        categories: categories.items,
        budget: budgets.items[0] || null,
        // Ola 3 · F6 — reglas recurrentes (colección cargada en esta pasada).
        recurring: recurring.items,
        // Ola 3 · F4 — paginación: total exacto + bandera honesta de páginas
        // pendientes (nunca se afirma «todo cargado» con un count real que
        // diga lo contrario).
        transactionsTotal: totalCount,
        transactionsHasMore: totalCount > transactions.items.length,
        loadingMoreTransactions: false,
        locale: isLocale(me.preferredLang) ? me.preferredLang : 'es',
        baseCurrency: isCurrencyCode(me.baseCurrency) ? me.baseCurrency : 'USD',
        themePref: isTheme(me.theme) ? me.theme : 'system',
        // Ola 3 — tasas FX: solo se actualizan si el payload se normalizó;
        // si no, se conservan las previas (o el fallback estático).
        ...(fx
          ? {
              fxRates: fx.rates,
              fxMeta: {
                fetchedAt: fx.fetchedAt,
                source: fx.source,
                stale: fx.stale,
              },
            }
          : {}),
        loading: false,
        hasLoaded: true,
        loadError: null,
      });

      // Ola 3 · F6 — motor perezoso de recurrencias: fire-and-forget tras la
      // carga exitosa. Materializa los vencimientos atrasados; si creó
      // asientos, refresca transacciones en silencio. BEST-EFFORT: un fallo
      // nunca bloquea la carga (el propio `runDueRecurring` la traga).
      void get().runDueRecurring();

      return true;
    } catch (err) {
      console.error(
        'Failed to load data:',
        err instanceof Error ? err.name : 'UnknownError'
      );
      // No se toca ninguna colección: en un refresco fallido los datos previos
      // siguen siendo la versión válida que debe permanecer visible.
      set({ loading: false, loadError: 'load_failed' });
      return false;
    }
  },

  // Ola 3 · F4 — «Cargar más»: pide la página siguiente con offset = filas ya
  // cargadas y la ACUMULA (sin reemplazar). El dedupe por `id` es obligatorio:
  // una transacción creada entre páginas puede desplazar el offset y
  // re-entregar una fila ya cargada (límite documentado en la spec §6.4 —
  // offset, no cursor). El error se PROPAGA: la vista lo muestra como toast
  // (acción del usuario — 10-U3), nunca pantalla completa.
  loadMoreTransactions: async () => {
    // T2.3: la demo nunca toca la red (sus fixtures están completas).
    if (get().demoMode) return;
    const state = get();
    // Guardas honestas: sin total conocido no hay página siguiente que pedir
    // (y un doble click no encola dos fetches).
    if (state.loadingMoreTransactions) return;
    if (state.transactions.length >= state.transactionsTotal) return;

    set({ loadingMoreTransactions: true });
    try {
      const raw = await apiFetch<unknown>(
        `/api/transactions?offset=${state.transactions.length}&limit=${TRANSACTIONS_PAGE_LIMIT}`
      );
      const page = normalizeTransactions(raw);
      if (page.discarded > 0) {
        // Log SANEADO: solo el número de filas descartadas (sin datos personales).
        console.warn('[finzen] Filas descartadas por formato inválido:', page.discarded);
      }
      const seen = new Set(state.transactions.map((t) => t.id));
      const fresh = page.items.filter((t) => !seen.has(t.id));
      set((s) => ({
        transactions: [...s.transactions, ...fresh],
        loadingMoreTransactions: false,
      }));
    } catch (err) {
      set({ loadingMoreTransactions: false });
      throw err;
    }
  },

  // Transaction CRUD
  addTransaction: async (tx) => {
    // T2.3: demo = solo lectura. El guard va ANTES del optimistic set (sin
    // flicker de fila temporal) y lanza DemoModeError con toast dedupe.
    assertNotDemoMode();
    // Optimistic: add to local state immediately.
    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    const optimistic: Transaction = {
      id: tempId,
      type: tx.type,
      amount: tx.amount,
      currency: tx.currency,
      fromAccountId: tx.fromAccountId,
      toAccountId: tx.toAccountId,
      categoryId: tx.categoryId ?? null,
      description: tx.description ?? null,
      occurredOn: tx.occurredOn,
      tags: normalizeTags(tx.tags),
      importSource: tx.importSource ?? 'manual',
      // T1.3: FITID del OFX — la fila autoritativa del servidor lo trae;
      // la optimista refleja lo que el cliente envió (null si no hay).
      fitid: tx.fitid ?? null,
      // Ola 3 (schema): tasa FX guardada — la optimista no la conoce (la
      // escritura nunca fetchea la tasa); la fila autoritativa la trae.
      fxRateUsd: null,
      createdAt: now,
      updatedAt: now,
    };
    set((s) => ({ transactions: [optimistic, ...s.transactions] }));
    try {
      const created = await apiFetch<Transaction>('/api/transactions', {
        method: 'POST',
        body: JSON.stringify(tx),
      });
      // Replace temp with the authoritative server row.
      set((s) => ({
        transactions: s.transactions.map((t) => (t.id === tempId ? created : t)),
      }));
      return created;
    } catch (err) {
      // Rollback
      set((s) => ({ transactions: s.transactions.filter((t) => t.id !== tempId) }));
      throw err;
    }
  },

  updateTransaction: async (id, patch) => {
    // T2.3: demo = solo lectura (antes del optimistic set).
    assertNotDemoMode();
    const { tags, ...patchWithoutTags } = patch;
    const normalizedPatch: NormalizedTransactionPatch = {
      ...patchWithoutTags,
      ...(tags !== undefined ? { tags: normalizeTags(tags) } : {}),
    };
    // Optimistic: update local state immediately
    const prev = get().transactions.find((t) => t.id === id);
    if (prev) {
      set((s) => ({
        transactions: s.transactions.map((t) =>
          t.id === id ? { ...t, ...normalizedPatch } : t
        ),
      }));
    }
    try {
      const updated = await apiFetch<Transaction>(`/api/transactions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(normalizedPatch),
      });
      set((s) => ({
        transactions: s.transactions.map((t) => (t.id === id ? { ...t, ...updated } : t)),
      }));
    } catch (err) {
      // Rollback
      if (prev) {
        set((s) => ({ transactions: s.transactions.map((t) => (t.id === id ? prev : t)) }));
      }
      throw err;
    }
  },

  deleteTransaction: async (id) => {
    // T2.3: demo = solo lectura (antes del optimistic remove).
    assertNotDemoMode();
    // Optimistic: remove from local state immediately
    const prev = get().transactions.find((t) => t.id === id);
    set((s) => ({
      transactions: s.transactions.filter((t) => t.id !== id),
      editingTransactionId: s.editingTransactionId === id ? null : s.editingTransactionId,
    }));
    try {
      const result = await apiFetch<DeleteEnvelope<TransactionUndoSnapshot>>(
        `/api/transactions/${id}`,
        { method: 'DELETE' }
      );
      return {
        snapshot: result.deleted,
        undoReceipt: result.undoReceipt,
      };
    } catch (err) {
      // Rollback: re-add the transaction
      if (prev) {
        set((s) => ({ transactions: [prev, ...s.transactions] }));
      }
      throw err;
    }
  },

  // Account CRUD
  addAccount: async (account) => {
    const created = await apiFetch<Account>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(account),
    });
    set((s) => ({ accounts: [...s.accounts, created] }));
    return created;
  },

  updateAccount: async (id, patch) => {
    const updated = await apiFetch<Account>(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    set((s) => ({
      accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...updated } : a)),
    }));
  },

  deleteAccount: async (id) => {
    const result = await apiFetch<DeleteEnvelope<AccountUndoSnapshot>>(
      `/api/accounts/${id}`,
      { method: 'DELETE' }
    );
    set((s) => ({
      accounts: s.accounts.filter((a) => a.id !== id),
      transactions: s.transactions.filter(
        (t) => t.fromAccountId !== id && t.toAccountId !== id
      ),
    }));
    return {
      snapshot: result.deleted,
      undoReceipt: result.undoReceipt,
    };
  },

  // Budget CRUD (simplified — creates a budget with items if none exists)
  addBudgetItem: async (item) => {
    const state = get();
    if (!state.budget) {
      // Create a new budget first
      const now = new Date();
      const budget = await apiFetch<Budget>('/api/budgets', {
        method: 'POST',
        body: JSON.stringify({
          name: now.toLocaleString('en', { month: 'long', year: 'numeric' }),
          period: 'monthly',
          startDate: new Date(now.getFullYear(), now.getMonth(), 1).toISOString(),
          endDate: new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString(),
          items: [item],
        }),
      });
      set({ budget });
    } else {
      // Add a line to the EXISTING budget: it has to hit the server, otherwise
      // the line only lived in memory and vanished on the next reload.
      const created = await apiFetch<BudgetItem>(
        `/api/budgets/${state.budget.id}/items`,
        {
          method: 'POST',
          body: JSON.stringify({
            categoryId: item.categoryId,
            plannedAmount: Number(item.plannedAmount),
            alertThresholdPct: item.alertThresholdPct,
            // Ola 3 · F2: moneda del planificado (JSON.stringify omite `undefined`
            // ⇒ el servidor aplica el default `USD`).
            currency: item.currency,
          }),
        }
      );
      set((s) => ({
        budget: s.budget
          ? {
              ...s.budget,
              items: [...s.budget.items, created],
            }
          : null,
      }));
    }
  },

  deleteBudgetItem: async (id) => {
    const state = get();
    if (!state.budget) {
      throw new ApiError('Budget not found', 'not_found');
    }
    const result = await apiFetch<DeleteEnvelope<BudgetItemUndoSnapshot>>(
      `/api/budgets/${state.budget.id}/items/${id}`,
      { method: 'DELETE' }
    );
    set((s) => ({
      budget: s.budget
        ? {
            ...s.budget,
            items: s.budget.items.filter((i) => i.id !== id),
          }
        : null,
    }));
    return {
      snapshot: result.deleted,
      undoReceipt: result.undoReceipt,
    };
  },

  updateBudgetItem: async (budgetId, itemId, patch) => {
    await apiFetch<BudgetItem>(`/api/budgets/${budgetId}/items/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    set((s) => ({
      budget: s.budget
        ? {
            ...s.budget,
            items: s.budget.items.map((i) =>
              i.id === itemId ? { ...i, ...patch } : i
            ),
          }
        : null,
    }));
  },

  // Ola 3 · F7 — el presupuesto pasa a tener edición propia (nombre +
  // periodo multi-mes). La respuesta del servidor es la fila con sus items
  // (mismo shape que `POST /api/budgets`).
  createBudget: async (input) => {
    const budget = await apiFetch<Budget>('/api/budgets', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    set({ budget });
    return budget;
  },

  updateBudget: async (budgetId, patch) => {
    const updated = await apiFetch<Budget>(`/api/budgets/${budgetId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    set((s) => ({
      budget: s.budget && s.budget.id === budgetId ? updated : s.budget,
    }));
  },

  // ── Ola 3 · F6 — Reglas recurrentes (spec docs/specs/recurring.md) ──
  // Mutar ⇒ el servidor responde la fila autoritativa y se sustituye en el
  // estado (sin optimismo complejo). El motor perezoso se dispara tras
  // `loadData` y bajo demanda (`runDueRecurring`).
  addRecurringRule: async (input) => {
    assertNotDemoMode();
    const created = await apiFetch<RecurringRuleDto>('/api/recurring', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    set((s) => ({ recurring: [...s.recurring, created] }));
    return created;
  },

  updateRecurringRule: async (id, patch) => {
    assertNotDemoMode();
    const updated = await apiFetch<RecurringRuleDto>(`/api/recurring/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    set((s) => ({
      recurring: s.recurring.map((r) => (r.id === id ? updated : r)),
    }));
  },

  deleteRecurringRule: async (id) => {
    assertNotDemoMode();
    await apiFetch<{ success: true; id: string }>(`/api/recurring/${id}`, {
      method: 'DELETE',
    });
    set((s) => ({ recurring: s.recurring.filter((r) => r.id !== id) }));
  },

  // Motor perezoso: best-effort. Un fallo (red, 4xx/5xx) NUNCA propaga — la
  // carga de datos y la UI no dependen de que el motor responda. Devuelve el
  // resumen (o `null`) para el feedback de la acción explícita.
  runDueRecurring: async (): Promise<RecurringRunDueSummary | null> => {
    if (get().demoMode) return null; // T2.3: la demo nunca toca la red.
    try {
      const raw = await apiFetch<Partial<RecurringRunDueSummary> & { success?: boolean }>(
        '/api/recurring/run-due',
        { method: 'POST' }
      );
      const summary: RecurringRunDueSummary = {
        created: typeof raw.created === 'number' ? raw.created : 0,
        skipped: typeof raw.skipped === 'number' ? raw.skipped : 0,
        rulesProcessed: typeof raw.rulesProcessed === 'number' ? raw.rulesProcessed : 0,
        capped: typeof raw.capped === 'number' ? raw.capped : 0,
      };

      // El motor pudo haber movido `nextRunAt`/`lastRunAt`/`status`: se
      // refresca la lista de reglas SOLO si procesó alguna (si no, la lista
      // que trajo `loadData` sigue siendo la autoritativa — sin fetch extra).
      if (summary.rulesProcessed > 0) {
        const rawRules = await apiFetch<unknown>('/api/recurring');
        const rules = normalizeRecurringRules(rawRules);
        set({ recurring: rules.items });
      }

      // Si se materializaron asientos, se refrescan transacciones + conteo en
      // silencio (el usuario ve el historial llenarse sin recargar a mano).
      if (summary.created > 0) {
        const [rawTx, rawCount] = await Promise.all([
          apiFetch<unknown>('/api/transactions'),
          apiFetch<TransactionsCountResponse>('/api/transactions/count'),
        ]);
        const tx = normalizeTransactions(rawTx);
        const totalCount =
          typeof rawCount?.count === 'number' &&
          Number.isFinite(rawCount.count) &&
          rawCount.count >= 0
            ? Math.floor(rawCount.count)
            : tx.items.length;
        set({
          transactions: tx.items,
          transactionsTotal: totalCount,
          transactionsHasMore: totalCount > tx.items.length,
        });
      }
      return summary;
    } catch {
      // Best-effort por diseño: silencioso (la carga principal ya terminó).
      return null;
    }
  },

  // Category CRUD
  addCategory: async (cat) => {
    const created = await apiFetch<Category>('/api/categories', {
      method: 'POST',
      body: JSON.stringify(cat),
    });
    set((s) => ({ categories: [...s.categories, created] }));
    return created;
  },

  updateCategory: async (id, patch) => {
    const updated = await apiFetch<Category>(`/api/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    set((s) => ({
      categories: s.categories.map((c) => (c.id === id ? { ...c, ...updated } : c)),
    }));
  },

  deleteCategory: async (id) => {
    const result = await apiFetch<DeleteEnvelope<CategoryUndoSnapshot>>(
      `/api/categories/${id}`,
      { method: 'DELETE' }
    );
    set((s) => ({
      categories: s.categories.filter((c) => c.id !== id),
    }));
    return {
      snapshot: result.deleted,
      undoReceipt: result.undoReceipt,
    };
  },

  issueImportBatchUndoReceipt: async (snapshot) => {
    const result = await apiFetch<ImportBatchReceiptEnvelope>(
      '/api/undo/import-batch-receipt',
      {
        method: 'POST',
        body: JSON.stringify({ snapshot }),
      }
    );
    return result.undoReceipt;
  },

  // Update user preferences
  updatePreferences: async (prefs) => {
    await apiFetch<MeResponse>('/api/me', {
      method: 'PATCH',
      body: JSON.stringify(prefs),
    });
    if (prefs.preferredLang) set({ locale: prefs.preferredLang });
    if (prefs.baseCurrency) set({ baseCurrency: prefs.baseCurrency });
    if (prefs.theme) set({ themePref: prefs.theme });
  },

  // Reset store on logout — clears all user data from memory
  resetStore: () => {
    const pending = get().pendingUndo;
    if (pending) toast.dismiss(pending.toastId);

    set({
      transactions: [],
      accounts: [],
      categories: [],
      budget: null,
      recurring: [],
      fxRates: { ...FX_RATES },
      fxMeta: { fetchedAt: null, source: 'static', stale: true },
      activeView: 'dashboard',
      addSheetOpen: false,
      editingTransactionId: null,
      loading: true,
      hasLoaded: false,
      loadError: null,
      commandPaletteOpen: false,
      shortcutsDialogOpen: false,
      pendingUndo: null,
      // T2.3: el logout SIEMPRE sale del modo demo (la demo nunca arrastra
      // fixtures a la app real; belt-and-suspenders junto a exitDemo).
      demoMode: false,
      // Keep locale, baseCurrency, themePref — they'll be reloaded on next login
    });
  },
}));
