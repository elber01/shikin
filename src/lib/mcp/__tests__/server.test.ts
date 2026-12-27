/**
 * Integración del servidor MCP sobre el transporte *in-memory* (spec §8.2).
 * ---------------------------------------------------------------------------
 * Usa el **cliente oficial del SDK** contra el servidor real de Shikin:
 *
 * - `tools/list` ⇒ **14** tools con los nombres EXACTOS, las descripciones
 *   EXACTAS (regla R11) y `inputSchema` + `outputSchema` estrictos.
 * - `tools/call` de **las 14** ⇒ el `structuredContent` **valida** contra el
 *   `outputSchema` (lo valida el propio cliente del SDK: si no casara,
 *   `callTool` lanzaría `-32602`).
 *
 * La BD es la **temporal** de `tests/global-setup.ts` (nunca `db/custom.db`,
 * nunca Turso).
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { db } from '@/lib/db';
import { MCP_INSTRUCTIONS, MCP_SERVER_INFO, createShikinMcpServer } from '@/lib/mcp/server';
import { MCP_TOOLS } from '@/lib/mcp/tools';

// Los ids deben parecer un cuid (20+ alfanuméricos): el resolver de cuentas
// de v1 (`resolveAccount`) sólo busca por id si el valor tiene esa forma.
const USER_ID = 'mcpusertest0000000001';
const ACCOUNT_ID = 'mcpaccounttest0000000001';

let client: Client;
let expenseId: string;
let incomeId: string;

/** Crea el cliente oficial y lo conecta al servidor por transporte in-memory. */
async function connectClient(): Promise<Client> {
  const server = createShikinMcpServer({
    userId: USER_ID,
    permissions: ['read', 'write'],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: 'shikin-test-client', version: '1.0.0' });
  await Promise.all([mcpClient.connect(clientTransport), server.connect(serverTransport)]);
  return mcpClient;
}

// ─────────────────────────────────────────────────────────────────────────────
// Lectura tipada de un `CallToolResult`
//
// El SDK devuelve `CallToolResult | { toolResult: unknown }` (unión): la
// variante de tarea no tiene `content`, así que TypeScript widen la
// propiedad a `unknown`. Estos helpers la estrechan con `unknown` (sin
// introducir `any` — regla R7).
// ─────────────────────────────────────────────────────────────────────────────

/** Texto del primer bloque de contenido (o `''` si no hay). */
function textOf(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const first = content[0];
  if (!first || typeof first !== 'object') return '';
  if (!('text' in first)) return '';
  const value = (first as { text?: unknown }).text;
  return typeof value === 'string' ? value : '';
}

/** `structuredContent` del resultado como mapa (o `undefined`). */
function structuredOf(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const value = (result as { structuredContent?: unknown }).structuredContent;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

beforeAll(async () => {
  // get_fx_rates (Vía 1) no debe tocar la red en tests: el `fetch` se stubbkea
  // con un proveedor caído (`ok: false`) para que fx-service degrade a tasas
  // estáticas (source: 'static') de forma determinista y veloz — mismo criterio
  // que el `stubFetchDown` de fx-service.db.test.ts. El resto de tools NO usa
  // fetch (`getRateForCurrency` sólo lee caché en BD, nunca fetchea).
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));

  await db.user.create({
    data: {
      id: USER_ID,
      email: 'mcp-test-user@example.test',
      name: 'MCP Test',
      passwordHash: 'not-a-real-hash',
      baseCurrency: 'DOP',
      preferredLang: 'es',
    },
  });
  await db.account.create({
    data: {
      id: ACCOUNT_ID,
      userId: USER_ID,
      name: 'Cuenta MCP',
      accountType: 'asset',
      subType: 'checking',
      currency: 'DOP',
      currentBalance: 5000,
    },
  });
  client = await connectClient();
  // El cliente cachea los `outputSchema` al listar las tools: sin esta llamada
  // NO validaría el `structuredContent` (el SDK solo valida si conoce el
  // schema de la tool ⇒ hay que=listar` antes de `callar`).
  await client.listTools();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await client?.close();
  await db.transaction.deleteMany({ where: { userId: USER_ID } });
  await db.account.deleteMany({ where: { userId: USER_ID } });
  await db.user.deleteMany({ where: { id: USER_ID } });
});

