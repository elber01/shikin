import { NextResponse } from 'next/server';
import type { RateLimitDecision } from '@/lib/services/rate-limit';

/**
 * Respuesta 429 de las rutas de auth (Ola 2 — spec
 * `docs/specs/auth-hardening.md` §2.1): el MISMO shape que v1
 * (`{ success: false, error: 'rate_limited', message }`) + headers
 * `Retry-After` / `X-RateLimit-*`. Lo comparten forgot/reset/change-password
 * (el register histórico conserva su builder inline — incremento cerrado).
 *
 * El `scope` del cubeto NUNCA se expone (contiene el hash del identificador).
 */
export function authRateLimitResponse(decision: RateLimitDecision): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: 'rate_limited',
      message: `Too many attempts. Retry in ${decision.retryAfterSeconds}s.`,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(decision.retryAfterSeconds),
        'X-RateLimit-Limit': String(decision.limit),
        'X-RateLimit-Window': `${Math.round(decision.windowMs / 1000)}s`,
        'X-RateLimit-Remaining': String(decision.remaining),
        'X-RateLimit-Reset': String(Math.floor(decision.resetAt / 1000)),
      },
    }
  );
}