import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { db } from '@/lib/db';
import { deleteAccountForUser, parseOpeningBalance } from '@/lib/services/accounts-service';

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  const body = await req.json();
  const { name, subType, accountType, currency, currentBalance, institution, openingBalance } = body;

  const existing = await db.account.findFirst({
    where: { id, userId },
  });

  if (!existing) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Ola 3 · F3: `openingBalance` (saldo de apertura del ledger) SOLO se
  // acepta desde la superficie interna — el PATCH v1 NO cambia (contrato
  // congelado). El guard vive en el servicio (`parseOpeningBalance`,
  // `docs/specs/reconciliation.md` §4): no finito ⇒ 422 `invalid_amount` y
  // cero escrituras. Es una escritura directa, nunca un recálculo.
  let openingBalanceValue = existing.openingBalance;
  if (openingBalance !== undefined) {
    const parsed = parseOpeningBalance(openingBalance);
    if (parsed === null) {
      return NextResponse.json(
        {
          error: 'openingBalance must be a finite number (0 and negatives are valid)',
          code: 'invalid_amount',
        },
        { status: 422 }
      );
    }
    openingBalanceValue = parsed;
  }

  const updated = await db.account.update({
    where: { id },
    data: {
      name: name ?? existing.name,
      accountType: accountType ?? existing.accountType,
      subType: subType ?? existing.subType,
      currency: currency ?? existing.currency,
      currentBalance: currentBalance !== undefined ? Number(currentBalance) : existing.currentBalance,
      openingBalance: openingBalanceValue,
      institution: institution ?? existing.institution,
    },
  });

  return NextResponse.json(updated);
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

  // Delegate to the service layer — refuses to delete accounts with linked
  // transactions (409) to preserve the double-entry history.
  const result = await deleteAccountForUser(userId, id);
  if (!result.ok) {
    if (result.code === 'not_found') {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json(
      { error: result.message, code: result.code, transactionCount: result.transactionCount },
      { status: 409 }
    );
  }

  return NextResponse.json({
    success: true,
    deleted: result.deleted,
    undoReceipt: result.undoReceipt,
  });
}
