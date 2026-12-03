/**
 * Vocabulario de errores del servidor MCP (Fase 3 · spec §4).
 * ---------------------------------------------------------------------------
 * UN SOLO vocabulario para los tres niveles de error:
 *
 * 1. **Transporte** (`§4.1`): status HTTP + envelope JSON-RPC con
 *    `data.error` = código snake_case. Los produce **nuestro** código (antes
 *    de entregar la petición al transporte del SDK) porque las respuestas
 *    built-in del SDK (406/415/400) NO llevan `data.error`.
 * 2. **Tool** (`§4.2`): `isError: true` + texto `<código>: <mensaje>` y
 *    **sin** `structuredContent` (el cliente valida el `structuredContent`
 *    aunque el resultado sea de error ⇒ omitirlo evita que reviente).
 * 3. **Inesperado** (`§4.3`): `internal_error` **sanitizado** (sin stack, sin
 *    SQL, sin ruta de fichero). El error real se registra con el reportero
 *    saneado (`src/lib/finzen/error-report.ts`, scope `mcp`).
 *
 * Los códigos de negocio (`invalid_amount`, `account_not_found`, …) **NO**
 * viven aquí: son los del servicio, verbatim (spec §4.2).
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * Códigos de error de **transporte** del MCP (spec §4.1).
 *
 * `missing_api_key`, `invalid_api_key`, `forbidden` y `rate_limited` son los
 * mismos que usa la API v1 ⇒ MCP y REST hablan un solo idioma. Los demás son
 * propios del transporte MCP (no entran en el lock de 9 códigos de v1: el
 * MCP vive fuera de `src/app/api/v1/**`).
 */
export const MCP_TRANSPORT_ERROR_CODES = [
  'missing_api_key',
  'invalid_api_key',
  'forbidden',
  'rate_limited',
  'rate_limit_unavailable',
  'method_not_allowed',
  'invalid_json',
  'invalid_request',
  'unsupported_media_type',
  'not_acceptable',
  'payload_too_large',
  'internal_error',
] as const;

export type McpTransportErrorCode = (typeof MCP_TRANSPORT_ERROR_CODES)[number];

/** Status HTTP de cada código de transporte (spec §4.1). */
export const MCP_ERROR_HTTP_STATUS: Record<McpTransportErrorCode, number> = {
  missing_api_key: 401,
  invalid_api_key: 401,
  forbidden: 403,
  rate_limited: 429,
  rate_limit_unavailable: 503,
  method_not_allowed: 405,
  invalid_json: 400,
  invalid_request: 400,
  unsupported_media_type: 415,
  not_acceptable: 406,
  payload_too_large: 413,
  internal_error: 500,
};

/** Código JSON-RPC de cada código de transporte (spec §4.1). */
export const MCP_ERROR_JSONRPC_CODE: Record<McpTransportErrorCode, number> = {
  missing_api_key: -32001,
  invalid_api_key: -32001,
  forbidden: -32003,
  rate_limited: -32000,
  rate_limit_unavailable: -32000,
  method_not_allowed: -32000,
  invalid_json: -32700,
  invalid_request: -32600,
  unsupported_media_type: -32000,
  not_acceptable: -32000,
  payload_too_large: -32000,
  internal_error: -32603,
};

/** Mensaje por defecto de cada código de transporte (en inglés, como v1). */
export const MCP_ERROR_MESSAGES: Record<McpTransportErrorCode, string> = {
  missing_api_key: 'Provide an API key via X-API-Key or Authorization: Bearer',
  invalid_api_key: 'API key is invalid, expired, or revoked',
  forbidden: 'This API key does not have permission for this operation',
  rate_limited: 'Too many requests. Retry in a few seconds.',
  rate_limit_unavailable: 'Rate limiter temporarily unavailable',
  method_not_allowed: 'Only POST is allowed on /api/mcp',
  invalid_json: 'Request body must be valid JSON',
  invalid_request: 'Request body must be a valid JSON-RPC 2.0 message',
  unsupported_media_type: 'Content-Type must be application/json',
  not_acceptable: 'Accept must include application/json and text/event-stream',
  payload_too_large: 'Request body exceeds the maximum allowed size',
  internal_error: 'The request failed unexpectedly. No data was changed.',
};

