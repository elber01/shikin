/**
 * POST /api/v1/incomes
 * GET  /api/v1/incomes
 *
 * Public API for registering incomes from external systems using an API key.
 * Same payload format as /api/v1/expenses, but stores as type='income'.
 *
 * ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): la lógica de negocio
 * vive en `src/lib/services/transactions-service.ts`. El CONTRATO v1 queda
 * CONGELADO (mismos status, payloads y códigos).
 *
 * Double-entry convention (matches the in-app UI):
 *   - For an INCOME, the money flows INTO a real account (e.g. checking),
 *     so `fromAccountId = x_<categoryId>` (virtual) and
 *     `toAccountId = <real account id>`.
 *   - This is the MIRROR of an expense, where `fromAccountId = <real>` and
 *     `toAccountId = x_<categoryId>`.
 *
 * POST payload (same as expenses):
 *   {
 *     "amount":      7500,            // required, > 0
 *     "currency":    "DOP",           // "DOP" | "USD", default "DOP"
 *     "category":    "Aporte",        // free text — matched by name/nameEs, else auto-created as income
 *     "merchant":    "Aporte Deb",    // optional — prepended to description
 *     "description": "Aporte Deb",  // optional
 *     "date":        "2026-09-23",    // ISO date, optional, default today
 *     "account_id":  "cmr00...",     // optional — explicit account ID (income target)
 *     "account":     "Cuenta..."     // optional — account name
 *   }
 *
 * POST response: 201 Created  { success, id, income: {...} }
 *   401 / 403 / 422 / 429 — same as expenses
 *
 * GET query params:
 *   ?limit=10      default 50, max 200
 *   ?month=2026-09 filters by month (YYYY-MM)
 *
 * GET response: 200 OK  { success, count, incomes: [...] }
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import {
  listTransactionsForUser,
  recordIncomeForUser,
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
// POST — register a new income
// ─────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // 1. Auth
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
  const result = await recordIncomeForUser(user.userId, payload);
  if (!result.ok) {
    return transactionErrorResponse(result.code, result.message);
  }

  // 5. Shape público (intacto)
  return NextResponse.json(
    {
      success: true,
      id: result.id,
      income: result.transaction,
    },
    { status: 201 }
  );
}

// ─────────────────────────────────────────────────────────────
// GET — list incomes
// ─────────────────────────────────────────────────────────────

export async function GET(req: Request) {
  // 1. Auth
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  // 2. Parse query
  const { searchParams } = new URL(req.url);
  const rawLimit = parseInt(searchParams.get('limit') || '50', 10);
  const limit = Number.isNaN(rawLimit) ? 50 : Math.max(1, Math.min(200, rawLimit));
  const month = searchParams.get('month');

  // 3. Servicio
  const result = await listTransactionsForUser(user.userId, { mode: 'income', limit, month });

  // 4. Shape response
  return NextResponse.json({
    success: true,
    count: result.incomes.length,
    incomes: result.incomes,
  });
}
