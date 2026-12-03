/**
 * El **transporte HTTP** del servidor MCP (Fase 3 · spec §2, §4).
 * ---------------------------------------------------------------------------
 * Prueba el adaptador delgado de `src/app/api/mcp/route.ts`:
 *
 * - `POST` sin credencial ⇒ **401** `missing_api_key` (envelope JSON-RPC).
 * - `POST` con key inválida ⇒ **401** `invalid_api_key`.
 * - `POST` con `Content-Type` incorrecto ⇒ **415** `unsupported_media_type`.
 * - `POST` con `Accept` incompleto ⇒ **406** `not_acceptable`.
 * - Body no JSON ⇒ **400** `invalid_json`; body que no es JSON-RPC ⇒ **400**
 *   `invalid_request`.
 * - Body > **4 MiB** ⇒ **413** `payload_too_large` (y `content-length`
 *   declarado > 4 MiB ⇒ 413 **sin leer el cuerpo**).
 * - *Batch* > **100** mensajes ⇒ **400** `invalid_request`.
 * - `MCP-Protocol-Version` no soportada ⇒ **400** `invalid_request`;
 *   soportada o ausente ⇒ la petición sigue su curso.
 * - Key de sólo lectura que invoca una tool de escritura ⇒ **403** `forbidden`
 *   (nivel transporte, ANTES de ejecutar el handler).
 * - `initialize` + `tools/list` ⇒ **200** con las **14** tools.
 * - `GET`/`DELETE`/`OPTIONS` ⇒ **405** `method_not_allowed`.
 *
 * La BD es la **temporal** de `tests/global-setup.ts` (nunca `db/custom.db`,
 * nunca Turso) y `ensureDb()` se sustituye por un no-op (es infra del
 * handler, no lógica de negocio).
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  MAX_BATCH_SIZE,
} from '@modelcontextprotocol/sdk/server/requestBody.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';
import { db } from '@/lib/db';
import {
  MCP_MAX_BATCH_SIZE,
  MCP_MAX_BODY_BYTES,
} from '@/lib/mcp/dispatch';

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    ensureDb: async () => {
      // no-op: el esquema ya existe en la BD temporal del global-setup.
    },
  };
});

const { POST, GET, DELETE, OPTIONS } = await import('@/app/api/mcp/route');

const USER_ID = 'mcprouteuser00000000001';
const READ_KEY = 'fz_mcp_read_only_key_0001';
const WRITE_KEY = 'fz_mcp_write_key_00001';
const EXPIRED_KEY = 'fz_mcp_expired_key_00001';
const DISABLED_KEY = 'fz_mcp_disabled_key_00001';

/** Hash SHA-256 de una key (mismo criterio que `src/lib/auth/api-key.ts`). */
function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

interface JsonRpcBody {
  jsonrpc?: string;
  id?: number | string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: { error?: string } };
}

/** Construye una petición `POST /api/mcp` con las cabeceras del protocolo. */
function mcpRequest(
  body: unknown,
  options: {
    key?: string | null;
    contentType?: string;
    accept?: string;
    raw?: string;
    /** Versión de protocolo (si viene, se manda la cabecera). */
    protocolVersion?: string;
    /** `content-length` DECLARADO (para probar el rechazo sin leer el body). */
    contentLength?: number;
  } = {}
): Request {
  const headers = new Headers();
  const key = options.key === undefined ? WRITE_KEY : options.key;
  if (key) headers.set('x-api-key', key);
  headers.set('content-type', options.contentType ?? 'application/json');
  headers.set('accept', options.accept ?? 'application/json, text/event-stream');
  if (options.protocolVersion !== undefined) {
    headers.set('mcp-protocol-version', options.protocolVersion);
  }
  if (options.contentLength !== undefined) {
    headers.set('content-length', String(options.contentLength));
  }
  return new Request('http://localhost:3000/api/mcp', {
    method: 'POST',
    headers,
    body: options.raw ?? JSON.stringify(body),
  });
}

/** Lee el cuerpo JSON-RPC de una respuesta. */
async function readJson(response: Response): Promise<JsonRpcBody> {
  return (await response.json()) as JsonRpcBody;
}

