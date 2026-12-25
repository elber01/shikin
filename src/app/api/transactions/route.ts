import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  createInternalTransactionForUser,
  listInternalTransactionsForUser,
  type InternalTransactionCreatePayload,
  type InternalTransactionFailure,
} from '@/lib/services/transactions-service';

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
  const limit = parseInt(searchParams.get('limit') || '1000');
  const transactions = await listInternalTransactionsForUser(userId, limit);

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
