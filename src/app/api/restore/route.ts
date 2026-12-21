import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { restoreForUser } from '@/lib/services/restore-service';

// POST /api/restore — import bulk transactions from JSON
// Used to recover data lost during sandbox resets.
//
// ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): la importación masiva
// idempotente vive en `src/lib/services/restore-service.ts`. El shape de la
// respuesta NO cambia.
export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json();
  const { transactions, accounts } = body ?? {};

  const result = await restoreForUser(userId, { transactions, accounts });

  return NextResponse.json({
    success: true,
    restoredAccounts: result.restoredAccounts,
    restoredTransactions: result.restoredTransactions,
  });
}
