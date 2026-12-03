#!/usr/bin/env bun
/**
 * Servidor MCP de Shikin por el transporte `stdio` (desarrollo local).
 * ---------------------------------------------------------------------------
 * Arranca el **mismo** servidor MCP que expone `POST /api/mcp`
 * (`src/lib/mcp/server.ts`): las 14 tools, los mismos esquemas, los mismos
 * códigos de error y el **mismo cubeto** de rate limit (`mcp:<sha256>`, 60/min,
 * `failMode: 'strict'` fijo). Sólo cambia el transporte (spec §2.6).
 *
 * Uso:
 *   SHIKIN_MCP_API_KEY=fz_... bun scripts/mcp-stdio.js
 *   # o, con el script de package.json:
 *   SHIKIN_MCP_API_KEY=fz_... bun run mcp:stdio
 *
 * En un cliente MCP (p. ej. Claude Desktop) se declara como servidor:
 *   { "mcpServers": { "shikin": { "command": "bun",
 *       "args": ["scripts/mcp-stdio.js"],
 *       "env": { "SHIKIN_MCP_API_KEY": "fz_..." } } } }
 *
 * SEGURIDAD:
 * - La credencial se lee **sólo del entorno** (`SHIKIN_MCP_API_KEY`, o
 *   `FINZEN_API_KEY` como alias). **Nunca** de un argumento de la CLI
 *   (quedaría en el historial del shell).
 * - La key cruda **nunca** se loguea: sólo el `keyPrefix`. El **email del
 *   dueño tampoco** (dato personal ⇒ AGENTS.md §5 "Logging saneado").
 *
 * NOTA DE TRANSPORTE:
 * - `stdout` está **reservado** al flujo JSON-RPC del protocolo MCP ⇒ los
 *   logs van **siempre** a `stderr`. Por eso el override de `console` ocurre
 *   **antes** de importar los módulos de la app (sus logs de import-time
 *   corromperían el stream) ⇒ los imports son dinámicos.
 * - En `stdio` el cubeto se consume **por invocación de tool** (no hay
 *   peticiones HTTP): lo hace el hook `beforeTool` del contexto.
 */

import { createHash } from 'node:crypto';

// ── stdout es el canal del protocolo ⇒ los logs van a stderr ──────────────
// Debe ocurrir ANTES de importar los módulos de la app (los imports ESM son
// evaluados antes del cuerpo del módulo).
console.log = (...args) => console.error(...args);
console.info = (...args) => console.error(...args);
console.debug = (...args) => console.error(...args);

const RAW_KEY = process.env.SHIKIN_MCP_API_KEY || process.env.FINZEN_API_KEY;

if (!RAW_KEY) {
  console.error(
    '[shikin:mcp] Falta la credencial: define SHIKIN_MCP_API_KEY (o FINZEN_API_KEY) en el entorno.'
  );
  process.exit(1);
}

/** Imports dinámicos (tras el override de `console`). */
const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
const { createShikinMcpServer } = await import('../src/lib/mcp/server.ts');
const { validateApiKey } = await import('../src/lib/auth/api-key.ts');
const { createMcpRateLimitGuard } = await import('../src/lib/auth/mcp-api.ts');

/** Prefijo legible de la key (8 chars + `...`) — la key cruda no se loguea. */
function keyPrefix(rawKey) {
  return `${rawKey.substring(0, 8)}...`;
}

async function main() {
  const user = await validateApiKey(RAW_KEY);
  if (!user) {
    console.error('[shikin:mcp] Credencial inválida, expirada o revocada.');
    process.exit(1);
  }

  // Identificador del cubeto: hash SHA-256 (NUNCA la key cruda).
  const keyHash = createHash('sha256').update(RAW_KEY).digest('hex');

  const server = createShikinMcpServer({
    userId: user.userId,
    permissions: user.permissions,
    beforeTool: createMcpRateLimitGuard(keyHash),
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error(
    `[shikin:mcp] Servidor MCP listo por stdio (key ${keyPrefix(RAW_KEY)}, permisos: ${user.permissions.join(', ')}).`
  );

  const shutdown = async () => {
    try {
      await server.close();
    } catch {
      // Cierre best-effort: el proceso termina igual.
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[shikin:mcp] No se pudo arrancar el servidor: ${message}`);
  process.exit(1);
});