describe('MCP — instructions e identidad del servidor', () => {
  it('las instructions son VERBATIM del system prompt del orquestador', async () => {
    const { readFileSync } = await import('node:fs');
    const markdown = readFileSync('agents/orchestrator.md', 'utf8');
    const start = markdown.indexOf('```text');
    const bodyStart = markdown.indexOf('\n', start) + 1;
    const end = markdown.indexOf('\n```', bodyStart);
    const block = markdown.slice(bodyStart, end);

    expect(MCP_INSTRUCTIONS).toBe(block);
    expect(MCP_INSTRUCTIONS.split('\n')).toHaveLength(21);
  });

  it('el servidor se identifica como `shikin`', async () => {
    expect(MCP_SERVER_INFO.name).toBe('shikin');
  });
});

describe('MCP — tools/list', () => {
  it('devuelve las 16 tools con el nombre y la descripción del catálogo', async () => {
    const { tools } = await client.listTools();

    expect(tools).toHaveLength(16);
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      MCP_TOOLS.map((tool) => tool.name).sort()
    );

    for (const tool of tools) {
      const registered = MCP_TOOLS.find((candidate) => candidate.name === tool.name);
      expect(registered, `tool desconocida: ${tool.name}`).toBeDefined();
      expect(tool.description).toBe(registered?.description);
    }
  });

  it('cada tool publica inputSchema y outputSchema ESTRICTOS', async () => {
    const { tools } = await client.listTools();

    for (const tool of tools) {
      const input = tool.inputSchema as { type?: string; additionalProperties?: boolean };
      const output = tool.outputSchema as { type?: string; additionalProperties?: boolean };
      expect(input.type, `${tool.name} inputSchema`).toBe('object');
      expect(input.additionalProperties, `${tool.name} inputSchema`).toBe(false);
      expect(output.type, `${tool.name} outputSchema`).toBe('object');
      expect(output.additionalProperties, `${tool.name} outputSchema`).toBe(false);
    }
  });
});

