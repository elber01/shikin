import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  createInternalTransactionForUser,
  listInternalTransactionsForUser,
  type InternalTransactionCreatePayload,
  type InternalTransactionFailure,
} from '@/lib/services/transactions-service';

function transactionErrorResponse(result: InternalTransactionFailure): NextResponse {
  return NextResponse.json(
    { error: result.message, code: result.code },
    { status: result.code === 'not_found' ? 404 : 400 }
  );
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
