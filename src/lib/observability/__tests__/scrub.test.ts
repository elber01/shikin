import { describe, expect, it } from 'vitest';
import { scrubSentryEvent } from '@/lib/observability/scrub';

/**
 * T2.1 (ola 2) — scrubber de eventos Sentry (módulo puro).
 *
 * Contrato (AGENTS.md §5 — disciplina de logging): NUNCA emails, queries de
 * URL, headers, cookies, bodies ni claves `fz_` viajan a un tercero. Lo que
 * se conserva para debuggear: tipo, nombre, digest, stack (frames) y
 * tags/extra del reporte saneado.
 */
describe('scrubSentryEvent — elimina PII', () => {
  it('redacta emails en message, exception values y breadcrumbs', () => {
    const event = {
      message: 'falló para usuario@example.com',
      exception: {
        values: [{ type: 'TypeError', value: 'boom para ana@dominio.do' }],
      },
      breadcrumbs: [{ message: 'fetch a api@shikin.app' }],
    };
    scrubSentryEvent(event);
    expect(event.message).toBe('falló para [redacted-email]');
    expect(event.exception.values[0].value).toBe('boom para [redacted-email]');
    expect(event.breadcrumbs[0].message).toBe('fetch a [redacted-email]');
  });

  it('redacta claves de API de Shikin (fz_)', () => {
    const event = { message: 'key fz_abc123XYZ404 rejected' };
    scrubSentryEvent(event);
    expect(event.message).toBe('key [redacted-key] rejected');
    expect(event.message).not.toContain('fz_abc123');
  });

  it('elimina user, headers, cookies, body y query_string del request', () => {
    const event = {
      user: { id: 'u-1', email: 'user@dominio.com' },
      request: {
        url: 'https://app.shikin.test/api/transactions?token=secret',
        method: 'POST',
        headers: { authorization: 'Bearer fz_secret' },
        cookies: { session: 'abc' },
        data: { email: 'body@dominio.com' },
        query_string: '?token=secret',
      },
    };
    scrubSentryEvent(event);
    expect(event.user).toBeUndefined();
    expect(event.request.headers).toBeUndefined();
    expect(event.request.cookies).toBeUndefined();
    expect(event.request.data).toBeUndefined();
    expect(event.request.query_string).toBeUndefined();
    // La URL conserva scheme+host+path, SIN query.
    expect(event.request.url).toBe('https://app.shikin.test/api/transactions');
    // El método se conserva (contexto útil, sin PII).
    expect(event.request.method).toBe('POST');
  });

  it('recorre arrays y objetos anidados', () => {
    const event = {
      extra: { nested: { list: ['ok', 'correo@interno.test', 42] } },
    };
    scrubSentryEvent(event);
    expect(event.extra.nested.list[0]).toBe('ok');
    expect(event.extra.nested.list[1]).toBe('[redacted-email]');
    expect(event.extra.nested.list[2]).toBe(42);
  });

  it('no lanza con profundidad patológica (guard de recursión)', () => {
    // 50 niveles: el guard (MAX_DEPTH=12) corta sin stack overflow.
    let deep: Record<string, unknown> = { leaf: 'x@y.test' };
    for (let i = 0; i < 50; i++) deep = { nested: deep };
    expect(() => scrubSentryEvent(deep)).not.toThrow();
  });
});

describe('scrubSentryEvent — conserva lo necesario para debuggear', () => {
  it('conserva tipo, valor limpio, stack (frames), tags y extra', () => {
    const event = {
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'x is not a function',
            stacktrace: {
              frames: [
                { filename: 'app/dashboard/page.tsx', function: 'Dashboard', lineno: 12 },
                { filename: 'node_modules/react/index.js', function: 'render' },
              ],
            },
          },
        ],
      },
      tags: { 'shikin.scope': 'route', 'shikin.name': 'TypeError' },
      extra: { digest: 'abc123digest' },
    };
    scrubSentryEvent(event);
    expect(event.exception.values[0].type).toBe('TypeError');
    expect(event.exception.values[0].value).toBe('x is not a function');
    expect(event.exception.values[0].stacktrace.frames).toHaveLength(2);
    expect(event.exception.values[0].stacktrace.frames[0].filename).toBe(
      'app/dashboard/page.tsx'
    );
    expect(event.tags['shikin.scope']).toBe('route');
    expect(event.extra.digest).toBe('abc123digest');
  });

  it('un evento sin campos sensibles pasa intacto', () => {
    const event = { message: 'todo limpio', level: 'error' };
    scrubSentryEvent(event);
    expect(event).toEqual({ message: 'todo limpio', level: 'error' });
  });

  it('acepta no-objetos sin lanzar (total)', () => {
    expect(() => scrubSentryEvent(null)).not.toThrow();
    expect(() => scrubSentryEvent('string')).not.toThrow();
    expect(scrubSentryEvent(undefined)).toBeUndefined();
  });
});