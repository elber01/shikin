import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Contrato público de la API v1 (10-U4).
 *
 * Este suite NO toca la base de datos:
 * - `src/lib/db.ts` REAL nunca se importa (crea un `PrismaClient` al
 *   importarse). Se sustituye por un fake con `vi.mock('@/lib/db')` que
 *   registra cada llamada para poder afirmar "0 llamadas a la BD".
 * - La petición sin API key debe fallar ANTES de `validateApiKey()`, que es
 *   lo único que consulta la tabla `ApiKey`.
 *
 * Además se hace un ESCANEO ESTÁTICO de `src/app/api/v1/**\/route.ts` para
 * comprobar que todo error público usa el shape canónico
 * `{ success: false, error: "<snake_case>", message: "..." }`.
 */

/** Registro de llamadas a la BD (fake en memoria). */
const dbCalls = vi.hoisted<string[]>(() => []);

/**
 * Permisos de la key de prueba — CONMUTABLES por test (Ola 2): el suite
 * verifica que los 4 GET exigen `read` (key write-only ⇒ 403 `forbidden`)
 * y que una key `read,write` sigue leyendo (regresión).
 */
const permissionsState = vi.hoisted(() => ({ permissions: 'read,write' }));

/** Registro de llamadas a la capa de servicios (fake en memoria). */
const serviceCalls = vi.hoisted<string[]>(() => []);

/** Key de prueba (NUNCA una key real). */
const VALID_KEY = 'fz_test_key_for_contract';

vi.mock('@/lib/db', async () => {
  const { createHash } = await import('node:crypto');
  const validKeyHash = createHash('sha256').update('fz_test_key_for_contract').digest('hex');

  return {
    db: {
      apiKey: {
        findUnique: async (args: { where: { keyHash: string } }) => {
          dbCalls.push('apiKey.findUnique');
          if (args?.where?.keyHash === validKeyHash) {
            return {
              id: 'apikey-contract-1',
              isActive: true,
              expiresAt: null,
              permissions: permissionsState.permissions,
              user: {
                id: 'user-contract-1',
                email: 'v1-contract@example.invalid',
                name: 'V1 Contract',
              },
            };
          }
          return null;
        },
        update: async () => {
          dbCalls.push('apiKey.update');
          return null;
        },
      },
    },
    ensureDb: async () => {
      dbCalls.push('ensureDb');
    },
  };
});

/**
 * Los servicios que proyectan los 4 GET se sustituyen por fakes que
 * REGISTRAN llamadas: permiten afirmar «0 llamadas a servicios» en el 403
 * y «≥ 1 llamada» en el 200 (Ola 2 — permiso `read`).
 */
vi.mock('@/lib/services/analytics-service', () => ({
  getV1MonthlySummaryForUser: async (_userId: string, month: string) => {
    serviceCalls.push(`getV1MonthlySummaryForUser:${month}`);
    return {
      currency: 'DOP',
      expenses: { total: 0, count: 0, byCategory: [] },
      income: { total: 0, count: 0, byCategory: [] },
      net: 0,
    };
  },
}));

vi.mock('@/lib/services/accounts-service', () => ({
  createAccountForUser: async () => {
    serviceCalls.push('createAccountForUser');
    throw new Error('no se usa en este suite');
  },
  listAccountsForUser: async () => {
    serviceCalls.push('listAccountsForUser');
    return [];
  },
}));

vi.mock('@/lib/services/transactions-service', () => ({
  listTransactionsForUser: async (_userId: string, opts: { mode: string }) => {
    serviceCalls.push(`listTransactionsForUser:${opts.mode}`);
    return { expenses: [], incomes: [] };
  },
  recordExpenseForUser: async () => {
    serviceCalls.push('recordExpenseForUser');
    throw new Error('no se usa en este suite');
  },
  recordIncomeForUser: async () => {
    serviceCalls.push('recordIncomeForUser');
    throw new Error('no se usa en este suite');
  },
}));

const { authenticateV1Request } = await import('@/lib/auth/v1-api');

