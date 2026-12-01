/**
 * GET /api/v1/summary
 *
 * Returns a monthly summary: total spent, total income, and breakdowns
 * by category for both directions.
 *
 * AUTH:
 *   Header: `X-API-Key: fz_<key>`  (or `Authorization: Bearer fz_<key>`)
 *
 * Query params:
 *   ?month=2026-09   required — YYYY-MM
 *
 * Response 200:
 *   {
 *     "success": true,
 *     "month": "2026-09",
 *     "currency": "DOP",
 *     "expenses": {
 *       "total": 419.99,
 *       "count": 1,
 *       "byCategory": [
 *         { "category": "Alimentación", "total": 419.99, "count": 1 }
 *       ]
 *     },
 *     "income": {
 *       "total": 7500,
 *       "count": 1,
 *       "byCategory": [
 *         { "category": "Aporte", "total": 7500, "count": 1 }
 *       ]
 *     },
 *     "net": 7080.01
 *   }
 *
 * Errors:
 *   400 — missing/invalid `month`
 *   401 — missing/invalid API key
 *   429 — rate limited
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request } from '@/lib/auth/v1-api';
import { getV1MonthlySummaryForUser } from '@/lib/services/analytics-service';

export async function GET(req: Request) {
  // 1. Auth
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  // 2. Parse + validate month
  const { searchParams } = new URL(req.url);
  const month = searchParams.get('month');

  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json(
      { success: false, error: 'invalid_month', message: 'month query param is required (format: YYYY-MM, e.g. 2026-09)' },
      { status: 400 }
    );
  }

  // 3. Servicio (CONTRATO CONGELADO: NO convierte a baseCurrency; la
  //    `currency` es la moneda más frecuente del mes).
  const summary = await getV1MonthlySummaryForUser(user.userId, month);

  // 4. Shape intacto
  return NextResponse.json({
    success: true,
    month,
    currency: summary.currency,
    expenses: summary.expenses,
    income: summary.income,
    net: summary.net,
  });
}
