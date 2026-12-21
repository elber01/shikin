/**
 * Seguridad y configuración del piloto Telegram (Incremento C3 — base).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` (§2.2 webhook, §6.1 vínculo).
 * Módulo de SERVIDOR: lee `process.env` SOLO a través de `readTelegramEnv`
 * (nunca en la carga del módulo — así el kill switch y la config son
 * evaluables en caliente y testeables inyectando un `Record` propio).
 *
 * Garantías:
 * - **Allowlist fail-closed:** solo los chatIds configurados en servidor
 *   operan; cualquier otro remitente se ignora en silencio (§1/§2.2).
 * - **Solo hash:** el código de vínculo y el chatId del cubeto se manejan
 *   como SHA-256 — NUNCA el valor crudo en BD, en el cubeto ni en logs
 *   (§2.2/§6.1; mismo criterio que las ApiKeys `fz_`).
 * - **Secreto del webhook:** comparación `timingSafeEqual` SOBRE el SHA-256
 *   de ambos valores (§2.2) — longitud constante y sin filtrar si el secreto
 *   existe (la ausencia y el mismatch son indistinguibles: `false`).
 * - **LLM por entorno:** la base URL exige HTTPS en producción; en dev solo
 *   se tolera HTTP de loopback (LLM local). Nunca otros esquemas.
 * - **Cero logs:** este módulo no escribe nada en consola — los secretos no
 *   pueden filtrarse por aquí.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import type { RateLimitPolicy } from '@/lib/services/rate-limit';
import { TELEGRAM_LIMITS } from '@/lib/telegram/contracts';

// ─────────────────────────────────────────────────────────────────────────────
// Hashing SHA-256 (códigos de vínculo, chatIds, scope del cubeto)
// ─────────────────────────────────────────────────────────────────────────────

/** SHA-256 en hex — primitiva única de hashing de este piloto. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Hash del código de vínculo de un solo uso. En BD va SOLO este hash
 * (`TelegramLinkCode.codeHash`, §6.1) — el código crudo se muestra una vez
 * en la respuesta de `POST /api/telegram/link-code` y jamás se persiste.
 */
export function hashLinkCode(code: string): string {
  return sha256Hex(code);
}

/**
 * Cubeto del webhook en el limitador compartido (§2.2):
 * `telegram:<sha256(chatId)>` — NUNCA el chatId crudo (mismo patrón que el
 * cubeto `mcp:<sha256>`; un cubeto NUEVO, no comparte contador con REST).
 */
export function telegramRateLimitScope(chatId: string): string {
  return `telegram:${sha256Hex(chatId)}`;
}

/**
 * Política del cubeto `telegram:` — 30/min con ventana fija anclada (§2.2).
 * Constante propia de la feature (no variable de entorno), como el MCP. El
 * `failMode: 'strict'` lo fija el call-site (C4) — aquí solo la política.
 */
export const TELEGRAM_RATE_LIMIT_POLICY: RateLimitPolicy = {
  limit: TELEGRAM_LIMITS.webhookRateLimitPerMinute,
  windowMs: 60_000,
};

// ─────────────────────────────────────────────────────────────────────────────
// Sufijo enmascarado del identificador externo (Incremento C4 — §3.1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Longitud mínima del chatId para exponer sus últimos 4 caracteres. Los
 * chatIds de Telegram actuales miden 9–11 dígitos (grupos/channels, más con
 * el prefijo `-`), así que a partir de 9 el sufijo revela menos de la mitad.
 * Ids más cortos (cuentas antiguas) van por la vía del hash: un sufijo ahí
 * revelaría demasiado.
 */
const CHAT_ID_SUFFIX_MIN_LENGTH = 9;

/** Chars hex del hash corto para ids cortos (32 bits del resumen). */
const CHAT_ID_MASK_HASH_CHARS = 8;

