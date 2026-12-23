/**
 * POST /api/auth/register (interna, sin sesión).
 * ------------------------------------------------------------------
 * ADAPTADOR DELGADO (convención 12 — SDD §5): la lógica de negocio vive en
 * `src/lib/services/user-service.ts` (`createUserWithDefaults`) y la
 * validación en `src/lib/auth/schemas.ts` (`parseRegisterInput`). Aquí solo
 * hay: rate limit → parseo del transporte → validación zod → servicio →
 * status + forma del body.
 *
 * Spec: `docs/specs/auth-hardening.md` §2/§4 (Ola 2).
 *
 * Errores (SIEMPRE `{ success: false, error: "<snake_case>", message }`):
 *   400 — invalid_email | invalid_password | invalid_name | consent_required
 *         | invalid_json (body que no es objeto JSON)
 *   409 — email_taken
 *   429 — rate_limited (cubeto `register:<sha256(ip)>`, 5/10min — headers
 *         `Retry-After` + `X-RateLimit-*`)
 *   500 — internal_error (fallo inesperado; log saneado sin datos)
 *
 * Éxito: 201 `{ success: true, user: { id, email, name } }`.
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { parseRegisterInput } from '@/lib/auth/schemas';
import { createUserWithDefaults } from '@/lib/services/user-service';
import { consumeAuthRateLimit } from '@/lib/auth/auth-rate-limit';
import { authScope } from '@/lib/services/rate-limit';
import { resolveClientIp } from '@/lib/auth/client-ip';

export async function POST(req: Request) {
  // 1. Rate limit (spec §2.1): `register:<sha256(ip)>` — 5/10min por IP.
  //    La IP se hashea dentro de `authScope`; nunca entra en claro al cubeto.
  const decision = await consumeAuthRateLimit(
    'register',
    authScope('register', resolveClientIp(req.headers.get('x-forwarded-for')))
  );
  if (!decision.ok) {
    return NextResponse.json(
      {
        success: false,
        error: 'rate_limited',
        message: `Too many registration attempts. Retry in ${decision.retryAfterSeconds}s.`,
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
  //    todos los caminos de error: la validación precede a cualquier acceso
  //    a la capa de datos de negocio.
  const parsed = parseRegisterInput(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { success: false, error: parsed.code, message: parsed.message },
      { status: 400 }
    );
  }

  try {
    // 4. Infraestructura (ensureDb es transporte, no servicio)
    await ensureDb();

    // 5. Servicio: usuario + seed de categorías en UNA transacción
    const result = await createUserWithDefaults(parsed.data);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.code, message: result.message },
        { status: 409 }
      );
    }

    // 6. Éxito — 201 con la forma declarada en la spec §3
    return NextResponse.json({ success: true, user: result.user }, { status: 201 });
  } catch (error) {
    // Log saneado: solo el tipo de error (nunca email, contraseña ni stack
    // con datos del body — misma disciplina que DELETE /api/me).
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error('[finzen] POST /api/auth/register failed', { name });
    return NextResponse.json(
      { success: false, error: 'internal_error', message: 'Registration failed. Please try again.' },
      { status: 500 }
    );
  }
}