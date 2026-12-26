import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { getReconciliationForUser } from '@/lib/services/reconciliation-service';

/**
 * GET /api/reconciliation — proyección reconciliada de saldos (Ola 3 · F3;
 * spec `docs/specs/reconciliation.md` §3).
 *
 * Para cada cuenta REAL del usuario: saldo manual (`currentBalance`, ajuste
 * directo — contrato intacto), saldo derivado del ledger
 * (`openingBalance` + movimientos) y el delta entre ambos. **Informativa**:
 * nunca recálculo silencioso — alinear es una escritura explícita del dueño
 * vía `PATCH /api/accounts/[id]`.
 *
 * Ruta interna (sesión NextAuth): NO forma parte del contrato v1 ni de las
 * rutas legacy — no toca `authenticateV1Request` ni los locks de v1.
 *
 * Adaptador delgado (convención 12): la regla vive en
 * `getReconciliationForUser`. `getSessionUserId` resuelve la sesión interna y
 * ejecuta `ensureDb()` (infraestructura del adaptador, nunca del servicio)
 * antes de cualquier acceso Prisma.
 */
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(
      { success: false, error: 'unauthorized', message: 'Authentication required' },
      { status: 401 }
    );
  }

  const result = await getReconciliationForUser(userId);
  return NextResponse.json(
    { success: true, generatedAt: result.generatedAt, accounts: result.accounts },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
