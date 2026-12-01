import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth/auth-options';
import { restoreForUser } from '@/lib/services/restore-service';

// POST /api/restore — import bulk transactions from JSON
// Used to recover data lost during sandbox resets.
//
// ADAPTADOR DELGADO (Fase 1 — SDD §5 convención 12): la importación masiva
// idempotente vive en `src/lib/services/restore-service.ts`. El shape de la
// respuesta NO cambia.
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json();
  const { transactions, accounts } = body ?? {};

  const result = await restoreForUser(session.user.id, { transactions, accounts });

  return NextResponse.json({
    success: true,
    restoredAccounts: result.restoredAccounts,
    restoredTransactions: result.restoredTransactions,
  });
}
