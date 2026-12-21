#!/usr/bin/env bun
/**
 * E2E del piloto Telegram (Incremento C7 · spec `docs/specs/telegram-agent.md`).
 * ---------------------------------------------------------------------------
 * Flujo COMPLETO contra un servidor **real** (`next dev`) con Bot API y LLM
 * **simulados en loopback** (mocks locales: CERO llamadas a api.telegram.org
 * ni a ningún endpoint LLM real), sobre una BD **temporal y aislada** (fuera
 * del repo; jamás `db/custom.db`, jamás Turso):
 *
 *   1.  GET  webhook                 → 405 `method_not_allowed`
 *   2.  POST sin secreto             → 401 `unauthorized`
 *   3.  POST secreto incorrecto      → 401 `unauthorized`
 *   4.  body > 16 KiB                → 413 `payload_too_large`
 *   5.  JSON inválido                → 400 `invalid_json`
 *   6.  chat fuera de allowlist      → 200 ignored + cubeto SIN tocar
 *   7.  mensaje sin vínculo          → in-band `telegram_not_linked` (mock bot)
 *   8.  sesión + link-code           → 201 código (una sola vez)
 *   9.  /start <código>              → conexión creada; bot confirma vínculo
 *   10. código reusado               → in-band `invalid_link_code`
 *   11. preview («gasto 250 DOP…»)   → botones confirm/cancel; 0 Transaction
 *   12. confirm                      → EXACTAMENTE 1 Transaction (doble
 *       entrada real ↔ x_<cat>, metadata telegram) + acuse + edición
 *   13. dedup del callback           → 200 duplicate; sigue 1 Transaction
 *   14. segundo confirm              → idempotente (mismo transactionId)
 *   15. cancel                       → 0 Transaction; draft cancelled
 *   16. dedup del update             → duplicate sin re-llamar al LLM
 *   17. LLM caído                    → in-band `llm_unavailable`
 *   18. tool inválida                → in-band `llm_invalid_tool`
 *   19. envío fallido tras commit    → la Transaction PERDURA
 *   20. foto (sin texto)             → in-band `unsupported_content`
 *   21. cubeto 30/min                → 429 `rate_limited` + Retry-After
 *   22. purga (24 h/7 días/30 días)  → filas viejas borradas, frescas no
 *   23. higiene                      → cubeto `telegram:<sha256>` sin chatId
 *   24. aislamiento                  → SHA-256 de db/custom.db sin cambios
 *
 * Uso:
 *   bun scripts/e2e-telegram.js
 *
 * Variables de entorno (opcionales):
 *   E2E_TG_PORT      puerto del servidor (por defecto: uno libre)
 *   E2E_TG_KEEP=1    NO borra la BD temporal (para depurar)
 *
 * Tokens/códigos FICTICIOS de punta a punta; el token del bot y la key del
 * LLM solo existen dentro de este proceso y de los mocks. Exit code 0 si
 * todos los checks pasan, 1 si alguno falla.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CUSTOM_DB = join(REPO_ROOT, 'db', 'custom.db');

// ─────────────────────────────────────────────────────────────────────────────
// Reporting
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

// ─────────────────────────────────────────────────────────────────────────────
// DDL desde prisma/schema.prisma (fuente de verdad), respaldo db/schema.sql
// ─────────────────────────────────────────────────────────────────────────────

function buildDdl() {
  const binDir = join(REPO_ROOT, 'node_modules', '.bin');
  const schemaPath = join(REPO_ROOT, 'prisma', 'schema.prisma');
  const args = ['migrate', 'diff', '--from-empty', '--to-schema-datamodel', schemaPath, '--script'];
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
        const command = [candidate.file, ...args].map((p) => `"${p}"`).join(' ');
        return execFileSync(command, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      }
      return execFileSync(candidate.file, args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      // siguiente candidato
    }
  }
  console.warn('[e2e-tg] `prisma migrate diff` no disponible ⇒ respaldo con db/schema.sql');
  return readFileSync(join(REPO_ROOT, 'db', 'schema.sql'), 'utf8');
}

function splitStatements(ddl) {
  return ddl
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Mocks loopback: Bot API de Telegram + endpoint LLM OpenAI-compatible
// ─────────────────────────────────────────────────────────────────────────────

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

function readBody(req) {
  return new Promise((resolveBody) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolveBody(data));
  });
}

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

/**
 * Mock de la Bot API: graba cada llamada (método + body) y responde ok.
 * - `POST /__arm` { [método]: true }  → ese método responde 500 (fallo armado).
 * - `POST /__reset`                   → limpia grabaciones y fallos.
 * - `GET  /__state`                   → { botCalls, armed }.
 */
