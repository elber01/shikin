/**
 * Contratos y errores del servidor MCP (Fase 3 · spec §8.2).
 * ---------------------------------------------------------------------------
 * Cubre:
 * - El registro tiene **16** tools (8 de lectura + 8 de escritura) y los
 *   nombres no se repiten.
 * - El **permiso por tool**: 8 `read` + 8 `write`; una key sin `write` NO
 *   ejecuta una tool de escritura (código `forbidden`).
 * - El **vocabulario de transporte**: status + `data.error` snake_case.
 * - La **sanitización**: una excepción dentro del handler ⇒ `internal_error`
 *   **sin stack, sin SQL y sin ruta de fichero** (spec §4.3).
 * - Los **códigos de negocio** se devuelven **verbatim** del servicio.
 */

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  MCP_ERROR_HEADERS,
  MCP_ERROR_HTTP_STATUS,
  MCP_ERROR_JSONRPC_CODE,
  MCP_ERROR_MESSAGES,
  MCP_TRANSPORT_ERROR_CODES,
  McpRateLimitError,
  internalErrorResult,
  mcpErrorResponse,
  mcpToolErrorResult,
} from '@/lib/mcp/errors';
import {
  MCP_RATE_LIMIT_POLICY,
  apiKeyScope,
  mcpKeyScope,
} from '@/lib/services/rate-limit';
import {
  MCP_TOOLS,
  MCP_TOOL_NAMES,
  callMcpTool,
  findMcpTool,
  type McpTool,
  type McpToolContext,
  type McpToolOutcome,
} from '@/lib/mcp/tools';

const READ_CTX: McpToolContext = { userId: 'user-1', permissions: ['read'] };
const WRITE_CTX: McpToolContext = { userId: 'user-1', permissions: ['read', 'write'] };

/** Tool falsa: no toca la BD (para probar el dispatcher en aislamiento). */
function fakeTool(overrides: Partial<McpTool> = {}): McpTool {
  return {
    name: 'fake_tool',
    description: 'Herramienta de prueba.',
    permission: 'read',
    inputSchema: z.strictObject({}),
    outputSchema: z.strictObject({ success: z.literal(true) }),
    run: async () => ({ ok: true, value: { success: true } }),
    ...overrides,
  };
}

/** Texto del primer bloque de contenido de un resultado de tool. */
function firstText(result: { content: Array<{ type: string; text?: string }> }): string {
  const block = result.content[0];
  return block?.text ?? '';
}

describe('MCP — el registro de tools', () => {
  it('expone exactamente 16 tools (8 de lectura + 8 de escritura)', () => {
    expect(MCP_TOOLS).toHaveLength(16);
    expect(MCP_TOOLS.filter((tool) => tool.permission === 'read')).toHaveLength(8);
    expect(MCP_TOOLS.filter((tool) => tool.permission === 'write')).toHaveLength(8);
  });
  it('los nombres son únicos y son los del catálogo (biyección R11)', () => {
    expect(new Set(MCP_TOOL_NAMES).size).toBe(16);
    expect([...MCP_TOOL_NAMES].sort()).toEqual(
      [
        'alerts',
        'budget_progress',
        'create_account',
        'delete_account',
        'delete_transaction',
        'get_financial_summary',
        'get_fx_rates',
        'get_net_worth',
        'list_accounts',
        'list_categories',
        'list_transactions',
        'record_expense',
        'record_income',
        'record_transfer',
        'update_account',
        'update_transaction',
      ].sort()
    );
  });

  it('cada tool tiene descripción, permiso y schemas', () => {
    for (const tool of MCP_TOOLS) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(['read', 'write']).toContain(tool.permission);
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
    }
  });

  it('findMcpTool devuelve undefined para una tool inexistente', () => {
    expect(findMcpTool('no_existe')).toBeUndefined();
    expect(findMcpTool('list_accounts')?.permission).toBe('read');
  });
});

describe('MCP — permiso por tool (spec §6.2)', () => {
  it('una tool de escritura con key de sólo lectura ⇒ forbidden (y no ejecuta)', async () => {
    const run = vi.fn(async (): Promise<McpToolOutcome> => ({ ok: true, value: { success: true } }));
    const tool = fakeTool({ name: 'record_expense', permission: 'write', run });

    const result = await callMcpTool(tool, {}, READ_CTX);

    expect(result.isError).toBe(true);
    expect(firstText(result)).toMatch(/^forbidden: /);
    expect(run).not.toHaveBeenCalled();
  });

  it('una tool de lectura con key de lectura ⇒ se ejecuta', async () => {
    const tool = fakeTool();
    const result = await callMcpTool(tool, {}, READ_CTX);

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ success: true });
  });

  it('una tool de escritura con key read+write ⇒ se ejecuta', async () => {
    const tool = fakeTool({ permission: 'write' });
    const result = await callMcpTool(tool, {}, WRITE_CTX);

    expect(result.isError).toBeUndefined();
  });
});

