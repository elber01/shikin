#!/usr/bin/env bun
/**
 * E2E del servidor MCP de Shikin (Fase 3 · spec `docs/specs/mcp-server.md`).
 * ---------------------------------------------------------------------------
 * 24 checks contra un servidor **real** (`next dev`) con una **API key real**,
 * sobre una BD **temporal y aislada** (fuera del repo):
 *
 *   1.  sin credencial            → 401 `missing_api_key`
 *   2.  credencial inválida       → 401 `invalid_api_key`
 *   3.  credencial desactivada   → 401 `invalid_api_key`
 *   4.  credencial caducada       → 401 `invalid_api_key`
 *   5.  `initialize`              → `serverInfo` + `instructions` verbatim
 *   6.  `tools/list`              → 14 tools (nombre, descripción, schemas)
 *   7.  `list_accounts`           → datos reales
 *   8.  `create_account`          → escribe de verdad
 *   9.  `record_expense`          → doble entrada real ↔ `x_<categoryId>`
 *   10. key de sólo lectura       → 403 `forbidden`
 *   11. `account_has_transactions`→ la cuenta **sobrevive**
 *   12. ownership / IDOR          → usuario B no toca los datos de A
 *   13. `invalid_amount`          → código de **negocio** (no -32602)
 *   14. `invalid_month`           → código de **negocio**
 *   15. body > 4 MiB              → 413 `payload_too_large`
 *   16. batch de 101 mensajes     → 400 `invalid_request`
 *   17. `MCP-Protocol-Version` no soportada → 400 `invalid_request`
 *   18. burst de 61               → la 61ª = 429 `rate_limited` (+ `Retry-After`)
 *   19. cubeto REST intacto       → `GET /api/v1/accounts` sigue 200
 *   20. almacén compartido caído  → MCP 503 `rate_limit_unavailable`, REST 200
 *   21. `GET /api/mcp`            → 405 `method_not_allowed`
 *   22. `DELETE /api/mcp`         → 405 `method_not_allowed`
 *   23. `db/custom.db`            → SHA-256 sin cambios (aislamiento)
 *
 * (Además, el check **10b**: la tool de escritura con key de sólo lectura no
 * escribió nada ⇒ 24 comprobaciones en total.)
 *
 * Uso:
 *   bun scripts/e2e-mcp.js
 *   bun run e2e:mcp
 *
 * Variables de entorno (opcionales):
 *   E2E_MCP_PORT      puerto del servidor (por defecto: uno libre)
 *   E2E_MCP_KEEP=1    NO borra la BD temporal (para depurar)
 *
 * Las API keys **nunca** se loguean (sólo su `keyPrefix`).
 * Exit code: 0 si todos los checks pasan, 1 si algún check falla.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CUSTOM_DB = join(REPO_ROOT, 'db', 'custom.db');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de reporting
// ─────────────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function check(n, name, expected, got, ok) {
  if (ok) {
    passed++;
    console.log(`✓ ${n}. ${name} — esperado ${expected}, obtenido ${got}`);
  } else {
    failed++;
    console.log(`✗ ${n}. ${name} — esperado ${expected}, obtenido ${got}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** SHA-256 de un fichero (`null` si no existe). */
