import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  createRecurringForUser,
  listRecurringForUser,
  type RecurringErrorCode,
} from '@/lib/services/recurring-service';
import type { RecurringRuleInput } from '@/types/db';

/**
 * Rutas internas de reglas recurrentes (Ola 3 · F6 — spec
 * `docs/specs/recurring.md` §2). Sesión NextAuth: NO forman parte del contrato
 * v1 ni de las legacy (no tocan `authenticateV1Request` ni sus locks).
 *
 * Adaptadores delgados (convención 12): `getSessionUserId` resuelve la sesión
 * y ejecuta `ensureDb()`; las reglas viven en `recurring-service.ts`. El
 * listado devuelve un ARRAY PLANO (misma convención que `/api/transactions`,
 * `/api/accounts`, `/api/budgets`).
 */

function unauthorized() {
  return NextResponse.json(
    { success: false, error: 'unauthorized', message: 'Authentication required' },
    { status: 401 }
  );
}

/** Traduce un fallo del servicio a status + body interno (`success:false`). */
function errorResponse(code: RecurringErrorCode, message: string) {
  const status = code === 'not_found' ? 404 : 422;
  return NextResponse.json({ success: false, error: code, message }, { status });
}

export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) return unauthorized();

  const rules = await listRecurringForUser(userId);
  return NextResponse.json(rules);
}

export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) return unauthorized();

  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return errorResponse('invalid_payload', 'A JSON object body is required');
  }

  const result = await createRecurringForUser(userId, body as RecurringRuleInput);
  if (!result.ok) return errorResponse(result.code, result.message);

  return NextResponse.json(result.rule, { status: 201 });
}