describe('MCP — errores de negocio (spec §4.2)', () => {
  it('el código del servicio se devuelve verbatim, en una línea', async () => {
    const tool = fakeTool({
      run: async () => ({
        ok: false,
        code: 'invalid_amount',
        message: 'amount must be a positive number',
      }),
    });

    const result = await callMcpTool(tool, {}, READ_CTX);

    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe('invalid_amount: amount must be a positive number');
    expect(result.structuredContent).toBeUndefined();
  });

  it('un éxito NO lleva isError y sí structuredContent + texto legible', async () => {
    const tool = fakeTool({ run: async () => ({ ok: true, value: { success: true, count: 0 } }) });

    const result = await callMcpTool(tool, {}, READ_CTX);

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ success: true, count: 0 });
    expect(firstText(result)).toBe(JSON.stringify({ success: true, count: 0 }, null, 2));
  });
});

describe('MCP — hook `beforeTool` (transporte stdio, spec §2.6)', () => {
  it('se ejecuta ANTES del handler y puede abortar la tool', async () => {
    const order: string[] = [];
    const tool = fakeTool({
      run: async () => {
        order.push('run');
        return { ok: true, value: { success: true } };
      },
    });

    const ctx: McpToolContext = {
      ...READ_CTX,
      beforeTool: async () => {
        order.push('beforeTool');
      },
    };

    const result = await callMcpTool(tool, {}, ctx);

    expect(order).toEqual(['beforeTool', 'run']);
    expect(result.isError).toBeUndefined();
  });

  it('un `McpRateLimitError` ⇒ error de TOOL con su código (no internal_error)', async () => {
    const run = vi.fn(async (): Promise<McpToolOutcome> => ({ ok: true, value: { success: true } }));
    const tool = fakeTool({ name: 'record_expense', permission: 'write', run });

    const ctx: McpToolContext = {
      ...WRITE_CTX,
      beforeTool: async () => {
        throw new McpRateLimitError('rate_limited', 'Too many requests. Retry in 30 seconds.');
      },
    };

    const result = await callMcpTool(tool, {}, ctx);

    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe('rate_limited: Too many requests. Retry in 30 seconds.');
    expect(firstText(result)).not.toContain('internal_error');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('MCP — sanitización de excepciones (spec §4.3)', () => {  it('una excepción ⇒ internal_error SIN stack, SQL ni ruta de fichero', async () => {
    const tool = fakeTool({
      run: async () => {
        throw new Error('SQLITE_ERROR: no such table: Secret');
      },
    });
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await callMcpTool(tool, {}, READ_CTX);

    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe(
      'internal_error: The tool failed unexpectedly. No data was changed.'
    );
    expect(firstText(result)).not.toContain('SQLITE');
    expect(firstText(result)).not.toContain('no such table');
    expect(firstText(result)).not.toContain('.ts');
    // El error real se registra con el reportero saneado (scope `mcp`).
    expect(report).toHaveBeenCalled();
    const logged = JSON.stringify(report.mock.calls);
    expect(logged).toContain('"scope":"mcp"');
    expect(logged).not.toContain('SQLITE_ERROR: no such table: Secret');

    report.mockRestore();
  });

  it('el resultado interno no filtra el mensaje original', () => {
    const result = internalErrorResult();
    expect(firstText(result)).toBe(
      'internal_error: The tool failed unexpectedly. No data was changed.'
    );
  });
});

describe('MCP — vocabulario de transporte (spec §4.1)', () => {
  it('cada código tiene status, código JSON-RPC y mensaje', () => {
    for (const code of MCP_TRANSPORT_ERROR_CODES) {
      expect(MCP_ERROR_HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(MCP_ERROR_JSONRPC_CODE[code]).toBeLessThan(0);
      expect(MCP_ERROR_MESSAGES[code].length).toBeGreaterThan(0);
      expect(MCP_ERROR_HEADERS[code]).toBeDefined();
    }
  });

  it('los status del spec §4.1 son los exactos', () => {
    expect(MCP_ERROR_HTTP_STATUS.missing_api_key).toBe(401);
    expect(MCP_ERROR_HTTP_STATUS.invalid_api_key).toBe(401);
    expect(MCP_ERROR_HTTP_STATUS.forbidden).toBe(403);
    expect(MCP_ERROR_HTTP_STATUS.rate_limited).toBe(429);
    expect(MCP_ERROR_HTTP_STATUS.rate_limit_unavailable).toBe(503);
    expect(MCP_ERROR_HTTP_STATUS.method_not_allowed).toBe(405);
    expect(MCP_ERROR_HTTP_STATUS.invalid_json).toBe(400);
    expect(MCP_ERROR_HTTP_STATUS.invalid_request).toBe(400);
    expect(MCP_ERROR_HTTP_STATUS.unsupported_media_type).toBe(415);
    expect(MCP_ERROR_HTTP_STATUS.not_acceptable).toBe(406);
  });

  it('el envelope JSON-RPC lleva data.error snake_case', () => {
    const response = mcpErrorResponse('invalid_api_key');

    expect(response.status).toBe(401);
    expect(response.body.jsonrpc).toBe('2.0');
    expect(response.body.id).toBeNull();
    expect(response.body.error.code).toBe(-32001);
    expect(response.body.error.data.error).toBe('invalid_api_key');
    expect(response.headers['WWW-Authenticate']).toBe('Bearer realm="shikin-mcp"');
  });

  it('el 405 anuncia Allow: POST', () => {
    expect(mcpErrorResponse('method_not_allowed').headers.Allow).toBe('POST');
  });

  it('el 503 de rate limit anuncia Retry-After', () => {
    expect(mcpErrorResponse('rate_limit_unavailable').headers['Retry-After']).toBe('5');
  });

  it('el 429 admite las cabeceras del limitador', () => {
    const response = mcpErrorResponse('rate_limited', {
      headers: {
        'Retry-After': '12',
        'X-RateLimit-Limit': '60',
        'X-RateLimit-Remaining': '0',
      },
    });

    expect(response.status).toBe(429);
    expect(response.headers['Retry-After']).toBe('12');
    expect(response.headers['X-RateLimit-Limit']).toBe('60');
  });

  it('mcpToolErrorResult compone "<código>: <mensaje>"', () => {
    const result = mcpToolErrorResult('not_found', 'Expense not found');
    expect(result.isError).toBe(true);
    expect(firstText(result)).toBe('not_found: Expense not found');
  });
});

describe('MCP — schemas: forma, no reglas de negocio (spec §3.4)', () => {
  it('el inputSchema de `record_expense` acepta `amount: 0` (lo rechaza el SERVICIO)', () => {
    const tool = findMcpTool('record_expense');
    expect(tool).toBeDefined();
    const parsed = tool?.inputSchema.safeParse({ amount: 0, category: 'Comida' });
    expect(parsed?.success).toBe(true);
  });

  it('el inputSchema RECHAZA una clave desconocida (strict)', () => {
    const tool = findMcpTool('list_accounts');
    const parsed = tool?.inputSchema.safeParse({ userId: 'otro-usuario' });
    expect(parsed?.success).toBe(false);
  });

  it('el inputSchema de `update_transaction` exige `id` y `direction`', () => {
    const tool = findMcpTool('update_transaction');
    expect(tool?.inputSchema.safeParse({ id: 'x' }).success).toBe(false);
    expect(tool?.inputSchema.safeParse({ id: 'x', direction: 'expense' }).success).toBe(true);
  });

  it('el outputSchema de cada tool es estricto (rechaza una clave de más)', () => {
    for (const tool of MCP_TOOLS) {
      const parsed = tool.outputSchema.safeParse({ success: true, claveDeMas: 1 });
      expect(parsed.success, `${tool.name} no debería aceptar claves extra`).toBe(false);
    }
  });

  it('el outputSchema de cada tool declara `additionalProperties: false`', () => {
    // El SDK publica el `outputSchema` en modo `io: 'output'` (donde Zod
    // fuerza `additionalProperties: false` sea cual sea el objeto), así que
    // esta aserción mira el modo `io: 'input'`: es el que revela que el
    // schema Zod es realmente estricto (`z.strictObject`) y no `z.object`.
    for (const tool of MCP_TOOLS) {
      const json = z.toJSONSchema(tool.outputSchema, { io: 'input' }) as {
        additionalProperties?: boolean;
      };
      expect(json.additionalProperties, `${tool.name} outputSchema`).toBe(false);
    }
  });

  it('el outputSchema RECHAZA una clave extra sobre un payload VÁLIDO', () => {
    const tool = findMcpTool('list_accounts');
    const valid = { success: true, count: 0, accounts: [] };

    expect(tool?.outputSchema.safeParse(valid).success).toBe(true);
    expect(tool?.outputSchema.safeParse({ ...valid, claveDeMas: 1 }).success).toBe(false);
  });

  it('el outputSchema de `delete_account` exige `deleted: true` literal', () => {
    const tool = findMcpTool('delete_account');
    expect(tool?.outputSchema.safeParse({ success: true, id: 'x', deleted: true }).success).toBe(true);
    expect(tool?.outputSchema.safeParse({ success: true, id: 'x', deleted: false }).success).toBe(false);
  });
});

describe('MCP — cubeto de rate limit propio (spec §2.5)', () => {
  const RAW_KEY = 'fz_una_key_cruda_que_no_se_loguea';

  it('`mcpKeyScope` NUNCA contiene la key cruda', () => {
    const scope = mcpKeyScope('a'.repeat(64));
    expect(scope).toBe(`mcp:${'a'.repeat(64)}`);
    expect(scope).not.toContain(RAW_KEY);
  });

  it('el cubeto MCP es DISTINTO del cubeto REST (misma key, contadores separados)', () => {
    const hash = 'b'.repeat(64);
    expect(mcpKeyScope(hash)).toBe(`mcp:${hash}`);
    expect(apiKeyScope(hash)).toBe(`key:${hash}`);
    expect(mcpKeyScope(hash)).not.toBe(apiKeyScope(hash));
  });

  it('la política MCP es 60/min con ventana de 60 s', () => {
    expect(MCP_RATE_LIMIT_POLICY.limit).toBe(60);
    expect(MCP_RATE_LIMIT_POLICY.windowMs).toBe(60_000);
  });
});
