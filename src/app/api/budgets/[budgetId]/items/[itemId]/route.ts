import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  deleteBudgetItemForUser,
  updateBudgetItemForUser,
} from '@/lib/services/budgets-service';

// PATCH /api/budgets/[budgetId]/items/[itemId] — update plannedAmount, alertThresholdPct and/or currency
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ budgetId: string; itemId: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { budgetId, itemId } = await params;

  // 1. Parse body (transporte)
  const body = await req.json();
  const { plannedAmount, alertThresholdPct, currency } = body ?? {};

  // 2. Servicio (ownership + validación de `plannedAmount` y `currency`).
  //    `plannedAmount` inválido → 422 invalid_amount (antes escribía `NaN`);
  //    `currency` fuera del enum → 422 invalid_currency (Ola 3 · F2).
  const result = await updateBudgetItemForUser(userId, budgetId, itemId, {
    plannedAmount,
    alertThresholdPct,
    currency,
  });

  if (!result.ok) {
    if (result.code === 'not_found') {
      return NextResponse.json(
        { error: result.resource === 'budget' ? 'Budget not found' : 'Budget item not found' },
        { status: 404 }
      );
    }
    return NextResponse.json({ error: result.message, code: result.code }, { status: 422 });
  }

  // 3. Shape intacto (la partida)
  return NextResponse.json(result.item);
}

// DELETE /api/budgets/[budgetId]/items/[itemId] — delete a budget item
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ budgetId: string; itemId: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { budgetId, itemId } = await params;

  const result = await deleteBudgetItemForUser(userId, budgetId, itemId);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.resource === 'budget' ? 'Budget not found' : 'Budget item not found' },
      { status: 404 }
    );
  }

  return NextResponse.json({
    success: true,
    deleted: result.deleted,
    undoReceipt: result.undoReceipt,
  });
}
