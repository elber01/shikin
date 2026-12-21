import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import {
  getTelegramConnectionForUser,
  revokeTelegramConnectionForUser,
} from '@/lib/services/telegram-connection-service';

/**
 * Rutas internas de sesión del vínculo Telegram (Incremento C4 — spec
 * `docs/specs/telegram-agent.md` §2.1/§3.1/§3.5). Adaptadores delgados:
 * `getSessionUserId` (helper B2 — sesión + `ensureDb` fail-fast honesto) →
 * servicio → status + body. Sin body en GET/DELETE.
 *
 * - `GET` → §3.1: `200 {"success":true,"connection":null|{...}}` — sin tokens,
 *   sin hashes y SIN el chatId completo: el identificador externo viaja solo
 *   como sufijo enmascarado (`externalIdSuffix`, §3.1); `botConfigured`/
 *   `enabled` se leen en caliente del servidor.
 * - `DELETE` → §3.5: `200 {"success":true,"revoked":true}` revoca conexión,
 *   códigos pendientes y drafts pendientes; sin conexión activa ⇒
 *   `404 {"success":false,"error":"connection_not_found"}`.
 * - `401 {"success":false,"error":"unauthorized"}` sin sesión.
 *
 * TODAS las respuestas llevan `Cache-Control: no-store`: el estado del vínculo
 * (y el código de `link-code`) es dato de sesión por usuario, jamás cacheable.
 */

const NO_STORE_HEADERS = { 'cache-control': 'no-store' } as const;

const UNAUTHORIZED_BODY = {
  success: false,
  error: 'unauthorized',
  message: 'A session is required',
} as const;

export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE_HEADERS });
  }

  const { connection } = await getTelegramConnectionForUser(userId);
  return NextResponse.json(
    { success: true, connection },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function DELETE() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE_HEADERS });
  }

  const result = await revokeTelegramConnectionForUser(userId);
  if (!result.ok) {
    return NextResponse.json(
      {
        success: false,
        error: result.code,
        message: 'No active Telegram connection to revoke',
      },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    { success: true, revoked: true },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