/** Los 4 GET que ganan el check de permiso `read` (Ola 2). */
const { GET: summaryGet } = await import('@/app/api/v1/summary/route');
const { GET: accountsGet } = await import('@/app/api/v1/accounts/route');
const { GET: expensesGet } = await import('@/app/api/v1/expenses/route');
const { GET: incomesGet } = await import('@/app/api/v1/incomes/route');

const V1_ROOT = resolve(process.cwd(), 'src', 'app', 'api', 'v1');
const SERVICES_ROOT = resolve(process.cwd(), 'src', 'lib', 'services');

/**
 * Módulos de **TRANSPORTE v1** compartidos por las rutas (Fase 2 · paso 10).
 *
 * `transactionErrorResponse` se extrajo de las 4 rutas de transacciones a
 * `src/lib/http/v1-errors.ts`: los códigos públicos que antes vivían como
 * literales en cada ruta ahora se traducen en un único sitio (la extracción es
 * **preservadora**: mismos status, mismo body, mismos 9 códigos públicos).
 * El escaneo estático de este suite sigue cubriéndolos: ahora incluye el
 * módulo compartido y las uniones de códigos del servicio.
 */
const V1_TRANSPORT_FILES = [resolve(process.cwd(), 'src', 'lib', 'http', 'v1-errors.ts')];

/** Snake_case: minúsculas, dígitos y guiones bajos; nada más. */
const SNAKE_CASE = /^[a-z0-9_]+$/;

/**
 * El LOCK de 9 códigos públicos v1 (§4.2 de `docs/specs/api-v1.md`).
 * La Ola 2 · Paso 2 NO lo cambia: los 4 GET ganan el check `read`, pero la
 * única emisión nueva (`forbidden`) ya estaba en el lock.
 */
const LOCKED_V1_ERROR_CODES = [
  'account_not_found',
  'forbidden',
  'invalid_amount',
  'invalid_currency',
  'invalid_date',
  'invalid_json',
  'invalid_month',
  'no_account',
  'not_found',
] as const;

interface ErrorBody {
  success: boolean;
  error: string;
  message: string;
}

function collectRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (entry === 'route.ts') {
      out.push(full);
      continue;
    }
    // `readdirSync(dir, { withFileTypes: true })` no se usa para no depender de
    // tipos de Node en el type-check; los subdirectorios son los únicos que
    // contienen `route.ts` y se detectan por el intento de lectura.
    try {
      out.push(...collectRouteFiles(full));
    } catch {
      // no es un directorio -> se ignora
    }
  }
  return out;
}

/** Quita comentarios de bloque y de línea (el código real, no la prosa). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/**
 * Extrae los LITERALES de la forma `clave: 'x'` / `clave: "x"` /
 * `clave: \`x\`` (las tres comillas). Un valor dinámico (`error: result.code`)
 * NO se captura aquí: lo cubre el escaneo de los `code:` de los servicios.
 */
function extractKeyLiterals(src: string, key: string): string[] {
  const out: string[] = [];
  const pattern = new RegExp(`\\b${key}\\s*:\\s*(['"\`])([^'"\`]*)\\1`, 'g');
  for (const match of src.matchAll(pattern)) {
    out.push(match[2]);
  }
  return out;
}

/** Ficheros `.ts` de la capa de servicios (excluye sus `__tests__`). */
function collectServiceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__') continue;
    const full = join(dir, entry);
    if (entry.endsWith('.ts')) {
      out.push(full);
      continue;
    }
    try {
      out.push(...collectServiceFiles(full));
    } catch {
      // no es un directorio -> se ignora
    }
  }
  return out;
}

/**
 * Extrae el primer argumento de cada llamada `NextResponse.json(...)`.
 * Devuelve un array de textos (el contenido entre paréntesis balanceados).
 */
function extractJsonArgs(src: string): string[] {
  const args: string[] = [];
  const marker = 'NextResponse.json(';
  let idx = src.indexOf(marker);
  while (idx !== -1) {
    const open = idx + marker.length - 1; // índice del '('
    let depth = 0;
    let i = open;
    let inStr: string | null = null;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (inStr) {
        if (ch === '\\') {
          i++;
        } else if (ch === inStr) {
          inStr = null;
        }
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        inStr = ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
    }
    args.push(src.slice(open + 1, i - 1));
    idx = src.indexOf(marker, i);
  }
  return args;
}

