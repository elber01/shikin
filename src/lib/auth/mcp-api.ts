/**
 * Autenticación del servidor MCP (Fase 3 · spec `docs/specs/mcp-server.md` §2.4).
 * ---------------------------------------------------------------------------
 * La credencial es **la misma `ApiKey` de la API REST v1** (tabla `ApiKey`:
 * hash SHA-256, `keyPrefix`, permisos CSV, `isActive`, `expiresAt`).
 * **No existe credencial aparte para agentes.**
 *
 * POR QUÉ NO se reutiliza `authenticateV1Request` (a propósito):
 * esa función consume el cubeto `key:<sha256>` ⇒ el MCP contaminaría el
 * presupuesto REST y cada petición se contaría dos veces. Aquí el cubeto es
 * **`mcp:<sha256>`** (otra fila de `RateLimitBucket`, sin cambio de schema).
 *
 * SEGURIDAD:
 * 1. La key cruda **nunca** se loguea (ni se devuelve): sólo se usa para
 *    validar y para hashear.
 * 2. `failMode: 'strict'` **fijo**: si el almacén compartido no responde ⇒
 *    `503 rate_limit_unavailable`. En serverless un cubeto en memoria sería
 *    inútil (el agente multiplicaría su cuota por el número de lambdas).
 * 3. El `userId` sale **siempre** de la key: el body de una tool no lo
 *    puede suplantar.
 */

import { createHash } from 'crypto';
import { validateApiKey, type ApiKeyUser } from './api-key';
import {
  MCP_RATE_LIMIT_POLICY,
  RateLimitUnavailableError,
  createRateLimiter,
  mcpKeyScope,
  type RateLimitDecision,
  type RateLimitPolicy,
  type RateLimitStore,
} from '@/lib/services/rate-limit';
import { createSharedRateLimitStore } from '@/lib/services/rate-limit-store';
import {
  MCP_ERROR_MESSAGES,
  McpRateLimitError,
  type McpTransportErrorCode,
} from '@/lib/mcp/errors';

/** Store COMPARTIDO (Turso/libSQL) — la autoridad del cubeto. */
const sharedRateLimitStore: RateLimitStore = createSharedRateLimitStore();

/** Códigos de error que puede devolver esta autenticación. */
export type McpAuthErrorCode = Extract<
  McpTransportErrorCode,
  'missing_api_key' | 'invalid_api_key' | 'rate_limited' | 'rate_limit_unavailable'
>;

/** Autenticación fallida (el handler construye el envelope JSON-RPC). */
export interface McpAuthFailure {
  ok: false;
  /** Código snake_case de transporte (spec §4.1). */
  code: McpAuthErrorCode;
  /** Cabeceras extra (p. ej. `Retry-After` del limitador). */
  headers?: Record<string, string>;
}

/** Autenticación correcta: la identidad sale de la key. */
export interface McpAuthSuccess {
  ok: true;
  /** Usuario dueño de la key (su `userId` es el único scoping posible). */
  user: ApiKeyUser;
  /** Hash SHA-256 de la key (identificador del cubeto; nunca se loguea). */
  keyHash: string;
  /** Decisión del limitador (para las cabeceras `X-RateLimit-*`). */
  rateLimit: RateLimitDecision;
}

export type McpAuthResult = McpAuthSuccess | McpAuthFailure;

/** Opciones de `authenticateMcpRequest` (inyección para tests). */
export interface McpAuthOptions {
  /** Store alternativo (tests). Por defecto: el store compartido. */
  store?: RateLimitStore;
  /** Política alternativa (tests). Por defecto: `MCP_RATE_LIMIT_POLICY`. */
  policy?: RateLimitPolicy;
}

/**
 * Extrae la credencial: `X-API-Key` (preferida) o `Authorization: Bearer`.
 * Devuelve `null` si no hay ninguna.
 */