describe('MCP — tools/call de las 16 tools', () => {
  it('el cliente oficial valida el structuredContent de las 16', async () => {
    // 1. Una tool de escritura real (doble entrada).
    const expense = await client.callTool({
      name: 'record_expense',
      arguments: {
        amount: 250,
        currency: 'DOP',
        category: 'Comida MCP',
        description: 'Almuerzo de prueba',
        account_id: ACCOUNT_ID,
        date: '2026-12-01',
      },
    });
    expect(expense.isError, textOf(expense)).toBeUndefined();
    const expensePayload = structuredOf(expense);
    expect(expensePayload?.success).toBe(true);
    expect((expensePayload?.expense as { amount: number }).amount).toBe(250);
    expect((expensePayload?.expense as { currency: string }).currency).toBe('DOP');
    expenseId = String(expensePayload?.id);

    // 2. La income real.
    const income = await client.callTool({
      name: 'record_income',
      arguments: {
        amount: 1000,
        currency: 'DOP',
        category: 'Salario MCP',
        description: 'Aporte de prueba',
        account_id: ACCOUNT_ID,
        date: '2026-12-02',
      },
    });
    expect(income.isError, textOf(income)).toBeUndefined();
    incomeId = String(structuredOf(income)?.id);

    // 3. Las 12 restantes.
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: 'list_accounts', args: {} },
      { name: 'list_categories', args: {} },
      { name: 'list_transactions', args: { direction: 'both', limit: 10, month: '2026-12' } },
      { name: 'get_financial_summary', args: { month: '2026-12' } },
      { name: 'get_net_worth', args: {} },
      { name: 'budget_progress', args: { month: '2026-12' } },
      { name: 'alerts', args: { month: '2026-12' } },
      {
        name: 'update_transaction',
        args: { id: expenseId, direction: 'expense', amount: 275 },
      },
      { name: 'delete_transaction', args: { id: incomeId, direction: 'income' } },
      {
        name: 'create_account',
        args: { name: 'Cuenta MCP secundaria', accountType: 'asset', currentBalance: 10 },
      },
      {
        name: 'update_account',
        args: { id: ACCOUNT_ID, currentBalance: 4321, institution: 'Banco MCP' },
      },
      { name: 'get_fx_rates', args: {} },
    ];

    for (const call of calls) {
      const result = await client.callTool({ name: call.name, arguments: call.args });
      const detail = textOf(result) || '(sin texto)';
      expect(result.isError, `${call.name} devolvió error: ${detail}`).toBeUndefined();
      expect(structuredOf(result), `${call.name} sin structuredContent`).toBeDefined();
    }

    // 3b. `record_transfer` (Vía 1): entre DOS cuentas nuevas — NO usa
    //     ACCOUNT_ID para no alterar el count del test
    //     `account_has_transactions` (que exige "1 linked transaction").
    const origin = await client.callTool({
      name: 'create_account',
      arguments: { name: 'Transferencia origen MCP', accountType: 'asset', currentBalance: 500 },
    });
    const destination = await client.callTool({
      name: 'create_account',
      arguments: { name: 'Transferencia destino MCP', accountType: 'asset', currentBalance: 0 },
    });
    const originId = String((structuredOf(origin)?.account as { id: string }).id);
    const destinationId = String((structuredOf(destination)?.account as { id: string }).id);

    const transfer = await client.callTool({
      name: 'record_transfer',
      arguments: {
        amount: 100,
        currency: 'DOP',
        fromAccountId: originId,
        toAccountId: destinationId,
        description: 'Transferencia de prueba',
        date: '2026-12-03',
      },
    });
    expect(transfer.isError, textOf(transfer)).toBeUndefined();
    const transferPayload = structuredOf(transfer);
    expect(transferPayload?.success).toBe(true);
    expect((transferPayload?.transfer as { amount: number }).amount).toBe(100);
    expect((transferPayload?.transfer as { currency: string }).currency).toBe('DOP');
    // Una transferencia no tiene categoría (doble entrada real ↔ real).
    expect((transferPayload?.transfer as { category: null }).category).toBeNull();

    // 4. `delete_account` sobre una cuenta SIN historial (la secundaria).
    const accounts = await client.callTool({ name: 'list_accounts', arguments: {} });
    const listed = (structuredOf(accounts)?.accounts as Array<{ id: string; name: string }>) ?? [];
    const secondary = listed.find((account) => account.name === 'Cuenta MCP secundaria');
    expect(secondary).toBeDefined();

    const deleted = await client.callTool({
      name: 'delete_account',
      arguments: { id: secondary?.id },
    });
    expect(deleted.isError, textOf(deleted)).toBeUndefined();
    expect((structuredOf(deleted)?.deleted as boolean)).toBe(true);
  });

  it('un error de negocio llega como isError con el código del servicio', async () => {
    const result = await client.callTool({
      name: 'record_expense',
      arguments: { amount: 0, category: 'Comida MCP', account_id: ACCOUNT_ID },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^invalid_amount: /);
    expect(result.structuredContent).toBeUndefined();
  });

  it('una dirección fuera del enum ⇒ invalid_direction (código propio del MCP)', async () => {
    const result = await client.callTool({
      name: 'delete_transaction',
      arguments: { id: expenseId, direction: 'transfer' },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^invalid_direction: /);
  });

  it('un mes mal formado ⇒ invalid_month', async () => {
    const result = await client.callTool({
      name: 'get_financial_summary',
      arguments: { month: '2026-13' },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^invalid_month: /);
  });

  it('el body de una tool NO acepta userId (rechazo estructural)', async () => {
    const result = await client.callTool({
      name: 'list_accounts',
      arguments: { userId: 'otro-usuario' },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Invalid arguments for tool list_accounts/);
  });

  it('`account_has_transactions` conserva el count en el mensaje y NO borra la cuenta', async () => {
    const result = await client.callTool({
      name: 'delete_account',
      arguments: { id: ACCOUNT_ID },
    });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toMatch(/^account_has_transactions: /);
    // El count del servicio viaja en el mensaje (el agente sabe cuántos
    // asientos bloquean el borrado).
    expect(text).toContain('1 linked transaction');

    // La cuenta SIGUE (borrado físico sólo si no hay historial).
    const accounts = await client.callTool({ name: 'list_accounts', arguments: {} });
    const listed = (structuredOf(accounts)?.accounts as Array<{ id: string }>) ?? [];
    expect(listed.some((account) => account.id === ACCOUNT_ID)).toBe(true);
  });
});
