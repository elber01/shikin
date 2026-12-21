/**
 * POST /api/telegram/webhook — webhook del bot del piloto Telegram
 * (Incremento C7 · spec `docs/specs/telegram-agent.md` §2.2/§4).
 * ---------------------------------------------------------------------------
 * Adaptador DELGADO (convención 12): transporte → servicio → status + body.
 * NINGUNA regla de negocio vive aquí — la orquestación (allowlist, cubeto
 * `telegram:<sha256>`, dedup, vínculo, LLM, confirmación, entrega del bot,
 * retención) vive en `src/lib/services/telegram-webhook-service.ts`.
 *
 * Orden de transporte (§2.2):
 *  1. **Secreto** `X-Telegram-Bot-Api-Secret-Token` vs `TELEGRAM_WEBHOOK_SECRET`
 *     con `timingSafeEqual` sobre SHA-256 (C3) ⇒ `401 unauthorized`.
 *  2. **Kill switch** (`TELEGRAM_AGENT_ENABLED=1` Y token presente) ⇒ si está
 *     apagado `200 {"ok":true,"ignored":true}` SIN tocar BD ni cubeto.
 *  3. **Content-Type** JSON (si viene declarado) ⇒ `400 invalid_json`.
 *  4. **Tamaño** ≤ 16 KiB, por `content-length` Y por lectura real acotada
 *     (el stream se cancela al exceder) ⇒ `413 payload_too_large`.
 *  5. **JSON + envelope** de Telegram (`telegramUpdateSchema`, C3) ⇒
 *     `400 invalid_json`.
 *  6. `ensureDb()` + servicio (única puerta a la BD/infra).
 *
 * Errores SIEMPRE con el shape del repo `{"success":false,"error":
 * "<snake_case>","message"}` (§4); los éxitos `{"ok":true,...}` como espera
 * la Bot API. `GET`/`DELETE`/`OPTIONS` ⇒ **405** (el webhook es POST-only:
 * Telegram nunca sondea con GET; sin sesiones que cerrar). Runtime **Node**
 * (Prisma + timingSafeEqual); `maxDuration` acota un webhook colgado.
 */

import { NextResponse } from 'next/server';
import {
  TELEGRAM_LIMITS,
  TELEGRAM_WEBHOOK_SECRET_HEADER,
  telegramUpdateSchema,
  projectSanitizedUpdate,
} from '@/lib/telegram/contracts';
import { assessTelegramReadiness, readTelegramEnv, verifyWebhookSecret } from '@/lib/telegram/security';
import {
  processTelegramWebhookUpdate,
  type TelegramWebhookResult,
} from '@/lib/services/telegram-webhook-service';
import { ensureDb } from '@/lib/db';

export const runtime = 'nodejs';
export const maxDuration = 30;
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'cache-control': 'no-store' } as const;

/** Respuesta OK que la Bot API espera (§2.2: 200 sin procesar). */
const IGNORED_BODY = { ok: true, ignored: true } as const;
const DUPLICATE_BODY = { ok: true, duplicate: true } as const;
const COMPLETED_BODY = { ok: true } as const;

/** Error HTTP del webhook con el shape de error del repo (§4). */
function httpError(
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    { success: false, error: code, message },
    { status, headers: { ...NO_STORE_HEADERS, ...(headers ?? {}) } }
  );
}

/**
 * Lectura ACOTADA del cuerpo (≤ 16 KiB, §2.2): rechazo temprano por
 * `content-length` declarado y corte REAL del stream al exceder el tope —
 * el resto del cuerpo no llega a memoria (mismo criterio que el MCP).
 */
async function readBoundedBody(
  req: Request
): Promise<{ ok: true; text: string } | { ok: false }> {
  const declaredLength = Number.parseInt(req.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > TELEGRAM_LIMITS.webhookBodyMaxBytes) {
    return { ok: false };
  }

  const reader = req.body?.getReader();
  if (!reader) {
    return { ok: false };
  }

  const decoder = new TextDecoder();
  let received = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > TELEGRAM_LIMITS.webhookBodyMaxBytes) {
      try {
        await reader.cancel('payload_too_large');
      } catch {
        // El stream ya se cortó: el excedente no se procesa.
      }
      return { ok: false };
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return { ok: true, text };
}