/** Cabeceras extra por código (spec §4.1, columna "Cabeceras extra"). */
export const MCP_ERROR_HEADERS: Record<McpTransportErrorCode, Record<string, string>> = {
  missing_api_key: { 'WWW-Authenticate': 'Bearer realm="shikin-mcp"' },
  invalid_api_key: { 'WWW-Authenticate': 'Bearer realm="shikin-mcp"' },
  forbidden: {},
  rate_limited: {},
  rate_limit_unavailable: { 'Retry-After': '5' },
  method_not_allowed: { Allow: 'POST' },
  invalid_json: {},
  invalid_request: {},
  unsupported_media_type: {},
  not_acceptable: {},
  payload_too_large: {},
  internal_error: {},
};

/** Cuerpo JSON-RPC de error (`data.error` = código snake_case). */
export interface McpJsonRpcErrorBody {
  jsonrpc: '2.0';
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data: { error: McpTransportErrorCode };
  };
}

/** Respuesta de transporte lista para enviar (status + cabeceras + cuerpo). */
export interface McpErrorResponse {
  status: number;
  headers: Record<string, string>;
  body: McpJsonRpcErrorBody;
}

/** Opciones de `mcpErrorResponse`. */
export interface McpErrorResponseOptions {
  /** `id` del mensaje JSON-RPC (por defecto `null`). */
  id?: string | number | null;
  /** Mensaje propio (por defecto, el del código). */
  message?: string;
  /** Cabeceras extra (p. ej. `Retry-After` del limitador). */
  headers?: Record<string, string>;
}

/**
 * Construye la respuesta de error de **transporte**: status HTTP + envelope
 * JSON-RPC con `data.error` snake_case.
 */
export function mcpErrorResponse(
  code: McpTransportErrorCode,
  options: McpErrorResponseOptions = {}
): McpErrorResponse {
  return {
    status: MCP_ERROR_HTTP_STATUS[code],
    headers: { ...MCP_ERROR_HEADERS[code], ...(options.headers ?? {}) },
    body: {
      jsonrpc: '2.0',
      id: options.id ?? null,
      error: {
        code: MCP_ERROR_JSONRPC_CODE[code],
        message: options.message ?? MCP_ERROR_MESSAGES[code],
        data: { error: code },
      },
    },
  };
}

/**
 * Resultado de error de **tool** (spec §4.2): `isError: true`, el texto
 * `<código_snake_case>: <mensaje>` en una línea y **sin**
 * `structuredContent`.
 */
export function mcpToolErrorResult(code: string, message: string): CallToolResult {
  return {
    content: [{ type: 'text', text: `${code}: ${message}` }],
    isError: true,
  };
}

/**
 * Resultado de **excepción inesperada** (spec §4.3): mensaje fijo, sin stack,
 * sin SQL y sin ruta de fichero.
 */
export function internalErrorResult(): CallToolResult {
  return mcpToolErrorResult(
    'internal_error',
    'The tool failed unexpectedly. No data was changed.'
  );
}

/**
 * Error del cubeto `mcp:<sha256>` cuando **no hay status HTTP** (transporte
 * `stdio`): se traduce a un error de **tool** con el mismo código snake_case
 * que usaría el transporte HTTP (`rate_limited` / `rate_limit_unavailable`).
 */
export class McpRateLimitError extends Error {
  readonly code: 'rate_limited' | 'rate_limit_unavailable';

  constructor(
    code: 'rate_limited' | 'rate_limit_unavailable',
    message: string
  ) {
    super(message);
    this.name = 'McpRateLimitError';
    this.code = code;
  }
}
