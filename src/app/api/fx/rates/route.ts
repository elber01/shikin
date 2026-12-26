import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { getFxRates } from '@/lib/services/fx-service';

/**
 * Lectura de tasas FX (Ola 3 — Fase 1; spec `docs/specs/fx-rates.md`).
 *
 * Ruta **interna** de sesión (fuera de `/api/v1/**` ⇒ el contrato v1 NO se
 * toca; Nota Ola 3 de `docs/specs/api-v1.md`). Adaptador delgado (convención
 * 12): auth (`getSessionUserId`, que además inicializa la BD vía `ensureDb`) →
 * servicio → status + body. La lógica de caché/proveedores vive en
 * `src/lib/services/fx-service.ts`.
 *
 * Best-effort por diseño: un proveedor caído NO produce 5xx — el servicio
 * degrada a snapshot viejo o estáticos y lo deja visible (`source`/`stale`).
 */
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const result = await getFxRates();
  return NextResponse.json(result);
}