beforeAll(async () => {
  await db.user.create({
    data: {
      id: USER_ID,
      email: 'mcp-route@example.test',
      name: 'MCP Route',
      passwordHash: 'not-a-real-hash',
      baseCurrency: 'DOP',
      preferredLang: 'es',
    },
  });

  await db.apiKey.createMany({
    data: [
      {
        userId: USER_ID,
        name: 'MCP read',
        keyHash: hashKey(READ_KEY),
        keyPrefix: READ_KEY.slice(0, 8),
        permissions: 'read',
        isActive: true,
      },
      {
        userId: USER_ID,
        name: 'MCP write',
        keyHash: hashKey(WRITE_KEY),
        keyPrefix: WRITE_KEY.slice(0, 8),
        permissions: 'read,write',
        isActive: true,
      },
      {
        userId: USER_ID,
        name: 'MCP expired',
        keyHash: hashKey(EXPIRED_KEY),
        keyPrefix: EXPIRED_KEY.slice(0, 8),
        permissions: 'read,write',
        isActive: true,
        expiresAt: new Date(Date.now() - 60_000),
      },
      {
        userId: USER_ID,
        name: 'MCP disabled',
        keyHash: hashKey(DISABLED_KEY),
        keyPrefix: DISABLED_KEY.slice(0, 8),
        permissions: 'read,write',
        isActive: false,
      },
    ],
  });
});

afterAll(async () => {
  await db.apiKey.deleteMany({ where: { userId: USER_ID } });
  await db.user.deleteMany({ where: { id: USER_ID } });
});

describe('MCP — transporte HTTP: errores de nivel transporte', () => {
  it('sin credencial ⇒ 401 missing_api_key', async () => {
    const response = await POST(mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: null }));
    const body = await readJson(response);

    expect(response.status).toBe(401);
    expect(body.error?.data?.error).toBe('missing_api_key');
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="shikin-mcp"');
  });

  it('key inválida ⇒ 401 invalid_api_key', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: 'fz_no_existe_000000000000' })
    );
    const body = await readJson(response);

    expect(response.status).toBe(401);
    expect(body.error?.data?.error).toBe('invalid_api_key');
  });

  it('key desactivada ⇒ 401 invalid_api_key', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: DISABLED_KEY })
    );
    const body = await readJson(response);

    expect(response.status).toBe(401);
    expect(body.error?.data?.error).toBe('invalid_api_key');
  });

  it('key expirada ⇒ 401 invalid_api_key', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { key: EXPIRED_KEY })
    );
    const body = await readJson(response);

    expect(response.status).toBe(401);
    expect(body.error?.data?.error).toBe('invalid_api_key');
  });

  it('Content-Type incorrecto ⇒ 415 unsupported_media_type', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { contentType: 'text/plain' })
    );
    const body = await readJson(response);

    expect(response.status).toBe(415);
    expect(body.error?.data?.error).toBe('unsupported_media_type');
  });

  it('Accept incompleto ⇒ 406 not_acceptable', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }, { accept: 'application/json' })
    );
    const body = await readJson(response);

    expect(response.status).toBe(406);
    expect(body.error?.data?.error).toBe('not_acceptable');
  });

  it('body no JSON ⇒ 400 invalid_json', async () => {
    const response = await POST(mcpRequest(null, { raw: 'esto no es json' }));
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body.error?.data?.error).toBe('invalid_json');
  });

  it('body que no es JSON-RPC ⇒ 400 invalid_request', async () => {
    const response = await POST(mcpRequest({ hola: 'mundo' }));
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body.error?.data?.error).toBe('invalid_request');
  });

  it('GET / DELETE / OPTIONS ⇒ 405 method_not_allowed', async () => {
    for (const handler of [GET, DELETE, OPTIONS]) {
      const response = await handler();
      const body = await readJson(response);
      expect(response.status).toBe(405);
      expect(body.error?.data?.error).toBe('method_not_allowed');
      expect(response.headers.get('allow')).toBe('POST');
    }
  });
});

describe('MCP — transporte HTTP: permiso por tool', () => {
  it('key de sólo lectura llamando a una tool de escritura ⇒ 403 forbidden', async () => {
    const response = await POST(
      mcpRequest(
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'record_expense', arguments: { amount: 10, category: 'X' } } },
        { key: READ_KEY }
      )
    );
    const body = await readJson(response);

    expect(response.status).toBe(403);
    expect(body.error?.data?.error).toBe('forbidden');
    expect(body.id).toBe(7);
  });

  it('key de sólo lectura llamando a una tool de lectura ⇒ 200', async () => {
    const response = await POST(
      mcpRequest(
        { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'list_accounts', arguments: {} } },
        { key: READ_KEY }
      )
    );

    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.result).toBeDefined();
  });
});

