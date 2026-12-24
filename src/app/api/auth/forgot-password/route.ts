/**
 * POST /api/auth/forgot-password (interna, sin sesión).
 * ------------------------------------------------------------------
 * ADAPTADOR DELGADO (convención 12 — SDD §5): la lógica de negocio vive en
 * `src/lib/services/password-service.ts` (`requestPasswordReset`) y el envío
 * en `src/lib/mailer/email.ts` (Resend). Aquí solo hay: rate limit → parseo
 * del transporte (LÉNTO — ver abajo) → servicio → status + forma del body.
 *
 * Spec: `docs/specs/auth-hardening.md` §2/§3/§4 (Ola 2 · Paso 3).
 *
 * CONTRATO ANTI-ENUMERACIÓN (§2): **SIEMPRE `200 { success: true }`**, también
 * si el email no existe, está mal formado o el body no es JSON — la respuesta
 * NO revela si el email está registrado. Los únicos caminos no-200 son:
 *   429 — rate_limited (cubetos `password-forgot-ip:<sha256(ip)>` 10/10min y
 *         `password-forgot:<sha256(email)>` 3/10min; headers `Retry-After` +
 *         `X-RateLimit-*`)
 *   500 — internal_error (fallo inesperado; log saneado sin datos)
 *
 * El parseo es LÉNTO a propósito: un body inválido no es un error visible
 * (no hay nada que revelar) — simplemente no hay email que enviar. Los cubetos
 * se consumen IGUAL (la IP siempre; la del email sea cual sea la cadena
 * recibida, hasheada dentro de `authScope`).
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { requestPasswordReset } from '@/lib/services/password-service';
import { consumeAuthRateLimit } from '@/lib/auth/auth-rate-limit';
import { authScope } from '@/lib/services/rate-limit';
import { resolveClientIp } from '@/lib/auth/client-ip';
import { authRateLimitResponse } from '@/lib/http/auth-rate-limit-response';

export async function POST(req: Request) {
  // 1. Rate limit (spec §2.1): cubeto de IP primero (protección contra
  //    floods/enumeración), luego el cubeto por email. Los identificadores se
  //    hashean DENTRO de `authScope`; nunca llegan en claro al cubeto.
  const ip = resolveClientIp(req.headers.get('x-forwarded-for'));
  const ipDecision = await consumeAuthRateLimit(
    'password-forgot-ip',
    authScope('password-forgot-ip', ip)
  );
  if (!ipDecision.ok) {
    return authRateLimitResponse(ipDecision);
  }

  // 2. Parseo LÉNTO del transporte: el contrato es «siempre 200», así que un
  //    body que no es JSON no produce un error visible — solo «sin email».
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const rawEmail =
    typeof body === 'object' &&
    body !== null &&
    'email' in body &&
    typeof (body as { email: unknown }).email === 'string'
      ? (body as { email: string }).email
      : '';

  const emailDecision = await consumeAuthRateLimit(
    'password-forgot',
    authScope('password-forgot', rawEmail.trim().toLowerCase())
  );
  if (!emailDecision.ok) {
    return authRateLimitResponse(emailDecision);
  }

  try {
    // 3. Infraestructura (ensureDb es transporte, no servicio)
    await ensureDb();

    // 4. Servicio: lookup → token → email (solo si el usuario existe).
    const baseUrl = process.env.NEXTAUTH_URL?.trim() || new URL(req.url).origin;
    const result = await requestPasswordReset({ email: rawEmail, baseUrl });

    // Log saneado del fallo de entrega: solo el motivo (nunca el email, la URL
    // ni el token). La respuesta es 200 igual (§2 anti-enumeración).
    if (result.emailFailure) {
      console.error('[finzen] POST /api/auth/forgot-password email delivery failed', {
        reason: result.emailFailure,
      });
    }
  } catch (error) {
    // Log saneado: solo el tipo de error (nunca email, token ni datos del
    // body — misma disciplina que el resto de rutas de auth).
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error('[finzen] POST /api/auth/forgot-password failed', { name });
    return NextResponse.json(
      {
        success: false,
        error: 'internal_error',
        message: 'Password reset failed. Please try again.',
      },
      { status: 500 }
    );
  }

  // 5. Éxito — SIEMPRE 200 (spec §2/§3).
  return NextResponse.json({ success: true });
}