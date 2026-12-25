import { initSentry } from '@/lib/observability/sentry';

/**
 * Instrumentación de cliente (Next 16: este archivo corre ANTES de la
 * hidratación; el código síncrono de nivel superior se completa antes de
 * que React renderice — `Sentry.init` es síncrono).
 *
 * T2.1 (ola 2): `NEXT_PUBLIC_SENTRY_DSN` se inlinea en build. Sin DSN es un
 * no-op total (cero red): el bridge de `error-report` no se registra y
 * `reportError` conserva su comportamiento histórico (solo console).
 */
initSentry(process.env.NEXT_PUBLIC_SENTRY_DSN);