describe('MCP — transporte HTTP: límites del protocolo', () => {
  // Los valores de entrada son **literales** (no las constantes del código):
  // si el test usara la constante, mutar el límite lo movería también y el
  // test seguiría en verde (control negativo inútil).
  const FOUR_MIB = 4 * 1024 * 1024;
  const BATCH_LIMIT = 100;

  it('los topes del adaptador son los MISMOS que los del SDK', () => {
    expect(MCP_MAX_BODY_BYTES).toBe(DEFAULT_MAX_REQUEST_BODY_SIZE);
    expect(MCP_MAX_BODY_BYTES).toBe(FOUR_MIB);
    expect(MCP_MAX_BATCH_SIZE).toBe(MAX_BATCH_SIZE);
    expect(MCP_MAX_BATCH_SIZE).toBe(BATCH_LIMIT);
  });

  it('body REAL > 4 MiB ⇒ 413 payload_too_large', async () => {
    // > 4 MiB de texto real (sin `content-length`: lo pone el cliente HTTP).
    const raw = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"${'a'.repeat(
      FOUR_MIB + 1024
    )}"}}`;
    const response = await POST(mcpRequest(null, { raw }));
    const body = await readJson(response);

    expect(response.status).toBe(413);
    expect(body.error?.data?.error).toBe('payload_too_large');
    expect(body.error?.message).toBe('Request body exceeds the maximum allowed size');
  });

  it('`content-length` declarado > 4 MiB ⇒ 413 payload_too_large SIN leer el cuerpo', async () => {
    // El cuerpo es **pequeño y válido**: si se leyera, la respuesta sería 200.
    // ⇒ el 413 demuestra que el rechazo usa la cabecera y no lee el cuerpo.
    const response = await POST(
      mcpRequest(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { contentLength: FOUR_MIB + 1 }
      )
    );
    const body = await readJson(response);

    expect(response.status).toBe(413);
    expect(body.error?.data?.error).toBe('payload_too_large');
  });

  it('batch de 101 mensajes ⇒ 400 invalid_request (con el tamaño en el mensaje)', async () => {
    const batch = Array.from({ length: BATCH_LIMIT + 1 }, (_, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method: 'ping',
    }));
    const response = await POST(mcpRequest(batch));
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body.error?.data?.error).toBe('invalid_request');
    expect(body.error?.message).toBe(
      `Batch contains ${BATCH_LIMIT + 1} messages; the maximum is ${BATCH_LIMIT}`
    );
  });

  it('batch de 100 mensajes ⇒ 200 (el tope es inclusivo)', async () => {
    const batch = Array.from({ length: BATCH_LIMIT }, (_, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method: 'ping',
    }));
    const response = await POST(mcpRequest(batch));

    expect(response.status).toBe(200);
    const body = (await response.json()) as unknown[];
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(BATCH_LIMIT);
  }, 30_000);

  it('MCP-Protocol-Version no soportada ⇒ 400 invalid_request', async () => {
    const response = await POST(
      mcpRequest(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { protocolVersion: '1999-01-01' }
      )
    );
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body.error?.data?.error).toBe('invalid_request');
    expect(body.error?.message).toBe('Unsupported MCP-Protocol-Version: 1999-01-01');
  });

  it('MCP-Protocol-Version SOPORTADA ⇒ la petición sigue su curso', async () => {
    const response = await POST(
      mcpRequest(
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0] }
      )
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.result).toBeDefined();
  });

  it('MCP-Protocol-Version AUSENTE ⇒ la petición sigue su curso (es opcional)', async () => {
    const response = await POST(mcpRequest({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.result).toBeDefined();
  });
});

describe('MCP — transporte HTTP: initialize y tools/list', () => {
  it('initialize responde con la identidad del servidor y las instructions', async () => {
    const response = await POST(
      mcpRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'shikin-route-test', version: '1.0.0' },
        },
      })
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    const result = body.result as {
      serverInfo?: { name?: string };
      instructions?: string;
      capabilities?: { tools?: unknown };
    };
    expect(result.serverInfo?.name).toBe('shikin');
    expect(result.instructions).toContain('Agente Orquestador Principal de Shikin');
    expect(result.capabilities?.tools).toBeDefined();
  });

  it('tools/list devuelve las 14 tools con inputSchema y outputSchema', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    const result = body.result as {
      tools?: Array<{
        name: string;
        description?: string;
        inputSchema?: { type?: string; additionalProperties?: boolean };
        outputSchema?: { type?: string; additionalProperties?: boolean };
      }>;
    };
    expect(result.tools).toHaveLength(14);
    for (const tool of result.tools ?? []) {
      expect(tool.inputSchema?.type).toBe('object');
      expect(tool.inputSchema?.additionalProperties).toBe(false);
      expect(tool.outputSchema?.type).toBe('object');
      expect(tool.outputSchema?.additionalProperties).toBe(false);
      expect((tool.description ?? '').length).toBeGreaterThan(10);
    }
  });

  it('una notificación ⇒ 202 Accepted (sin cuerpo)', async () => {
    const response = await POST(
      mcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' })
    );

    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });
});