function extractApiKey(req: Request): string | null {
  const xKey = req.headers.get('x-api-key');
  if (xKey) return xKey.trim();

  const auth = req.headers.get('authorization');
  if (auth) return auth.replace(/^Bearer\s+/i, '').trim();

  return null;
}

/**
 * Consume **un hit** del cubeto `mcp:<sha256>` con la política del MCP.
 *
 * El `failMode` es `strict` **fijo** (no se puede degradar a memoria).
 * Lanza `RateLimitUnavailableError` si el almacén compartido no responde.
 */
async function consumeMcpBucket(
  keyHash: string,
  opts: McpAuthOptions
): Promise<RateLimitDecision> {
  const limiter = createRateLimiter({
    store: opts.store ?? sharedRateLimitStore,
    policy: opts.policy ?? MCP_RATE_LIMIT_POLICY,
    failMode: 'strict',
  });
  return limiter.consume(mcpKeyScope(keyHash));
}

/**
 * Autentica una petición MCP y consume **un hit** del cubeto `mcp:<sha256>`.
 *
 * El `failMode` es `strict` **fijo** (no se puede degradar a memoria).
 */
export async function authenticateMcpRequest(
  req: Request,
  opts: McpAuthOptions = {}
): Promise<McpAuthResult> {
  const rawKey = extractApiKey(req);

  if (!rawKey) {
    return { ok: false, code: 'missing_api_key' };
  }

  // Validación contra la BD (hash SHA-256, isActive, expiresAt).
  const user = await validateApiKey(rawKey);
  if (!user) {
    return { ok: false, code: 'invalid_api_key' };
  }

  // Identificador del cubeto: el hash, NUNCA la key cruda.
  const keyHash = createHash('sha256').update(rawKey).digest('hex');

  let decision: RateLimitDecision;
  try {
    decision = await consumeMcpBucket(keyHash, opts);
  } catch (error) {
    if (error instanceof RateLimitUnavailableError) {
      return { ok: false, code: 'rate_limit_unavailable' };
    }
    throw error;
  }

  if (!decision.ok) {
    return {
      ok: false,
      code: 'rate_limited',
      headers: {
        'Retry-After': String(decision.retryAfterSeconds),
        'X-RateLimit-Limit': String(decision.limit),
        'X-RateLimit-Window': `${Math.round(decision.windowMs / 1000)}s`,
        'X-RateLimit-Remaining': String(decision.remaining),
        'X-RateLimit-Reset': String(Math.floor(decision.resetAt / 1000)),
      },
    };
  }

  return { ok: true, user, keyHash, rateLimit: decision };
}

/**
 * Guard del cubeto `mcp:<sha256>` para el transporte **`stdio`** (spec §2.6).
 *
 * En HTTP el cubeto se consume una vez por petición; por `stdio` no hay
 * peticiones HTTP ⇒ se consume **una vez por invocación de tool** (el hook
 * `beforeTool` de `McpToolContext`).
 *
 * El cubeto es **el mismo** (`mcp:<sha256>`) ⇒ el límite es el mismo, y el
 * `failMode` es `strict` **fijo**: si el almacén compartido no responde se
 * lanza `McpRateLimitError('rate_limit_unavailable')` (nunca memoria).
 */
export type McpRateLimitGuard = () => Promise<void>;

export function createMcpRateLimitGuard(
  keyHash: string,
  opts: McpAuthOptions = {}
): McpRateLimitGuard {
  return async () => {
    let decision: RateLimitDecision;
    try {
      decision = await consumeMcpBucket(keyHash, opts);
    } catch (error) {
      if (error instanceof RateLimitUnavailableError) {
        throw new McpRateLimitError(
          'rate_limit_unavailable',
          MCP_ERROR_MESSAGES.rate_limit_unavailable
        );
      }
      throw error;
    }

    if (!decision.ok) {
      throw new McpRateLimitError(
        'rate_limited',
        `Too many requests. Retry in ${decision.retryAfterSeconds} seconds.`
      );
    }
  };
}
