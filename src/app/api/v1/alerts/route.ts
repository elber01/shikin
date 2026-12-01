/**
 * GET /api/v1/alerts
 *
 * Las 5 reglas del motor de alertas unificado (`src/lib/finzen/alerts.ts`,
 * el MISMO que consume el cliente).
 *
 * Query params:
 *   ?month=YYYY-MM  opcional.
 *     - SIN `month` → el mes actual.
 *     - CON `month` válido → ese mes es el mes de referencia.
 *     - `month` inválido → `400 invalid_month`.
 *
 * La política de periodo del presupuesto en los sucesores v1 es
 * `budget_period` (el periodo PROPIO del presupuesto); el cliente y la ruta
 * legacy usan `reference_month` (D6 — es un PARÁMETRO del motor, no dos
 * implementaciones).
 *
 * AUTH: `X-API-Key: fz_...` (o `Authorization: Bearer fz_...`) — misma key,
 * mismo cubeto de rate limit que el resto de `/api/v1/*`.
 *
 * Response 200:
 *   {
 *     success, month, currency, count,
 *     alerts: [{ id, type, severity, titleEs, titleEn, messageEs, messageEn, data }]
 *   }
 * Errors: 400 (invalid_month) · 401 · 403 · 429
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import { parseMonthKey } from '@/lib/finzen/date-utils';
import { getAlertsForUser } from '@/lib/services/alerts-service';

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

  const now = new Date();
  let referenceDate = now;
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
    referenceDate = parsed.date;
  }

  const month = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;

  // 4. Servicio (motor puro compartido con el cliente)
  const result = await getAlertsForUser(user.userId, {
    referenceDate,
    budgetScope: 'budget_period',
  });

  // 5. Shape
  return NextResponse.json({
    success: true,
    month,
    currency: result.currency,
    count: result.alerts.length,
    alerts: result.alerts,
  });
}
