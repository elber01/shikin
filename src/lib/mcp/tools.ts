/**
 * Registro de las **14 tools MCP** (Fase 3 · spec §3).
 * ---------------------------------------------------------------------------
 * Cada tool es una **fina capa** sobre la capa de servicios: el handler
 * traduce la entrada de la tool a la llamada del servicio y devuelve el
 * payload **byte-idéntico al de la API v1** (o el envelope propio de §3.3).
 * NO hay reglas de negocio aquí: las aplica `src/lib/services/` (doble
 * entrada, ownership, net worth, vocabulario de errores).
 *
 * REGLAS (spec §3.4):
 * - El `inputSchema` valida **forma**, no reglas de negocio (`amount` es un
 *   número, no "positivo"; las reglas las aplica el servicio ⇒ el código de
 *   error es el de REST).
 * - El `outputSchema` es **estricto**: el `structuredContent` debe casar
 *   EXACTAMENTE (el SDK valida y revienta al cliente si no).
 * - El `description` de cada tool es el texto **verbatim** del campo
 *   `Descripción:` de su skill en `skills.md` (regla **R11**).
 * - El `userId` sale SIEMPRE de la key (el body de una tool **no** lo
 *   acepta: los schemas son estrictos ⇒ `userId` es rechazado).
 */

import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { normalizeCategoryColor } from '@/lib/finzen/category-color';
import { parseMonthKey } from '@/lib/finzen/date-utils';
import { createAccountForUser, deleteAccountForUser, listAccountsForUser, updateAccountForUser } from '@/lib/services/accounts-service';
import { getAlertsForUser } from '@/lib/services/alerts-service';
import { getBudgetProgressForUser, getNetWorthForUser, getV1MonthlySummaryForUser } from '@/lib/services/analytics-service';
import { listCategoriesForUser } from '@/lib/services/categories-service';
import {
  deleteApiTransactionForUser,
  listTransactionsForUser,
  recordExpenseForUser,
  recordIncomeForUser,
  recordTransferForUser,
  updateExpenseForUser,
  updateIncomeForUser,
} from '@/lib/services/transactions-service';
import { getFxRates } from '@/lib/services/fx-service';
import { reportError } from '@/lib/finzen/error-report';
import { McpRateLimitError, internalErrorResult, mcpToolErrorResult } from './errors';
import {
  alertsInputSchema,
  alertsOutputSchema,
  budgetProgressInputSchema,
  budgetProgressOutputSchema,
  createAccountInputSchema,
  createAccountOutputSchema,
  deleteAccountInputSchema,
  deleteAccountOutputSchema,
  deleteTransactionInputSchema,
  deleteTransactionOutputSchema,
  getFinancialSummaryInputSchema,
  getFinancialSummaryOutputSchema,
  getFxRatesInputSchema,
  getFxRatesOutputSchema,
  getNetWorthInputSchema,
  getNetWorthOutputSchema,
  listAccountsInputSchema,
  listAccountsOutputSchema,
  listCategoriesInputSchema,
  listCategoriesOutputSchema,
  listTransactionsInputSchema,
  listTransactionsOutputSchema,
  recordExpenseOutputSchema,
  recordIncomeOutputSchema,
  recordTransactionInputSchema,
  recordTransferInputSchema,
  recordTransferOutputSchema,
  updateAccountInputSchema,
  updateAccountOutputSchema,
  updateTransactionInputSchema,
  updateTransactionOutputSchema,
} from './tool-contracts';

// ─────────────────────────────────────────────────────────────────────────────
// Tipos del contrato
// ─────────────────────────────────────────────────────────────────────────────

/** Permiso que exige una tool (spec §2.4): 7 de lectura, 7 de escritura. */
export type McpToolPermission = 'read' | 'write';

