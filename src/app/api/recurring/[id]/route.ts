import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  deleteRecurringForUser,
  updateRecurringForUser,
  type RecurringErrorCode,
} from '@/lib/services/recurring-service';
import type { RecurringRulePatch } from '@/types/db';

/**
 * Edición / borrado de una regla recurrente (Ola 3 · F6 — spec
 * `docs/specs/recurring.md` §2). Ruta interna (sesión NextAuth); ownership
 * estricto por `userId` (una regla ajena es `not_found`, indistinguible de
 * inexistente — spec §6 regla 8).
 *
 * `DELETE` borra la regla y, por cascade del schema, sus `RecurringRun`; las
 * `Transaction` ya materializadas NO se tocan (son asientos reales — spec §6
 * regla 7). Por eso NO emite recibo de undo (no es un borrado de dato
 * financiero).
 */

function unauthorized() {
  return NextResponse.json(
    { success: false, error: 'unauthorized', message: 'Authentication required' },
    { status: 401 }
  );
}

function errorResponse(code: RecurringErrorCode, message: string) {
  const status = code === 'not_found' ? 404 : 422;
  return NextResponse.json({ success: false, error: code, message }, { status });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) return unauthorized();

  const { id } = await params;
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return errorResponse('invalid_payload', 'A JSON object body is required');
  }

  const result = await updateRecurringForUser(userId, id, body as RecurringRulePatch);
  if (!result.ok) return errorResponse(result.code, result.message);

  return NextResponse.json(result.rule);
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) return unauthorized();

  const { id } = await params;
  const result = await deleteRecurringForUser(userId, id);
  if (!result.ok) return errorResponse(result.code, result.message);

  return NextResponse.json({ success: true, id: result.id });
}