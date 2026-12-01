/**
 * GET /api/v1/budget-progress
 *
 * Progreso por partida de presupuesto.
 *
 * Query params:
 *   ?month=YYYY-MM  opcional.
 *     - SIN `month` → el periodo es el PROPIO del presupuesto
 *       (`startDate`…`endDate`, `budgetPeriodRange`).
 *     - CON `month` válido → el mes natural.
 *     - `month` inválido → `400 invalid_month`.
 *
 * `spent` se convierte a la `baseCurrency` del usuario; `planned` se devuelve
 * tal cual (el modelo `BudgetItem` no tiene moneda).
 *
 * AUTH: `X-API-Key: fz_...` (o `Authorization: Bearer fz_...`) — misma key,
 * mismo cubeto de rate limit que el resto de `/api/v1/*`.
 *
 * Response 200:
 *   {
 *     success, currency,
 *     period: { from, to, scope },
 *     count,
 *     budgetProgress: [{ category, categoryEs, icon, planned, spent, remaining, pct, threshold }]
 *   }
 * Errors: 400 (invalid_month) · 401 · 403 · 429
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import { parseMonthKey } from '@/lib/finzen/date-utils';
import { getBudgetProgressForUser } from '@/lib/services/analytics-service';

export async function GET(req: Request) {
  // 1. Auth + rate limit (cubeto compartido `key:<sha256>`)
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  // 2. Permiso
  if (!hasPermission(user, 'read')) {
    return NextResponse.json(
      { success: false, error: 'forbidden', message: 'This API key does not have read permission' },
      { status: 403 }
    );
  }

  // 3. Parse del query (transporte): `month` inválido → 400 invalid_month.
  const { searchParams } = new URL(req.url);
  const monthParam = searchParams.get('month');

  let scope: { kind: 'month'; month: string } | { kind: 'budget_period'; now: Date };
  if (monthParam) {
    const parsed = parseMonthKey(monthParam);
    if (!parsed) {
      return NextResponse.json(
        {
          success: false,
          error: 'invalid_month',
          message: 'month query param must use the YYYY-MM format (e.g. 2026-09)',
        },
        { status: 400 }
      );
    }
    scope = { kind: 'month', month: parsed.month };
  } else {
    scope = { kind: 'budget_period', now: new Date() };
  }

  // 4. Servicio
  const result = await getBudgetProgressForUser(user.userId, scope);

  // 5. Shape
  return NextResponse.json({
    success: true,
    currency: result.currency,
    period: result.period,
    count: result.items.length,
    budgetProgress: result.items,
  });
}