describe('API v1 — contrato de errores', () => {
  it('responde 401 missing_api_key sin tocar la BD', async () => {
    dbCalls.length = 0;

    const result = await authenticateV1Request(new Request('http://localhost/api/v1/summary'));

    expect(result.ok).toBe(false);
    expect(result.response).toBeDefined();
    expect(result.response!.status).toBe(401);

    const body = (await result.response!.json()) as ErrorBody;
    expect(body.success).toBe(false);
    expect(body.error).toBe('missing_api_key');
    expect(typeof body.message).toBe('string');
    expect(body.message.length).toBeGreaterThan(0);

    // El `error` es siempre snake_case.
    expect(body.error).toMatch(SNAKE_CASE);

    // 0 llamadas a la BD: el fallo ocurre ANTES de `validateApiKey()`.
    expect(dbCalls).toEqual([]);
  });

  it('rechaza una API key inválida con invalid_api_key (401) y sin escrituras', async () => {
    dbCalls.length = 0;

    const result = await authenticateV1Request(
      new Request('http://localhost/api/v1/summary', { headers: { 'x-api-key': 'fz_not_a_real_key' } })
    );

    expect(result.ok).toBe(false);
    expect(result.response!.status).toBe(401);

    const body = (await result.response!.json()) as ErrorBody;
    expect(body.success).toBe(false);
    expect(body.error).toBe('invalid_api_key');
    expect(body.error).toMatch(SNAKE_CASE);

    // La BD real nunca se escribe: el fake solo registra, no persiste.
    expect(dbCalls.filter((c) => c === 'apiKey.update')).toEqual([]);
  });
});

