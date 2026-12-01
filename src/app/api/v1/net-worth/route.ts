/**
 * GET /api/v1/net-worth
 *
 * Patrimonio neto del usuario en su `baseCurrency`:
 * `netWorth = assets + equity − liabilities`
 * (`assets` = asset + investment; las cuentas virtuales `income`/`expense`
 * NO cuentan).
 *
 * AUTH: `X-API-Key: fz_...` (o `Authorization: Bearer fz_...`) — misma key,
 * mismo cubeto de rate limit que el resto de `/api/v1/*`.
 *
 * Response 200: { success, currency, netWorth, assets, equity, liabilities }
 * Errors: 401 (missing/invalid API key) · 403 (forbidden) · 429 (rate limited)
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import { getNetWorthForUser } from '@/lib/services/analytics-service';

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

  // 3. Servicio
  const result = await getNetWorthForUser(user.userId);

  // 4. Shape
  return NextResponse.json({
    success: true,
    currency: result.currency,
    netWorth: result.netWorth,
    assets: result.assets,
    equity: result.equity,
    liabilities: result.liabilities,
  });
}
