/**
 * MCP tool contracts — schemas **zod** de ENTRADA y SALIDA de las 14 tools.
 * ------------------------------------------------------------------
 * Fase 3 (convención 14 — SDD §5) · Spec canónica: `docs/specs/mcp-server.md`.
 *
 * REGLAS (spec §3.4):
 * 1. Los schemas de **entrada** validan **forma**, NO reglas de negocio:
 *    `amount` es un número (no "positivo"), `currency` es una cadena (la
 *    coerción a `DOP` la aplica el servicio, igual que en REST). Un
 *    `amount: 0` produce el `invalid_amount` **del servicio** (el mismo código
 *    que REST), no un error de validación de zod.
 * 2. Los schemas de **salida** son **estrictos** (`additionalProperties: false`,
 *    también en lo anidado): el `structuredContent` debe casar EXACTAMENTE ⇒
 *    una clave de más revienta al cliente (-32602).
 * 3. Las formas públicas se **derivan** de los servicios (`AccountPublic`,
 *    `ApiTransactionShape`, `ApiTransactionUpdateShape`,
 *    `ApiTransactionListItem`): las aserciones `Equals` del final hacen que
 *    `tsc` falle si un schema se separa del servicio (drift imposible).
 */

import { z } from 'zod';
import type { AccountPublic } from '@/lib/services/accounts-service';
import type {
  ApiTransactionListItem,
  ApiTransactionShape,
  ApiTransactionUpdateShape,
  ResolvedAccount,
} from '@/lib/services/transactions-service';

// ─────────────────────────────────────────────────────────────
// Formas públicas (reutilizadas de la capa de servicios)
// ─────────────────────────────────────────────────────────────

/** Cuenta resuelta (misma forma que en `transactions-service.ts`). */
export const resolvedAccountSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  currency: z.string(),
});

/** Cuenta pública (`AccountPublic` de `accounts-service.ts`). */
export const accountPublicSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  accountType: z.string(),
  subType: z.string().nullable(),
  currency: z.string(),
  currentBalance: z.number(),
  institution: z.string().nullable(),
  lastFour: z.string().nullable(),
});

/**
 * Categoría pública (la forma que devuelve `GET /api/v1/categories`).
 * `color` es siempre una **clave de token** (`cat-N`), nunca un HEX.
 */
export const categoryPublicSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  nameEs: z.string().nullable(),
  nameEn: z.string().nullable(),
  icon: z.string().nullable(),
  color: z.string(),
  direction: z.string(),
  isSystem: z.boolean(),
});

/** Forma del ALTA de un gasto/ingreso (`ApiTransactionShape`). */
export const apiTransactionShapeSchema = z.strictObject({
  id: z.string(),
  amount: z.number(),
  currency: z.string(),
  category: z.string().nullable(),
  merchant: z.string().nullable(),
  description: z.string().nullable(),
  date: z.string(),
  account: resolvedAccountSchema.nullable(),
  account_source: z.string().nullable(),
});

/**
 * Forma de la EDICIÓN y del LISTADO (`ApiTransactionUpdateShape` y
 * `ApiTransactionListItem`): el contrato v1 congelado NO lleva `merchant` ni
 * `account_source`.
 */
export const apiTransactionUpdateShapeSchema = z.strictObject({
  id: z.string(),
  amount: z.number(),
  currency: z.string(),
  category: z.string().nullable(),
  description: z.string().nullable(),
  date: z.string(),
  account: resolvedAccountSchema.nullable(),
});

/** Alias explícito del item de listado (misma forma que el de edición). */
export const apiTransactionListItemSchema = apiTransactionUpdateShapeSchema;

// ─────────────────────────────────────────────────────────────
// ENTRADAS — validan FORMA, no reglas de negocio
// ─────────────────────────────────────────────────────────────

/** `GET /api/v1/accounts` — filtros opcionales, NO validados (spec v1 §6). */
export const listAccountsInputSchema = z.strictObject({
  type: z.string().optional(),
  currency: z.string().optional(),
});

/** `GET /api/v1/categories` — sin parámetros. */
export const listCategoriesInputSchema = z.strictObject({});

/**
 * `list_transactions` — una tool para ambos sentidos.
 * `direction` decide el conjunto; `limit` se recorta a 1..200 (como v1).
 */
export const listTransactionsInputSchema = z.strictObject({
  direction: z.enum(['expense', 'income', 'both']).optional(),
  limit: z.number().optional(),
  month: z.string().optional(),
});

/** `GET /api/v1/summary` — el mes es OBLIGATORIO (formato: lo valida el servicio). */
export const getFinancialSummaryInputSchema = z.strictObject({
  month: z.string(),
});