/**
 * Contexto de dominio del hash de máscara: distinto del cubeto de rate limit
 * (`telegram:<sha256(chatId)>`) y de cualquier otro uso del hash del chatId,
 * así el valor expuesto NO es correlacionable con ellos (mismo criterio que
 * el contexto de dominio del recibo de undo).
 */
const CHAT_ID_MASK_CONTEXT = 'telegram-connection-mask:';

/**
 * Sufijo enmascarado del identificador externo para `GET
 * /api/telegram/connection` (§3.1): el chatId JAMÁS viaja completo — solo los
 * últimos 4 caracteres si el id es suficientemente largo, o un hash corto
 * (8 hex, contexto de dominio propio) si es corto. PURO y determinista: el
 * mismo chat produce SIEMPRE el mismo sufijo (estable en re-vínculos) y el
 * valor no contiene información suficiente para operar el chat.
 */
export function maskTelegramChatIdSuffix(chatId: string): string {
  if (chatId.length >= CHAT_ID_SUFFIX_MIN_LENGTH) {
    return chatId.slice(-4);
  }
  return sha256Hex(`${CHAT_ID_MASK_CONTEXT}${chatId}`).slice(0, CHAT_ID_MASK_HASH_CHARS);
}

// ─────────────────────────────────────────────────────────────────────────────
// Secreto del webhook — timingSafeEqual sobre SHA-256 (§2.2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verifica el header `X-Telegram-Bot-Api-Secret-Token` contra
 * `TELEGRAM_WEBHOOK_SECRET`: se compara el SHA-256 de AMBOS valores, así la
 * comparación tiene longitud constante (dos resúmenes de 32 bytes) y el
 * `timingSafeEqual` nunca lanza por longitudes distintas.
 *
 * Secreto ausente (config o header) ⇒ `false` — el webhook responde
 * `401 unauthorized` y NADA se procesa (§2.2). No distingue «falta config»
 * de «header incorrecto»: ni un bit de información sobre el secreto.
 */
export function verifyWebhookSecret(
  received: string | null | undefined,
  expected: string | null | undefined
): boolean {
  if (typeof received !== 'string' || received.length === 0) return false;
  if (typeof expected !== 'string' || expected.length === 0) return false;

  const receivedHash = createHash('sha256').update(received, 'utf8').digest();
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(receivedHash, expectedHash);
}

// ─────────────────────────────────────────────────────────────────────────────
// Allowlist del dueño (§1/§2.2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Parsea `TELEGRAM_ALLOWED_CHAT_IDS` (CSV). Recorta espacios, descarta
 * entradas vacías y de-duplica. NO valida el formato de cada entrada: una
 * entrada basura simplemente NUNCA coincide con un chatId real (fail-closed
 * y determinista, sin canal de log para config).
 */
export function parseAllowedChatIds(csv: string | null | undefined): string[] {
  if (typeof csv !== 'string' || csv.length === 0) return [];
  const seen = new Set<string>();
  for (const raw of csv.split(',')) {
    const id = raw.trim();
    if (id.length > 0) seen.add(id);
  }
  return [...seen];
}

/**
 * ¿El chat está allowlisted? Comparación EXACTA de strings: el chatId llega
 * como número en el update y se compara con `String(chat.id)` (así vive en
 * `TelegramConnection.chatId`).
 */
