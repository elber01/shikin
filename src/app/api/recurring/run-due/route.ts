import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { runDueRecurringForUser } from '@/lib/services/recurring-service';

/**
 * Dispara el motor perezoso de recurrencias (Ola 3 · F6 — spec
 * `docs/specs/recurring.md` §2 "Motor"). Ruta interna (sesión NextAuth).
 *
 * Materializa los vencimientos `nextRunAt <= now` de las reglas `active` del
 * usuario (catch-up acotado) y devuelve el resumen de la pasada:
 * `{ created, skipped, rulesProcessed, capped }`. El store lo invoca
 * fire-and-forget tras `loadData` (y la UI puede dispararlo explícitamente);
 * un fallo degrada a `500` saneado — nunca rompe la carga de datos.
 *
 * Adaptador delgado (convención 12): el motor vive en
 * `runDueRecurringForUser` (idempotente por `@@unique([ruleId, scheduledFor])`).
 */

export async function POST() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(
      { success: false, error: 'unauthorized', message: 'Authentication required' },
      { status: 401 }
    );
  }

  try {
    const summary = await runDueRecurringForUser(userId);
    return NextResponse.json({ success: true, ...summary });
  } catch (err) {
    // Logging SANEADO: solo el nombre del error (sin ids, ni descripciones,
    // ni datos de reglas/cuentas). El 500 no filtra la causa cruda.
    console.error(
      '[finzen] run-due recurrentes falló:',
      err instanceof Error ? err.name : 'UnknownError'
    );
    return NextResponse.json(
      { success: false, error: 'internal_error', message: 'Could not process recurring rules' },
      { status: 500 }
    );
  }
}