import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RESEND_API_URL,
  readEmailEnv,
  sendPasswordResetEmail,
  type FetchLike,
} from '@/lib/mailer/email';

/**
 * Ola 2 · Paso 3 — cliente de email (Resend) sin tocar la red: `fetchImpl`
 * inyectable (mismo patrón que los clientes de Telegram). Cubre validación de
 * env, clasificación de fallos (http/network/timeout), el fallback `[dev]` y
 * la copy es/en del enlace de restablecimiento.
 */

const CONFIGURED_ENV = {
  RESEND_API_KEY: 're_test_key_nunca_real',
  EMAIL_FROM: 'Shikin <no-reply@shikin.test>',
};

interface CapturedRequest {
  url?: string;
  init?: RequestInit;
}

/** Fake de `fetch`: respuesta concreta, rechazo o hang (para el timeout). */
function fakeFetch(
  behavior: { response: Response } | { throw: Error } | { hang: true },
  captured: CapturedRequest
): FetchLike {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    captured.url = url;
    captured.init = init;
    if ('throw' in behavior) {
      throw behavior.throw;
    }
    if ('hang' in behavior) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('The operation was aborted')));
      });
    }
    return behavior.response;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readEmailEnv — validación zod del entorno', () => {
  it('ambas variables ⇒ env; alguna ausente o vacía ⇒ null', () => {
    expect(readEmailEnv(CONFIGURED_ENV)).toEqual({
      apiKey: 're_test_key_nunca_real',
      from: 'Shikin <no-reply@shikin.test>',
    });
    expect(readEmailEnv({ EMAIL_FROM: CONFIGURED_ENV.EMAIL_FROM })).toBeNull();
    expect(readEmailEnv({ RESEND_API_KEY: CONFIGURED_ENV.RESEND_API_KEY })).toBeNull();
    expect(readEmailEnv({ RESEND_API_KEY: '  ', EMAIL_FROM: 'x@y.test' })).toBeNull();
    expect(readEmailEnv({})).toBeNull();
  });
});

describe('sendPasswordResetEmail — envío configurado', () => {
  it('2xx ⇒ ok; el POST lleva Bearer, from/to/subject/text con el enlace', async () => {
    const captured: CapturedRequest = {};
    const outcome = await sendPasswordResetEmail({
      to: 'user@example.invalid',
      resetUrl: 'https://shikin.test/reset-password?token=abc123',
      locale: 'es',
      env: CONFIGURED_ENV,
      fetchImpl: fakeFetch({ response: new Response('{"id":"email-1"}', { status: 200 }) }, captured),
    });

    expect(outcome).toEqual({ ok: true });
    expect(captured.url).toBe(RESEND_API_URL);

    const headers = captured.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer re_test_key_nunca_real');

    const body = JSON.parse(String(captured.init?.body)) as {
      from: string;
      to: string[];
      subject: string;
      text: string;
    };
    expect(body.from).toBe('Shikin <no-reply@shikin.test>');
    expect(body.to).toEqual(['user@example.invalid']);
    expect(body.subject).toContain('Shikin');
    // El enlace viaja SOLO en el email (y aquí, en el fake del test).
    expect(body.text).toContain('https://shikin.test/reset-password?token=abc123');
  });

  it('la copy es/en según el locale del usuario', async () => {
    const esCaptured: CapturedRequest = {};
    const enCaptured: CapturedRequest = {};

    await sendPasswordResetEmail({
      to: 'a@b.test',
      resetUrl: 'https://x.test/r?t=1',
      locale: 'es',
      env: CONFIGURED_ENV,
      fetchImpl: fakeFetch({ response: new Response(null, { status: 200 }) }, esCaptured),
    });
    await sendPasswordResetEmail({
      to: 'a@b.test',
      resetUrl: 'https://x.test/r?t=1',
      locale: 'en',
      env: CONFIGURED_ENV,
      fetchImpl: fakeFetch({ response: new Response(null, { status: 200 }) }, enCaptured),
    });

    const esBody = JSON.parse(String(esCaptured.init?.body)) as { subject: string };
    const enBody = JSON.parse(String(enCaptured.init?.body)) as { subject: string };
    expect(esBody.subject).toBe('Restablece tu contraseña de Shikin');
    expect(enBody.subject).toBe('Reset your Shikin password');
  });

  it('status fuera de 2xx ⇒ http_error con el status', async () => {
    const outcome = await sendPasswordResetEmail({
      to: 'user@example.invalid',
      resetUrl: 'https://shikin.test/reset-password?token=abc123',
      locale: 'es',
      env: CONFIGURED_ENV,
      fetchImpl: fakeFetch({ response: new Response(null, { status: 500 }) }, {}),
    });
    expect(outcome).toEqual({ ok: false, reason: 'http_error', status: 500 });
  });

  it('fetch rechazado ⇒ network_error con el nombre del error (nunca el mensaje)', async () => {
    const outcome = await sendPasswordResetEmail({
      to: 'user@example.invalid',
      resetUrl: 'https://shikin.test/reset-password?token=abc123',
      locale: 'es',
      env: CONFIGURED_ENV,
      fetchImpl: fakeFetch({ throw: new TypeError('failed to fetch https://api.resend.com') }, {}),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('network_error');
    expect(outcome.errorName).toBe('TypeError');
  });

  it('timeout propio ⇒ timeout (distinto de network_error)', async () => {
    const outcome = await sendPasswordResetEmail({
      to: 'user@example.invalid',
      resetUrl: 'https://shikin.test/reset-password?token=abc123',
      locale: 'es',
      env: CONFIGURED_ENV,
      fetchImpl: fakeFetch({ hang: true }, {}),
      timeoutMs: 10,
    });
    expect(outcome).toEqual({ ok: false, reason: 'timeout' });
  });
});

describe('sendPasswordResetEmail — sin configurar', () => {
  it('dev/test ⇒ fallback [dev]: el enlace se imprime y devuelve ok', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const outcome = await sendPasswordResetEmail({
      to: 'user@example.invalid',
      resetUrl: 'https://shikin.test/reset-password?token=devtoken',
      locale: 'es',
      env: {},
      isProduction: false,
    });

    expect(outcome).toEqual({ ok: true });
    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = String(logSpy.mock.calls[0]?.[0]);
    expect(logged).toContain('[dev]');
    expect(logged).toContain('https://shikin.test/reset-password?token=devtoken');
  });

  it('producción ⇒ not_configured y NINGÚN console.log', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const outcome = await sendPasswordResetEmail({
      to: 'user@example.invalid',
      resetUrl: 'https://shikin.test/reset-password?token=prodtoken',
      locale: 'es',
      env: {},
      isProduction: true,
    });

    expect(outcome).toEqual({ ok: false, reason: 'not_configured' });
    expect(logSpy).not.toHaveBeenCalled();
  });
});