/** `GET /api/v1/net-worth` — sin parámetros. */
export const getNetWorthInputSchema = z.strictObject({});

/** `GET /api/v1/budget-progress` — mes opcional. */
export const budgetProgressInputSchema = z.strictObject({
  month: z.string().optional(),
});

/** `GET /api/v1/alerts` — mes opcional. */
export const alertsInputSchema = z.strictObject({
  month: z.string().optional(),
});

/**
 * `record_expense` / `record_income` — los alias de cuenta los acepta el
 * servicio con la prioridad `account_id` > `accountId` > `account` > default.
 */
export const recordTransactionInputSchema = z.strictObject({
  amount: z.number(),
  currency: z.string().optional(),
  category: z.string(),
  merchant: z.string().optional(),
  description: z.string().optional(),
  date: z.string().optional(),
  account_id: z.string().optional(),
  accountId: z.string().optional(),
  account: z.string().optional(),
});

/**
 * `record_transfer` — mover dinero entre dos cuentas REALES (Vía 1 · Ola 3).
 *
 * El schema valida **forma**, no reglas: `amount` es un número (el servicio
 * exige `> 0`) y las cuentas son cadenas opcionales. `fromAccountId` /
 * `toAccountId` son **semánticamente obligatorias** pero opcionales en forma a
 * propósito: así su ausencia la resuelve el **servicio** con un
 * `account_not_found` descriptivo ("A transfer requires both…") en vez de un
 * error de validación genérico (mismo criterio que `record_expense`: el
 * servicio es la autoridad de las reglas). Una cuenta virtual (`x_<cat>`) o
 * ajena también la rechaza el servicio (`account_not_found`).
 */
export const recordTransferInputSchema = z.strictObject({
  amount: z.number(),
  currency: z.string().optional(),
  fromAccountId: z.string().optional(),
  toAccountId: z.string().optional(),
  description: z.string().optional(),
  date: z.string().optional(),
});

/** `get_fx_rates` — sin parámetros (tasas globales; la identidad sale de la key). */
export const getFxRatesInputSchema = z.strictObject({});

/**
 * `update_transaction` — la `direction` viaja en la ENTRADA (en v1 la fijaba
 * la ruta). El **valor** del enum lo valida la tool (`invalid_direction`,
 * código propio del MCP); el schema solo exige que sea una cadena.
 */
export const updateTransactionInputSchema = z.strictObject({
  id: z.string(),
  direction: z.string().describe("'expense' | 'income'"),
  amount: z.number().optional(),
  currency: z.string().optional(),
  category: z.string().optional(),
  merchant: z.string().optional(),
  description: z.string().optional(),
  date: z.string().optional(),
  account_id: z.string().optional(),
  accountId: z.string().optional(),
  account: z.string().optional(),
});

/** `delete_transaction` — id + dirección (mismo criterio que la edición). */
export const deleteTransactionInputSchema = z.strictObject({
  id: z.string(),
  direction: z.string().describe("'expense' | 'income'"),
});

/** `POST /api/v1/accounts` — `name` es lo único obligatorio. */
export const createAccountInputSchema = z.strictObject({
  name: z.string(),
  accountType: z.string().optional(),
  subType: z.string().nullable().optional(),
  currency: z.string().optional(),
  currentBalance: z.number().optional(),
  institution: z.string().nullable().optional(),
  lastFour: z.string().nullable().optional(),
});

/** `PATCH /api/v1/accounts/:id` — `currency` y `accountType` NO son editables. */
export const updateAccountInputSchema = z.strictObject({
  id: z.string(),
  name: z.string().optional(),
  currentBalance: z.number().optional(),
  institution: z.string().nullable().optional(),
  lastFour: z.string().nullable().optional(),
  subType: z.string().nullable().optional(),
});

/** `DELETE /api/v1/accounts/:id` — sólo el id. */
export const deleteAccountInputSchema = z.strictObject({
  id: z.string(),
});

// ─────────────────────────────────────────────────────────────
// SALIDAS — estrictas y byte-idénticas a v1 (salvo los 3 envelopes)
// ─────────────────────────────────────────────────────────────

/** `GET /api/v1/accounts` — idéntico a v1. */
export const listAccountsOutputSchema = z.strictObject({
  success: z.literal(true),
  count: z.number(),
  accounts: z.array(accountPublicSchema),
});

/** `GET /api/v1/categories` — idéntico a v1. */
export const listCategoriesOutputSchema = z.strictObject({
  success: z.literal(true),
  count: z.number(),
  categories: z.array(categoryPublicSchema),
});

