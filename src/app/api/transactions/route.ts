import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  createInternalTransactionForUser,
  listInternalTransactionsForUser,
  type InternalTransactionCreatePayload,
  type InternalTransactionFailure,
} from '@/lib/services/transactions-service';

// ─────────────────────────────────────────────────────────────────────────────
// Paginación del listado interno (Ola 3 · F4 — spec `docs/specs/pagination.md`)
// ─────────────────────────────────────────────────────────────────────────────
// Aditivo: `limit` (def 1000) se conserva por compatibilidad con clientes que
// no pagan; `offset` es nuevo. La respuesta sigue siendo un ARRAY PLANO — el
// shape no cambia (frontera interna; NO es contrato v1).
const DEFAULT_PAGE_LIMIT = 1000;
/** Tope de página: una petición nunca baja un historial entero (spec §6.5). */
const MAX_PAGE_LIMIT = 5000;
/** Cota dura del offset (defensiva: un offset astronómico no es un 500). */
const MAX_PAGE_OFFSET = 1_000_000;

/**
 * Parseo del transporte con clamp SIEMPRE (convención 12: el handler parsea el
 * transporte; las reglas viven en el servicio). Fix del latente: antes
 * `parseInt('abc')` ⇒ `NaN` ⇒ `take: NaN` ⇒ 500; ahora cualquier valor
 * inválido/negativo cae al DEFAULT, y los excesos se clampéan.
 */
function parsePageLimit(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PAGE_LIMIT;
  return Math.min(parsed, MAX_PAGE_LIMIT);
}

function parsePageOffset(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, MAX_PAGE_OFFSET);
}

function transactionErrorResponse(result: InternalTransactionFailure): NextResponse {
  // T1.3: `duplicate_transaction` (FITID OFX ya existente) ⇒ 409 Conflict.
  // La API interna NO es v1: este mapeo no toca el contrato público ni su
  // lock de 9 códigos.
  const status =
    result.code === 'not_found' ? 404 : result.code === 'duplicate_transaction' ? 409 : 400;
  return NextResponse.json({ error: result.message, code: result.code }, { status });
}

export async function GET(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const limit = parsePageLimit(searchParams.get('limit'));
  const offset = parsePageOffset(searchParams.get('offset'));
  const transactions = await listInternalTransactionsForUser(userId, { limit, offset });

  return NextResponse.json(transactions);
}

export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json()) as InternalTransactionCreatePayload;
  const result = await createInternalTransactionForUser(userId, body);
  if (!result.ok) return transactionErrorResponse(result);

  return NextResponse.json(result.transaction);
}
