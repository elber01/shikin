import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { createTelegramLinkCodeForUser } from '@/lib/services/telegram-connection-service';

/**
 * `POST /api/telegram/link-code` — genera el código de vínculo de un solo uso
 * (Incremento C4 — spec `docs/specs/telegram-agent.md` §2.1/§3.2). Adaptador
 * delgado: `getSessionUserId` (helper B2) → servicio → status + body. Sin body.
 *
 * - `201 {"success":true,"linkCode":{"code","expiresAt","ttlSeconds":600,
 *   "botUsername":string|null,"deepLink":string|null}}` — el código crudo se
 *   muestra UNA sola vez; en BD solo su SHA-256 (§6.1). `botUsername`/
 *   `deepLink` son `null` cuando el bot no está configurado (§3.2) y el token
 *   JAMÁS aparece en la respuesta.
 * - `409 {"success":false,"error":"telegram_already_linked"}` con conexión
 *   activa.
 * - `401 {"success":false,"error":"unauthorized"}` sin sesión.
 *
 * La respuesta lleva `Cache-Control: no-store` — el código es de un solo uso y
 * de sesión, jamás cacheable.
 */

const NO_STORE_HEADERS = { 'cache-control': 'no-store' } as const;

export async function POST() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(
      { success: false, error: 'unauthorized', message: 'A session is required' },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const result = await createTelegramLinkCodeForUser(userId);
  if (!result.ok) {
    return NextResponse.json(
      { success: false, error: result.code, message: 'Telegram is already linked' },
      { status: 409, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      success: true,
      linkCode: {
        code: result.code,
        expiresAt: result.expiresAt.toISOString(),
        ttlSeconds: result.ttlSeconds,
        botUsername: result.botUsername,
        deepLink: result.deepLink,
      },
    },
    { status: 201, headers: NO_STORE_HEADERS }
  );
}
