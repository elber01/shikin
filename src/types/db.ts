/**
 * DTOs DERIVADOS de `prisma/schema.prisma` (Fase 2 — convención 13, `SDD.md`
 * §5 regla (d)).
 *
 * ▸ Este fichero contiene **solo tipos** (`import type`) ⇒ nada de Prisma
 *   entra en el bundle del cliente: el store y las vistas los importan sin
 *   arrastrar el cliente de Prisma.
 * ▸ Los tipos se **DERIVAN** del cliente generado (`Prisma.XGetPayload`), no
 *   se escriben a mano ⇒ el drift store↔Prisma deja de ser posible por
 *   construcción.
 * ▸ `src/types/db.assert.ts` contiene las aserciones de COMPILACIÓN que
 *   hacen fallar `tsc --noEmit` cuando un DTO **escrito a mano** diverge del
 *   **conjunto de claves** de la fila (un cambio de tipo o de nullabilidad
 *   **no** las activa, y mientras los DTOs se deriven son tautológicas: el
 *   guard de deriva de schema es la lista de claves de
 *   `db-types.db.test.ts` + los tests R8/R9 — ver el docstring de ese
 *   fichero para el alcance exacto).
 *
 * **Política de estrechamiento (explícita):**
 * - Se estrechan SOLO `currency → CurrencyCode` y `type → TransactionType`
 *   (los dos campos que el dominio conoce como enums cerrados).
 * - NO se estrechan `accountType`, `direction` ni `subType`: los servicios los
 *   construyen desde el `String` de Prisma y estrecharlos obligaría a castear
 *   (y reintroduciría `as`).
 *
 * Verificación: `src/lib/services/__tests__/db-types.db.test.ts` (R8/R9).
 */

import type { Prisma } from '@prisma/client';
import type { CurrencyCode, TransactionType } from '@/lib/finzen/domain';

/**
 * Convierte un payload de Prisma en su forma JSON (lo que viaja por HTTP).
 *
 * - `Date` → string ISO (así lo serializa `NextResponse.json`).
 * - `bigint` → number (nunca se usa en estos payloads, pero el tipo es total).
 * - Los arrays y objetos se transforman **recursivamente**.
 */
export type Jsonify<T> = T extends Date
  ? string
  : T extends bigint
    ? number
    : T extends readonly (infer U)[]
      ? Jsonify<U>[]
      : T extends object
        ? { [K in keyof T]: Jsonify<T[K]> }
        : T;

// ─────────────────────────────────────────────────────────────────────────────
// CUENTAS
// ─────────────────────────────────────────────────────────────────────────────

/** Fila `Account` tal cual la devuelve Prisma (sin relaciones). */
export type AccountRow = Prisma.AccountGetPayload<Record<string, never>>;

/** DTO de cuenta para el cliente: la moneda es un enum cerrado. */
export type AccountDto = Omit<Jsonify<AccountRow>, 'currency'> & {
  currency: CurrencyCode;
};

// ─────────────────────────────────────────────────────────────────────────────
// CATEGORÍAS
// ─────────────────────────────────────────────────────────────────────────────

/** Fila `Category` tal cual la devuelve Prisma (sin relaciones). */
export type CategoryRow = Prisma.CategoryGetPayload<Record<string, never>>;

/** DTO de categoría para el cliente. */
export type CategoryDto = Jsonify<CategoryRow>;

// ─────────────────────────────────────────────────────────────────────────────
// TRANSACCIONES
// ─────────────────────────────────────────────────────────────────────────────

/** Fila `Transaction` con su categoría incluida (como la devuelve la ruta interna). */
export type TransactionRow = Prisma.TransactionGetPayload<{ include: { category: true } }>;

/**
 * DTO de transacción para el cliente.
 *
 * - `type` y `currency` se estrechan a los enums del dominio.
 * - `category` es **opcional**: el POST interno `/api/transactions` devuelve la
 *   fila SIN la categoría incluida (la ruta interna no la trae), mientras que
 *   el GET sí la trae.
 * - `userId` es **opcional**: la fila optimista que la UI inserta antes de
 *   que el servidor responde todavía no lo tiene (el servidor lo asigna).
 */
export type TransactionDto = Omit<
  Jsonify<TransactionRow>,
  'type' | 'currency' | 'category' | 'userId'
> & {
  type: TransactionType;
  currency: CurrencyCode;
  category?: CategoryDto | null;
  userId?: string;
};

// ─────────────────────────────────────────────────────────────────────────────
// PRESUPUESTOS
// ─────────────────────────────────────────────────────────────────────────────

/** Fila `Budget` con sus partidas (y la categoría de cada una). */
export type BudgetRow = Prisma.BudgetGetPayload<{
  include: { items: { include: { category: true } } };
}>;

/** Fila `BudgetItem` con su categoría. */
export type BudgetItemRow = BudgetRow['items'][number];