function startBotMock() {
  const state = { botCalls: [], armed: {} };
  const server = createServer(async (req, res) => {
    const url = req.url ?? '/';
    if (url === '/__state') return json(res, 200, state);
    if (url === '/__reset') {
      state.botCalls = [];
      state.armed = {};
      return json(res, 200, { ok: true });
    }
    if (url === '/__arm') {
      state.armed = JSON.parse(await readBody(req));
      return json(res, 200, { ok: true, armed: state.armed });
    }
    const match = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(url);
    if (!match || req.method !== 'POST') {
      return json(res, 404, { ok: false, description: 'mock: ruta desconocida' });
    }
    const method = match[2];
    const body = JSON.parse(await readBody(req));
    state.botCalls.push({ method, body });
    if (state.armed[method]) {
      return json(res, 500, { ok: false, error_code: 500, description: 'armed failure' });
    }
    if (method === 'sendMessage') {
      return json(res, 200, { ok: true, result: { message_id: 700 + state.botCalls.length } });
    }
    return json(res, 200, { ok: true, result: true });
  });
  return { server, state };
}

/**
 * Mock del endpoint LLM: entrega turnos guionados en orden.
 * - `POST /__script` { turns: [...] , failAll?: boolean }.
 * - Turno: { toolCalls: [{ id, name, args }] } o { status: 500 }.
 */
function startLlmMock() {
  const state = { turns: [], served: 0, failAll: false };
  const server = createServer(async (req, res) => {
    // Los endpoints de control se llaman con o sin el prefijo `/v1` del mock.
    const url = (req.url ?? '/').replace(/^\/v1(?=\/)/, '');
    if (url === '/__state') return json(res, 200, { served: state.served });
    if (url === '/__script') {
      const body = JSON.parse(await readBody(req));
      state.turns = body.turns ?? [];
      state.served = 0;
      state.failAll = Boolean(body.failAll);
      return json(res, 200, { ok: true });
    }
    if (!url.endsWith('/chat/completions') || req.method !== 'POST') {
      return json(res, 404, { error: 'mock: ruta desconocida' });
    }
    const turn = state.turns[state.served];
    state.served += 1;
    if (state.failAll || !turn || turn.status !== undefined) {
      return json(res, turn?.status ?? 500, { error: 'mock llm failure' });
    }
    const toolCalls = (turn.toolCalls ?? []).map((call) => ({
      id: call.id,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    }));
    return json(res, 200, {
      id: 'chatcmpl-e2e-tg',
      object: 'chat.completion',
      created: 1_700_000_000,
      model: 'e2e-model',
      choices: [
        {
          index: 0,
          finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
          message: { role: 'assistant', content: null, tool_calls: toolCalls },
        },
      ],
    });
  });
  return { server, state };
}

function listen(server, port) {
  return new Promise((resolveListen) => server.listen(port, '127.0.0.1', () => resolveListen()));
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook HTTP + sesión (NextAuth credentials → cookie JWT)
// ─────────────────────────────────────────────────────────────────────────────

function webhook(base, update, secret, options = {}) {
  const headers = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-telegram-bot-api-secret-token'] = secret;
  if (options.contentLength) headers['content-length'] = options.contentLength;
  return fetch(`${base}/api/telegram/webhook`, {
    method: 'POST',
    headers,
    body: typeof update === 'string' ? update : JSON.stringify(update),
  }).then(async (res) => ({ status: res.status, headers: res.headers, body: await res.json().catch(() => null) }));
}

function messageUpdate(updateId, text, chatId, extra = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: 5_000 + (updateId % 100_000),
      chat: { id: Number(chatId), type: 'private' },
      ...(text === null ? {} : { text }),
      ...extra,
    },
  };
}

function callbackUpdate(updateId, callbackId, data, messageId) {
  return {
    update_id: updateId,
    callback_query: {
      id: callbackId,
      message: { message_id: messageId ?? 5_001, chat: { id: Number(CHAT), type: 'private' } },
      data,
    },
  };
}

/** Login de credenciales (NextAuth v4 JWT): devuelve la cookie de sesión. */
async function loginSession(base, email, password) {
  const csrfRes = await fetch(`${base}/api/auth/csrf`);
  const csrf = await csrfRes.json();
  const csrfCookies = (csrfRes.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]);
  const form = new URLSearchParams({ csrfToken: csrf.csrfToken, email, password, json: 'true' });
  const res = await fetch(`${base}/api/auth/callback/credentials`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: csrfCookies.join('; '),
    },
    body: form,
    redirect: 'manual',
  });
  const sessionCookie = (res.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';')[0])
    .find((c) => c.startsWith('next-auth.session-token=') || c.startsWith('__Secure-next-auth.session-token='));
  return sessionCookie ?? null;
}