/**
 * `list_transactions` — ENVELOPE PROPIO (spec §3.3.a): una tool para ambos
 * sentidos; el array no pedido viene **vacío** (nunca `null`).
 */
export const listTransactionsOutputSchema = z.strictObject({
  success: z.literal(true),
  count: z.number(),
  expenses: z.array(apiTransactionListItemSchema),
  incomes: z.array(apiTransactionListItemSchema),
});

/** `GET /api/v1/summary` — idéntico a v1. */
export const getFinancialSummaryOutputSchema = z.strictObject({
  success: z.literal(true),
  month: z.string(),
  currency: z.string(),
  expenses: z.strictObject({
    total: z.number(),
    count: z.number(),
    byCategory: z.array(
      z.strictObject({
        category: z.string(),
        total: z.number(),
        count: z.number(),
      })
    ),
  }),
  income: z.strictObject({
    total: z.number(),
    count: z.number(),
    byCategory: z.array(
      z.strictObject({
        category: z.string(),
        total: z.number(),
        count: z.number(),
      })
    ),
  }),
  net: z.number(),
});

/** `GET /api/v1/net-worth` — idéntico a v1. */
export const getNetWorthOutputSchema = z.strictObject({
  success: z.literal(true),
  currency: z.string(),
  netWorth: z.number(),
  assets: z.number(),
  equity: z.number(),
  liabilities: z.number(),
});

/** `GET /api/v1/budget-progress` — idéntico a v1. */
export const budgetProgressOutputSchema = z.strictObject({
  success: z.literal(true),
  currency: z.string(),
  period: z.strictObject({
    from: z.string(),
    to: z.string(),
    scope: z.enum(['month', 'budget_period']),
  }),
  count: z.number(),
  budgetProgress: z.array(
    z.strictObject({
      category: z.string(),
      categoryEs: z.string(),
      icon: z.string(),
      planned: z.number(),
      spent: z.number(),
      remaining: z.number(),
      pct: z.number(),
      threshold: z.number(),
    })
  ),
});

/** `GET /api/v1/alerts` — idéntico a v1 (`data` se tipa laxo: depende de la regla). */
export const alertsOutputSchema = z.strictObject({
  success: z.literal(true),
  month: z.string(),
  currency: z.string(),
  count: z.number(),
  alerts: z.array(
    z.strictObject({
      id: z.string(),
      type: z.enum([
        'budget_threshold',
        'expense_spike',
        'savings_suggestion',
        'cash_flow_forecast',
        'unusual_transaction',
      ]),
      severity: z.enum(['info', 'warning', 'critical']),
      titleEs: z.string(),
      titleEn: z.string(),
      messageEs: z.string(),
      messageEn: z.string(),
      data: z.record(z.string(), z.unknown()),
    })
  ),
});

/** `POST /api/v1/expenses` — idéntico a v1. */
export const recordExpenseOutputSchema = z.strictObject({
  success: z.literal(true),
  id: z.string(),
  expense: apiTransactionShapeSchema,
});

/** `POST /api/v1/incomes` — idéntico a v1. */
export const recordIncomeOutputSchema = z.strictObject({
  success: z.literal(true),
  id: z.string(),
  income: apiTransactionShapeSchema,
});

/**
 * `record_transfer` — ENVELOPE PROPIO (Vía 1 · Ola 3): la clave es `transfer`
 * (no `expense`/`income`) porque no existe ruta v1 de transferencia. El shape
 * del objeto es el mismo ALTA de gasto/ingreso (`ApiTransactionShape`): la
 * transferencia proyecta la cuenta ORIGEN como `account` (las dos cuentas son
 * reales; `category`/`merchant` vienen `null`).
 */
export const recordTransferOutputSchema = z.strictObject({
  success: z.literal(true),
  id: z.string(),
  transfer: apiTransactionShapeSchema,
});

/**
 * `get_fx_rates` — ENVELOPE PROPIO (Vía 1 · Ola 3): las tasas FX son una ruta
 * **interna** (`GET /api/fx/rates`, sesión), no v1 ⇒ esta tool usa un envelope
 * propio. `rates` es el mapa moneda → unidades por 1 USD
 * (`Record<CurrencyCode, number>`; se tipa laxo `Record<string, number>` para
 * no hardcodear las 5 monedas en el schema). `source`/`stale`/`cached` hacen
 * visible la procedencia honesta del dato (best-effort: nunca 5xx).
 */
export const getFxRatesOutputSchema = z.strictObject({
  success: z.literal(true),
  date: z.string(),
  rates: z.record(z.string(), z.number()),
  fetchedAt: z.string(),
  source: z.enum(['er_api', 'coingecko', 'static']),
  stale: z.boolean(),
  cached: z.boolean(),
});

