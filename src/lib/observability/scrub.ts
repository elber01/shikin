/**
 * Scrubber de eventos Sentry (T2.1, ola 2 — Q4: Sentry solo).
 *
 * Módulo PURO (cero dependencias de Sentry/Next): se consume desde
 * `beforeSend` del init Y desde los tests unitarios. Última línea de
 * defensa de la disciplina de logging de AGENTS.md §5: **nunca** emails,
 * queries de URL, headers, cookies, bodies ni claves de API viajan a un
 * tercero. Lo que SÍ se conserva (necesario para debuggear): tipo de error,
 * nombre, digest, stack (frames) y tags/extra del reporte saneado
 * (`scope`/`name`/`digest`).
 *
 * Patrones eliminados:
 * - Emails (`algo@dominio.com`) → `[redacted-email]`.
 * - API keys de Shikin (`fz_...`) → `[redacted-key]` (defensa en
 *   profundidad: la key cruda jamás debe salir del proceso).
 * - `request.headers` / `request.cookies` / `request.data` /
 *   `request.query_string` → eliminados; `request.url` sin query.
 * - `event.user` → eliminado (v11: `dataCollection.userInfo: false` ya
 *   evita poblarlo; esto es la segunda capa).
 */

type LooseRecord = Record<string, unknown>;

/** Límite de profundidad de la recursión (los eventos son planos; esto
 *  acota cualquier ciclo patológico sin lanzar). */
const MAX_DEPTH = 12;

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SHIKIN_KEY_PATTERN = /fz_[A-Za-z0-9]+/g;

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === 'object' && value !== null;
}

/** ¿El string contiene algún patrón sensible? */
function hasSensitivePattern(value: string): boolean {
  EMAIL_PATTERN.lastIndex = 0;
  SHIKIN_KEY_PATTERN.lastIndex = 0;
  return EMAIL_PATTERN.test(value) || SHIKIN_KEY_PATTERN.test(value);
}

/** Redacta emails y claves `fz_` de un string (global). */
function redactString(value: string): string {
  return value
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(SHIKIN_KEY_PATTERN, '[redacted-key]');
}

/** Quita la query string de una URL (conserva scheme+host+path). */
function stripUrlQuery(url: string): string {
  const queryIndex = url.indexOf('?');
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

/**
 * Recorrido profundo: todo string con patrones sensibles se redacta.
 * Mutación EN SITIO (los eventos de Sentry son mutables y se serializan
 * después del `beforeSend`).
 */
function scrubDeep(value: unknown, depth: number): void {
  if (depth > MAX_DEPTH) return;
  if (typeof value === 'string') return; // los strings se redactan en el padre
  if (!isRecord(value) && !Array.isArray(value)) return;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const entry = value[i];
      if (typeof entry === 'string') {
        if (hasSensitivePattern(entry)) value[i] = redactString(entry);
      } else {
        scrubDeep(entry, depth + 1);
      }
    }
    return;
  }

  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (typeof entry === 'string') {
      if (hasSensitivePattern(entry)) value[key] = redactString(entry);
    } else {
      scrubDeep(entry, depth + 1);
    }
  }
}

/**
 * Sanitiza un evento de Sentry EN SITIO y lo devuelve (firma compatible con
 * `beforeSend`). Acepta `unknown` a propósito: el tipo concreto de evento
 * (`ErrorEvent` en v11) no declara index signature, y el scrubber trabaja
 * estructuralmente.
 */
export function scrubSentryEvent(event: unknown): unknown {
  if (!isRecord(event)) return event;

  // 1. Identidad de usuario: fuera (segunda capa; la primera es
  //    `dataCollection.userInfo: false` en el init).
  event.user = undefined;

  // 2. Request: sin headers, cookies, body ni query string; URL sin query.
  const request = event.request;
  if (isRecord(request)) {
    delete request.headers;
    delete request.cookies;
    delete request.data;
    delete request.query_string;
    if (typeof request.url === 'string') {
      request.url = stripUrlQuery(request.url);
    }
  }

  // 3. Redacción profunda de strings sensibles (message, exception values,
  //    breadcrumbs, tags, extra…).
  scrubDeep(event, 0);

  return event;
}