/** Espera a que el servidor responda (el probe compila la ruta en dev). */
async function waitForServer(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/telegram/webhook`, { method: 'GET' });
      if (res.status === 405) return true;
      await res.text();
    } catch {
      // aún no escucha
    }
    await sleep(500);
  }
  return false;
}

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
  await Promise.race([new Promise((r) => server.once('exit', r)), sleep(3000)]);
  if (server.exitCode === null && server.signalCode === null) {
    try {
      server.kill('SIGKILL');
    } catch {
      // best-effort
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Datos del E2E (todos ficticios)
// ─────────────────────────────────────────────────────────────────────────────

const USER = 'e2eTgUser000000000001';
const EMAIL = 'e2e-telegram@example.test';
const PASSWORD = 'e2e-tg-password-not-real';
const ACCOUNT_ID = 'e2eTgAccount000000001';
const CATEGORY_ID = 'e2eTgCategory0000001';
const CHAT = '440000111'; // allowlisted (dueño)
const CHAT_FOREIGN = '440000999'; // NUNCA allowlisted
const WEBHOOK_SECRET = 'e2e-tg-webhook-secret-not-real';
const BOT_TOKEN = '123456:e2e-tg-token-not-real';

let updateSeq = 8_800_000_000;
function nextUpdateId() {
  return updateSeq++;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

const customDbHashBefore = sha256File(CUSTOM_DB);

const tempDir = mkdtempSync(join(tmpdir(), 'shikin-telegram-e2e-'));
const dbPath = join(tempDir, 'e2e-telegram.db');
const dbUrl = `file:${dbPath}`;

const bootstrap = new PrismaClient({ datasources: { db: { url: dbUrl } } });
for (const statement of splitStatements(buildDdl())) {
  await bootstrap.$executeRawUnsafe(statement);
}

// Seed mínimo: usuario (password bcrypt), cuenta asset DOP y categoría expense.
const now = new Date('2026-12-20T12:00:00.000Z');
await bootstrap.user.create({
  data: {
    id: USER,
    email: EMAIL,
    name: 'E2E Telegram',
    passwordHash: await bcrypt.hash(PASSWORD, 10),
    preferredLang: 'es',
    baseCurrency: 'DOP',
    createdAt: now,
    updatedAt: now,
  },
});
await bootstrap.account.create({
  data: {
    id: ACCOUNT_ID,
    userId: USER,
    name: 'Efectivo E2E',
    accountType: 'asset',
    subType: 'cash',
    currency: 'DOP',
    currentBalance: 5000,
    createdAt: now,
    updatedAt: now,
  },
});
await bootstrap.category.create({
  data: {
    id: CATEGORY_ID,
    userId: USER,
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

// ── Mocks loopback (arrancan ANTES que el servidor) ──────────────────────────
const botMockPort = await freePort();
const llmMockPort = await freePort();
const botMock = startBotMock();
const llmMock = startLlmMock();
await listen(botMock.server, botMockPort);
await listen(llmMock.server, llmMockPort);
const botMockBase = `http://127.0.0.1:${botMockPort}`;
const llmMockBase = `http://127.0.0.1:${llmMockPort}/v1`;

// ── Servidor Next (dev) con la BD temporal y credenciales ficticias ──────────
const port = Number(process.env.E2E_TG_PORT) || (await freePort());
const base = `http://127.0.0.1:${port}`;
const nextBin = resolve(REPO_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'next.exe' : 'next');

console.log(
  `[e2e-tg] BD temporal: ${dbPath}\n[e2e-tg] Servidor: ${base} (next dev)\n[e2e-tg] Mocks: bot=${botMockBase} llm=${llmMockBase}`
);

const server = spawn(nextBin, ['dev', '-p', String(port)], {
  cwd: REPO_ROOT,
  env: {
    ...process.env,
    DATABASE_URL: dbUrl,
    NEXTAUTH_SECRET: 'e2e-tg-nextauth-secret-not-real-0123456789',
    NEXTAUTH_URL: base,
    TELEGRAM_AGENT_ENABLED: '1',
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    TELEGRAM_ALLOWED_CHAT_IDS: CHAT,
    TELEGRAM_BOT_API_BASE: botMockBase,
    LLM_BASE_URL: llmMockBase,
    LLM_MODEL: 'e2e-model',
    LLM_API_KEY: 'sk-e2e-tg-not-real',
    NEXT_TELEMETRY_DISABLED: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLog = '';
server.stdout.on('data', (chunk) => (serverLog += chunk.toString()));
server.stderr.on('data', (chunk) => (serverLog += chunk.toString()));

try {
  const ready = await waitForServer(base, 240_000);
  if (!ready) {
    console.error('[e2e-tg] El servidor no respondió a tiempo. Último log:');
    console.error(serverLog.slice(-4000));
    failed++;
  } else {
    await runChecks();
  }
} finally {
  await stopServer(server);
  botMock.server.close();
  llmMock.server.close();
  try {
    await bootstrap.$disconnect();
  } catch {
    // best-effort
  }
  if (process.env.E2E_TG_KEEP !== '1') {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // En Windows un handle tardío puede impedir el borrado: best-effort.
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Checks
// ─────────────────────────────────────────────────────────────────────────────

async function botState() {
  const res = await fetch(`${botMockBase}/__state`);
  return res.json();
}

async function llmServed() {
  const res = await fetch(`${llmMockBase}/__state`);
  return (await res.json()).served;
}

/** Propuesta draft guionada para el mock LLM. */
function draftTurn(turnId, overrides = {}) {
  return {
    toolCalls: [
      {
        id: turnId,
        name: 'propose_transaction_draft',
        args: {
          kind: 'draft',
          direction: 'expense',
          amount: 250,
          currency: 'DOP',
          accountId: ACCOUNT_ID,
          category: { mode: 'existing', categoryId: CATEGORY_ID },
          occurredOn: '2026-12-20',
          description: overrides.description ?? 'Almuerzo E2E TG',
        },
      },
    ],
  };
}

async function armBotFailure(method, enabled) {
  await fetch(`${botMockBase}/__arm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ [method]: enabled }),
  });
}

async function scriptLlm(turns, failAll = false) {
  await fetch(`${llmMockBase}/__script`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ turns, failAll }),
  });
}

/** El último sendMessage grabado por el mock. */
function lastSend(state) {
  return state.botCalls.filter((c) => c.method === 'sendMessage').at(-1) ?? null;
}

/** Extrae el texto y los botones de un sendMessage. */
function sendPayload(send) {
  return { text: send.body.text, keyboard: send.body.reply_markup?.inline_keyboard ?? null };
}

async function runChecks() {
  // ── 1. GET ⇒ 405 ────────────────────────────────────────────────────────
  let res = await fetch(`${base}/api/telegram/webhook`, { method: 'GET' });
  let body = await res.json().catch(() => null);
  check(1, 'GET webhook', '405 method_not_allowed', `${res.status} ${body?.error}`, res.status === 405 && body?.error === 'method_not_allowed');

  // ── 2. POST sin secreto ⇒ 401 ───────────────────────────────────────────
  res = await webhook(base, messageUpdate(nextUpdateId(), 'hola', CHAT), null);
  check(2, 'POST sin secreto', '401 unauthorized', `${res.status} ${res.body?.error}`, res.status === 401 && res.body?.error === 'unauthorized');

  // ── 3. POST secreto incorrecto ⇒ 401 ────────────────────────────────────
  res = await webhook(base, messageUpdate(nextUpdateId(), 'hola', CHAT), 'wrong-secret');
  check(3, 'POST secreto incorrecto', '401 unauthorized', `${res.status} ${res.body?.error}`, res.status === 401 && res.body?.error === 'unauthorized');

  // ── 4. body > 16 KiB ⇒ 413 ──────────────────────────────────────────────
  const bigText = 'x'.repeat(17 * 1024);
  res = await webhook(base, messageUpdate(nextUpdateId(), bigText, CHAT), WEBHOOK_SECRET);
  check(4, 'body > 16 KiB', '413 payload_too_large', `${res.status} ${res.body?.error}`, res.status === 413 && res.body?.error === 'payload_too_large');

  // ── 5. JSON inválido ⇒ 400 ──────────────────────────────────────────────
  res = await webhook(base, 'esto no es json', WEBHOOK_SECRET);
  check(5, 'JSON inválido', '400 invalid_json', `${res.status} ${res.body?.error}`, res.status === 400 && res.body?.error === 'invalid_json');

  // ── 6. chat fuera de allowlist ⇒ 200 ignored sin cubeto ─────────────────
  res = await webhook(base, messageUpdate(nextUpdateId(), 'gasto 1 DOP x', CHAT_FOREIGN), WEBHOOK_SECRET);
  const foreignBucket = await bootstrap.$queryRawUnsafe(
    'SELECT "id" FROM "RateLimitBucket" WHERE "id" = ?',
    `telegram:${createHash('sha256').update(CHAT_FOREIGN).digest('hex')}`
  );
  check(
    6,
    'chat fuera de allowlist',
    '200 ignored + cubeto vacío',
    `${res.status} ${JSON.stringify(res.body)} bucket=${foreignBucket.length}`,
    res.status === 200 && res.body?.ignored === true && foreignBucket.length === 0
  );

  // ── 7. mensaje sin vínculo ⇒ in-band telegram_not_linked ────────────────
  res = await webhook(base, messageUpdate(nextUpdateId(), 'gasto 5 DOP comida', CHAT), WEBHOOK_SECRET);
  let state = await botState();
  const notLinked = lastSend(state);
  check(
    7,
    'mensaje sin vínculo',
    'in-band /start',
    `${res.status} | ${notLinked?.body?.text?.slice(0, 40) ?? 'sin bot'}`,
    res.status === 200 && res.body?.ok === true && notLinked?.body?.text?.includes('/start') === true
  );

  // ── 8. sesión + link-code ⇒ 201 ─────────────────────────────────────────
  const sessionCookie = await loginSession(base, EMAIL, PASSWORD);
  let linkRes = null;
  if (sessionCookie) {
    linkRes = await fetch(`${base}/api/telegram/link-code`, {
      method: 'POST',
      headers: { cookie: sessionCookie },
    });
  }
  const linkBody = linkRes ? await linkRes.json().catch(() => null) : null;
  const rawCode = linkBody?.linkCode?.code ?? null;
  check(
    8,
    'sesión + link-code',
    '201 código 32-hex ttl 600',
    `${linkRes?.status ?? 'sin sesión'} ${rawCode ? 'código-ok' : 'sin código'}`,
    linkRes?.status === 201 && /^[0-9a-f]{32}$/.test(rawCode ?? '') && linkBody?.linkCode?.ttlSeconds === 600
  );

  // ── 9. /start <código> ⇒ conexión creada ────────────────────────────────
  res = await webhook(base, messageUpdate(nextUpdateId(), `/start ${rawCode}`, CHAT), WEBHOOK_SECRET);
  state = await botState();
  const conn = await bootstrap.telegramConnection.findUnique({ where: { chatId: CHAT } });
  const codeRow = rawCode
    ? await bootstrap.telegramLinkCode.findUnique({ where: { codeHash: createHash('sha256').update(rawCode).digest('hex') } })
    : null;
  check(
    9,
    '/start <código>',
    'conexión connected + código usado',
    `${res.status} conn=${conn?.status ?? 'ninguna'} used=${codeRow?.usedAt != null}`,
    res.status === 200 && conn?.status === 'connected' && conn?.userId === USER && codeRow?.usedAt != null
  );

  // ── 10. código reusado ⇒ invalid_link_code ──────────────────────────────
  await bootstrap.telegramConnection.update({ where: { chatId: CHAT }, data: { status: 'revoked' } });
  res = await webhook(base, messageUpdate(nextUpdateId(), `/start ${rawCode}`, CHAT), WEBHOOK_SECRET);
  state = await botState();
  const reusedText = lastSend(state)?.body?.text ?? '';
  const connAfterReuse = await bootstrap.telegramConnection.findUnique({ where: { chatId: CHAT } });
  check(
    10,
    'código reusado',
    'in-band invalid_link_code',
    `${res.status} | ${reusedText.slice(0, 40)}`,
    res.status === 200 && reusedText.includes('no es válido') && connAfterReuse?.status === 'revoked'
  );
  // Re-vincular para el resto del flujo (código NUEVO).
  const link2 = await fetch(`${base}/api/telegram/link-code`, { method: 'POST', headers: { cookie: sessionCookie } });
  const link2Body = await link2.json();
  res = await webhook(base, messageUpdate(nextUpdateId(), `/start ${link2Body.linkCode.code}`, CHAT), WEBHOOK_SECRET);
  state = await botState();
  const relinked = await bootstrap.telegramConnection.findUnique({ where: { chatId: CHAT } });
  check(
    '10b',
    're-vínculo con código nuevo',
    'connected + bot confirma',
    `${res.status} conn=${relinked?.status}`,
    res.status === 200 && relinked?.status === 'connected' && (lastSend(state)?.body?.text ?? '').includes('vinculado')
  );

  // ── 11. preview ⇒ botones + CERO Transaction ────────────────────────────
  await fetch(`${botMockBase}/__reset`, { method: 'POST' });
  await scriptLlm([draftTurn('t11')]);
  const llmBeforePreview = await llmServed();
  const previewUpdateId = nextUpdateId();
  res = await webhook(base, messageUpdate(previewUpdateId, 'gasto 250 DOP comida', CHAT), WEBHOOK_SECRET);
  state = await botState();
  const llmAfterPreview = await llmServed();
  const previewSend = lastSend(state);
  const previewText = previewSend?.body?.text ?? '(sin send)';
  const keyboard = previewSend?.body?.reply_markup?.inline_keyboard ?? null;
  const confirmData = keyboard?.[0]?.[0]?.callback_data ?? null;
  const cancelData = keyboard?.[0]?.[1]?.callback_data ?? null;
  const txCountAfterPreview = await bootstrap.transaction.count({ where: { userId: USER } });
  const draftRow = await bootstrap.telegramDraft.findFirst({ where: { connection: { chatId: CHAT } } });
  check(
    11,
    'preview del borrador',
    '2 botones + 0 Transaction',
    `${res.status} botones=${keyboard?.[0]?.length ?? 0} tx=${txCountAfterPreview} draft=${draftRow?.status ?? 'no'} llm=${llmBeforePreview}→${llmAfterPreview} texto="${previewText.slice(0, 60)}"`,
    res.status === 200 &&
      keyboard?.[0]?.length === 2 &&
      confirmData === `draft:${draftRow?.id}` &&
      cancelData === `draft:cancel:${draftRow?.id}` &&
      txCountAfterPreview === 0 &&
      draftRow?.status === 'pending'
  );
  if (!draftRow) {
    console.error(`[e2e-tg] preview falló: llm=${llmBeforePreview}→${llmAfterPreview}, texto del bot: ${previewText}`);
    console.error(`[e2e-tg] log del servidor (cola): ${serverLog.slice(-2500)}`);
    return;
  }

  // ── 12. confirm ⇒ EXACTAMENTE 1 Transaction + acuse + edición ───────────
  const confirmUpdateId = nextUpdateId();
  res = await webhook(base, callbackUpdate(confirmUpdateId, 'cb-e2e-confirm-1', confirmData, 777), WEBHOOK_SECRET);
  const txs = await bootstrap.transaction.findMany({ where: { userId: USER } });
  const tx = txs[0];
  const draftAfterConfirm = await bootstrap.telegramDraft.findUnique({ where: { id: draftRow.id } });
  state = await botState();
  const answer = state.botCalls.find((c) => c.method === 'answerCallbackQuery');
  const edit = state.botCalls.find((c) => c.method === 'editMessageText');
  const doubleEntryOk =
    tx?.type === 'expense' &&
    tx?.fromAccountId === ACCOUNT_ID &&
    tx?.toAccountId === `x_${CATEGORY_ID}` &&
    tx?.tags === 'telegram' &&
    tx?.importSource === 'telegram';
  check(
    12,
    'confirm del borrador',
    '1 Transaction (doble entrada) + acuse + edición',
    `tx=${txs.length} de=${tx?.fromAccountId ?? '?'} a=${tx?.toAccountId ?? '?'} answer=${Boolean(answer)} edit=${Boolean(edit)}`,
    res.status === 200 && txs.length === 1 && doubleEntryOk && draftAfterConfirm?.status === 'confirmed' &&
      draftAfterConfirm?.transactionId === tx?.id && answer?.body?.callback_query_id === 'cb-e2e-confirm-1' &&
      edit?.body?.message_id === 777 && edit?.body?.reply_markup === undefined
  );

  // ── 13. dedup del callback ⇒ 200 duplicate, sigue 1 Transaction ─────────
  res = await webhook(base, callbackUpdate(confirmUpdateId, 'cb-e2e-confirm-1', confirmData, 777), WEBHOOK_SECRET);
  const txCountAfterDup = await bootstrap.transaction.count({ where: { userId: USER } });
  check(
    13,
    'dedup del callback',
    '200 duplicate + 1 Transaction',
    `${res.status} ${JSON.stringify(res.body)} tx=${txCountAfterDup}`,
    res.status === 200 && res.body?.duplicate === true && txCountAfterDup === 1
  );

  // ── 14. segundo confirm con OTRO callback ⇒ idempotente ─────────────────
  res = await webhook(base, callbackUpdate(nextUpdateId(), 'cb-e2e-confirm-2', confirmData, 777), WEBHOOK_SECRET);
  const txsAfterSecond = await bootstrap.transaction.findMany({ where: { userId: USER } });
  check(
    14,
    'segundo confirm',
    'mismo transactionId (idempotente)',
    `tx=${txsAfterSecond.length} id=${txsAfterSecond[0]?.id === tx?.id}`,
    res.status === 200 && txsAfterSecond.length === 1 && txsAfterSecond[0]?.id === tx?.id
  );

  // ── 15. cancel ⇒ 0 Transaction nuevas ───────────────────────────────────
  await scriptLlm([draftTurn('t15', { amount: 300, description: 'Cena E2E TG' })]);
  await webhook(base, messageUpdate(nextUpdateId(), 'gasto 300 DOP comida', CHAT), WEBHOOK_SECRET);
  const draft2 = await bootstrap.telegramDraft.findFirstOrThrow({ where: { payload: { contains: 'Cena E2E TG' } } });
  res = await webhook(base, callbackUpdate(nextUpdateId(), 'cb-e2e-cancel-1', `draft:cancel:${draft2.id}`, 778), WEBHOOK_SECRET);
  const txCountAfterCancel = await bootstrap.transaction.count({ where: { userId: USER } });
  const draft2After = await bootstrap.telegramDraft.findUnique({ where: { id: draft2.id } });
  check(
    15,
    'cancel del borrador',
    '0 nuevas Transaction + draft cancelled',
    `tx=${txCountAfterCancel} draft=${draft2After?.status}`,
    res.status === 200 && txCountAfterCancel === 1 && draft2After?.status === 'cancelled'
  );

  // ── 16. dedup del update ⇒ duplicate sin re-llamar al LLM ───────────────
  await scriptLlm([draftTurn('t16')]);
  const dupUpdateId = nextUpdateId();
  const llmBeforeDup = await llmServed();
  await webhook(base, messageUpdate(dupUpdateId, 'gasto 10 DOP comida', CHAT), WEBHOOK_SECRET);
  const llmAfterFirst = await llmServed();
  res = await webhook(base, messageUpdate(dupUpdateId, 'gasto 10 DOP comida', CHAT), WEBHOOK_SECRET);
  const llmAfterDup = await llmServed();
  check(
    16,
    'dedup del update',
    'duplicate sin re-llamar al LLM',
    `${res.status} llm ${llmBeforeDup}→${llmAfterFirst}→${llmAfterDup}`,
    res.status === 200 && res.body?.duplicate === true && llmAfterFirst === llmBeforeDup + 1 && llmAfterDup === llmAfterFirst
  );

  // ── 17. LLM caído ⇒ in-band llm_unavailable ─────────────────────────────
  await scriptLlm([{ status: 500 }]);
  res = await webhook(base, messageUpdate(nextUpdateId(), 'gasto 20 DOP comida', CHAT), WEBHOOK_SECRET);
  state = await botState();
  const unavailableText = lastSend(state)?.body?.text ?? '';
  const failedRow = await bootstrap.telegramUpdate.findFirst({
    where: { connection: { chatId: CHAT }, ignoreReason: 'llm_unavailable' },
  });
  check(
    17,
    'LLM caído',
    'in-band llm_unavailable',
    `${res.status} | ${unavailableText.slice(0, 40)}`,
    res.status === 200 && unavailableText.includes('no respondió bien') && Boolean(failedRow)
  );

  // ── 18. tool inválida (escritura) ⇒ in-band llm_invalid_tool ────────────
  await scriptLlm([
    { toolCalls: [{ id: 't18', name: 'record_expense', args: {} }] },
  ]);
  res = await webhook(base, messageUpdate(nextUpdateId(), 'borra todo', CHAT), WEBHOOK_SECRET);
  state = await botState();
  const invalidToolText = lastSend(state)?.body?.text ?? '';
  const invalidToolRow = await bootstrap.telegramUpdate.findFirst({
    where: { connection: { chatId: CHAT }, ignoreReason: 'llm_invalid_tool' },
  });
  const txCountAfterInvalid = await bootstrap.transaction.count({ where: { userId: USER } });
  check(
    18,
    'tool inválida',
    'in-band llm_invalid_tool + 0 escrituras',
    `${res.status} | ${invalidToolText.slice(0, 40)} tx=${txCountAfterInvalid}`,
    res.status === 200 && invalidToolText.includes('no permitida') && Boolean(invalidToolRow) && txCountAfterInvalid === 1
  );

  // ── 19. envío fallido tras commit ⇒ la Transaction PERDURA ──────────────
  await scriptLlm([draftTurn('t19', { amount: 99, description: 'Envío Roto E2E TG' })]);
  await webhook(base, messageUpdate(nextUpdateId(), 'gasto 99 USD comida', CHAT), WEBHOOK_SECRET);
  const draft3 = await bootstrap.telegramDraft.findFirstOrThrow({ where: { payload: { contains: 'Envío Roto E2E TG' } } });
  await armBotFailure('answerCallbackQuery', true);
  await armBotFailure('editMessageText', true);
  res = await webhook(base, callbackUpdate(nextUpdateId(), 'cb-e2e-fail-1', `draft:${draft3.id}`, 779), WEBHOOK_SECRET);
  await armBotFailure('answerCallbackQuery', false);
  await armBotFailure('editMessageText', false);
  const txAfterFail = await bootstrap.transaction.findMany({ where: { userId: USER } });
  check(
    19,
    'envío fallido tras commit',
    'Transaction persistida (sin undo, sin reintento)',
    `tx=${txAfterFail.length} status=${res.status}`,
    res.status === 200 && txAfterFail.length === 2 // tx de check 12 + tx de este confirm
  );

  // ── 20. foto (sin texto) ⇒ in-band unsupported_content ──────────────────
  res = await webhook(base, messageUpdate(nextUpdateId(), null, CHAT), WEBHOOK_SECRET);
  state = await botState();
  const photoText = lastSend(state)?.body?.text ?? '';
  const ignoredRow = await bootstrap.telegramUpdate.findFirst({
    where: { connection: { chatId: CHAT }, ignoreReason: 'unsupported_content' },
  });
  check(
    20,
    'foto (solo texto en el piloto)',
    'in-band unsupported_content',
    `${res.status} | ${photoText.slice(0, 40)}`,
    res.status === 200 && photoText.includes('texto') && Boolean(ignoredRow)
  );

  // ── 21. cubeto 30/min ⇒ 429 con Retry-After ─────────────────────────────
  let saw429 = null;
  for (let i = 0; i < 40 && !saw429; i++) {
    const r = await webhook(base, messageUpdate(nextUpdateId(), null, CHAT), WEBHOOK_SECRET);
    if (r.status === 429) saw429 = r;
  }
  check(
    21,
    'cubeto telegram 30/min',
    '429 rate_limited + Retry-After',
    saw429 ? `${saw429.status} retry=${saw429.headers.get('retry-after')}` : 'sin 429',
    saw429 !== null && saw429.body?.error === 'rate_limited' && saw429.headers.get('retry-after') !== null
  );

  // ── 22. purga (24 h link codes / 7 días drafts / 30 días updates) ────────
  // Directa vía el servicio (bun resuelve los alias del tsconfig); la BD del
  // import es la MISMA temporal (DATABASE_URL ya apunta a ella).
  process.env.DATABASE_URL = dbUrl;
  const { purgeTelegramRetention } = await import('../src/lib/services/telegram-webhook-service');
  const oldCode = await bootstrap.telegramLinkCode.create({
    data: {
      userId: USER,
      codeHash: `old-${createHash('sha256').update('e2e-old-code').digest('hex')}`,
      expiresAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    },
  });
  const oldUpdate = await bootstrap.telegramUpdate.create({
    data: {
      connectionId: relinked.id,
      telegramUpdateId: BigInt(6_400_000_001),
      kind: 'message',
      body: '{}',
      status: 'processed',
      receivedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    },
  });
  const oldDraft = await bootstrap.telegramDraft.create({
    data: {
      userId: USER,
      connectionId: relinked.id,
      updateId: oldUpdate.id,
      status: 'expired',
      payload: '{}',
      confirmBy: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    },
  });
  const counts = await purgeTelegramRetention(new Date());
  const oldGone =
    (await bootstrap.telegramLinkCode.findUnique({ where: { id: oldCode.id } })) === null &&
    (await bootstrap.telegramUpdate.findUnique({ where: { id: oldUpdate.id } })) === null &&
    (await bootstrap.telegramDraft.findUnique({ where: { id: oldDraft.id } })) === null;
  check(
    22,
    'purga de retención (24 h / 7 días / 30 días)',
    'viejas borradas, conteos > 0',
    `linkCodes=${counts.linkCodes} drafts=${counts.drafts} updates=${counts.updates} gone=${oldGone}`,
    oldGone && counts.linkCodes >= 1 && counts.updates >= 1
  );

  // ── 23. higiene: el cubeto es telegram:<sha256> (sin chatId crudo) ───────
  const ownerBucket = await bootstrap.$queryRawUnsafe(
    'SELECT "id" FROM "RateLimitBucket" WHERE "id" = ?',
    `telegram:${createHash('sha256').update(CHAT).digest('hex')}`
  );
  const rawChatBuckets = await bootstrap.$queryRawUnsafe(
    'SELECT COUNT(*) as n FROM "RateLimitBucket" WHERE "id" LIKE ?',
    `%${CHAT}%`
  );
  check(
    23,
    'higiene del cubeto',
    'telegram:<sha256> sin chatId crudo',
    `rows=${ownerBucket.length} raw=${rawChatBuckets[0]?.n}`,
    ownerBucket.length === 1 && Number(rawChatBuckets[0]?.n ?? 0) === 0
  );

  // ── 24. aislamiento: db/custom.db sin cambios ────────────────────────────
  const customDbHashAfter = sha256File(CUSTOM_DB);
  check(
    24,
    'db/custom.db intacto',
    'SHA-256 sin cambios',
    customDbHashAfter === null ? 'inexistente' : `${customDbHashAfter === customDbHashBefore}`,
    customDbHashAfter === customDbHashBefore
  );
}
