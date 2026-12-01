#!/usr/bin/env bun
/**
 * E2E test suite for PHASE 1 of the services layer (SDD §6 / convention 12).
 *
 * Verifies, against a local server (20 checks):
 *   1-2.  GET /api/v1/net-worth       (401 sin key · 200 con shape + patrimonio)
 *   3-6.  GET /api/v1/budget-progress (401 · 200 · 400 invalid_month · scope month)
 *   7-9.  GET /api/v1/alerts          (401 · 200 + shape · 400 invalid_month)
 *  10-11. GET /api/v1/categories      (401 · 200 + color como token)
 *  12.    GET /api/v1/summary         (contrato v1 CONGELADO: no convierte)
 *  13-16. GET /api/agent/summary      (headers de deprecación · 401 · 400 · shape 16 claves)
 *  17.    GET /api/agent/categories   (shape intacto + sucesor v1 en el Link)
 *  18.    GET /api/agent/transactions (shape intacto)
 *  19.    POST /api/agent/transactions (doble entrada inválida → 400)
 *  20.    POST /api/v1/expenses       (amount inválido → 422)
 *
 * Usage:
 *   bun scripts/e2e-phase1-services.js --base http://localhost:3000 --key fz_...
 *
 * Or via environment variables:
 *   E2E_BASE_URL=http://localhost:3000 FINZEN_API_KEY=fz_...
 *
 * The API key is NEVER logged (only its presence). The suite NEVER writes:
 * every mutating check uses an INVALID payload that the API rejects before
 * touching the database.
 *
 * Exit code: 0 if all steps pass, 1 otherwise.
 */

// La fecha de `Sunset` se IMPORTA de la fuente de verdad (no se hardcodea):
// así el E2E no puede quedar desfasado respecto al contrato.
import { LEGACY_API_SUNSET } from '../src/lib/http/deprecation.ts';

// ─────────────────────────────────────────────────────────────
// CLI args + config
// ─────────────────────────────────────────────────────────────

function argValue(name) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(`--${name}`);
  if (i !== -1 && i + 1 < argv.length) return argv[i + 1];
  return undefined;
}

const BASE = (argValue('base') || process.env.E2E_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const KEY = argValue('key') || process.env.FINZEN_API_KEY;

if (!KEY) {
  console.error('Missing API key: pass --key fz_... or set FINZEN_API_KEY');
  process.exit(1);
}

/** `Sunset` compartido: se IMPORTA de `src/lib/http/deprecation.ts` (A7). */
const SUNSET = LEGACY_API_SUNSET;

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

/** Call. Returns { status, json, headers }. */
async function call(method, path, body, apiKey) {
  const headers = {};
  if (apiKey) headers['X-API-Key'] = apiKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json, headers: res.headers };
}

let passed = 0;
let failed = 0;

function check(n, name, expected, got, ok) {
  if (ok) {
    passed++;
    console.log(`✓ ${n}. ${name} — expected ${expected}, got ${got}`);
  } else {
    failed++;
    console.log(`✗ ${n}. ${name} — expected ${expected}, got ${got}`);
  }
}

/** ¿El objeto tiene EXACTAMENTE estas claves? */
function hasExactKeys(obj, keys) {
  if (!obj || typeof obj !== 'object') return false;
  const actual = Object.keys(obj).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((k, i) => k === expected[i]);
}

/** ¿La respuesta es un error v1 canónico? */
function isV1Error(res, status, error) {
  return (
    res.status === status &&
    res.json?.success === false &&
    res.json?.error === error &&
    typeof res.json?.message === 'string' &&
    res.json.message.length > 0
  );
}

/** ¿La respuesta lleva los 3 headers de deprecación? */
function hasDeprecationHeaders(res, successor) {
  const link = res.headers.get('link') || '';
  return (
    res.headers.get('deprecation') === 'true' &&
    res.headers.get('sunset') === SUNSET &&
    link.includes('rel="successor-version"') &&
    link.includes(successor)
  );
}

