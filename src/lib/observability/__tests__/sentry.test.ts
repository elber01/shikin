import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T2.1 (ola 2) — contrato del módulo Sentry.
 *
 * El SDK se mockea (cero red en tests): se verifica
 * 1. **no-op sin DSN**: `Sentry.init` NO se llama, `isSentryEnabled` false,
 *    `captureException`/`captureReport` no lanzan y el bridge de
 *    `error-report` NO se registra (reportError ⇒ solo console).
 * 2. **con DSN**: init con `tracesSampleRate: 0`, `dataCollection` mínimo
 *    (v11) y `beforeSend` = scrubber; `captureReport` envía una excepción
 *    sintética saneada (message = TIPO, tags scope/name, extra digest).
 * 3. **bridge cableado**: tras el init, `reportError` forwards su reporte
 *    saneado a Sentry — jamás el mensaje crudo del error.
 */

const sentryMock = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({
  init: sentryMock.init,
  captureException: sentryMock.captureException,
}));

const consoleError = vi.hoisted(() => vi.fn());

const FAKE_DSN = 'https://public@example.ingest.sentry.io/123';

describe('sentry — no-op sin DSN', () => {
  beforeEach(() => {
    sentryMock.init.mockClear();
    sentryMock.captureException.mockClear();
    vi.spyOn(console, 'error').mockImplementation(consoleError);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initSentry(undefined) ⇒ false, cero init, cero red', async () => {
    const { initSentry, isSentryEnabled, captureException, captureReport } =
      await import('@/lib/observability/sentry');

    expect(initSentry(undefined)).toBe(false);
    expect(initSentry('')).toBe(false);
    expect(initSentry('   ')).toBe(false);
    expect(isSentryEnabled()).toBe(false);
    // Sin init no hay transporte: cero llamadas de captura reales.
    expect(sentryMock.init).not.toHaveBeenCalled();
    expect(() => captureException(new Error('x'))).not.toThrow();
    expect(() =>
      captureReport({ scope: 'route', name: 'Error' })
    ).not.toThrow();
    expect(sentryMock.captureException).not.toHaveBeenCalled();
  });

  it('sin DSN el bridge NO se registra: reportError ⇒ solo console', async () => {
    const { initSentry } = await import('@/lib/observability/sentry');
    const { reportError } = await import('@/lib/finzen/error-report');

    initSentry(undefined);
    const report = reportError('route', new Error('mensaje-crudo'));

    expect(report.scope).toBe('route');
    expect(report.name).toBe('Error');
    expect(consoleError).toHaveBeenCalled();
    expect(sentryMock.captureException).not.toHaveBeenCalled();
  });
});

describe('sentry — con DSN', () => {
  beforeEach(() => {
    sentryMock.init.mockClear();
    sentryMock.captureException.mockClear();
    vi.spyOn(console, 'error').mockImplementation(consoleError);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initSentry(dsn) ⇒ init con dataCollection mínimo + scrubber, y bridge cableado', async () => {
    const { initSentry, isSentryEnabled } = await import(
      '@/lib/observability/sentry'
    );
    const { reportError } = await import('@/lib/finzen/error-report');

    expect(initSentry(FAKE_DSN)).toBe(true);
    // Idempotente.
    expect(initSentry(FAKE_DSN)).toBe(true);
    expect(sentryMock.init).toHaveBeenCalledTimes(1);
    expect(isSentryEnabled()).toBe(true);

    const options = sentryMock.init.mock.calls[0]?.[0] as {
      dsn: string;
      tracesSampleRate: number;
      dataCollection: Record<string, unknown>;
      beforeSend: (event: unknown) => unknown;
    };
    expect(options.dsn).toBe(FAKE_DSN);
    // Solo errores: sin tracing de rendimiento.
    expect(options.tracesSampleRate).toBe(0);
    // v11: dataCollection reemplaza a sendDefaultPii — todo lo que puede
    // llevar PII/datos financieros OFF.
    expect(options.dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    });
    // beforeSend = scrubber (segunda capa de defensa).
    const dirty: { message: string; request: { url: string } } = {
      message: 'contacto@dominio.com',
      request: { url: 'https://x.test/a?token=t' },
    };
    options.beforeSend(dirty);
    expect(dirty.message).toBe('[redacted-email]');
    expect(dirty.request.url).toBe('https://x.test/a');

    // Bridge cableado: reportError forwards el reporte SANEADO (nunca el
    // mensaje crudo del error).
    reportError('view', new Error('mensaje-crudo@interno.test'), { digest: 'dg-1' });
    expect(sentryMock.captureException).toHaveBeenCalledTimes(1);
    const [synthetic, captureOptions] = sentryMock.captureException.mock
      .calls[0] as [Error, { tags: Record<string, string>; extra: Record<string, unknown> }];
    expect(synthetic).toBeInstanceOf(Error);
    // El message sintético es el TIPO del error, no el mensaje crudo.
    expect(synthetic.message).toBe('Error');
    expect(synthetic.message).not.toContain('mensaje-crudo');
    expect(captureOptions.tags['shikin.scope']).toBe('view');
    expect(captureOptions.tags['shikin.name']).toBe('Error');
    expect(captureOptions.extra.digest).toBe('dg-1');
  });

  it('captureException forwards cuando está habilitado', async () => {
    const { captureException } = await import('@/lib/observability/sentry');
    const error = new Error('boom');
    captureException(error);
    expect(sentryMock.captureException).toHaveBeenCalledWith(error);
  });
});