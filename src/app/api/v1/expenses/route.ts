/**
 * POST /api/v1/expenses
 * GET  /api/v1/expenses
 *
 * Public API for registering expenses from external systems using an API key.
 *
 * ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): la lógica de negocio
 * vive en `src/lib/services/transactions-service.ts`. Aquí solo hay
 * auth → permiso → parseo del transporte → servicio → status + body.
 * El CONTRATO v1 queda CONGELADO (mismos status, payloads y códigos).
 *
 * POST payload:
 *   {
 *     "amount":      419.99,          // required, > 0
 *     "currency":    "DOP",           // "DOP" | "USD", default "DOP"
 *     "category":    "Alimentación",  // free text — matched by name/nameEs, else auto-created
 *     "merchant":    "Heladería X",   // optional — prepended to description
 *     "description": "Helados",      // optional
 *     "date":        "2026-09-23",    // ISO date, optional, default today
 *     "account_id":  "cmr00...",     // optional — explicit account ID
 *     "account":     "Cuenta..."     // optional — account name (used if account_id not provided)
 *   }
 *
 * POST response: 201 Created  { success, id, expense }
 *   401 — missing/invalid API key
 *   403 — API key lacks write permission
 *   422 — validation error (invalid amount, account not found, etc.)
 *   429 — rate limited
 *
 * GET query params:
 *   ?limit=10      default 50, max 200
 *   ?month=2026-09 filters by month (YYYY-MM)
 *
 * GET response: 200 OK  { success, count, expenses: [...] }
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import {
  listTransactionsForUser,
  recordExpenseForUser,
  type ApiTransactionErrorCode,
} from '@/lib/services/transactions-service';

/**
 * Traduce el código del SERVICIO al status HTTP y al body v1 canónico
 * (`{ success: false, error, message: msg }`). Es translation de transporte: las
 * REGLAS viven en el servicio.
 */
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
// POST — register a new expense
// ─────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // 1. Authenticate + rate-limit
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  // 2. Permission check
  if (!hasPermission(user, 'write')) {
    return NextResponse.json(
      { success: false, error: 'forbidden', message: 'This API key does not have write permission' },
      { status: 403 }
    );
  }

  // 3. Parse body (transporte)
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

  // 4. Servicio (reglas: amount, currency, date, categoría, cuenta, doble entrada)
  const result = await recordExpenseForUser(user.userId, payload);
  if (!result.ok) {
    return transactionErrorResponse(result.code, result.message);
  }

  // 5. Shape público (intacto)
  return NextResponse.json(
    {
      success: true,
      id: result.id,
      expense: result.transaction,
    },
    { status: 201 }
  );
}

// ─────────────────────────────────────────────────────────────
// GET — list expenses
// ─────────────────────────────────────────────────────────────

export async function GET(req: Request) {
  // 1. Authenticate + rate-limit
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  // 2. Parse query
  const { searchParams } = new URL(req.url);
  const rawLimit = parseInt(searchParams.get('limit') || '50', 10);
  const limit = Number.isNaN(rawLimit) ? 50 : Math.max(1, Math.min(200, rawLimit));
  const month = searchParams.get('month'); // e.g. "2026-09"

  // 3. Servicio
  const result = await listTransactionsForUser(user.userId, { mode: 'expense', limit, month });

  // 4. Shape response
  return NextResponse.json({
    success: true,
    count: result.expenses.length,
    expenses: result.expenses,
  });
}
