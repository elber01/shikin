/**
 * PATCH /api/v1/incomes/:id  — partial update of an existing income
 * DELETE /api/v1/incomes/:id — delete an income
 *
 * Same auth + shape as /api/v1/expenses/:id, but operates on type='income'.
 *
 * ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): las reglas viven en
 * `src/lib/services/transactions-service.ts`. El CONTRATO v1 queda CONGELADO.
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import {
  deleteApiTransactionForUser,
  updateIncomeForUser,
  type ApiTransactionErrorCode,
} from '@/lib/services/transactions-service';

/** Traduce el código del SERVICIO al status HTTP y al body v1 canónico. */
function transactionErrorResponse(code: ApiTransactionErrorCode, msg: string): NextResponse {
  switch (code) {
    case 'not_found':
      return NextResponse.json({ success: false, error: 'not_found', message: msg }, { status: 404 });
    case 'invalid_amount':
      return NextResponse.json(
        { success: false, error: 'invalid_amount', message: msg },
        { status: 422 }
      );
    case 'invalid_currency':
      return NextResponse.json(
        { success: false, error: 'invalid_currency', message: msg },
        { status: 422 }
      );
    case 'invalid_date':
      return NextResponse.json({ success: false, error: 'invalid_date', message: msg }, { status: 422 });
    case 'account_not_found':
      return NextResponse.json(
        { success: false, error: 'account_not_found', message: msg },
        { status: 422 }
      );
    case 'no_account':
      return NextResponse.json({ success: false, error: 'no_account', message: msg }, { status: 422 });
  }
}

// ─────────────────────────────────────────────────────────────
// PATCH — update an income
// ─────────────────────────────────────────────────────────────

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  if (!hasPermission(user, 'write')) {
    return NextResponse.json(
      { success: false, error: 'forbidden', message: 'This API key does not have write permission' },
      { status: 403 }
    );
  }

  // 1. Parse body (transporte)
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'invalid_json', message: 'Request body must be valid JSON' },
      { status: 422 }
    );
  }

  const payload = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;

  // 2. Servicio (ownership + reglas de los campos)
  const { id } = await params;
  const result = await updateIncomeForUser(user.userId, id, payload);
  if (!result.ok) {
    return transactionErrorResponse(result.code, result.message);
  }

  // 3. Shape actualizado (intacto)
  return NextResponse.json({
    success: true,
    id: result.id,
    income: result.transaction,
  });
}

// ─────────────────────────────────────────────────────────────
// DELETE — delete an income
// ─────────────────────────────────────────────────────────────

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  if (!hasPermission(user, 'write')) {
    return NextResponse.json(
      { success: false, error: 'forbidden', message: 'This API key does not have write permission' },
      { status: 403 }
    );
  }

  // 1. Servicio (ownership + borrado físico)
  const { id } = await params;
  const result = await deleteApiTransactionForUser(user.userId, id, 'income');
  if (!result.ok) {
    return transactionErrorResponse(result.code, result.message);
  }

  // 2. Confirmación
  return NextResponse.json({
    success: true,
    id: result.id,
    deleted: true,
  });
}