export function isChatAllowed(chatId: string, allowedChatIds: readonly string[]): boolean {
  return allowedChatIds.includes(chatId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuración / feature flag (§2.2)
// ─────────────────────────────────────────────────────────────────────────────

/** Entorno LLM del piloto (solo servidor, §2.2). Los valores NUNCA se loguean. */
export interface TelegramLlmEnv {
  /** Endpoint OpenAI-compatible — debe incluir la base del provider (p. ej. `/v1`). */
  baseUrl: string | null;
  model: string | null;
  apiKey: string | null;
}

/** Configuración de servidor del piloto, leída en caliente. */
export interface TelegramEnv {
  /** `TELEGRAM_AGENT_ENABLED === '1'` — el flag es EXPLÍCITO: «true» NO activa. */
  enabled: boolean;
  botToken: string | null;
  webhookSecret: string | null;
  allowedChatIds: readonly string[];
  /**
   * Username público del bot (sin `@`) — Incremento C4, deep link del vínculo
   * (§6.1). Es el único dato que la Bot API no entrega sin una llamada de red
   * (`getMe`), así que se configura por entorno (`TELEGRAM_BOT_USERNAME`);
   * ausente ⇒ sin deep link (el dueño envía `/start <código>` manualmente).
   * Nunca se loguea.
   */
  botUsername: string | null;
  /**
   * Base de la Bot API SOLO como costura de pruebas locales (C7): el E2E
   * apunta a un mock de loopback (`TELEGRAM_BOT_API_BASE`) para jamás llamar
   * a la Bot API real. Ausente/vacía ⇒ la base oficial. Con valor inválido el
   * webhook DESACTIVA el envío (fail-closed: una costura mal configurada
   * jamás degrada a la API real) — ver `resolveBotApiBase`. Opcional para que
   * los constructores de `TelegramEnv` de C3–C6 sigan siendo válidos.
   */
  botApiBase?: string | null;
  llm: TelegramLlmEnv;
}

/** `''`/blank ⇒ `null` (un env vacío es un env ausente). Recorta padding. */
function nonEmptyEnv(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Lee la configuración del piloto desde un `Record` de entorno (por defecto
 * `process.env`). CADA llamada relee — sin caché de módulo — para que el
 * kill switch y las claves cambien sin redeploy del módulo. Los valores
 * sensibles (token, secreto, apiKey) viajan solo dentro del objeto devuelto:
 * este módulo nunca los imprime.
 */
export function readTelegramEnv(source?: Record<string, string | undefined>): TelegramEnv {
  const env = source ?? process.env;
  return {
    enabled: env.TELEGRAM_AGENT_ENABLED === '1',
    botToken: nonEmptyEnv(env.TELEGRAM_BOT_TOKEN),
    webhookSecret: nonEmptyEnv(env.TELEGRAM_WEBHOOK_SECRET),
    allowedChatIds: parseAllowedChatIds(env.TELEGRAM_ALLOWED_CHAT_IDS),
    botUsername: nonEmptyEnv(env.TELEGRAM_BOT_USERNAME),
    botApiBase: nonEmptyEnv(env.TELEGRAM_BOT_API_BASE),
    llm: {
      baseUrl: nonEmptyEnv(env.LLM_BASE_URL),
      model: nonEmptyEnv(env.LLM_MODEL),
      apiKey: nonEmptyEnv(env.LLM_API_KEY),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Deep link del vínculo (Incremento C4 — §6.1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Charset de un username público de Telegram (sin `@`): 5–32 de
 * `A-Za-z0-9_`. Un valor de entorno que no lo cumpe no produce link (roto o
 * suplantado ⇒ mejor sin deep link; el dueño envía `/start <código>` a mano).
 */
const TELEGRAM_BOT_USERNAME_PATTERN = /^[A-Za-z0-9_]{5,32}$/;

/**
 * Deep link `https://t.me/<bot>?start=<código>` para la UI del vínculo (§6.1).
 * PURO y sin red: solo compone el string si el username está configurado Y es
 * válido; en cualquier otro caso devuelve `null` (la UI muestra la
 * instrucción manual, nunca un link roto). El código viaja en el parámetro
 * `start` de la Bot API — el charset hex del código es seguro ahí.
 */
export function buildTelegramDeepLink(
  botUsername: string | null,
  code: string
): string | null {
  if (botUsername === null || !TELEGRAM_BOT_USERNAME_PATTERN.test(botUsername)) {
    return null;
  }
  return `https://t.me/${botUsername}?start=${code}`;
}

/** Estado de preparación del piloto (§2.2). */
export interface TelegramReadiness {
  /**
   * Kill switch del webhook (§2.2): flag `1` Y token presente. `false` ⇒ el
   * webhook responde `200 {"ok":true,"ignored":true}` sin procesar nada
   * (después del check de secreto).
   */
  agentActive: boolean;
  /** Secreto del webhook configurado — sin él, toda petición es `401`. */
  webhookAuthConfigured: boolean;
  /** Runtime LLM completo + base URL válida para el entorno (§2.2/§6.3). */
  llmConfigured: boolean;
}

/**
 * Evalúa la preparación a partir de una `TelegramEnv` ya leída (el webhook
 * llama `readTelegramEnv` UNA vez por request y reparte el resultado).
 */
export function assessTelegramReadiness(
  env: TelegramEnv,
  nodeEnv?: string
): TelegramReadiness {
  return {
    agentActive: env.enabled && env.botToken !== null,
    webhookAuthConfigured: env.webhookSecret !== null,
    llmConfigured:
      env.llm.baseUrl !== null &&
      env.llm.model !== null &&
      env.llm.apiKey !== null &&
      isValidLlmBaseUrl(env.llm.baseUrl, nodeEnv),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Base de la Bot API (costura de pruebas locales — C7, aditivo)
// ─────────────────────────────────────────────────────────────────────────────

/** Decisión de la base de la Bot API para el cliente del webhook (§2.2). */
export type BotApiBaseResolution =
  /** `TELEGRAM_BOT_API_BASE` ausente ⇒ la base oficial (`api.telegram.org`). */
  | { mode: 'official' }
  /** Base de loopback válida (mock local del E2E; nunca en producción). */
  | { mode: 'custom'; base: string }
  /**
   * Valor presente pero inválido ⇒ envío DESACTIVADO (fail-closed): una
   * costura mal configurada jamás degrada a la API real — el resultado sería
   * una llamada con credenciales de prueba a producción.
   */
  | { mode: 'disabled' };

/**
 * Resuelve la base de la Bot API con la MISMA regla de red del LLM (§2.2):
 * HTTPS siempre; HTTP solo de loopback y solo fuera de producción. El valor
 * se revalida EN CADA llamada (como todo el env de este módulo), así el E2E
 * y los tests la inyectan sin estado de módulo.
 */
export function resolveBotApiBase(
  env: TelegramEnv,
  nodeEnv?: string
): BotApiBaseResolution {
  const raw = env.botApiBase;
  if (typeof raw !== 'string' || raw.length === 0) return { mode: 'official' };
  if (!isValidLlmBaseUrl(raw, nodeEnv)) return { mode: 'disabled' };
  return { mode: 'custom', base: raw };
}

// ─────────────────────────────────────────────────────────────────────────────
// Validación de la base URL del LLM — HTTPS en prod, loopback HTTP en dev
// ─────────────────────────────────────────────────────────────────────────────

/** Host de loopback: `localhost`, `*.localhost`, rango 127/8 e IPv6 `::1`. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * ¿Es una base URL de LLM aceptable para este entorno?
 *
 * - **Producción:** SOLO `https:` (el endpoint recibe el prompt y la API
 *   key — jamás en claro por HTTP).
 * - **Dev/test:** `https:` siempre; `http:` SOLO loopback (LLM local tipo
 *   Ollama/LM Studio). Otros esquemas (`file:`, `data:`, …) y URLs con
 *   credenciales en el userinfo (`user:pass@host`) se rechazan en ambos
 *   entornos: la key viaja en el header `Authorization`, no en la URL.
 *
 * Cualquier valor que no parsea como URL ⇒ `false` (fail-closed; el piloto
 * responde in-band `llm_not_configured`, §2.2).
 */
export function isValidLlmBaseUrl(rawUrl: string, nodeEnv?: string): boolean {
  const isProduction = (nodeEnv ?? process.env.NODE_ENV) === 'production';

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (url.username.length > 0 || url.password.length > 0) return false;

  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') {
    return !isProduction && isLoopbackHost(url.hostname);
  }
  return false;
}
