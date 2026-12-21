import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  createBudgetForUser,
  listBudgetsForUser,
  type CreateBudgetInput,
} from '@/lib/services/budgets-service';

export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Thin adapter — el listado vive en el servicio.
  const budgets = await listBudgetsForUser(userId);

  return NextResponse.json(budgets);
}

export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json()) as CreateBudgetInput;
  const result = await createBudgetForUser(userId, body);

  if (!result.ok) {
    return NextResponse.json(
      { error: result.code, message: result.message },
      { status: 422 }
    );
  }

  return NextResponse.json(result.budget);
}
