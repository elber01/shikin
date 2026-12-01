import { NextResponse } from 'next/server';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import { LEGACY_SUCCESSOR, withLegacyDeprecation } from '@/lib/http/deprecation';
import { toLegacyAlerts } from '@/lib/finzen/alerts';
import { parseMonthKey } from '@/lib/finzen/date-utils';
import { getAlertsForUser } from '@/lib/services/alerts-service';
import {
  getBudgetProgressForUser,
  getMonthlySummaryForUser,
  getNetWorthForUser,
} from '@/lib/services/analytics-service';

/**
 * GET /api/agent/summary
 * Returns a financial summary for the authenticated API key user.
 *
 * DEPRECATED (Fase 0): usa `GET /api/v1/summary`, `/api/v1/net-worth`,
 * `/api/v1/budget-progress` y `/api/v1/alerts`.
 * Auth unificada (`authenticateV1Request`), rate limit compartido con v1 y
 * errores normalizados al shape v1. El shape de ÉXITO no cambia (solo se
 * añade `success: true`).
 *
 * ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): los cálculos viven en
 * `src/lib/services/analytics-service.ts` y `alerts-service.ts`; el motor de
 * alertas es el PURO `src/lib/finzen/alerts.ts` (proyectado a su shape
 * histórico `{ severity, message }`).
 *
 * CORRECCIONES documentadas en SDD §2 (nota Fase 1) — el shape sigue intacto
 * (16 claves; NO se añade ningún campo nuevo):
 * - las cifras se CONVIERTEN a la `baseCurrency` del usuario,
 * - `equity` entra en el VALOR de `netWorth` (assets + equity − liabilities),
 *   pero NO se expone como clave propia (el shape legacy está congelado),
 * - `month` inválido → `400 invalid_month` (antes 500),
 * - `budgetProgress` usa el periodo PROPIO del presupuesto.
 *
 * Headers: X-API-Key: fz_xxxxx  (o Authorization: Bearer fz_xxxxx)
 *
 * Query params:
 *   - month: YYYY-MM (defaults to current month)
 */
export async function GET(req: Request) {
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return withLegacyDeprecation(auth.response!, LEGACY_SUCCESSOR.summary);
  const user = auth.user!;

  if (!hasPermission(user, 'read')) {
    return withLegacyDeprecation(
      NextResponse.json(
        { success: false, error: 'forbidden', message: 'This API key does not have read permission' },
        { status: 403 }
      ),
      LEGACY_SUCCESSOR.summary
    );
  }

  // 1. Parse + validate `month` (YYYY-MM). Un mes inválido → 400 invalid_month.
  const { searchParams } = new URL(req.url);
  const monthParam = searchParams.get('month');
  let viewDate = new Date();
  if (monthParam) {
    const parsed = parseMonthKey(monthParam);
    if (!parsed) {
      return withLegacyDeprecation(
        NextResponse.json(
          {
            success: false,
            error: 'invalid_month',
            message: 'month query param must use the YYYY-MM format (e.g. 2026-09)',
          },
          { status: 400 }
        ),
        LEGACY_SUCCESSOR.summary
      );
    }
    viewDate = parsed.date;
  }
  const monthKey = `${viewDate.getFullYear()}-${String(viewDate.getMonth() + 1).padStart(2, '0')}`;

  // 2. Servicios (patrimonio, resumen mensual, presupuesto y alertas).
  const [netWorth, summary, budgetProgress, alertsResult] = await Promise.all([
    getNetWorthForUser(user.userId),
    getMonthlySummaryForUser(user.userId, monthKey),
    getBudgetProgressForUser(user.userId, { kind: 'budget_period', now: viewDate }),
    getAlertsForUser(user.userId, { referenceDate: viewDate, budgetScope: 'reference_month' }),
  ]);

  // 3. Proyección legacy de las alertas (shape histórico, 2 tipos).
  const alerts = toLegacyAlerts(alertsResult.alerts);

  return withLegacyDeprecation(
    NextResponse.json({
      success: true,
      user: { email: user.email, name: user.name },
      baseCurrency: netWorth.currency,
      language: summary.language,
      period: summary.period,
      netWorth: netWorth.netWorth,
      totalAssets: netWorth.assets,
      totalLiabilities: netWorth.liabilities,
      monthIncome: summary.income,
      monthExpenses: summary.expenses,
      savings: summary.savings,
      savingsRatio: summary.savingsRatio,
      transactionCount: summary.transactionCount,
      budgetProgress: budgetProgress.items,
      alerts,
      recentTransactions: summary.recentTransactions,
    }),
    LEGACY_SUCCESSOR.summary
  );
}
