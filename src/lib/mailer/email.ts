/**
 * Envío de email transaccional vía Resend (Ola 2 · Paso 3 — spec
 * `docs/specs/auth-hardening.md` §2 forgot-password y §6.7 Q-OLA2-1: el dueño
 * eligió Resend, tier gratuito).
 * ---------------------------------------------------------------------------
 * Mismo patrón que el cliente LLM de Telegram (`src/lib/telegram/clients.ts`):
 * `fetch` nativo + `zod`, CERO dependencias nuevas. Garantías:
 *
 * - **Red inyectable:** `fetchImpl` — los tests NUNCA tocan la red.
 * - **Timeout con `AbortController`:** la llamada aborta sola a los
 *   `timeoutMs`; el resultado clasifica `timeout` (nuestro reloj) distinto de
 *   `network_error` (fallo del transporte).
 * - **Env validado con zod:** `RESEND_API_KEY` + `EMAIL_FROM` (ambas
 *   requeridas para enviar). La API key viaja SOLO en el header
 *   `Authorization`; jamás se loguea ni se expone en outcomes.
 * - **Fallback honesto en dev:** sin API key configurada y en modo no
 *   producción, el enlace de restablecimiento se imprime con `console.log`
 *   marcado `[dev]` (el flujo de forgot-password queda verificable sin
 *   proveedor). En producción sin configurar ⇒ `not_configured` (la ruta
 *   forgot responde 200 igual — anti-enumeración; ops lo ve en su log
 *   saneado).
 * - **Errores saneados:** los outcomes SOLO llevan `{ ok, reason, status?,
 *   errorName? }` — jamás el body, la URL ni el mensaje crudo del error (el
 *   mensaje de un fallo de red puede ecoar la URL). Este módulo no loguea
 *   nada salvo el fallback `[dev]` explícito.
 * - **Copia del email:** es/en mínima y honesta (misma convención que
 *   `src/lib/telegram/bot-messages.ts`: la copy de servidores no vive en
 *   `i18n.ts`, que es la superficie de la UI). El enlace SOLO viaja en el
 *   email; este módulo jamás lo loguea fuera del fallback `[dev]`.
 */

import { z } from 'zod';

/** Endpoint REST de Resend (la API key va en el header, nunca en la URL). */
export const RESEND_API_URL = 'https://api.resend.com/emails';

/** Techo prudencial de transporte (no es un límite de la spec). */
export const DEFAULT_EMAIL_TIMEOUT_MS = 10_000;

// ─────────────────────────────────────────────────────────────────────────────
// Entorno (zod)
// ─────────────────────────────────────────────────────────────────────────────

const emailEnvSchema = z.object({
  RESEND_API_KEY: z.string().trim().min(1),
  EMAIL_FROM: z.string().trim().min(1),
});

export interface EmailEnv {
  apiKey: string;
  from: string;
}

/**
 * Lee y valida el entorno del proveedor. `null` ⇒ sin configurar (cualquier
 * variable ausente o vacía). Inyectable para tests.
 */
export function readEmailEnv(
  env: Record<string, string | undefined> = process.env
): EmailEnv | null {
  const parsed = emailEnvSchema.safeParse({
    RESEND_API_KEY: env.RESEND_API_KEY,
    EMAIL_FROM: env.EMAIL_FROM,
  });
  if (!parsed.success) return null;
  return { apiKey: parsed.data.RESEND_API_KEY, from: parsed.data.EMAIL_FROM };
}

// ─────────────────────────────────────────────────────────────────────────────
// Transporte
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Firma mínima de `fetch` que el cliente acepta. `input` es `string` (el
 * cliente SOLO construye una URL string); el `fetch` global la cumple.
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Motivos de fallo, agotativos y SANEADOS (nunca el body ni la URL). */
export type SendEmailFailureReason =
  | 'not_configured' // sin RESEND_API_KEY/EMAIL_FROM (en producción)
  | 'http_error' // status fuera de 2xx
  | 'network_error' // fetch rechazó (sin ser nuestro timeout)
  | 'timeout' // NUESTRO AbortController venció
  | 'invalid_request'; // petición propia mal compuesta (no debería ocurrir)

export type SendEmailOutcome =
  | { ok: true; status: number }
  | { ok: false; reason: SendEmailFailureReason; status?: number; errorName?: string };

interface PostEmailArgs {
  url: string;
  apiKey: string;
  body: unknown;
  timeoutMs: number;
  fetchImpl: FetchLike;
}