/** Contexto de una invocación: la identidad sale SIEMPRE de la `ApiKey`. */
export interface McpToolContext {
  /** `userId` del dueño de la key (jamás del body de la tool). */
  userId: string;
  /** Permisos de la key (`read`, `write`). */
  permissions: string[];
  /**
   * Hook ejecutado **antes** de cada tool (spec §2.6).
   *
   * En el transporte HTTP el cubeto `mcp:<sha256>` se consume una vez por
   * petición (en `authenticateMcpRequest`); en `stdio` no hay peticiones
   * HTTP ⇒ el cubeto se consume **por invocación de tool** con este hook.
   *
   * Si el hook lanza un `McpRateLimitError`, la tool responde con el
   * **mismo código snake_case** que usaría el transporte HTTP
   * (`rate_limited` / `rate_limit_unavailable`).
   */
  beforeTool?: () => Promise<void>;
}

/** Fallo de negocio de una tool: código snake_case + mensaje del servicio. */
export interface McpToolFailure {
  ok: false;
  code: string;
  message: string;
}

/** Resultado interno de un handler (éxito con payload o fallo tipado). */
export type McpToolOutcome = { ok: true; value: unknown } | McpToolFailure;

/**
 * Tool registrada (forma **erased**: el registro es heterogéneo y el tipo
 * concreto de cada tool vive en su `defineTool`).
 */
export interface McpTool {
  /** Nombre de la tool = nombre de la skill (regla R11). */
  readonly name: string;
  /** Descripción verbatim del catálogo (`skills.md`). */
  readonly description: string;
  /** Permiso exigido. */
  readonly permission: McpToolPermission;
  /** Schema de ENTRADA (forma, no reglas). */
  readonly inputSchema: z.ZodType;
  /** Schema de SALIDA (estricto). */
  readonly outputSchema: z.ZodType;
  /** Ejecuta la tool (parsea la entrada y llama al servicio). */
  readonly run: (rawArgs: unknown, ctx: McpToolContext) => Promise<McpToolOutcome>;
}

/**
 * Fábrica de tools: conserva el tipo de la entrada y del output **dentro**
 * de la definición (el `tsc` falla si el payload no casa con el
 * `outputSchema`) y borra los genéricos en el registro.
 */
