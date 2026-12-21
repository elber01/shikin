/**
 * Máquina de estados UI del piloto Telegram — Ajustes (Incremento C8).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` — §3.1/§3.2 (shapes de wire),
 * §4 (códigos de error snake_case) y §6.8 (los 6 estados honestos del
 * `TelegramManager`). Módulo **PURO**: cero React, cero Next, cero Prisma,
 * cero `fetch`, cero BD — lo consume el componente
 * `src/components/finzen/telegram-manager.tsx` y los tests (Node/SSR).
 *
 * Reglas:
 * - **Parseo defensivo, sin cast a ciegas** (mismo criterio que `loadData`):
 *   un body que no respete el shape de la spec lanza `TelegramProtocolError`
 *   ⇒ el componente muestra su estado de error honesto; jamás un fallback
 *   silencioso que invente un estado financiero.
 * - **Estados honestos (§6.8):** si el servidor reporta el piloto apagado
 *   (`enabled === false`) o el bot sin configurar (`botConfigured === false`),
 *   el estado es «no configurado» — NUNCA «desconectado» (que llevaría un CTA
 *   de vínculo falso: sin env, un código no serviría de nada). La lectura en
 *   caliente del env gana sobre el `status` de la fila.
 * - **El código crudo se ve UNA vez (§3.2/§6.8):** solo existe en la respuesta
 *   201 de `POST /api/telegram/link-code`; `GET connection` jamás lo porta.
 * - **Errores → i18n por código (§4):** los códigos snake_case conocidos se
 *   proyectan a claves `telegram.error.<código>` del diccionario único
 *   (`src/lib/finzen/i18n.ts`, es + en); un código desconocido cae en
 *   `telegram.error.unknown` — jamás se muestra el mensaje crudo del servidor.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Shapes de wire (§3.1/§3.2) — derivados de la spec, NO casteados a ciegas
// ─────────────────────────────────────────────────────────────────────────────

/** `GET /api/telegram/connection` — conexión (§3.1). Sin metadata sensible. */
export interface TelegramConnectionWire {
  /** Sufijo ENMASCARADO del identificador externo — jamás el chatId completo. */
  externalIdSuffix: string;
  status: 'connected' | 'revoked';
  /** ISO string (wire). */
  linkedAt: string;
  /** ISO string (wire) o null. */
  revokedAt: string | null;
  botConfigured: boolean;
  enabled: boolean;
}

/** `POST /api/telegram/link-code` — código de un solo uso (§3.2). */
export interface TelegramLinkCodeWire {
  /** Código crudo — se muestra UNA vez; en BD solo su SHA-256. */
  code: string;
  /** ISO string (wire). */
  expiresAt: string;
  ttlSeconds: number;
  /** null cuando el bot no tiene username configurado (§3.2). */
  botUsername: string | null;
  /** `https://t.me/<bot>?start=<code>` — null sin username configurado. */
  deepLink: string | null;
}

