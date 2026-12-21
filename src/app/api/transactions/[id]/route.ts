import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  deleteTransactionForUser,
  updateInternalTransactionForUser,
  type InternalTransactionUpdatePayload,
} from '@/lib/services/transactions-service';

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const body = (await req.json()) as InternalTransactionUpdatePayload;
  const result = await updateInternalTransactionForUser(userId, id, body);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, code: result.code },
      { status: result.code === 'not_found' ? 404 : 400 }
    );
  }

  return NextResponse.json(result.transaction);
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;

  const result = await deleteTransactionForUser(userId, id);
  if (!result.ok) {
    if (result.code === 'not_found') {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json({ error: result.message }, { status: 422 });
  }

  return NextResponse.json({
    success: true,
    deleted: result.deleted,
    undoReceipt: result.undoReceipt,
  });
}