/** POST único a Resend con timeout propio. Jamás registra nada. */
async function postResendEmail(args: PostEmailArgs): Promise<SendEmailOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, args.timeoutMs);

  try {
    const response = await args.fetchImpl(args.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${args.apiKey}`,
      },
      body: JSON.stringify(args.body),
      signal: controller.signal,
    });

    const status = response.status;
    if (status < 200 || status > 299) {
      return { ok: false, reason: 'http_error', status };
    }
    return { ok: true, status };
  } catch (error) {
    if (timedOut) {
      return { ok: false, reason: 'timeout' };
    }
    return {
      ok: false,
      reason: 'network_error',
      errorName: error instanceof Error ? error.name : 'UnknownError',
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Email de restablecimiento de contraseña
// ─────────────────────────────────────────────────────────────────────────────

type EmailLocale = 'es' | 'en';

const RESET_EMAIL_COPY: Record<EmailLocale, { subject: string; body: (resetUrl: string) => string }> = {
  es: {
    subject: 'Restablece tu contraseña de Shikin',
    body: (resetUrl) =>
      [
        'Hemos recibido una solicitud para restablecer la contraseña de tu cuenta.',
        '',
        'Abre este enlace para elegir una nueva contraseña (caduca en 30 minutos):',
        resetUrl,
        '',
        'Si no fuiste tú, ignora este correo: tu contraseña sigue siendo la misma.',
      ].join('\n'),
  },
  en: {
    subject: 'Reset your Shikin password',
    body: (resetUrl) =>
      [
        'We received a request to reset your account password.',
        '',
        'Open this link to choose a new password (expires in 30 minutes):',
        resetUrl,
        '',
        "If this wasn't you, ignore this email: your password stays the same.",
      ].join('\n'),
  },
};

export interface SendPasswordResetEmailInput {
  /** Destinatario (el email verificado de la cuenta). */
  to: string;
  /** Enlace de restablecimiento (contiene el token — solo viaja aquí). */
  resetUrl: string;
  /** Idioma del usuario (User.preferredLang); desconocido ⇒ español. */
  locale: string;
  /** Entorno inyectable (tests); default: `process.env`. */
  env?: Record<string, string | undefined>;
  /** Modo producción inyectable (tests); default: `NODE_ENV === 'production'`. */
  isProduction?: boolean;
  /** Red inyectable; default `fetch` global (los tests SIEMPRE la inyectan). */
  fetchImpl?: FetchLike;
  /** Timeout en ms (default `DEFAULT_EMAIL_TIMEOUT_MS`). */
  timeoutMs?: number;
}

export type SendPasswordResetEmailOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: SendEmailFailureReason;
      /** Status HTTP cuando existió respuesta (número — nada de texto). */
      status?: number;
      /** `error.name` del rechazo (p. ej. `TypeError`) — jamás su `message`. */
      errorName?: string;
    };

/**
 * Envía el email de restablecimiento de contraseña.
 *
 * - Configurado ⇒ POST al REST de Resend (`from`/`to`/`subject`/`text`).
 * - Sin configurar y en dev/test ⇒ fallback `[dev]`: el enlace se imprime por
 *   consola (marcado) y se devuelve `ok: true` — el flujo queda verificable
 *   sin proveedor. El token del enlace NUNCA se loguea fuera de este fallback.
 * - Sin configurar y en producción ⇒ `not_configured` (la ruta forgot responde
 *   200 igual; el motivo sale por su log saneado).
 */
export async function sendPasswordResetEmail(
  input: SendPasswordResetEmailInput
): Promise<SendPasswordResetEmailOutcome> {
  const env = readEmailEnv(input.env ?? process.env);
  const isProduction = input.isProduction ?? process.env.NODE_ENV === 'production';

  if (!env) {
    if (!isProduction) {
      // Fallback honesto de desarrollo: sin proveedor configurado, el enlace
      // se imprime (marcado `[dev]`) para poder verificar el flujo completo.
      console.log(
        `[dev] Enlace de restablecimiento de contraseña (email sin configurar — RESEND_API_KEY/EMAIL_FROM): ${input.resetUrl}`
      );
      return { ok: true };
    }
    return { ok: false, reason: 'not_configured' };
  }

  const copy = RESET_EMAIL_COPY[input.locale === 'en' ? 'en' : 'es'];
  const outcome = await postResendEmail({
    url: RESEND_API_URL,
    apiKey: env.apiKey,
    body: {
      from: env.from,
      to: [input.to],
      subject: copy.subject,
      text: copy.body(input.resetUrl),
    },
    timeoutMs: input.timeoutMs ?? DEFAULT_EMAIL_TIMEOUT_MS,
    fetchImpl: input.fetchImpl ?? fetch,
  });

  if (!outcome.ok) {
    // Diagnóstico saneado: solo el motivo + status/errorName (nunca body, URL
    // ni mensaje crudo — el mensaje de un fallo de red puede ecoar la URL).
    return {
      ok: false,
      reason: outcome.reason,
      ...(outcome.status !== undefined ? { status: outcome.status } : {}),
      ...(outcome.errorName !== undefined ? { errorName: outcome.errorName } : {}),
    };
  }
  return { ok: true };
}