function sha256File(path) {
  if (!existsSync(path)) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Prefijo legible de una key (8 chars + `...`) — la key cruda no se loguea. */
function keyPrefix(rawKey) {
  return `${rawKey.substring(0, 8)}...`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Catálogos de referencia (skills.md + agents/orchestrator.md)
// ─────────────────────────────────────────────────────────────────────────────

/** Descripciones verbatim del campo `Descripción:` de `skills.md`. */
function skillDescriptions() {
  const markdown = readFileSync(join(REPO_ROOT, 'skills.md'), 'utf8');
  const map = new Map();
  let current = null;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^###\s+`([a-z0-9_]+)`\s*$/.exec(line);
    if (heading) {
      current = heading[1];
      continue;
    }
    const field = /^- \*\*Descripción:\*\*\s*(.*)$/.exec(line);
    if (field && current) {
      map.set(current, field[1]);
      current = null;
    }
  }
  return map;
}

/** System prompt del orquestador (bloque ```text``` de `agents/orchestrator.md`). */
function orchestratorInstructions() {
  const markdown = readFileSync(join(REPO_ROOT, 'agents', 'orchestrator.md'), 'utf8');
  const match = /```text\r?\n([\s\S]*?)\r?\n```/.exec(markdown);
  return match ? match[1] : null;
}

/** Los 14 nombres de tool esperados (orden de la spec §3.2). */
const EXPECTED_TOOLS = [
  'list_accounts',
  'list_categories',
  'list_transactions',
  'get_financial_summary',
  'get_net_worth',
  'budget_progress',
  'alerts',
  'record_expense',
  'record_income',
  'update_transaction',
  'delete_transaction',
  'create_account',
  'update_account',
  'delete_account',
];

// ─────────────────────────────────────────────────────────────────────────────
// BD temporal (aislada) + seed
// ─────────────────────────────────────────────────────────────────────────────

/** DDL desde `prisma/schema.prisma` (fuente de verdad) con respaldo en `db/schema.sql`. */
function buildDdl() {
  const binDir = join(REPO_ROOT, 'node_modules', '.bin');
  const schemaPath = join(REPO_ROOT, 'prisma', 'schema.prisma');
  const args = [
    'migrate',
    'diff',
    '--from-empty',
    '--to-schema-datamodel',
    schemaPath,
    '--script',
  ];

  // En Windows el shim `.cmd` NO se puede lanzar sin shell (Node ≥22 lo
  // bloquea) ⇒ se usa el shim `.exe`; el `.cmd` queda como último recurso.
  const candidates =
    process.platform === 'win32'
      ? [
          { file: join(binDir, 'prisma.exe'), shell: false },
          { file: join(binDir, 'prisma.cmd'), shell: true },
        ]
      : [{ file: join(binDir, 'prisma'), shell: false }];

  for (const candidate of candidates) {
    if (!existsSync(candidate.file)) continue;
    try {
      if (candidate.shell) {
        const command = [candidate.file, ...args].map((part) => `"${part}"`).join(' ');
        return execFileSync(command, {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      }
      return execFileSync(candidate.file, args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      // Siguiente candidato.
    }
  }

  console.warn('[e2e-mcp] `prisma migrate diff` no disponible ⇒ respaldo con db/schema.sql');
  return readFileSync(join(REPO_ROOT, 'db', 'schema.sql'), 'utf8');
}

/** Divide el DDL en sentencias (SQLite: una por `;`). */
function splitStatements(ddl) {
  return ddl
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Genera una key cruda con el formato de la app (`fz_` + 32 hex). */
function newRawKey() {
  return `fz_${randomBytes(16).toString('hex')}`;
}

/** Hash SHA-256 de la key (es lo que se guarda en la BD). */
function hashKey(rawKey) {
  return createHash('sha256').update(rawKey).digest('hex');
}

// ─────────────────────────────────────────────────────────────────────────────
// Servidor (next dev) + cliente MCP
// ─────────────────────────────────────────────────────────────────────────────

/** Puerto libre en 127.0.0.1. */
function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

/** Espera a que el servidor responda (el probe compila la ruta en dev). */
async function waitForServer(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/mcp`, { method: 'GET' });
      // 405 ⇒ la ruta existe y el servidor está vivo.
      if (res.status === 405) return true;
      await res.text();
    } catch {
      // Todavía no escucha: reintento.
    }
    await sleep(500);
  }
  return false;
}

/**
 * Detiene el servidor y **todo** su árbol de procesos.
 *
 * En Windows, `next dev` lanza un hijo (`start-server.js`) que mantiene
 * abierto el fichero de la BD ⇒ si no se mata el árbol, la BD temporal no se
 * puede borrar (`EBUSY`).
 */
async function stopServer(server) {
  if (!server?.pid) return;

  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // best-effort
    }
  } else {
    try {
      server.kill('SIGTERM');
    } catch {
      // best-effort
    }
  }

  await Promise.race([
    new Promise((resolveExit) => server.once('exit', resolveExit)),
    sleep(3000),
  ]);

  if (server.exitCode === null && server.signalCode === null) {
    try {
      server.kill('SIGKILL');
    } catch {
      // best-effort
    }
  }
}

/** `POST /api/mcp` en crudo (checks de transporte). */
async function post(base, body, apiKey, options = {}) {
  const headers = { Accept: options.accept ?? 'application/json, text/event-stream' };
  if (options.contentType !== null) {
    headers['Content-Type'] = options.contentType ?? 'application/json';
  }
  if (apiKey) headers['X-API-Key'] = apiKey;
  if (options.protocolVersion) headers['MCP-Protocol-Version'] = options.protocolVersion;

  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

/** Conecta un cliente MCP oficial (SDK) contra el servidor. */
async function connectClient(base, apiKey) {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/api/mcp`), {
    requestInit: { headers: { 'X-API-Key': apiKey } },
  });
  const client = new Client({ name: 'shikin-e2e', version: '1.0.0' }, { capabilities: {} });
  // El servidor es *stateless*: el GET/SSE del cliente devuelve 405 (esperado).
  client.onerror = () => {};
  await client.connect(transport);
  return { client, transport };
}

/** Normaliza el resultado de `callTool` (el SDK devuelve una unión). */
function toolPayload(result) {
  if (result && typeof result === 'object' && 'toolResult' in result) return result.toolResult;
  return result;
}

/** Texto del primer bloque de contenido de un resultado de tool. */
function toolText(result) {
  const payload = toolPayload(result);
  const content = payload?.content;
  if (!Array.isArray(content) || content.length === 0) return '';
  const first = content[0];
  return typeof first?.text === 'string' ? first.text : '';
}

/** `structuredContent` de un resultado de tool. */
function toolStructured(result) {
  const payload = toolPayload(result);
  return payload?.structuredContent ?? null;
}

/** Código snake_case de un error de tool (`"<código>: <mensaje>"`). */
function toolErrorCode(result) {
  const text = toolText(result);
  const match = /^([a-z0-9_]+):/.exec(text);
  return match ? match[1] : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Suite
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const customDbHashBefore = sha256File(CUSTOM_DB);

  // ── BD temporal + seed ───────────────────────────────────────────────────
  const tempDir = mkdtempSync(join(tmpdir(), 'shikin-mcp-e2e-'));
  const dbPath = join(tempDir, 'e2e.db');
  const dbUrl = `file:${dbPath}`;

  const bootstrap = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  for (const statement of splitStatements(buildDdl())) {
    await bootstrap.$executeRawUnsafe(statement);
  }
  await bootstrap.$disconnect();

  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });

  const USER_A = 'mcpE2EUserA00000000001';
  const USER_B = 'mcpE2EUserB00000000001';
  // Los ids de cuenta deben "parecer un cuid" (`/^[a-z0-9]{20,}$/i`): el
  // resolver de v1 trata cualquier otro formato como un NOMBRE de cuenta.
  const ACCOUNT_A = 'mcpE2EAccountA00000001';
  const ACCOUNT_B = 'mcpE2EAccountB00000001';
  const CATEGORY_A = 'mcpE2ECategoryA0000001';
  const CATEGORY_B = 'mcpE2ECategoryB0000001';

  const now = new Date('2026-12-03T12:00:00.000Z');

  await prisma.user.create({
    data: {
      id: USER_A,
      email: 'mcp-e2e-a@example.test',
      name: 'MCP E2E A',
      passwordHash: 'e2e',
      preferredLang: 'es',
      baseCurrency: 'DOP',
      createdAt: now,
      updatedAt: now,
    },
  });
  await prisma.user.create({
    data: {
      id: USER_B,
      email: 'mcp-e2e-b@example.test',
      name: 'MCP E2E B',
      passwordHash: 'e2e',
      preferredLang: 'es',
      baseCurrency: 'DOP',
      createdAt: now,
      updatedAt: now,
    },
  });

  await prisma.account.create({
    data: {
      id: ACCOUNT_A,
      userId: USER_A,
      name: 'E2E Checking A',
      accountType: 'asset',
      subType: 'checking',
      currency: 'DOP',
      currentBalance: 5000,
      createdAt: now,
      updatedAt: now,
    },
  });
  await prisma.account.create({
    data: {
      id: ACCOUNT_B,
      userId: USER_B,
      name: 'E2E Checking B',
      accountType: 'asset',
      subType: 'checking',
      currency: 'DOP',
      currentBalance: 1000,
      createdAt: now,
      updatedAt: now,
    },
  });

  await prisma.category.create({
    data: {
      id: CATEGORY_A,
      userId: USER_A,
      name: 'Comida',
      nameEs: 'Comida',
      nameEn: 'Food',
      icon: 'utensils',
      color: 'cat-1',
      direction: 'expense',
      isSystem: false,
      sortOrder: 1,
      createdAt: now,
    },
  });
  await prisma.category.create({
    data: {
      id: CATEGORY_B,
      userId: USER_B,
      name: 'Comida',
      nameEs: 'Comida',
      nameEn: 'Food',
      icon: 'utensils',
      color: 'cat-1',
      direction: 'expense',
      isSystem: false,
      sortOrder: 1,
      createdAt: now,
    },
  });

  // ── API keys (cada una tiene su propio cubeto `mcp:<sha256>`) ───────────
  const KEY_RW = newRawKey();
  const KEY_RO = newRawKey();
  const KEY_DISABLED = newRawKey();
  const KEY_EXPIRED = newRawKey();
  const KEY_B = newRawKey();
  const KEY_BURST = newRawKey();
  const KEY_DOWN = newRawKey();
  const KEY_INVALID = newRawKey();
  const KEY_LIMITS = newRawKey();

  const keys = [
    { id: 'mcp-e2e-key-rw', userId: USER_A, raw: KEY_RW, permissions: 'read,write' },
    { id: 'mcp-e2e-key-ro', userId: USER_A, raw: KEY_RO, permissions: 'read' },
    { id: 'mcp-e2e-key-disabled', userId: USER_A, raw: KEY_DISABLED, permissions: 'read,write', isActive: false },
    { id: 'mcp-e2e-key-expired', userId: USER_A, raw: KEY_EXPIRED, permissions: 'read,write', expiresAt: new Date('2020-01-01T00:00:00.000Z') },
    { id: 'mcp-e2e-key-b', userId: USER_B, raw: KEY_B, permissions: 'read,write' },
    { id: 'mcp-e2e-key-burst', userId: USER_A, raw: KEY_BURST, permissions: 'read' },
    { id: 'mcp-e2e-key-down', userId: USER_A, raw: KEY_DOWN, permissions: 'read' },
    { id: 'mcp-e2e-key-limits', userId: USER_A, raw: KEY_LIMITS, permissions: 'read' },
  ];

  for (const key of keys) {
    await prisma.apiKey.create({
      data: {
        id: key.id,
        userId: key.userId,
        name: key.id,
        keyHash: hashKey(key.raw),
        keyPrefix: keyPrefix(key.raw),
        permissions: key.permissions,
        isActive: key.isActive ?? true,
        expiresAt: key.expiresAt ?? null,
        createdAt: now,
      },
    });
  }

  // ── Servidor ─────────────────────────────────────────────────────────────
  const port = Number(process.env.E2E_MCP_PORT) || (await freePort());
  const base = `http://127.0.0.1:${port}`;
  const nextBin = resolve(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'next.exe' : 'next'
  );

  console.log(
    `[e2e-mcp] BD temporal: ${dbPath}\n[e2e-mcp] Servidor: ${base} (next dev, DATABASE_URL=${dbUrl})`
  );

  const server = spawn(nextBin, ['dev', '-p', String(port)], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl,
      NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLog = '';
  server.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });

  const clients = [];

  try {
    const ready = await waitForServer(base, 240_000);
    if (!ready) {
      console.error('[e2e-mcp] El servidor no respondió a tiempo. Último log:');
      console.error(serverLog.slice(-4000));
      failed++;
      return;
    }

    const INIT_MSG = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'shikin-e2e', version: '1.0.0' },
      },
    };

    // ── 1. Sin credencial ──────────────────────────────────────────────────
    let res = await post(base, INIT_MSG, null);
    check(
      1,
      'sin credencial',
      '401 missing_api_key',
      `status ${res.status}, error ${res.json?.error?.data?.error}`,
      res.status === 401 && res.json?.error?.data?.error === 'missing_api_key'
    );

    // ── 2. Credencial inválida ─────────────────────────────────────────────
    res = await post(base, INIT_MSG, KEY_INVALID);
    check(
      2,
      'credencial inválida',
      '401 invalid_api_key',
      `status ${res.status}, error ${res.json?.error?.data?.error}`,
      res.status === 401 && res.json?.error?.data?.error === 'invalid_api_key'
    );

    // ── 3. Credencial desactivada ──────────────────────────────────────────
    res = await post(base, INIT_MSG, KEY_DISABLED);
    check(
      3,
      'credencial desactivada',
      '401 invalid_api_key',
      `status ${res.status}, error ${res.json?.error?.data?.error}`,
      res.status === 401 && res.json?.error?.data?.error === 'invalid_api_key'
    );

    // ── 4. Credencial caducada ─────────────────────────────────────────────
    res = await post(base, INIT_MSG, KEY_EXPIRED);
    check(
      4,
      'credencial caducada',
      '401 invalid_api_key',
      `status ${res.status}, error ${res.json?.error?.data?.error}`,
      res.status === 401 && res.json?.error?.data?.error === 'invalid_api_key'
    );

    // ── 5. initialize (cliente oficial del SDK) ────────────────────────────
    const { client: clientA } = await connectClient(base, KEY_RW);
    clients.push(clientA);
    const serverInfo = clientA.getServerVersion();
    const instructions = clientA.getInstructions();
    const expectedInstructions = orchestratorInstructions();
    check(
      5,
      'initialize (SDK oficial)',
      `serverInfo shikin + instructions verbatim (${expectedInstructions?.length ?? 0} chars)`,
      `serverInfo ${serverInfo?.name} + instructions ${instructions?.length ?? 0} chars`,
      serverInfo?.name === 'shikin' &&
        typeof instructions === 'string' &&
        instructions === expectedInstructions
    );

    // ── 6. tools/list ──────────────────────────────────────────────────────
    const listed = await clientA.listTools();
    const descriptions = skillDescriptions();
    const names = listed.tools.map((t) => t.name);
    const wrongDescriptions = listed.tools.filter(
      (t) => descriptions.get(t.name) !== t.description
    );
    const badSchemas = listed.tools.filter(
      (t) =>
        t.inputSchema?.type !== 'object' ||
        t.inputSchema?.additionalProperties !== false ||
        t.outputSchema?.type !== 'object' ||
        t.outputSchema?.additionalProperties !== false
    );
    check(
      6,
      'tools/list',
      '14 tools, nombres exactos, descripciones verbatim, schemas estrictos',
      `${listed.tools.length} tools, ${names.filter((n) => !EXPECTED_TOOLS.includes(n)).length} nombres raros, ${wrongDescriptions.length} descripciones distintas, ${badSchemas.length} schemas laxos`,
      listed.tools.length === 14 &&
        EXPECTED_TOOLS.every((name) => names.includes(name)) &&
        wrongDescriptions.length === 0 &&
        badSchemas.length === 0
    );

    // ── 7. list_accounts con datos reales ──────────────────────────────────
    const listAccounts = await clientA.callTool({ name: 'list_accounts', arguments: {} });
    const accountsPayload = toolStructured(listAccounts);
    check(
      7,
      'list_accounts',
      'success con la cuenta real del usuario',
      `count ${accountsPayload?.count}, ids ${JSON.stringify((accountsPayload?.accounts ?? []).map((a) => a.id))}`,
      accountsPayload?.success === true &&
        accountsPayload?.count === 1 &&
        accountsPayload?.accounts?.[0]?.id === ACCOUNT_A
    );

    // ── 8. create_account escribe de verdad ────────────────────────────────
    const createAccount = await clientA.callTool({
      name: 'create_account',
      arguments: {
        name: 'E2E Loan',
        accountType: 'liability',
        subType: 'loan',
        currency: 'DOP',
        currentBalance: 1234.56,
      },
    });
    const createdPayload = toolStructured(createAccount);
    const createdRow = await prisma.account.findFirst({ where: { userId: USER_A, name: 'E2E Loan' } });
    check(
      8,
      'create_account',
      'fila escrita en la BD con el saldo indicado',
      `structured ${JSON.stringify(createdPayload?.account?.id ?? null)}, fila ${createdRow?.id ?? 'null'} balance ${createdRow?.currentBalance ?? 'null'}`,
      createdPayload?.success === true &&
        createdRow !== null &&
        createdRow.currentBalance === 1234.56 &&
        createdRow.accountType === 'liability'
    );
    // Limpieza: la cuenta nueva no tiene transacciones ⇒ se puede borrar.
    if (createdRow) await prisma.account.delete({ where: { id: createdRow.id } });

    // ── 9. record_expense ⇒ doble entrada real ↔ x_<categoryId> ────────────
    const recordExpense = await clientA.callTool({
      name: 'record_expense',
      arguments: {
        amount: 250,
        currency: 'DOP',
        category: 'Comida',
        merchant: 'E2E Market',
        date: '2026-12-02',
        account_id: ACCOUNT_A,
      },
    });
    const expensePayload = toolStructured(recordExpense);
    const expenseRow = await prisma.transaction.findFirst({ where: { id: expensePayload?.id } });
    check(
      9,
      'record_expense (doble entrada)',
      `from ${ACCOUNT_A} → to x_${CATEGORY_A}`,
      `from ${expenseRow?.fromAccountId ?? 'null'} → to ${expenseRow?.toAccountId ?? 'null'}`,
      expenseRow !== null &&
        expenseRow.type === 'expense' &&
        expenseRow.fromAccountId === ACCOUNT_A &&
        expenseRow.toAccountId === `x_${CATEGORY_A}` &&
        expenseRow.categoryId === CATEGORY_A &&
        expenseRow.amount === 250
    );

    // ── 10. Key de sólo lectura ⇒ forbidden ────────────────────────────────
    const { client: clientRO } = await connectClient(base, KEY_RO);
    clients.push(clientRO);
    let forbiddenError = null;
    try {
      await clientRO.callTool({
        name: 'create_account',
        arguments: { name: 'No permitido', accountType: 'asset', currency: 'DOP' },
      });
    } catch (error) {
      forbiddenError = error;
    }
    const forbiddenRaw = await post(base, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'create_account', arguments: { name: 'No permitido', accountType: 'asset' } },
    }, KEY_RO);
    check(
      10,
      'key de sólo lectura',
      '403 forbidden (SDK y HTTP)',
      `SDK ${forbiddenError?.code ?? 'sin error'}, HTTP ${forbiddenRaw.status} ${forbiddenRaw.json?.error?.data?.error ?? 'null'}`,
      forbiddenError !== null &&
        forbiddenError.code === 403 &&
        forbiddenRaw.status === 403 &&
        forbiddenRaw.json?.error?.data?.error === 'forbidden'
    );
    // La escritura NO ocurrió.
    const forbiddenRows = await prisma.account.count({ where: { name: 'No permitido' } });
    if (forbiddenRows !== 0) {
      failed++;
      console.log('✗ 10b. la tool de escritura NO debía crear nada');
    } else {
      passed++;
      console.log('✓ 10b. la tool de escritura con key de sólo lectura no escribió nada');
    }

    // ── 11. account_has_transactions ⇒ la cuenta sobrevive ─────────────────
    const deleteWithHistory = await clientA.callTool({
      name: 'delete_account',
      arguments: { id: ACCOUNT_A },
    });
    const accountAfter = await prisma.account.findFirst({ where: { id: ACCOUNT_A } });
    check(
      11,
      'account_has_transactions',
      'error account_has_transactions y la cuenta sigue existiendo',
      `error ${toolErrorCode(deleteWithHistory)}, cuenta ${accountAfter ? 'viva' : 'borrada'}`,
      toolErrorCode(deleteWithHistory) === 'account_has_transactions' && accountAfter !== null
    );

    // ── 12. Ownership / IDOR (usuario B contra los datos de A) ─────────────
    const { client: clientB } = await connectClient(base, KEY_B);
    clients.push(clientB);
    const idorDelete = await clientB.callTool({
      name: 'delete_account',
      arguments: { id: ACCOUNT_A },
    });
    const idorExpense = await clientB.callTool({
      name: 'record_expense',
      arguments: { amount: 10, currency: 'DOP', category: 'Comida', account_id: ACCOUNT_A },
    });
    const idorList = await clientB.callTool({ name: 'list_accounts', arguments: {} });
    const idorListPayload = toolStructured(idorList);
    check(
      12,
      'ownership / IDOR (usuario B)',
      'not_found, account_not_found y ninguna cuenta de A',
      `delete ${toolErrorCode(idorDelete)}, expense ${toolErrorCode(idorExpense)}, cuentas ${JSON.stringify((idorListPayload?.accounts ?? []).map((a) => a.id))}`,
      toolErrorCode(idorDelete) === 'not_found' &&
        toolErrorCode(idorExpense) === 'account_not_found' &&
        (idorListPayload?.accounts ?? []).every((a) => a.id !== ACCOUNT_A)
    );

    // ── 13. invalid_amount (código de NEGOCIO, no -32602) ─────────────────
    const badAmount = await clientA.callTool({
      name: 'record_expense',
      arguments: { amount: 0, currency: 'DOP', category: 'Comida', account_id: ACCOUNT_A },
    });
    check(
      13,
      'invalid_amount',
      'isError con el código de negocio invalid_amount',
      `isError ${toolPayload(badAmount)?.isError ?? 'null'}, texto "${toolText(badAmount).slice(0, 40)}"`,
      toolPayload(badAmount)?.isError === true && toolErrorCode(badAmount) === 'invalid_amount'
    );

    // ── 14. invalid_month (código de NEGOCIO) ──────────────────────────────
    const badMonth = await clientA.callTool({
      name: 'get_financial_summary',
      arguments: { month: '2026-13' },
    });
    check(
      14,
      'invalid_month',
      'isError con el código de negocio invalid_month',
      `isError ${toolPayload(badMonth)?.isError ?? 'null'}, texto "${toolText(badMonth).slice(0, 40)}"`,
      toolPayload(badMonth)?.isError === true && toolErrorCode(badMonth) === 'invalid_month'
    );

    // ── 15. Body > 4 MiB ⇒ 413 payload_too_large ────────────────────────
    // El cuerpo es un JSON-RPC válido con un campo gigante: lo que se prueba
    // es el TRANSPORTE (413), no la semántica de la tool.
    const hugeBody = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"${'a'.repeat(
      4 * 1024 * 1024 + 1024
    )}"}}`;
    const hugeRes = await post(base, hugeBody, KEY_LIMITS);
    check(
      15,
      'body > 4 MiB',
      '413 payload_too_large',
      `status ${hugeRes.status}, error ${hugeRes.json?.error?.data?.error ?? 'null'}`,
      hugeRes.status === 413 && hugeRes.json?.error?.data?.error === 'payload_too_large'
    );

    // ── 16. Batch de 101 mensajes ⇒ 400 invalid_request ──────────────────
    const batch = Array.from({ length: 101 }, (_, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method: 'ping',
    }));
    const batchRes = await post(base, batch, KEY_LIMITS);
    check(
      16,
      'batch de 101 mensajes',
      '400 invalid_request',
      `status ${batchRes.status}, error ${batchRes.json?.error?.data?.error ?? 'null'}`,
      batchRes.status === 400 && batchRes.json?.error?.data?.error === 'invalid_request'
    );

    // ── 17. MCP-Protocol-Version no soportada ⇒ 400 invalid_request ──────
    // (La versión SOPORTADA la exercised el cliente oficial del SDK: tras
    // `initialize` envía la versión negociada en cada petición.)
    const badVersionRes = await post(base, INIT_MSG, KEY_LIMITS, {
      protocolVersion: '1999-01-01',
    });
    check(
      17,
      'MCP-Protocol-Version no soportada',
      '400 invalid_request',
      `status ${badVersionRes.status}, error ${badVersionRes.json?.error?.data?.error ?? 'null'}`,
      badVersionRes.status === 400 &&
        badVersionRes.json?.error?.data?.error === 'invalid_request'
    );

    // ── 18. Burst de 61 ⇒ la 61ª es 429 rate_limited ──────────────────────
    let allowed = 0;
    for (let i = 0; i < 60; i++) {
      const burst = await post(base, INIT_MSG, KEY_BURST);
      if (burst.status === 200) allowed++;
    }
    const burstLast = await post(base, INIT_MSG, KEY_BURST);
    const retryAfter = burstLast.headers.get('retry-after');
    check(
      18,
      'burst de 61 peticiones',
      '60 × 200 y la 61ª = 429 rate_limited (con Retry-After)',
      `${allowed} × 200, 61ª status ${burstLast.status} error ${burstLast.json?.error?.data?.error ?? 'null'} retry-after ${retryAfter ?? 'null'}`,
      allowed === 60 &&
        burstLast.status === 429 &&
        burstLast.json?.error?.data?.error === 'rate_limited' &&
        retryAfter !== null
    );

    // ── 19. El cubeto REST (`key:<sha256>`) NO se toca ─────────────────────
    const restRes = await fetch(`${base}/api/v1/accounts`, {
      headers: { 'X-API-Key': KEY_BURST },
    });
    const restJson = await restRes.json().catch(() => null);
    check(
      19,
      'cubeto REST intacto',
      'GET /api/v1/accounts = 200 (cubeto `key:` separado del `mcp:`)',
      `status ${restRes.status}, success ${restJson?.success ?? 'null'}`,
      restRes.status === 200 && restJson?.success === true
    );

    // ── 20. Almacén compartido caído ⇒ MCP 503 y REST degrada a 200 ───────
    await prisma.$executeRawUnsafe('DROP TABLE "RateLimitBucket"');
    const downMcp = await post(base, INIT_MSG, KEY_DOWN);
    const downRest = await fetch(`${base}/api/v1/accounts`, {
      headers: { 'X-API-Key': KEY_DOWN },
    });
    const downRestJson = await downRest.json().catch(() => null);
    check(
      20,
      'almacén compartido caído',
      'MCP 503 rate_limit_unavailable y REST 200 (degradado)',
      `MCP ${downMcp.status} ${downMcp.json?.error?.data?.error ?? 'null'}, REST ${downRest.status} success ${downRestJson?.success ?? 'null'}`,
      downMcp.status === 503 &&
        downMcp.json?.error?.data?.error === 'rate_limit_unavailable' &&
        downRest.status === 200 &&
        downRestJson?.success === true
    );

    // ── 21. GET ⇒ 405 ───────────────────────────────────────────────────────
    const getRes = await fetch(`${base}/api/mcp`, { headers: { 'X-API-Key': KEY_RW } });
    const getJson = await getRes.json().catch(() => null);
    check(
      21,
      'GET /api/mcp',
      '405 method_not_allowed',
      `status ${getRes.status}, error ${getJson?.error?.data?.error ?? 'null'}`,
      getRes.status === 405 && getJson?.error?.data?.error === 'method_not_allowed'
    );

    // ── 22. DELETE (y OPTIONS) ⇒ 405 ───────────────────────────────────────
    const delRes = await fetch(`${base}/api/mcp`, {
      method: 'DELETE',
      headers: { 'X-API-Key': KEY_RW },
    });
    const delJson = await delRes.json().catch(() => null);
    const optRes = await fetch(`${base}/api/mcp`, { method: 'OPTIONS' });
    const optJson = await optRes.json().catch(() => null);
    check(
      22,
      'DELETE /api/mcp (y OPTIONS)',
      '405 method_not_allowed en ambos',
      `DELETE ${delRes.status} ${delJson?.error?.data?.error ?? 'null'}, OPTIONS ${optRes.status} ${optJson?.error?.data?.error ?? 'null'}`,
      delRes.status === 405 &&
        delJson?.error?.data?.error === 'method_not_allowed' &&
        optRes.status === 405 &&
        optJson?.error?.data?.error === 'method_not_allowed'
    );

    // ── 23. `db/custom.db` intacto ─────────────────────────────────────────
    const customDbHashAfter = sha256File(CUSTOM_DB);
    check(
      23,
      'db/custom.db intacto',
      'SHA-256 sin cambios',
      customDbHashBefore === customDbHashAfter
        ? 'sin cambios'
        : `cambió (${customDbHashBefore?.slice(0, 12)}… → ${customDbHashAfter?.slice(0, 12)}…)`,
      customDbHashBefore === customDbHashAfter
    );
  } finally {
    for (const client of clients) {
      await client.close().catch(() => {});
    }
    await stopServer(server);
    await prisma.$disconnect().catch(() => {});
    if (process.env.E2E_MCP_KEEP !== '1') {
      try {
        rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
      } catch (error) {
        console.warn(
          `[e2e-mcp] No se pudo borrar la BD temporal (${tempDir}): ${error?.message ?? error}`
        );
      }
    } else {
      console.log(`[e2e-mcp] BD temporal conservada: ${dbPath}`);
    }
  }

  console.log(`\n[e2e-mcp] ${passed} checks OK, ${failed} fallos.`);
  // Salida explícita: los pipes del proceso hijo (`next dev`) mantienen vivo
  // el event loop ⇒ sin esto el script no terminaría nunca.
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('[e2e-mcp] Error inesperado:', error?.stack ?? error);
  process.exit(1);
});