/** Error de protocolo: el body no respeta el shape de la spec (§3). */
export class TelegramProtocolError extends Error {
  constructor(detail: string) {
    super(`telegram wire: ${detail}`);
    this.name = 'TelegramProtocolError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** Lee el código snake_case de un body de error `{ success:false, error }`. */
export function telegramErrorCodeOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body.error;
  return typeof error === 'string' && /^[a-z0-9_]+$/.test(error) ? error : null;
}

/**
 * Parsea el body de `GET /api/telegram/connection` (§3.1). Devuelve `null`
 * SOLO para `connection: null` (sin vínculo — §3.1); cualquier otra desviación
 * del shape lanza `TelegramProtocolError`.
 */
export function parseTelegramConnectionResponse(body: unknown): TelegramConnectionWire | null {
  if (!isRecord(body) || body.success !== true) {
    throw new TelegramProtocolError('success !== true');
  }
  const connection = body.connection;
  if (connection === null) return null;
  if (!isRecord(connection)) throw new TelegramProtocolError('connection no es objeto ni null');

  const {
    externalIdSuffix,
    status,
    linkedAt,
    revokedAt,
    botConfigured,
    enabled,
  } = connection;

  if (typeof externalIdSuffix !== 'string' || externalIdSuffix.length === 0) {
    throw new TelegramProtocolError('externalIdSuffix inválido');
  }
  if (status !== 'connected' && status !== 'revoked') {
    throw new TelegramProtocolError('status fuera de enum');
  }
  if (!isIsoDate(linkedAt)) throw new TelegramProtocolError('linkedAt inválido');
  if (!isNullableString(revokedAt) || (revokedAt !== null && !isIsoDate(revokedAt))) {
    throw new TelegramProtocolError('revokedAt inválido');
  }
  if (typeof botConfigured !== 'boolean' || typeof enabled !== 'boolean') {
    throw new TelegramProtocolError('flags de config no booleanas');
  }

  return { externalIdSuffix, status, linkedAt, revokedAt, botConfigured, enabled };
}

/**
 * Parsea el body de `POST /api/telegram/link-code` (§3.2) — el único sitio del
 * wire donde existe el código crudo. Desviación ⇒ `TelegramProtocolError`.
 */
export function parseTelegramLinkCodeResponse(body: unknown): TelegramLinkCodeWire {
  if (!isRecord(body) || body.success !== true) {
    throw new TelegramProtocolError('success !== true');
  }
  const linkCode = body.linkCode;
  if (!isRecord(linkCode)) throw new TelegramProtocolError('linkCode ausente');

  const { code, expiresAt, ttlSeconds, botUsername, deepLink } = linkCode;

  if (typeof code !== 'string' || code.length === 0) {
    throw new TelegramProtocolError('code inválido');
  }
  if (!isIsoDate(expiresAt)) throw new TelegramProtocolError('expiresAt inválido');
  if (typeof ttlSeconds !== 'number' || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new TelegramProtocolError('ttlSeconds inválido');
  }
  if (!isNullableString(botUsername)) {
    throw new TelegramProtocolError('botUsername inválido');
  }
  if (!isNullableString(deepLink)) {
    throw new TelegramProtocolError('deepLink inválido');
  }

  return { code, expiresAt, ttlSeconds, botUsername, deepLink };
}

// ─────────────────────────────────────────────────────────────────────────────
// Máquina de estados (§6.8) — la lectura del env gana sobre el `status`
// ─────────────────────────────────────────────────────────────────────────────

/** Los estados de conexión de §6.8 (más `loading`/`error`, que gestiona el hook). */
export type TelegramConnectionUiState =
  | 'not_configured'
  | 'disconnected'
  | 'connected'
  | 'revoked';

/**
 * Estado honesto para una respuesta de §3.1:
 * - sin conexión ⇒ «desconectado»;
 * - **`enabled === false` o `botConfigured === false` ⇒ «no configurado»**
 *   (env ausente — explicación, sin CTA falso; §6.8). Un vínculo `revoked`
 *   con el piloto apagado NO es «desconectado»: no se ofrece un código que el
 *   webhook no podría consumir;
 * - con el piloto activo, gana el `status` de la fila (conectado/revocado).
 */
export function resolveTelegramConnectionState(
  connection: TelegramConnectionWire | null
): TelegramConnectionUiState {
  if (!connection) return 'disconnected';
  if (!connection.enabled || !connection.botConfigured) return 'not_configured';
  return connection.status === 'connected' ? 'connected' : 'revoked';
}

// ─────────────────────────────────────────────────────────────────────────────
// Errores §4 → claves i18n (una sola fuente: `src/lib/finzen/i18n.ts`)
// ─────────────────────────────────────────────────────────────────────────────

/** Códigos snake_case de §4 que las rutas internas pueden devolver a la UI. */
export const TELEGRAM_ERROR_CODES = [
  'unauthorized',
  'telegram_already_linked',
  'invalid_link_code',
  'link_code_expired',
  'connection_not_found',
  'internal_error',
  'rate_limited',
  'rate_limit_unavailable',
] as const;

export type TelegramErrorCode = (typeof TELEGRAM_ERROR_CODES)[number];

export type TelegramErrorI18nKey = `telegram.error.${TelegramErrorCode}`;

/** Clave de fallback para cualquier código no previsto (nunca texto crudo). */
export const TELEGRAM_ERROR_FALLBACK_KEY = 'telegram.error.unknown' as const;

/**
 * Código §4 (o null si no llegó un código legible) → clave i18n
 * `telegram.error.<código>`; desconocido ⇒ `telegram.error.unknown`.
 */
export function telegramErrorI18nKey(code: string | null | undefined):
  | TelegramErrorI18nKey
  | typeof TELEGRAM_ERROR_FALLBACK_KEY {
  const known = TELEGRAM_ERROR_CODES.find((candidate) => candidate === code);
  return known ? (`telegram.error.${known}` as TelegramErrorI18nKey) : TELEGRAM_ERROR_FALLBACK_KEY;
}

// ─────────────────────────────────────────────────────────────────────────────
// Presentación pura — máscara del chat y countdown del código (§6.8)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Presentación del identificador externo enmascarado (§3.1/§6.8): el wire solo
 * trae el sufijo; la UI lo muestra con prefijo de máscara para que jamás
 * parezca el chatId completo.
 */
export function telegramMaskedChatId(externalIdSuffix: string): string {
  return `•••• ${externalIdSuffix}`;
}

/**
 * Milisegundos restantes del código (§3.2 — TTL 10 min). Con `nowMs === null`
 * (antes del primer tick del reloj) se usa el TTL declarado — la pantalla
 * nace llena, sin saltos. Nunca negativo.
 */
export function telegramCodeRemainingMs(
  linkCode: Pick<TelegramLinkCodeWire, 'expiresAt' | 'ttlSeconds'>,
  nowMs: number | null
): number {
  const expiresAtMs = Date.parse(linkCode.expiresAt);
  if (Number.isNaN(expiresAtMs)) return 0;
  const reference = nowMs ?? expiresAtMs - linkCode.ttlSeconds * 1000;
  return Math.max(0, expiresAtMs - reference);
}

/** Countdown `m:ss` (10:00 → 0:00); entero, sin fracciones ni negativos. */
export function formatTelegramCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
