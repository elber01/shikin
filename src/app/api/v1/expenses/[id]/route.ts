/**
 * PATCH /api/v1/expenses/:id  — partial update of an existing expense
 * DELETE /api/v1/expenses/:id — delete an expense
 *
 * AUTH: same X-API-Key header as other /api/v1/* endpoints.
 *       Requires `write` permission.
 *
 * ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): las reglas viven en
 * `src/lib/services/transactions-service.ts`. El CONTRATO v1 queda CONGELADO
 * (mismos status, payloads y códigos de error).
 *
 * PATCH payload (all fields optional):
 *   {
 *     "amount":      500,              // new amount
 *     "currency":    "USD",            // DOP or USD
 *     "category":    "Comida",         // new category (auto-created if not exists)
 *     "merchant":    "New merchant",   // new merchant
 *     "description": "New desc",      // new description
 *     "date":        "2026-10-01",     // new ISO date
 *     "account_id":  "cmr00...",      // new account ID — must exist
 *     "account":     "Cuenta..."      // OR account name (fallback if account_id not provided)
 *   }
 *
 * PATCH response: 200 OK  { success, expense: {...} }
 *   401 — invalid API key
 *   403 — no write permission
 *   404 — expense not found / not owned by caller
 *   422 — validation error
 *
 * DELETE response: 200 OK  { success, id, deleted: true }
 *   401 / 403 / 404 — same as PATCH
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import {
  deleteApiTransactionForUser,
  updateExpenseForUser,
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
// PATCH — update an expense
// ─────────────────────────────────────────────────────────────

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // 1. Auth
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

  // 2. Parse body (transporte)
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

  // 3. Servicio (ownership + reglas de los campos)
  const { id } = await params;
  const result = await updateExpenseForUser(user.userId, id, payload);
  if (!result.ok) {
    return transactionErrorResponse(result.code, result.message);
  }

  // 4. Shape actualizado (intacto)
  return NextResponse.json({
    success: true,
    id: result.id,
    expense: result.transaction,
  });
}

// ─────────────────────────────────────────────────────────────
// DELETE — delete an expense
// ─────────────────────────────────────────────────────────────

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // 1. Auth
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

  // 2. Servicio (ownership + borrado físico)
  const { id } = await params;
  const result = await deleteApiTransactionForUser(user.userId, id, 'expense');
  if (!result.ok) {
    return transactionErrorResponse(result.code, result.message);
  }

  // 3. Confirmación
  return NextResponse.json({
    success: true,
    id: result.id,
    deleted: true,
  });
}
