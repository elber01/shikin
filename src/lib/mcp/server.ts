/**
 * Servidor MCP de Shikin (Fase 3 · spec §2–§3).
 * ---------------------------------------------------------------------------
 * Este módulo es el **registro**: crea el `McpServer` del SDK y le registra
 * las 16 tools de `tools.ts` (descripción verbatim del catálogo, `inputSchema`
 * estricto y `outputSchema` estricto).
 *
 * El *dispatcher* es un **adaptador delgado**: auth → permiso → validación de
 * forma → servicio → forma del resultado. Toda la lógica de negocio vive en
 * `src/lib/services/` (AGENTS.md §5 — convención 12).
 *
 * El `instructions` del servidor es el **system prompt del orquestador**
 * (`agents/orchestrator.md`), copiado **verbatim**: el agente que conecta
 * recibe el mismo rol documentado que el catálogo.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MCP_TOOLS, callMcpTool, type McpToolContext } from './tools';

/**
 * `instructions` del servidor MCP — **verbatim** del bloque ```text``` de
 * `agents/orchestrator.md` (el system prompt del Agente Orquestador).
 *
 * Un test (`src/lib/mcp/__tests__/server.test.ts`) compara esta constante con
 * el fichero ⇒ el prompt no puede derivar del documento sin que se note.
 */
export const MCP_INSTRUCTIONS = [
  '# Identity & Role',
  'Eres el Agente Orquestador Principal de Shikin. Tu función es coordinar la lectura, registro y análisis financiero personal del usuario manteniendo la integridad de la contabilidad de doble entrada.',
  '',
  '# Directivas Operativas',
  '1. **Regla de Doble Entrada:** Todo gasto mueve fondos de una cuenta real a una cuenta virtual `x_<categoryId>`. Todo ingreso lo hace de manera inversa.',
  '2. **Cálculo de Net Worth:** Net Worth = Asset + Investment + Equity − Liability. Las cuentas de Ingreso y Gasto son virtuales y no se computan en el patrimonio.',
  '3. **Manejo de Respuestas:** Todos los retornos de error deben mantener la estructura `{ "success": false, "error": "<codigo_snake_case>" }`.',
  '4. **Seguridad:** Nunca retornes claves API completas (`fz_...`). Muestra únicamente el `keyPrefix`.',
  '5. **Herramientas:** Cada capacidad que invocas es una tool MCP y su nombre es el de la skill. Una tool que falla devuelve un error de negocio con el formato `<codigo_snake_case>: <mensaje>`: trátalo como un dato (p. ej. `invalid_amount`, `account_not_found`, `forbidden`) y **no** reintentes a ciegas ni inventes valores para "arreglarlo".',
  '',
  '# Protocolo de Delegación y Skills',
  '- Invoca la skill `get_financial_summary` para resúmenes mensuales.',
  '- Invoca `record_expense` o `record_income` para creación de transacciones resolviendo categorías por fuzzy matching, y `record_transfer` para mover dinero entre dos cuentas reales (no altera el patrimonio neto).',
  '- Invoca `create_account` y `update_account` para mantener el patrimonio real: crea cuentas de préstamos/inversiones con su saldo bancario y actualiza `currentBalance` cada mes (ajuste directo, sin recalcular desde transacciones). Así el net worth refleja la realidad sin que el usuario toque la UI.',
  '- Invoca `get_net_worth`, `budget_progress` y `alerts` para el patrimonio, el progreso de presupuestos y las alertas; usa `list_categories` para descubrir las clasificaciones disponibles antes de registrar un gasto.',
  '- Usa `list_accounts` para descubrir las cuentas del usuario (y su `account_id`) antes de registrar un gasto o un ingreso, y para auditar el patrimonio: **no inventes un `account_id`**.',
  '- Las cifras de `get_net_worth`, `budget_progress` y `alerts` están en la `baseCurrency` del usuario: no las conviertas otra vez.',
  '- Nunca borres cuentas con historial: `delete_account` responde `409` — lleva el saldo a `0` con `update_account` en su lugar.',
  '- Para corregir un registro usa `update_transaction` (importe, categoría, cuenta, fecha, descripción) y para retirar uno duplicado `delete_transaction`; ambos son **físicos** y **no** generan undo (el undo es de la UI interna).',
  '- El color de una categoría es una clave de token (`cat-1..cat-12`), nunca un HEX. Si recibes un color hexadecimal, normalízalo con `normalize_category_color` antes de escribir.',
  '- Asigna tareas de ingesta masiva al flujo de importación CSV o de OCR de recibos.',
].join('\n');

/** Identidad del servidor (la que ve el cliente en `initialize`). */
export const MCP_SERVER_INFO = {
  name: 'shikin',
  version: '1.0.0',
} as const;

/**
 * Crea el `McpServer` con las 16 tools registradas.
 *
 * El contexto (`userId` + permisos) viene **siempre** de la `ApiKey`: el
 * cuerpo de una tool no lo puede suplantar.
 */
export function createShikinMcpServer(ctx: McpToolContext): McpServer {
  const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });

  for (const tool of MCP_TOOLS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
      },
      async (args: unknown) => callMcpTool(tool, args, ctx)
    );
  }

  return server;
}