/**
 * DTO de partida de presupuesto.
 *
 * - `createdAt` es **opcional** porque la ruta interna
 *   `/api/budgets/[budgetId]/items` devuelve `BudgetItemPublic` **sin**
 *   `createdAt` (esa ruta no se cambia en esta fase).
 * - `category` es **opcional y nullable** por la misma razón (el service lo
 *   declara nullable); el resto de campos vienen del servidor.
 * - `currency` se **estrencha a `CurrencyCode`** (misma política que
 *   `AccountDto`/`TransactionDto`: `currency` es un enum cerrado del dominio;
 *   Ola 3 · F2). La frontera lo garantiza: `normalizeBudgetItem` aplica el
 *   fallback canónico `'USD'` y el servicio valida con `isCurrencyCode` antes
 *   de escribir.
 */
export type BudgetItemDto = Omit<
  Jsonify<BudgetItemRow>,
  'createdAt' | 'category' | 'currency'
> & {
  currency: CurrencyCode;
  createdAt?: string;
  category?: CategoryDto | null;
};

/** DTO de presupuesto: las partidas usan el DTO de partida (no la fila cruda). */
export type BudgetDto = Omit<Jsonify<BudgetRow>, 'items'> & {
  items: BudgetItemDto[];
};

// ─────────────────────────────────────────────────────────────────────────────
// INPUTS DEL CLIENTE (derivados de los DTOs — nunca escritos a mano)
// ─────────────────────────────────────────────────────────────────────────────

/** Alta de transacción desde la UI (los campos opcionales se omiten). */
export type TransactionInput = Pick<
  TransactionDto,
  'type' | 'amount' | 'currency' | 'fromAccountId' | 'toAccountId' | 'occurredOn'
> &
  // T1.3: `fitid` (OFX) es opcional en el alta — el dedup lo hace el servidor
  // por `(userId, fitid)`; las filas sin FITID no chocan (unique con NULOS).
  Partial<Pick<TransactionDto, 'categoryId' | 'description' | 'importSource' | 'fitid'>> & {
    /** El store acepta CSV (`string`) o lista (`string[]`). */
    tags?: string | string[];
  };

/** Edición parcial de una transacción (ausente = no tocar). */
export type TransactionPatch = Partial<Omit<TransactionInput, 'type'>> & {
  type?: TransactionType;
};

/** Alta de cuenta desde la UI. */
export type AccountInput = Pick<AccountDto, 'name'> &
  Partial<
    Pick<
      AccountDto,
      | 'accountType'
      | 'subType'
      | 'currency'
      | 'currentBalance'
      // Ola 3 · F3: saldo de apertura del ledger — SOLO la superficie interna
      // lo acepta (el PATCH v1 NO cambia; spec docs/specs/reconciliation.md).
      | 'openingBalance'
      | 'institution'
      | 'lastFour'
    >
  >;

/** Edición parcial de una cuenta (ausente = no tocar). */
export type AccountPatch = Partial<AccountInput>;

/** Alta/edición de categoría desde la UI. */
export type CategoryInput = Partial<
  Pick<CategoryDto, 'name' | 'nameEs' | 'nameEn' | 'icon' | 'color' | 'direction'>
>;

/** Edición parcial de una categoría (ausente = no tocar). */
export type CategoryPatch = CategoryInput;

/** Edición parcial de una partida de presupuesto (ausente = no tocar). */
export type BudgetItemPatch = Partial<
  Pick<BudgetItemDto, 'plannedAmount' | 'alertThresholdPct' | 'currency'>
>;

// ─────────────────────────────────────────────────────────────────────────────
// RECURRENTES (Ola 3 · F6 — spec `docs/specs/recurring.md`)
// ─────────────────────────────────────────────────────────────────────────────

/** Fila `RecurringRule` tal cual la devuelve Prisma (sin relaciones). */
export type RecurringRuleRow = Prisma.RecurringRuleGetPayload<Record<string, never>>;

/**
 * DTO de regla recurrente para el cliente: la fila plana (las referencias
 * viajan como ids —`categoryId`/`fromAccountId`/`toAccountId`— y la UI resuelve
 * los nombres desde el store, que ya carga categorías y cuentas propias).
 * `currency` se estrecha al enum cerrado del dominio (misma política que
 * `AccountDto`/`BudgetItemDto`); `type`/`frequency`/`status` quedan como
 * `string` (los guards del dominio viven en `src/lib/finzen/recurring.ts` y
 * la normalización los valida en la frontera).
 */
export type RecurringRuleDto = Omit<Jsonify<RecurringRuleRow>, 'currency'> & {
  currency: CurrencyCode;
};

/** Alta de regla recurrente desde la UI (campos opcionales se omiten). */
export interface RecurringRuleInput {
  name: string;
  /** `income` | `expense` | `transfer` (guard: `isRecurringType`). */
  type: string;
  amount: number;
  /** Default del servidor: `USD`. */
  currency?: string;
  categoryId?: string | null;
  fromAccountId?: string | null;
  toAccountId?: string | null;
  description?: string | null;
  /** `weekly|biweekly|monthly|quarterly|yearly` (guard: `isRecurrenceFrequency`). */
  frequency: string;
  /** Ancla del calendario `YYYY-MM-DD`. */
  anchorDate: string;
  /** Fin opcional `YYYY-MM-DD` (debe ser >= `anchorDate`). */
  endDate?: string | null;
}

/** Edición parcial de una regla recurrente (ausente = no tocar). */
export type RecurringRulePatch = Partial<RecurringRuleInput> & {
  /** `active` | `paused` — pausar conserva `nextRunAt` (spec §6 regla 6). */
  status?: string;
};
