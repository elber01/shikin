/**
 * POST /api/auth/reset-password (interna, sin sesión).
 * ------------------------------------------------------------------
 * ADAPTADOR DELGADO (convención 12 — SDD §5): la lógica de negocio vive en
 * `src/lib/services/password-service.ts` (`consumePasswordResetToken`) y la
 * validación en `src/lib/auth/schemas.ts` (`parseResetPasswordInput`). Aquí
 * solo hay: rate limit → parseo del transporte → validación zod → servicio →
 * status + forma del body.
 *
 * Spec: `docs/specs/auth-hardening.md` §2/§4 (Ola 2 · Paso 3).
 *
 * Errores (SIEMPRE `{ success: false, error: "<snake_case>", message }`):
 *   400 — invalid_token | expired_token | invalid_password | invalid_json
 *   429 — rate_limited (cubeto `password-forgot-ip:<sha256(ip)>` — COMPARTIDO
 *         con forgot-password: la spec §2 define exactamente 6 kinds de auth
 *         y el reset usa el de IP con la misma convención de hash)
 *   500 — internal_error (fallo inesperado; log saneado sin datos)
 *
 * Éxito: 200 `{ success: true }` — el token queda marcado usado y la nueva
 * contraseña escrita en UNA transacción (cero escrituras en errores).
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { parseResetPasswordInput } from '@/lib/auth/schemas';
import { consumePasswordResetToken } from '@/lib/services/password-service';
import { consumeAuthRateLimit } from '@/lib/auth/auth-rate-limit';
import { authScope } from '@/lib/services/rate-limit';
import { resolveClientIp } from '@/lib/auth/client-ip';
import { authRateLimitResponse } from '@/lib/http/auth-rate-limit-response';

export async function POST(req: Request) {
  // 1. Rate limit (spec §2): el reset comparte el cubeto `password-forgot-ip`
  //    (10/10min por IP hasheada). Sin cubeto nuevo: la spec §2.1 fija 6 kinds.
  const decision = await consumeAuthRateLimit(
    'password-forgot-ip',
    authScope('password-forgot-ip', resolveClientIp(req.headers.get('x-forwarded-for')))
  );
  if (!decision.ok) {
    return authRateLimitResponse(decision);
  }

  // 2. Parseo del transporte
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'invalid_json', message: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  // 3. Validación zod (códigos snake_case — spec §4). Cero escrituras en
  //    todos los caminos de error: la validación precede al servicio.
  const parsed = parseResetPasswordInput(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { success: false, error: parsed.code, message: parsed.message },
      { status: 400 }
    );
  }

  try {
    // 4. Infraestructura (ensureDb es transporte, no servicio)
    await ensureDb();

    // 5. Servicio: reclamo condicional del token + nueva contraseña en UNA
    //    transacción. El userId sale de la fila del token, nunca del body.
    const result = await consumePasswordResetToken(parsed.data.token, parsed.data.password);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.code, message: result.message },
        { status: 400 }
      );
    }

    // 6. Éxito — 200 con la forma declarada en la spec §3
    return NextResponse.json({ success: true });
  } catch (error) {
    // Log saneado: solo el tipo de error (nunca el token ni la contraseña).
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error('[finzen] POST /api/auth/reset-password failed', { name });
    return NextResponse.json(
      {
        success: false,
        error: 'internal_error',
        message: 'Password reset failed. Please try again.',
      },
      { status: 500 }
    );
  }
}