/**
 * `update_transaction` — ENVELOPE PROPIO (spec §3.3.b): la clave es
 * `transaction` (no `expense`/`income`) porque la tool es única y la
 * dirección viaja en la entrada.
 */
export const updateTransactionOutputSchema = z.strictObject({
  success: z.literal(true),
  id: z.string(),
  transaction: apiTransactionUpdateShapeSchema,
});

/** `DELETE /api/v1/expenses|incomes/:id` — idéntico a v1. */
export const deleteTransactionOutputSchema = z.strictObject({
  success: z.literal(true),
  id: z.string(),
  deleted: z.literal(true),
});

/** `POST /api/v1/accounts` — idéntico a v1. */
export const createAccountOutputSchema = z.strictObject({
  success: z.literal(true),
  account: accountPublicSchema,
});

/** `PATCH /api/v1/accounts/:id` — idéntico a v1. */
export const updateAccountOutputSchema = z.strictObject({
  success: z.literal(true),
  account: accountPublicSchema,
});

/** `DELETE /api/v1/accounts/:id` — idéntico a v1. */
export const deleteAccountOutputSchema = z.strictObject({
  success: z.literal(true),
  id: z.string(),
  deleted: z.literal(true),
});

// ─────────────────────────────────────────────────────────────
// Tipos inferidos (el tipo del resultado sale del schema)
// ─────────────────────────────────────────────────────────────

export type ResolvedAccountShape = z.infer<typeof resolvedAccountSchema>;
export type AccountPublicShape = z.infer<typeof accountPublicSchema>;
export type CategoryPublicShape = z.infer<typeof categoryPublicSchema>;
export type ApiTransactionShapeOutput = z.infer<typeof apiTransactionShapeSchema>;
export type ApiTransactionUpdateShapeOutput = z.infer<typeof apiTransactionUpdateShapeSchema>;

export type ListAccountsOutput = z.infer<typeof listAccountsOutputSchema>;
export type ListCategoriesOutput = z.infer<typeof listCategoriesOutputSchema>;
export type ListTransactionsOutput = z.infer<typeof listTransactionsOutputSchema>;
export type GetFinancialSummaryOutput = z.infer<typeof getFinancialSummaryOutputSchema>;
export type GetNetWorthOutput = z.infer<typeof getNetWorthOutputSchema>;
export type BudgetProgressOutput = z.infer<typeof budgetProgressOutputSchema>;
export type AlertsOutput = z.infer<typeof alertsOutputSchema>;
export type RecordExpenseOutput = z.infer<typeof recordExpenseOutputSchema>;
export type RecordIncomeOutput = z.infer<typeof recordIncomeOutputSchema>;
export type RecordTransferOutput = z.infer<typeof recordTransferOutputSchema>;
export type GetFxRatesOutput = z.infer<typeof getFxRatesOutputSchema>;
export type UpdateTransactionOutput = z.infer<typeof updateTransactionOutputSchema>;
export type DeleteTransactionOutput = z.infer<typeof deleteTransactionOutputSchema>;
export type CreateAccountOutput = z.infer<typeof createAccountOutputSchema>;
export type UpdateAccountOutput = z.infer<typeof updateAccountOutputSchema>;
export type DeleteAccountOutput = z.infer<typeof deleteAccountOutputSchema>;

// ─────────────────────────────────────────────────────────────
// Anti-drift: los schemas NO pueden separarse de los servicios
// ─────────────────────────────────────────────────────────────

/** `true` si ambos tipos son idénticos (structural). */
export type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Aserción de compilación: falla el `tsc` si la condición no es `true`. */
export type Assert<T extends true> = T;

export type AccountPublicMatchesSchema = Assert<
  Equals<AccountPublic, z.infer<typeof accountPublicSchema>>
>;
export type ResolvedAccountMatchesSchema = Assert<
  Equals<ResolvedAccount, z.infer<typeof resolvedAccountSchema>>
>;
export type ApiTransactionShapeMatchesSchema = Assert<
  Equals<ApiTransactionShape, z.infer<typeof apiTransactionShapeSchema>>
>;
export type ApiTransactionUpdateShapeMatchesSchema = Assert<
  Equals<ApiTransactionUpdateShape, z.infer<typeof apiTransactionUpdateShapeSchema>>
>;
export type ApiTransactionListItemMatchesSchema = Assert<
  Equals<ApiTransactionListItem, z.infer<typeof apiTransactionListItemSchema>>
>;