describe('API v1 — rate limit compartido', () => {
  /** Request con la key de prueba válida (fake de la BD). */
  function requestWithKey(path = '/api/v1/accounts'): Request {
    return new Request(`http://localhost${path}`, { headers: { 'x-api-key': VALID_KEY } });
  }

  /** Store que siempre devuelve el cubeto por encima del límite. */
  function exhaustedStore() {
    return {
      hit: async () => ({
        hits: 61,
        windowStartMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      }),
    };
  }

  /** Store que siempre falla (tabla ausente / Turso caído). */
  function failingStore() {
    return {
      hit: async () => {
        throw new Error('no such table: RateLimitBucket');
      },
    };
  }

  it('responde 429 rate_limited con el body y los headers obligatorios', async () => {
    const result = await authenticateV1Request(requestWithKey(), { store: exhaustedStore() });

    expect(result.ok).toBe(false);
    expect(result.response).toBeDefined();
    expect(result.response!.status).toBe(429);

    const body = (await result.response!.json()) as ErrorBody;
    expect(body.success).toBe(false);
    expect(body.error).toBe('rate_limited');
    expect(body.error).toMatch(SNAKE_CASE);
    expect(body.message).toMatch(/^Too many requests\. Retry in \d+s\.$/);

    // Headers obligatorios (los 3 previos + los 2 nuevos).
    const retryAfter = result.response!.headers.get('retry-after');
    expect(retryAfter).not.toBeNull();
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    expect(result.response!.headers.get('x-ratelimit-limit')).toBe('60');
    expect(result.response!.headers.get('x-ratelimit-window')).toBe('60s');
    expect(result.response!.headers.get('x-ratelimit-remaining')).toBe('0');
    const reset = result.response!.headers.get('x-ratelimit-reset');
    expect(reset).not.toBeNull();
    expect(Number(reset)).toBeGreaterThan(0);
    // El mensaje del body concuerda con el header.
    expect(body.message).toBe(`Too many requests. Retry in ${retryAfter}s.`);
  });

  it('el 429 NO depende del store real: la decisión viene del cubeto inyectado', async () => {
    const result = await authenticateV1Request(requestWithKey('/api/v1/summary'), {
      store: exhaustedStore(),
    });
    expect(result.response!.status).toBe(429);
    expect(result.rateLimit?.ok).toBe(false);
    expect(result.rateLimit?.remaining).toBe(0);
    expect(result.rateLimit?.limit).toBe(60);
  });

  it('modo strict: si el store compartido falla, responde 503 rate_limit_unavailable', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.env.FINZEN_RATE_LIMIT_FAIL_MODE;
    process.env.FINZEN_RATE_LIMIT_FAIL_MODE = 'strict';

    try {
      const result = await authenticateV1Request(requestWithKey(), { store: failingStore() });

      expect(result.ok).toBe(false);
      expect(result.response!.status).toBe(503);

      const body = (await result.response!.json()) as ErrorBody;
      expect(body.success).toBe(false);
      expect(body.error).toBe('rate_limit_unavailable');
      expect(body.error).toMatch(SNAKE_CASE);
      expect(body.message).toBe('Rate limiter temporarily unavailable');
    } finally {
      if (previous === undefined) delete process.env.FINZEN_RATE_LIMIT_FAIL_MODE;
      else process.env.FINZEN_RATE_LIMIT_FAIL_MODE = previous;
      spy.mockRestore();
    }
  });

  it('modo fallback (por defecto): si el store compartido falla, NO hay 5xx', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.env.FINZEN_RATE_LIMIT_FAIL_MODE;
    delete process.env.FINZEN_RATE_LIMIT_FAIL_MODE;

    try {
      const result = await authenticateV1Request(requestWithKey(), { store: failingStore() });

      expect(result.ok).toBe(true);
      expect(result.response).toBeUndefined();
      expect(result.rateLimit?.degraded).toBe(true);
      expect(result.rateLimit?.ok).toBe(true);
    } finally {
      if (previous !== undefined) process.env.FINZEN_RATE_LIMIT_FAIL_MODE = previous;
      spy.mockRestore();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Ola 2 · Paso 2 (2.2.3) — permiso `read` en los 4 GET v1
// ─────────────────────────────────────────────────────────────────────────────

describe('API v1 — permiso read en los 4 GET (Ola 2)', () => {
  const READ_WRITE = 'read,write';
  const WRITE_ONLY = 'write';

  /** Los 4 GET históricos que ganan el check `read` (spec auth-hardening §2). */
  const getRoutes: Array<[string, (req: Request) => Promise<Response>]> = [
    ['/api/v1/summary?month=2026-12', summaryGet],
    ['/api/v1/accounts', accountsGet],
    ['/api/v1/expenses', expensesGet],
    ['/api/v1/incomes', incomesGet],
  ];

  function requestWithKey(path: string): Request {
    return new Request(`http://localhost${path}`, { headers: { 'x-api-key': VALID_KEY } });
  }

  beforeEach(() => {
    permissionsState.permissions = READ_WRITE;
    serviceCalls.length = 0;
    dbCalls.length = 0;
    // El store compartido del cubeto usa el fake de BD (sin $queryRawUnsafe):
    // degrada a memoria con log saneado — se silencia para no ensuciar la salida.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    permissionsState.permissions = READ_WRITE;
    vi.restoreAllMocks();
  });

  it('key write-only ⇒ 403 forbidden en los 4 GET y 0 llamadas a servicios', async () => {
    permissionsState.permissions = WRITE_ONLY;

    for (const [path, handler] of getRoutes) {
      serviceCalls.length = 0;
      dbCalls.length = 0;

      const response = await handler(requestWithKey(path));

      expect(response.status, path).toBe(403);
      const body = (await response.json()) as ErrorBody;
      expect(body.success, path).toBe(false);
      expect(body.error, path).toBe('forbidden');
      expect(body.error, path).toMatch(SNAKE_CASE);
      expect(typeof body.message, path).toBe('string');
      expect(body.message.length, path).toBeGreaterThan(0);

      // 0 llamadas a servicios: el 403 ocurre antes de cualquier lectura
      // (requisito del plan: «0 llamadas a servicios»).
      expect(serviceCalls, path).toEqual([]);
      // La ÚNICA llamada a ensureDb es la del propio `validateApiKey`
      // (auth); la del cuerpo de la ruta (tras el check de permiso) no se
      // alcanza. En el 200 hay 2 (auth + ruta).
      expect(
        dbCalls.filter((c) => c === 'ensureDb').length,
        path
      ).toBe(1);
    }
  });

  it('key read,write ⇒ 200 en los 4 GET (regresión: el shape no cambia)', async () => {
    for (const [path, handler] of getRoutes) {
      serviceCalls.length = 0;
      dbCalls.length = 0;

      const response = await handler(requestWithKey(path));

      expect(response.status, path).toBe(200);
      const body = (await response.json()) as { success: boolean };
      expect(body.success, path).toBe(true);
      // El servicio SÍ se llamó (la key tiene `read`).
      expect(serviceCalls.length, path).toBeGreaterThan(0);
      // ensureDb: auth (validateApiKey) + cuerpo de la ruta = 2.
      expect(
        dbCalls.filter((c) => c === 'ensureDb').length,
        path
      ).toBe(2);
    }
  });

  it('el lock de 9 códigos NO cambia: `forbidden` ya estaba en el contrato', () => {
    // Guarda explícita del cambio declarado (spec auth-hardening §2):
    // la única emisión nueva en v1 es `forbidden` en los 4 GET, y ese
    // código YA existía (lo verifican las mutaciones write-only).
    expect([...LOCKED_V1_ERROR_CODES]).toContain('forbidden');
    expect(LOCKED_V1_ERROR_CODES).toHaveLength(9);
  });
});

describe('API v1 — escaneo estático de las rutas', () => {
  const routeFiles = collectRouteFiles(V1_ROOT);
  const serviceFiles = collectServiceFiles(SERVICES_ROOT);

  it('encuentra las rutas públicas de la API v1', () => {
    expect(routeFiles.length).toBeGreaterThan(0);
    expect(routeFiles.map((f) => f.replace(V1_ROOT, '').replace(/\\/g, '/'))).toContain('/summary/route.ts');
  });

  it('existen los 4 sucesores v1 de la Fase 1 (net-worth, budget-progress, alerts, categories)', () => {
    const rel = routeFiles.map((f) => f.replace(V1_ROOT, '').replace(/\\/g, '/'));
    expect(rel).toEqual(
      expect.arrayContaining([
        '/net-worth/route.ts',
        '/budget-progress/route.ts',
        '/alerts/route.ts',
        '/categories/route.ts',
      ])
    );
  });

  it('encuentra la capa de servicios que alimenta las rutas v1', () => {
    expect(serviceFiles.length).toBeGreaterThan(0);
    expect(serviceFiles.map((f) => f.replace(SERVICES_ROOT, '').replace(/\\/g, '/'))).toContain(
      '/accounts-service.ts'
    );
  });

  it('todo literal error: es snake_case (comillas simples, dobles y backticks)', () => {
    const offenders: string[] = [];
    const found = new Set<string>();
    for (const file of [...routeFiles, ...V1_TRANSPORT_FILES]) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(process.cwd(), '').replace(/\\/g, '/');
      for (const value of extractKeyLiterals(src, 'error')) {
        found.add(value);
        if (!SNAKE_CASE.test(value)) offenders.push(`${rel} -> error: '${value}'`);
      }
    }
    // Códigos públicos que el TRANSPORTE v1 puede emitir y que NO viven como
    // literales en la ruta: los declara la unión `Api*ErrorCode` del servicio
    // y los traduce `src/lib/http/v1-errors.ts`.
    for (const file of serviceFiles) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(process.cwd(), '').replace(/\\/g, '/');
      for (const match of src.matchAll(/\bApi\w*ErrorCode\b\s*=\s*([^;]+);/g)) {
        for (const literal of match[1].matchAll(/(['"`])([^'"`]*)\1/g)) {
          const value = literal[2];
          found.add(value);
          if (!SNAKE_CASE.test(value)) offenders.push(`${rel} -> error: '${value}'`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // Guarda contra un escaneo vacío: los códigos públicos deben estar todos.
    // El LOCK es el mismo de antes de la extracción (9 códigos v1 congelados;
    // la Ola 2 · Paso 2 no lo cambia — ver `LOCKED_V1_ERROR_CODES`).
    expect([...found].sort()).toEqual([...LOCKED_V1_ERROR_CODES].sort());
  });

  it('todo literal code: de las rutas v1 y de los servicios es snake_case', () => {
    const offenders: string[] = [];
    const found = new Set<string>();
    let checked = 0;
    for (const file of [...routeFiles, ...serviceFiles]) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(process.cwd(), '').replace(/\\/g, '/');
      // Códigos literales (`code: 'not_found'`, `code: "x"`, `code: \`x\``).
      for (const value of extractKeyLiterals(src, 'code')) {
        checked++;
        found.add(value);
        if (!SNAKE_CASE.test(value)) offenders.push(`${rel} -> code: '${value}'`);
      }
      // Tipos `*ErrorCode`: declaran el mismo dominio de códigos públicos.
      for (const match of src.matchAll(/\b\w*ErrorCode\b\s*=\s*([^;]+);/g)) {
        for (const literal of match[1].matchAll(/(['"`])([^'"`]*)\1/g)) {
          checked++;
          found.add(literal[2]);
          if (!SNAKE_CASE.test(literal[2])) {
            offenders.push(`${rel} -> ErrorCode: '${literal[2]}'`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
    // Guarda contra un escaneo vacío: hay códigos que auditar.
    expect(checked).toBeGreaterThan(10);
  });

  it('los errores DINÁMICOS (`error: result.code`) vienen de un servicio con códigos snake_case', () => {
    const dynamicRoutes: string[] = [];
    for (const file of routeFiles) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(V1_ROOT, '').replace(/\\/g, '/');
      for (const match of src.matchAll(/\berror\s*:\s*([\w$.]+)\.code\b/g)) {
        dynamicRoutes.push(rel);
        // El código dinámico lo produce la CAPA DE SERVICIOS (escaneada
        // arriba): sin ese import, el código no está garantizado.
        expect(src, `${rel}: el error dinámico debe venir de @/lib/services/`).toContain(
          "from '@/lib/services/"
        );
      }
    }
    // Guarda contra un escaneo vacío: hay respuestas con error dinámico.
    expect(dynamicRoutes.length).toBeGreaterThan(0);
  });

  it('toda respuesta de error incluye success:false y message', () => {
    const offenders: string[] = [];
    let errorResponses = 0;
    for (const file of [...routeFiles, ...V1_TRANSPORT_FILES]) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(process.cwd(), '').replace(/\\/g, '/');
      for (const arg of extractJsonArgs(src)) {
        if (!/error\s*:/.test(arg)) continue;
        errorResponses++;
        if (!/success\s*:\s*false/.test(arg)) offenders.push(`${rel} -> sin success:false`);
        if (!/message\s*:/.test(arg)) offenders.push(`${rel} -> sin message`);
      }
    }
    expect(offenders).toEqual([]);
    // Guarda contra un escaneo vacío: hay respuestas de error que auditar.
    // (El suelo bajó al extraer el traductor compartido: cada ruta ya no
    // repite las 6 respuestas del `switch` de códigos. El valor 28 es el
    // **recuento real** medido sobre las 11 rutas v1 + `src/lib/http/
    // v1-errors.ts`: con un suelo menor se podrían borrar varias respuestas
    // de error sin que el guard lo notase.)
    expect(errorResponses).toBeGreaterThanOrEqual(28);
  });

  it('toda respuesta de éxito declara success:true', () => {
    const offenders: string[] = [];
    for (const file of [...routeFiles, ...V1_TRANSPORT_FILES]) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(process.cwd(), '').replace(/\\/g, '/');
      for (const arg of extractJsonArgs(src)) {
        if (/error\s*:/.test(arg)) continue;
        if (!/success\s*:\s*true/.test(arg)) offenders.push(`${rel} -> sin success:true`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Rutas LEGACY `/api/agent/*` (deprecadas en Fase 0)
// ─────────────────────────────────────────────────────────────────────────────

const LEGACY_ROOT = resolve(process.cwd(), 'src', 'app', 'api', 'agent');

/**
 * Auditoría de una ruta legacy: devuelve la lista de infracciones.
 * Se usa con las rutas reales (debe salir vacía) y con el fixture del
 * CÓDIGO VIEJO (control negativo: debe listar infracciones).
 */
function auditLegacyRoute(src: string): string[] {
  const offenders: string[] = [];

  // 1. Auth unificada: `authenticateV1Request` (nunca `validateApiKey`).
  if (!src.includes('authenticateV1Request')) offenders.push('sin authenticateV1Request');
  if (src.includes('validateApiKey(')) offenders.push('usa validateApiKey( (auth no unificada)');

  // 2. Headers de deprecación en TODAS las respuestas.
  if (!src.includes('withLegacyDeprecation')) offenders.push('sin withLegacyDeprecation');
  if (/return\s+NextResponse\.json\(/.test(src)) {
    offenders.push('devuelve NextResponse.json sin envolver en withLegacyDeprecation');
  }

  // 3. Errores con el shape v1: success:false + error snake_case + message.
  for (const arg of extractJsonArgs(src)) {
    if (!/error\s*:/.test(arg)) continue;
    if (!/success\s*:\s*false/.test(arg)) offenders.push('respuesta de error sin success:false');
    if (!/message\s*:/.test(arg)) offenders.push('respuesta de error sin message');
  }
  for (const value of extractKeyLiterals(src, 'error')) {
    if (!SNAKE_CASE.test(value)) offenders.push(`error no snake_case: '${value}'`);
  }

  return offenders;
}

describe('API legacy — contrato de deprecación y normalización', () => {
  const legacyFiles = collectRouteFiles(LEGACY_ROOT);

  it('encuentra las 4 rutas legacy deprecadas', () => {
    const rel = legacyFiles.map((f) => f.replace(LEGACY_ROOT, '').replace(/\\/g, '/')).sort();
    expect(rel).toEqual([
      '/accounts/route.ts',
      '/categories/route.ts',
      '/summary/route.ts',
      '/transactions/route.ts',
    ]);
  });

  it('toda ruta legacy usa la auth unificada y los headers de deprecación', () => {
    const offenders: string[] = [];
    for (const file of legacyFiles) {
      const src = stripComments(readFileSync(file, 'utf8'));
      const rel = file.replace(LEGACY_ROOT, '').replace(/\\/g, '/');
      for (const issue of auditLegacyRoute(src)) {
        offenders.push(`${rel} -> ${issue}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('ninguna ruta legacy contiene `validateApiKey(`', () => {
    for (const file of legacyFiles) {
      const src = readFileSync(file, 'utf8');
      expect(src, file).not.toContain('validateApiKey(');
    }
  });

  it('CONTROL NEGATIVO: el escaneo detecta el código VIEJO (sin normalizar)', () => {
    const oldRoute = `
      import { validateApiKey, hasPermission } from '@/lib/auth/api-key';
      export async function GET(req: Request) {
        const authHeader = req.headers.get('authorization');
        const user = await validateApiKey(authHeader);
        if (!user) {
          return NextResponse.json({ error: 'Invalid or missing API key' }, { status: 401 });
        }
        if (!hasPermission(user, 'read')) {
          return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
        }
      }
    `;

    const offenders = auditLegacyRoute(oldRoute);

    expect(offenders.length).toBeGreaterThan(0);
    expect(offenders).toContain('sin authenticateV1Request');
    expect(offenders).toContain('usa validateApiKey( (auth no unificada)');
    expect(offenders).toContain('sin withLegacyDeprecation');
    expect(offenders).toContain('devuelve NextResponse.json sin envolver en withLegacyDeprecation');
    expect(offenders).toContain('respuesta de error sin success:false');
    expect(offenders).toContain('respuesta de error sin message');
    expect(offenders).toContain("error no snake_case: 'Invalid or missing API key'");
  });

  it('las rutas legacy comparten el cubeto con v1 (misma auth → mismo scope)', () => {
    // El cubeto se calcula DENTRO de `authenticateV1Request` (`apiKeyScope`),
    // así que v1 y legacy usan el MISMO scope por construcción.
    const v1Source = readFileSync(resolve(process.cwd(), 'src', 'lib', 'auth', 'v1-api.ts'), 'utf8');
    expect(v1Source).toContain('apiKeyScope(keyHash)');

    for (const file of legacyFiles) {
      const src = readFileSync(file, 'utf8');
      expect(src, file).toContain('authenticateV1Request(req)');
      // Ninguna ruta legacy calcula su propio cubeto (ni su propio Map).
      expect(src, file).not.toContain('new Map');
      expect(src, file).not.toContain('apiKeyScope');
    }
  });
});
