/**
 * POST /api/auth/change-password (interna, sesión obligatoria).
 * ------------------------------------------------------------------
 * ADAPTADOR DELGADO (convención 12 — SDD §5): la lógica de negocio vive en
 * `src/lib/services/password-service.ts` (`changePasswordForUser`) y la
 * validación en `src/lib/auth/schemas.ts` (`parseChangePasswordInput`). Aquí
 * solo hay: sesión → rate limit → parseo del transporte → validación zod →
 * servicio → status + forma del body.
 *
 * Spec: `docs/specs/auth-hardening.md` §2/§4 (Ola 2 · Paso 3). El `userId`
 * sale SIEMPRE de la sesión, nunca del body.
 *
 * Errores (SIEMPRE `{ success: false, error: "<snake_case>", message }`):
 *   401 — unauthorized (sesión ausente) | invalid_credentials (contraseña
 *         actual incorrecta; mensaje ÚNICO, sin revelar si el usuario existe
 *         — spec §4: status 401)
 *   400 — invalid_password | invalid_json
 *   429 — rate_limited (cubeto `password-change:<sha256(userId)>`, 5/10min;
 *         headers `Retry-After` + `X-RateLimit-*`)
 *   500 — internal_error (fallo inesperado; log saneado sin datos)
 *
 * Éxito: 200 `{ success: true }`.
 */

import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { parseChangePasswordInput } from '@/lib/auth/schemas';
import { changePasswordForUser } from '@/lib/services/password-service';
import { consumeAuthRateLimit } from '@/lib/auth/auth-rate-limit';
import { authScope } from '@/lib/services/rate-limit';
import { authRateLimitResponse } from '@/lib/http/auth-rate-limit-response';

/** Status por código: `invalid_credentials` es 401 (spec §4); el resto 400. */
function statusForCode(code: string): number {
  return code === 'invalid_credentials' ? 401 : 400;
}

export async function POST(req: Request) {
  // 1. Sesión (el userId sale de la sesión — nunca del body). `getSessionUserId`
  //    aplica `ensureDb()` antes de devolver el id.
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(
      { success: false, error: 'unauthorized', message: 'Authentication required' },
      { status: 401 }
    );
  }

  // 2. Rate limit (spec §2.1): `password-change:<sha256(userId)>` — 5
  //    cambios/10min por usuario de sesión. El identificador se hashea dentro
  //    de `authScope`.
  const decision = await consumeAuthRateLimit(
    'password-change',
    authScope('password-change', userId)
  );
  if (!decision.ok) {
    return authRateLimitResponse(decision);
  }

  // 3. Parseo del transporte
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'invalid_json', message: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  // 4. Validación zod (códigos snake_case — spec §4). Cero escrituras en
  //    todos los caminos de error.
  const parsed = parseChangePasswordInput(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { success: false, error: parsed.code, message: parsed.message },
      { status: statusForCode(parsed.code) }
    );
  }

  try {
    // 5. Servicio: verifica la actual con bcrypt y escribe la nueva.
    const result = await changePasswordForUser(
      userId,
      parsed.data.currentPassword,
      parsed.data.newPassword
    );
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.code, message: result.message },
        { status: statusForCode(result.code) }
      );
    }

    // 6. Éxito — 200 con la forma declarada en la spec §3
    return NextResponse.json({ success: true });
  } catch (error) {
    // Log saneado: solo el tipo de error (nunca contraseñas ni datos del body).
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error('[finzen] POST /api/auth/change-password failed', { name });
    return NextResponse.json(
      {
        success: false,
        error: 'internal_error',
        message: 'Password change failed. Please try again.',
      },
      { status: 500 }
    );
  }
}