/** Mapea el resultado del servicio a la respuesta HTTP (§2.2/§4). */
function respond(result: TelegramWebhookResult): NextResponse {
  switch (result.kind) {
    case 'ignored':
      return NextResponse.json(IGNORED_BODY, { status: 200, headers: NO_STORE_HEADERS });
    case 'duplicate':
      return NextResponse.json(DUPLICATE_BODY, { status: 200, headers: NO_STORE_HEADERS });
    case 'completed':
      return NextResponse.json(COMPLETED_BODY, { status: 200, headers: NO_STORE_HEADERS });
    case 'rate_limited':
      return httpError(
        429,
        'rate_limited',
        'Too many webhook updates for this chat; retry later',
        result.headers
      );
    case 'rate_limit_unavailable':
      return httpError(
        503,
        'rate_limit_unavailable',
        'Shared rate limit store is temporarily unavailable'
      );
    case 'internal_error':
      // Saneado: sin stack, sin SQL, sin rutas, sin datos del update (§4).
      return httpError(500, 'internal_error', 'Unexpected error while processing the update');
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  // ── 1. Secreto del webhook (§2.2): ausente o incorrecto ⇒ 401 — sin
  //      distinguir «falta config» de «header incorrecto» (C3).
  const env = readTelegramEnv();
  const receivedSecret = req.headers.get(TELEGRAM_WEBHOOK_SECRET_HEADER);
  if (!verifyWebhookSecret(receivedSecret, env.webhookSecret)) {
    return httpError(401, 'unauthorized', 'Webhook secret is missing or invalid');
  }

  // ── 2. Kill switch (§2.2): DESPUÉS del secreto; 200 ignored sin BD/cubeto.
  if (!assessTelegramReadiness(env).agentActive) {
    return NextResponse.json(IGNORED_BODY, { status: 200, headers: NO_STORE_HEADERS });
  }

  // ── 3. Content-Type (cuando viene declarado): el webhook es JSON-only.
  const contentType = req.headers.get('content-type') ?? '';
  if (contentType.length > 0 && !contentType.toLowerCase().includes('application/json')) {
    return httpError(400, 'invalid_json', 'Webhook body must be application/json');
  }

  // ── 4. Tamaño real ≤ 16 KiB (§2.2).
  const rawBody = await readBoundedBody(req);
  if (!rawBody.ok) {
    return httpError(413, 'payload_too_large', 'Webhook body exceeds 16 KiB');
  }

  // ── 5. JSON + envelope de Telegram (tercero → schema loose de C3).
  let parsedEnvelope: unknown;
  try {
    parsedEnvelope = JSON.parse(rawBody.text);
  } catch {
    return httpError(400, 'invalid_json', 'Webhook body is not valid JSON');
  }
  const updateResult = telegramUpdateSchema.safeParse(parsedEnvelope);
  if (!updateResult.success) {
    return httpError(400, 'invalid_json', 'Webhook body is not a Telegram update');
  }
  const update = updateResult.data;

  // ── 6. Infra + servicio. `ensureDb` es transporte/infra (convención 12):
  //      vive en el handler, jamás dentro del servicio.
  await ensureDb();

  try {
    const projection = projectSanitizedUpdate(update);
    const result = await processTelegramWebhookUpdate({ update, projection });
    return respond(result);
  } catch {
    // Defensa en profundidad: el servicio ya captura sus caminos; una
    // excepción que llegue aquí es 500 SANEADO (sin stack ni datos, §4).
    return httpError(500, 'internal_error', 'Unexpected error while processing the update');
  }
}

/** `GET` ⇒ 405: el webhook es POST-only (Telegram no sondea con GET). */
export async function GET(): Promise<NextResponse> {
  return httpError(405, 'method_not_allowed', 'Use POST for the Telegram webhook');
}

/** `DELETE` ⇒ 405: no hay sesiones de webhook que cerrar. */
export async function DELETE(): Promise<NextResponse> {
  return httpError(405, 'method_not_allowed', 'Use POST for the Telegram webhook');
}

/** `OPTIONS` ⇒ 405: endpoint de servidor a servidor (sin CORS). */
export async function OPTIONS(): Promise<NextResponse> {
  return httpError(405, 'method_not_allowed', 'Use POST for the Telegram webhook');
}
