import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { countInternalTransactionsForUser } from '@/lib/services/transactions-service';

/**
 * Conteo total de transacciones del usuario (Ola 3 · F4 — spec
 * `docs/specs/pagination.md`).
 *
 * Ruta **interna** de sesión (fuera de `/api/v1/**` ⇒ el contrato v1 NO se
 * toca; Nota Ola 3 de `docs/specs/api-v1.md`). Adaptador delgado (convención
 * 12): auth (`getSessionUserId`, que además inicializa la BD vía `ensureDb`) →
 * servicio → status + body. Es la fuente de «Mostrando X de Y» y del
 * `transactionsHasMore` honesto del store.
 *
 * Nota de routing: la carpeta estática `count` tiene prioridad sobre el
 * segmento dinámico `[id]` (Next.js App Router) — un GET a
 * `/api/transactions/count` nunca cae en el PATCH/DELETE por id.
 */
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const count = await countInternalTransactionsForUser(userId);
  return NextResponse.json({ count });
}