export function defineTool<I extends z.ZodType, O extends z.ZodType>(def: {
  name: string;
  description: string;
  permission: McpToolPermission;
  inputSchema: I;
  outputSchema: O;
  handler: (
    args: z.output<I>,
    ctx: McpToolContext
  ) => Promise<{ ok: true; value: z.output<O> } | McpToolFailure>;
}): McpTool {
  return {
    name: def.name,
    description: def.description,
    permission: def.permission,
    inputSchema: def.inputSchema,
    outputSchema: def.outputSchema,
    run: async (rawArgs: unknown, ctx: McpToolContext): Promise<McpToolOutcome> => {
      const parsed = def.inputSchema.parse(rawArgs);
      return def.handler(parsed, ctx);
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de dominio
// ─────────────────────────────────────────────────────────────────────────────

/** `direction` válida para editar/borrar una transacción (spec §3.3.b/c). */
const TRANSACTION_DIRECTIONS = ['expense', 'income'] as const;
type TransactionDirection = (typeof TRANSACTION_DIRECTIONS)[number];

/** Normaliza la `direction` de la entrada ⇒ `invalid_direction` si no vale. */
function parseDirection(
  value: string
): { ok: true; direction: TransactionDirection } | McpToolFailure {
  if (value === 'expense' || value === 'income') {
    return { ok: true, direction: value };
  }
  return {
    ok: false,
    code: 'invalid_direction',
    message: "direction must be 'expense' or 'income'",
  };
}

/** Recorta el `limit` al rango de v1 (1..200, por defecto 50). */
function clampLimit(limit: number | undefined): number {
  const raw = limit ?? 50;
  if (!Number.isFinite(raw)) return 50;
  return Math.max(1, Math.min(200, Math.trunc(raw)));
}

/** Referencia del mes actual (`YYYY-MM`) — el default de `alerts`. */
function currentMonthKey(referenceDate: Date): string {
  return `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Las 14 tools
// ─────────────────────────────────────────────────────────────────────────────

/** 1. `list_accounts` — lectura. */
const listAccountsTool = defineTool({
  name: 'list_accounts',
  description:
    'Lista las cuentas del usuario (reales y virtuales) para que el agente pueda elegir `account_id` antes de registrar un gasto o un ingreso, o auditar el patrimonio. **Sin esta skill un agente puede crear una cuenta pero no descubrirla.**',
  permission: 'read',
  inputSchema: listAccountsInputSchema,
  outputSchema: listAccountsOutputSchema,
  handler: async (args, ctx) => {
    const accounts = await listAccountsForUser(ctx.userId, {
      type: args.type,
      currency: args.currency,
    });
    return { ok: true, value: { success: true as const, count: accounts.length, accounts } };
  },
});

/** 2. `list_categories` — lectura. */
const listCategoriesTool = defineTool({
  name: 'list_categories',
  description:
    'Lista las clasificaciones del usuario para que el agente sepa qué categorías existen antes de registrar un gasto o un ingreso.',
  permission: 'read',
  inputSchema: listCategoriesInputSchema,
  outputSchema: listCategoriesOutputSchema,
  handler: async (_args, ctx) => {
    const categories = await listCategoriesForUser(ctx.userId, { includeSystem: false });
    const list = categories.map((category) => ({
      id: category.id,
      name: category.name,
      nameEs: category.nameEs,
      nameEn: category.nameEn,
      icon: category.icon,
      color: normalizeCategoryColor(category.color),
      direction: category.direction,
      isSystem: category.isSystem,
    }));
    return { ok: true, value: { success: true as const, count: list.length, categories: list } };
  },
});

/** 3. `list_transactions` — lectura (envelope propio, spec §3.3.a). */
const listTransactionsTool = defineTool({
  name: 'list_transactions',
  description: 'Lista transacciones del usuario con filtros opcionales.',
  permission: 'read',
  inputSchema: listTransactionsInputSchema,
  outputSchema: listTransactionsOutputSchema,
  handler: async (args, ctx) => {
    const limit = clampLimit(args.limit);
    const direction = args.direction ?? 'both';
    const result = await listTransactionsForUser(ctx.userId, {
      mode: direction === 'both' ? 'both' : direction,
      limit,
      month: args.month ?? null,
    });
    const expenses = direction === 'income' ? [] : result.expenses;
    const incomes = direction === 'expense' ? [] : result.incomes;
    return {
      ok: true,
      value: { success: true as const, count: expenses.length + incomes.length, expenses, incomes },
    };
  },
});

/** 4. `get_financial_summary` — lectura (el mes es obligatorio). */
const getFinancialSummaryTool = defineTool({
  name: 'get_financial_summary',
  description:
    'Retorna totales de ingresos, gastos, net y desglose por categorías para un mes.',
  permission: 'read',
  inputSchema: getFinancialSummaryInputSchema,
  outputSchema: getFinancialSummaryOutputSchema,
  handler: async (args, ctx) => {
    const parsed = parseMonthKey(args.month);
    if (!parsed) {
      return {
        ok: false,
        code: 'invalid_month',
        message: 'month must use the YYYY-MM format (e.g. 2026-09)',
      };
    }
    const summary = await getV1MonthlySummaryForUser(ctx.userId, parsed.month);
    return {
      ok: true,
      value: {
        success: true as const,
        month: parsed.month,
        currency: summary.currency,
        expenses: summary.expenses,
        income: summary.income,
        net: summary.net,
      },
    };
  },
});

/** 5. `get_net_worth` — lectura. */
const getNetWorthTool = defineTool({
  name: 'get_net_worth',
  description: 'Calcula el patrimonio neto real del usuario.',
  permission: 'read',
  inputSchema: getNetWorthInputSchema,
  outputSchema: getNetWorthOutputSchema,
  handler: async (_args, ctx) => {
    const netWorth = await getNetWorthForUser(ctx.userId);
    return {
      ok: true,
      value: {
        success: true as const,
        currency: netWorth.currency,
        netWorth: netWorth.netWorth,
        assets: netWorth.assets,
        equity: netWorth.equity,
        liabilities: netWorth.liabilities,
      },
    };
  },
});

/** 6. `budget_progress` — lectura. */
const budgetProgressTool = defineTool({
  name: 'budget_progress',
  description:
    'Progreso por categoría contra el presupuesto (gastado vs planificado) en un periodo.',
  permission: 'read',
  inputSchema: budgetProgressInputSchema,
  outputSchema: budgetProgressOutputSchema,
  handler: async (args, ctx) => {
    let scope: { kind: 'month'; month: string } | { kind: 'budget_period'; now: Date };
    if (args.month) {
      const parsed = parseMonthKey(args.month);
      if (!parsed) {
        return {
          ok: false,
          code: 'invalid_month',
          message: 'month must use the YYYY-MM format (e.g. 2026-09)',
        };
      }
      scope = { kind: 'month', month: parsed.month };
    } else {
      scope = { kind: 'budget_period', now: new Date() };
    }

    const result = await getBudgetProgressForUser(ctx.userId, scope);
    return {
      ok: true,
      value: {
        success: true as const,
        currency: result.currency,
        period: result.period,
        count: result.items.length,
        budgetProgress: result.items,
      },
    };
  },
});

/** 7. `alerts` — lectura. */
const alertsTool = defineTool({
  name: 'alerts',
  description:
    'Alertas financieras derivadas del presupuesto, el gasto, el ahorro, el flujo de caja y las transacciones inusuales.',
  permission: 'read',
  inputSchema: alertsInputSchema,
  outputSchema: alertsOutputSchema,
  handler: async (args, ctx) => {
    const now = new Date();
    let referenceDate = now;
    if (args.month) {
      const parsed = parseMonthKey(args.month);
      if (!parsed) {
        return {
          ok: false,
          code: 'invalid_month',
          message: 'month must use the YYYY-MM format (e.g. 2026-09)',
        };
      }
      referenceDate = parsed.date;
    }

    const result = await getAlertsForUser(ctx.userId, {
      referenceDate,
      budgetScope: 'budget_period',
    });
    const alerts = result.alerts.map((alert) => ({
      id: alert.id,
      type: alert.type,
      severity: alert.severity,
      titleEs: alert.titleEs,
      titleEn: alert.titleEn,
      messageEs: alert.messageEs,
      messageEn: alert.messageEn,
      data: { ...alert.data },
    }));
    return {
      ok: true,
      value: {
        success: true as const,
        month: currentMonthKey(referenceDate),
        currency: result.currency,
        count: alerts.length,
        alerts,
      },
    };
  },
});

/** 8. `record_expense` — escritura (doble entrada: real → `x_<categoryId>`). */
const recordExpenseTool = defineTool({
  name: 'record_expense',
  description: 'Registra un nuevo gasto asociando cuenta real y categoría.',
  permission: 'write',
  inputSchema: recordTransactionInputSchema,
  outputSchema: recordExpenseOutputSchema,
  handler: async (args, ctx) => {
    const result = await recordExpenseForUser(ctx.userId, { ...args });
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return { ok: true, value: { success: true as const, id: result.id, expense: result.transaction } };
  },
});

/** 9. `record_income` — escritura (doble entrada: `x_<categoryId>` → real). */
const recordIncomeTool = defineTool({
  name: 'record_income',
  description: 'Registra un nuevo ingreso especificando la cuenta de destino.',
  permission: 'write',
  inputSchema: recordTransactionInputSchema,
  outputSchema: recordIncomeOutputSchema,
  handler: async (args, ctx) => {
    const result = await recordIncomeForUser(ctx.userId, { ...args });
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return { ok: true, value: { success: true as const, id: result.id, income: result.transaction } };
  },
});

/** 10. `update_transaction` — escritura (envelope propio, spec §3.3.b). */
const updateTransactionTool = defineTool({
  name: 'update_transaction',
  description:
    'Edita parcialmente un gasto o un ingreso ya registrado (importe, categoría, cuenta, fecha, descripción) — por ejemplo, corregir el importe de un recibo mal leído o mover un gasto a otra cuenta.',
  permission: 'write',
  inputSchema: updateTransactionInputSchema,
  outputSchema: updateTransactionOutputSchema,
  handler: async (args, ctx) => {
    const direction = parseDirection(args.direction);
    if (!direction.ok) return direction;

    const payload = {
      amount: args.amount,
      currency: args.currency,
      category: args.category,
      merchant: args.merchant,
      description: args.description,
      date: args.date,
      account_id: args.account_id,
      accountId: args.accountId,
      account: args.account,
    };

    const result =
      direction.direction === 'expense'
        ? await updateExpenseForUser(ctx.userId, args.id, payload)
        : await updateIncomeForUser(ctx.userId, args.id, payload);
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return {
      ok: true,
      value: { success: true as const, id: result.id, transaction: result.transaction },
    };
  },
});

/** 11. `delete_transaction` — escritura (borrado físico, sin undo). */
const deleteTransactionTool = defineTool({
  name: 'delete_transaction',
  description:
    'Borra un gasto o un ingreso del usuario (borrado físico) — por ejemplo, una transacción duplicada por una importación.',
  permission: 'write',
  inputSchema: deleteTransactionInputSchema,
  outputSchema: deleteTransactionOutputSchema,
  handler: async (args, ctx) => {
    const direction = parseDirection(args.direction);
    if (!direction.ok) return direction;

    const result = await deleteApiTransactionForUser(ctx.userId, args.id, direction.direction);
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return { ok: true, value: { success: true as const, id: result.id, deleted: true as const } };
  },
});

/** 12. `create_account` — escritura. */
const createAccountTool = defineTool({
  name: 'create_account',
  description:
    'Crea una cuenta real (activo o pasivo) para que el agente mantenga el net worth sin intervención humana (préstamos, inversiones).',
  permission: 'write',
  inputSchema: createAccountInputSchema,
  outputSchema: createAccountOutputSchema,
  handler: async (args, ctx) => {
    const result = await createAccountForUser(ctx.userId, {
      name: args.name,
      accountType: args.accountType,
      subType: args.subType,
      currency: args.currency,
      currentBalance: args.currentBalance,
      institution: args.institution,
      lastFour: args.lastFour,
    });
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return { ok: true, value: { success: true as const, account: result.account } };
  },
});

/** 13. `update_account` — escritura (ajuste directo del saldo). */
const updateAccountTool = defineTool({
  name: 'update_account',
  description:
    'Edita campos seguros de una cuenta. Caso de uso principal: actualizar el saldo real de un préstamo/inversión cada mes (viene del banco, no del flujo).',
  permission: 'write',
  inputSchema: updateAccountInputSchema,
  outputSchema: updateAccountOutputSchema,
  handler: async (args, ctx) => {
    const result = await updateAccountForUser(ctx.userId, args.id, {
      name: args.name,
      currentBalance: args.currentBalance,
      institution: args.institution,
      lastFour: args.lastFour,
      subType: args.subType,
    });
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return { ok: true, value: { success: true as const, account: result.account } };
  },
});

/** 14. `delete_account` — escritura (guard: sólo si no tiene historial). */
const deleteAccountTool = defineTool({
  name: 'delete_account',
  description: 'Borra una cuenta SOLO si no tiene historial; protege las transacciones.',
  permission: 'write',
  inputSchema: deleteAccountInputSchema,
  outputSchema: deleteAccountOutputSchema,
  handler: async (args, ctx) => {
    const result = await deleteAccountForUser(ctx.userId, args.id);
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return { ok: true, value: { success: true as const, id: result.id, deleted: true as const } };
  },
});

/**
 * 15. `record_transfer` — escritura (Vía 1 · Ola 3). Doble entrada real ↔ real
 * POR CONSTRUCCIÓN (el executor `recordTransferForUser` re-lee ambas cuentas
 * con el `userId` de la key): una transferencia **no** altera el net worth.
 * No hay ruta v1 de transferencia ⇒ envelope propio (`transfer`).
 */
const recordTransferTool = defineTool({
  name: 'record_transfer',
  description:
    'Registra una transferencia de dinero entre dos cuentas reales del usuario; no altera el patrimonio neto.',
  permission: 'write',
  inputSchema: recordTransferInputSchema,
  outputSchema: recordTransferOutputSchema,
  handler: async (args, ctx) => {
    const result = await recordTransferForUser(ctx.userId, {
      amount: args.amount,
      currency: args.currency,
      fromAccountId: args.fromAccountId,
      toAccountId: args.toAccountId,
      description: args.description,
      date: args.date,
    });
    if (!result.ok) return { ok: false, code: result.code, message: result.message };
    return {
      ok: true,
      value: { success: true as const, id: result.id, transfer: result.transaction },
    };
  },
});

/**
 * 16. `get_fx_rates` — lectura (Vía 1 · Ola 3). Tasas FX vigentes con caché en
 * BD (best-effort: un proveedor caído degrada `source`/`stale`, nunca lanza).
 * Las tasas son **globales** (no dependen del usuario); la `read` permission
 * de la key es la única puerta. Sin ruta v1 ⇒ envelope propio.
 */
const getFxRatesTool = defineTool({
  name: 'get_fx_rates',
  description:
    'Obtiene las tasas de cambio vigentes entre `USD|DOP|EUR|USDT|BTC` (unidades por 1 USD) desde la caché en BD, con renovación desde el proveedor externo solo si la caché del día no existe.',
  permission: 'read',
  inputSchema: getFxRatesInputSchema,
  outputSchema: getFxRatesOutputSchema,
  handler: async () => {
    const result = await getFxRates();
    return {
      ok: true,
      value: {
        success: true as const,
        date: result.date,
        rates: result.rates,
        fetchedAt: result.fetchedAt,
        source: result.source,
        stale: result.stale,
        cached: result.cached,
      },
    };
  },
});

/**
 * El registro de tools: **16** (8 de lectura + 8 de escritura), en el mismo
 * orden que la tabla de la spec (§3.2). Las #15-#16 (`record_transfer`,
 * `get_fx_rates`) las añadió la Vía 1 (extensión MCP sin tocar el contrato v1).
 */
export const MCP_TOOLS: readonly McpTool[] = [
  listAccountsTool,
  listCategoriesTool,
  listTransactionsTool,
  getFinancialSummaryTool,
  getNetWorthTool,
  budgetProgressTool,
  alertsTool,
  recordExpenseTool,
  recordIncomeTool,
  updateTransactionTool,
  deleteTransactionTool,
  createAccountTool,
  updateAccountTool,
  deleteAccountTool,
  recordTransferTool,
  getFxRatesTool,
];

/** Nombres de las tools (para tests y para el registro del servidor). */
export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOLS.map((tool) => tool.name);

/** Busca una tool por nombre (`undefined` si no existe). */
export function findMcpTool(name: string): McpTool | undefined {
  return MCP_TOOLS.find((tool) => tool.name === name);
}

/**
 * Invoca una tool y devuelve el resultado MCP.
 *
 * - **Permiso** (spec §6.2): se comprueba ANTES del handler ⇒ una tool de
 *   escritura con key de sólo lectura no escribe nada.
 * - **`try/catch` OBLIGATORIO** (spec §4.3): sin él, el SDK devuelve al
 *   agente el mensaje crudo de la excepción (p. ej. `SQLITE_ERROR: no such
 *   table: Secret`) ⇒ el MCP filtraría el esquema de la BD. El error real
 *   se registra con el reportero saneado (scope `mcp`).
 * - El `McpRateLimitError` del hook `beforeTool` (transporte `stdio`) se
 *   traduce a un error de **tool** con su código snake_case, no a
 *   `internal_error`: el límite no es un fallo inesperado.
 */
export async function callMcpTool(
  tool: McpTool,
  rawArgs: unknown,
  ctx: McpToolContext
): Promise<CallToolResult> {
  // 1. Permiso por tool.
  if (!ctx.permissions.includes(tool.permission)) {
    return mcpToolErrorResult(
      'forbidden',
      `This API key does not have ${tool.permission} permission`
    );
  }

  // 2. Handler (con sanitización de excepciones).
  try {
    await ctx.beforeTool?.();
    const outcome = await tool.run(rawArgs, ctx);
    if (!outcome.ok) {
      return mcpToolErrorResult(outcome.code, outcome.message);
    }
    const value = outcome.value as Record<string, unknown>;
    return {
      content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
      structuredContent: value,
    };
  } catch (error) {
    if (error instanceof McpRateLimitError) {
      return mcpToolErrorResult(error.code, error.message);
    }
    reportError('mcp', error);
    return internalErrorResult();
  }
}