/** Claves del shape de éxito del legacy summary (CONGELADO: 16 claves). */
const LEGACY_SUMMARY_KEYS = [
  'success',
  'user',
  'baseCurrency',
  'language',
  'period',
  'netWorth',
  'totalAssets',
  'totalLiabilities',
  'monthIncome',
  'monthExpenses',
  'savings',
  'savingsRatio',
  'transactionCount',
  'budgetProgress',
  'alerts',
  'recentTransactions',
];

// ─────────────────────────────────────────────────────────────
// Test suite
// ─────────────────────────────────────────────────────────────

async function main() {
  // ── 1-2. /api/v1/net-worth ────────────────────────────────────────────────
  let res = await call('GET', '/api/v1/net-worth');
  check(1, 'v1 net-worth sin key', 'status 401, error missing_api_key',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 401, 'missing_api_key'));

  res = await call('GET', '/api/v1/net-worth', undefined, KEY);
  const nw = res.json;
  check(2, 'v1 net-worth con key', 'status 200 + shape + patrimonio coherente',
    `status ${res.status}, keys ${nw ? Object.keys(nw).sort().join(',') : '—'}`,
    res.status === 200 &&
      nw?.success === true &&
      hasExactKeys(nw, ['success', 'currency', 'netWorth', 'assets', 'equity', 'liabilities']) &&
      typeof nw.netWorth === 'number' &&
      typeof nw.assets === 'number' &&
      typeof nw.equity === 'number' &&
      typeof nw.liabilities === 'number' &&
      Math.abs(nw.netWorth - (nw.assets + nw.equity - nw.liabilities)) < 0.01);

  // ── 3-6. /api/v1/budget-progress ─────────────────────────────────────────
  res = await call('GET', '/api/v1/budget-progress');
  check(3, 'v1 budget-progress sin key', 'status 401, error missing_api_key',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 401, 'missing_api_key'));

  res = await call('GET', '/api/v1/budget-progress', undefined, KEY);
  const bp = res.json;
  check(4, 'v1 budget-progress con key', 'status 200 + shape + periodo',
    `status ${res.status}, scope ${bp?.period?.scope}, count ${bp?.count}`,
    res.status === 200 &&
      bp?.success === true &&
      hasExactKeys(bp, ['success', 'currency', 'period', 'count', 'budgetProgress']) &&
      hasExactKeys(bp.period, ['from', 'to', 'scope']) &&
      typeof bp.count === 'number' &&
      Array.isArray(bp.budgetProgress) &&
      bp.count === bp.budgetProgress.length);

  res = await call('GET', '/api/v1/budget-progress?month=2026-13', undefined, KEY);
  check(5, 'v1 budget-progress con month inválido', 'status 400, error invalid_month',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 400, 'invalid_month'));

  res = await call('GET', '/api/v1/budget-progress?month=2026-11', undefined, KEY);
  check(6, 'v1 budget-progress con month válido', 'status 200 + scope month',
    `status ${res.status}, scope ${res.json?.period?.scope}`,
    res.status === 200 && res.json?.success === true && res.json?.period?.scope === 'month');

  // ── 7-9. /api/v1/alerts ──────────────────────────────────────────────────
  res = await call('GET', '/api/v1/alerts');
  check(7, 'v1 alerts sin key', 'status 401, error missing_api_key',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 401, 'missing_api_key'));

  res = await call('GET', '/api/v1/alerts', undefined, KEY);
  const al = res.json;
  check(8, 'v1 alerts con key', 'status 200 + shape + count coherente',
    `status ${res.status}, count ${al?.count}`,
    res.status === 200 &&
      al?.success === true &&
      hasExactKeys(al, ['success', 'month', 'currency', 'count', 'alerts']) &&
      Array.isArray(al.alerts) &&
      al.count === al.alerts.length &&
      al.alerts.every(
        (a) =>
          hasExactKeys(a, [
            'id',
            'type',
            'severity',
            'titleEs',
            'titleEn',
            'messageEs',
            'messageEn',
            'data',
          ])
      ));

  res = await call('GET', '/api/v1/alerts?month=noviembre', undefined, KEY);
  check(9, 'v1 alerts con month inválido', 'status 400, error invalid_month',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 400, 'invalid_month'));

  // ── 10-11. /api/v1/categories ────────────────────────────────────────────
  res = await call('GET', '/api/v1/categories');
  check(10, 'v1 categories sin key', 'status 401, error missing_api_key',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 401, 'missing_api_key'));

  res = await call('GET', '/api/v1/categories', undefined, KEY);
  const cats = res.json;
  check(11, 'v1 categories con key', 'status 200 + count + color como token',
    `status ${res.status}, count ${cats?.count}`,
    res.status === 200 &&
      cats?.success === true &&
      hasExactKeys(cats, ['success', 'count', 'categories']) &&
      typeof cats.count === 'number' &&
      Array.isArray(cats.categories) &&
      cats.count === cats.categories.length &&
      cats.categories.every(
        (c) =>
          hasExactKeys(c, [
            'id',
            'name',
            'nameEs',
            'nameEn',
            'icon',
            'color',
            'direction',
            'isSystem',
          ]) && /^cat-\d{1,2}$/.test(c.color || '')
      ));

  // ── 12. /api/v1/summary (CONTRATO CONGELADO: NO convierte) ───────────────
  res = await call('GET', '/api/v1/summary?month=2026-11', undefined, KEY);
  const sum = res.json;
  check(12, 'v1 summary (congelado)', 'status 200 + shape expenses/income/net',
    `status ${res.status}, currency ${sum?.currency}`,
    res.status === 200 &&
      sum?.success === true &&
      hasExactKeys(sum, ['success', 'month', 'currency', 'expenses', 'income', 'net']) &&
      typeof sum.currency === 'string' &&
      typeof sum.net === 'number');

  // ── 13-16. /api/agent/summary (legacy deprecado) ─────────────────────────
  res = await call('GET', '/api/agent/summary', undefined, KEY);
  check(13, 'legacy summary con key', 'status 200 + Deprecation/Sunset/Link con los 4 sucesores',
    `status ${res.status}, link ${res.headers.get('link')}`,
    res.status === 200 &&
      res.json?.success === true &&
      hasDeprecationHeaders(res, '/api/v1/summary') &&
      (res.headers.get('link') || '').includes('/api/v1/net-worth') &&
      (res.headers.get('link') || '').includes('/api/v1/budget-progress') &&
      (res.headers.get('link') || '').includes('/api/v1/alerts'));

  res = await call('GET', '/api/agent/summary');
  check(14, 'legacy summary sin key', 'status 401 + headers de deprecación',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 401, 'missing_api_key') && res.headers.get('deprecation') === 'true');

  res = await call('GET', '/api/agent/summary?month=2026-13', undefined, KEY);
  check(15, 'legacy summary con month inválido', 'status 400, error invalid_month',
    `status ${res.status}, error ${res.json?.error}`,
    isV1Error(res, 400, 'invalid_month') && res.headers.get('deprecation') === 'true');

  res = await call('GET', '/api/agent/summary?month=2026-11', undefined, KEY);
  const ls = res.json;
  const firstAlert = Array.isArray(ls?.alerts) ? ls.alerts[0] : undefined;
  const firstProgress = Array.isArray(ls?.budgetProgress) ? ls.budgetProgress[0] : undefined;
  const firstRecent = Array.isArray(ls?.recentTransactions) ? ls.recentTransactions[0] : undefined;
  check(16, 'legacy summary conserva su shape (16 claves + sub-shapes)',
    '16 claves en la raíz, 2 en alerts[0], 8 en budgetProgress[0], 8 en recentTransactions[0]',
    `raíz ${ls ? Object.keys(ls).length : 0}, alerts ${firstAlert ? Object.keys(firstAlert).length : 0}, budgetProgress ${firstProgress ? Object.keys(firstProgress).length : 0}, recentTransactions ${firstRecent ? Object.keys(firstRecent).length : 0}`,
    res.status === 200 &&
      hasExactKeys(ls, LEGACY_SUMMARY_KEYS) &&
      (firstAlert === undefined || hasExactKeys(firstAlert, ['severity', 'message'])) &&
      (firstProgress === undefined ||
        hasExactKeys(firstProgress, [
          'category',
          'categoryEs',
          'icon',
          'planned',
          'spent',
          'remaining',
          'pct',
          'threshold',
        ])) &&
      (firstRecent === undefined ||
        hasExactKeys(firstRecent, [
          'id',
          'type',
          'amount',
          'currency',
          'description',
          'date',
          'category',
          'categoryEs',
        ])));

  // ── 17. /api/agent/categories ────────────────────────────────────────────
  res = await call('GET', '/api/agent/categories', undefined, KEY);
  const lc = res.json;
  const firstCat = Array.isArray(lc?.categories) ? lc.categories[0] : undefined;
  check(17, 'legacy categories con key', 'status 200 + count + 8 claves + sucesor v1',
    `status ${res.status}, count ${lc?.count}`,
    res.status === 200 &&
      lc?.success === true &&
      typeof lc.count === 'number' &&
      Array.isArray(lc.categories) &&
      lc.count === lc.categories.length &&
      (firstCat === undefined ||
        hasExactKeys(firstCat, [
          'id',
          'name',
          'nameEs',
          'nameEn',
          'icon',
          'color',
          'direction',
          'isSystem',
        ])) &&
      hasDeprecationHeaders(res, '/api/v1/categories'));

  // ── 18. /api/agent/transactions (GET + POST sin escritura) ───────────────
  res = await call('GET', '/api/agent/transactions?limit=5', undefined, KEY);
  const lt = res.json;
  const firstTx = Array.isArray(lt?.transactions) ? lt.transactions[0] : undefined;
  check(18, 'legacy transactions (GET shape + POST con doble entrada inválida)',
    'GET 200 + shape intacto · POST 400 invalid_transaction',
    `GET status ${res.status}, count ${lt?.count}`,
    res.status === 200 &&
      lt?.success === true &&
      typeof lt.count === 'number' &&
      Array.isArray(lt.transactions) &&
      lt.count === lt.transactions.length &&
      (firstTx === undefined ||
        hasExactKeys(firstTx, [
          'id',
          'type',
          'amount',
          'currency',
          'description',
          'date',
          'categoryId',
          'category',
          'tags',
          'importSource',
        ])) &&
      hasDeprecationHeaders(res, '/api/v1/expenses'));

  // El POST usa un payload INVÁLIDO a propósito: la API lo rechaza ANTES de
  // escribir (el guard de doble entrada), así que el E2E no ensucia la BD.
  const badPost = await call(
    'POST',
    '/api/agent/transactions',
    {
      type: 'expense',
      amount: 1,
      fromAccountId: 'cuenta-inexistente-e2e',
      toAccountId: 'otra-cuenta-inexistente-e2e',
      categoryId: 'categoria-inexistente-e2e',
    },
    KEY
  );
  check(19, 'legacy POST con doble entrada inválida', 'status 400, error invalid_transaction',
    `status ${badPost.status}, error ${badPost.json?.error}`,
    isV1Error(badPost, 400, 'invalid_transaction'));

  // El POST v1 con amount inválido tampoco escribe (el contrato v1 CONGELADO
  // responde 422 en los errores de validación).
  const badExpense = await call('POST', '/api/v1/expenses', { amount: -5 }, KEY);
  check(20, 'v1 POST expense con amount inválido', 'status 422, error invalid_amount',
    `status ${badExpense.status}, error ${badExpense.json?.error}`,
    isV1Error(badExpense, 422, 'invalid_amount'));
}

try {
  await main();
} catch (err) {
  console.error('Suite crashed:', err?.message || err);
  failed++;
}

console.log(`RESULT: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`${failed} step(s) FAILED`);
  process.exitCode = 1;
}
