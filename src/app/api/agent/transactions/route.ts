import { NextResponse } from 'next/server';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import { LEGACY_SUCCESSOR, withLegacyDeprecation } from '@/lib/http/deprecation';
import {
  listTransactionsForUser,
  recordRawTransactionForUser,
  type LegacyTransactionErrorCode,
  type RawTransactionPayload,
} from '@/lib/services/transactions-service';

/**
 * GET /api/agent/transactions
 * Returns transactions for the authenticated API key user.
 *
 * POST /api/agent/transactions
 * Creates a new transaction.
 *
 * DEPRECATED (Fase 0): usa `POST/GET /api/v1/expenses` o `/api/v1/incomes`.
 * Auth unificada (`authenticateV1Request`), rate limit compartido con v1 y
 * errores normalizados al shape v1. El shape de ÉXITO no cambia (solo se
 * añade `success: true`).
 *
 * ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): la lógica (listado,
 * escritura y GUARD DE DOBLE ENTRADA) vive en
 * `src/lib/services/transactions-service.ts`.
 *
 * Headers: X-API-Key: fz_xxxxx  (o Authorization: Bearer fz_xxxxx)
 *
 * Query params:
 *   - limit: number (default 50, max 500)
 *   - type: income | expense | transfer
 *   - categoryId: string
 *   - fromDate: YYYY-MM-DD
 *   - toDate: YYYY-MM-DD
 *   - search: string (searches description)
 *
 * Body (POST):
 *   - type: income | expense | transfer (required)
 *   - amount: number (required)
 *   - currency: string (default: user's base currency)
 *   - fromAccountId: string (required)
 *   - toAccountId: string (required for transfer, or x_<categoryId> for expense)
 *   - categoryId: string (optional)
 *   - description: string
 *   - date: YYYY-MM-DD (default: today)
 *   - tags: string[]
 */

/**
 * Traduce el código del SERVICIO al status HTTP y al body v1 canónico.
 * La respuesta sale YA con los headers de deprecación (la ruta legacy siempre
 * los lleva, también en los errores).
 */
function legacyErrorResponse(code: LegacyTransactionErrorCode, msg: string): NextResponse {
  switch (code) {
    case 'invalid_payload':
      return withLegacyDeprecation(
        NextResponse.json(
          { success: false, error: 'invalid_payload', message: msg },
          { status: 400 }
        ),
        LEGACY_SUCCESSOR.transactions
      );
    case 'invalid_amount':
      return withLegacyDeprecation(
        NextResponse.json(
          { success: false, error: 'invalid_amount', message: msg },
          { status: 400 }
        ),
        LEGACY_SUCCESSOR.transactions
      );
    case 'invalid_transaction':
      return withLegacyDeprecation(
        NextResponse.json(
          { success: false, error: 'invalid_transaction', message: msg },
          { status: 400 }
        ),
        LEGACY_SUCCESSOR.transactions
      );
    case 'internal_error':
      return withLegacyDeprecation(
        NextResponse.json(
          { success: false, error: 'internal_error', message: msg },
          { status: 500 }
        ),
        LEGACY_SUCCESSOR.transactions
      );
  }
}

export async function GET(req: Request) {
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return withLegacyDeprecation(auth.response!, LEGACY_SUCCESSOR.transactions);
  const user = auth.user!;

  if (!hasPermission(user, 'read')) {
    return withLegacyDeprecation(
      NextResponse.json(
        { success: false, error: 'forbidden', message: 'This API key does not have read permission' },
        { status: 403 }
      ),
      LEGACY_SUCCESSOR.transactions
    );
  }

  // 1. Parse query (transporte)
  const { searchParams } = new URL(req.url);
  const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 500);
  const type = searchParams.get('type');
  const categoryId = searchParams.get('categoryId');
  const fromDate = searchParams.get('fromDate');
  const toDate = searchParams.get('toDate');
  const search = searchParams.get('search');

  // 2. Servicio (scoping por userId + filtros legacy)
  const result = await listTransactionsForUser(user.userId, {
    mode: 'legacy',
    limit,
    type,
    categoryId,
    fromDate,
    toDate,
    search,
  });

  // 3. Shape intacto
  return withLegacyDeprecation(
    NextResponse.json({
      success: true,
      count: result.transactions.length,
      transactions: result.transactions,
    }),
    LEGACY_SUCCESSOR.transactions
  );
}

export async function POST(req: Request) {
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return withLegacyDeprecation(auth.response!, LEGACY_SUCCESSOR.transactions);
  const user = auth.user!;

  if (!hasPermission(user, 'write')) {
    return withLegacyDeprecation(
      NextResponse.json(
        { success: false, error: 'forbidden', message: 'This API key does not have write permission' },
        { status: 403 }
      ),
      LEGACY_SUCCESSOR.transactions
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return withLegacyDeprecation(
      NextResponse.json(
        { success: false, error: 'invalid_json', message: 'Request body must be valid JSON' },
        { status: 400 }
      ),
      LEGACY_SUCCESSOR.transactions
    );
  }

  if (typeof body !== 'object' || body === null) {
    return withLegacyDeprecation(
      NextResponse.json(
        { success: false, error: 'invalid_payload', message: 'type, amount and fromAccountId are required' },
        { status: 400 }
      ),
      LEGACY_SUCCESSOR.transactions
    );
  }

  // 1. Servicio (incluye el GUARD DE DOBLE ENTRADA y la escritura).
  const result = await recordRawTransactionForUser(user.userId, body as RawTransactionPayload);
  if (!result.ok) {
    return legacyErrorResponse(result.code, result.message);
  }

  // 2. Shape intacto
  return withLegacyDeprecation(
    NextResponse.json({
      success: true,
      id: result.id,
      type: result.type,
      amount: result.amount,
      currency: result.currency,
      description: result.description,
      date: result.date,
      category: result.category,
    }),
    LEGACY_SUCCESSOR.transactions
  );
}
