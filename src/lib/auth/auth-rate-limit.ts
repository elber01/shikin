/**
 * Rate limit de auth (Ola 2 — spec `docs/specs/auth-hardening.md` §2.1).
 * ------------------------------------------------------------------
 * Cableado de los cubetos de auth sobre el **mismo limitador compartido**
 * de `src/lib/services/rate-limit.ts` (tabla `RateLimitBucket` en Turso /
 * SQLite local) + fallback en memoria.
 *
 * REGLAS (spec §6.3 — idénticas a 11-A0):
 * - El almacén compartido es la autoridad; un `Map` en memoria NUNCA lo es.
 * - Degradación: si el almacén compartido falla ⇒ se sirve con el contador
 *   en memoria + log saneado (`{ scope: 'rate-limit', reason, name }`),
 *   **nunca 5xx**. Un 5xx en login sería un outage autoinfligido.
 * - `failMode` es SIEMPRE `'fallback'`: el modo `strict`
 *   (`FINZEN_RATE_LIMIT_FAIL_MODE=strict`) queda reservado al MCP —
 *   endurecer auth con `strict` cortaría logins enteros si Turso cae.
 * - El scope viaja hasheado (`authScope(kind, identifier)`); el email, la
 *   IP y la contraseña nunca llegan aquí en claro.
 */

import {
  AUTH_RATE_LIMIT_POLICIES,
  createRateLimiter,
  InMemoryRateLimitStore,
  type AuthScopeKind,
  type RateLimitDecision,
  type RateLimitScope,
  type RateLimitStore,
} from '@/lib/services/rate-limit';
import { createSharedRateLimitStore } from '@/lib/services/rate-limit-store';

/** Store COMPARTIDO: la autoridad del cubeto (tabla `RateLimitBucket`). */
const sharedStore: RateLimitStore = createSharedRateLimitStore();

/** Fallback degradado (contador en memoria del proceso). */
const fallbackStore = new InMemoryRateLimitStore();

/**
 * Seam de inyección para tests (mismo patrón que
 * `__resetRateLimitFailureLogForTests` en `rate-limit.ts`). En runtime
 * nunca se toca: queda `null` y se usa el store compartido.
 */
let testStoreOverride: RateLimitStore | null = null;

/** Fija (o libera con `null`) el store usado por `consumeAuthRateLimit`. SOLO tests. */
export function __setAuthRateLimitStoreForTests(store: RateLimitStore | null): void {
  testStoreOverride = store;
}

/**
 * Consume un hit del cubeto de auth `kind` para el `scope` hasheado.
 *
 * Devuelve la decisión del limitador (`ok`, `retryAfterSeconds`, headers
 * para el 429, …). Nunca lanza: la degradación es siempre a fallback.
 */
export async function consumeAuthRateLimit(
  kind: AuthScopeKind,
  scope: RateLimitScope
): Promise<RateLimitDecision> {
  const limiter = createRateLimiter({
    store: testStoreOverride ?? sharedStore,
    fallbackStore,
    policy: AUTH_RATE_LIMIT_POLICIES[kind],
    failMode: 'fallback',
  });
  return limiter.consume(scope);
}