import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { updateBudgetForUser } from '@/lib/services/budgets-service';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// PATCH /api/budgets/[budgetId] — edit a budget (name and/or period).
// Ola 3 · F7 (spec `docs/specs/budgets.md` §6 regla 10): el modelo ya
// soportaba presupuestos multi-mes (`startDate`…`endDate`); esta ruta expone
// la edición del periodo. Thin adapter: every rule lives in
// `budgets-service.ts` (ownership + validación del rango ⇒ `invalid_period`).
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ budgetId: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { budgetId } = await params;

  let raw: unknown = {};
  try {
    raw = await req.json();
  } catch {
    raw = {};
  }
  const body = isRecord(raw) ? raw : {};

  const result = await updateBudgetForUser(userId, budgetId, {
    name: typeof body.name === 'string' ? body.name : undefined,
    startDate: typeof body.startDate === 'string' ? body.startDate : undefined,
    endDate: typeof body.endDate === 'string' ? body.endDate : undefined,
  });

  if (!result.ok) {
    const status = result.code === 'not_found' ? 404 : 422;
    return NextResponse.json(
      { error: result.code, message: result.message },
      { status }
    );
  }

  return NextResponse.json(result.budget);
}