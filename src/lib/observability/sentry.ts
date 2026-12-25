import * as Sentry from '@sentry/nextjs';
import {
  registerErrorBridge,
  type ErrorReport,
} from '@/lib/finzen/error-report';
import { scrubSentryEvent } from './scrub';

/**
 * Sentry (T2.1, ola 2 — Q4: Sentry solo; PostHog diferido por decisión de
 * producto + privacidad).
 *
 * Contrato de integración (plan T2.1):
 * - **Sin DSN = no-op total**: `initSentry` devuelve `false`, no se llama a
 *   `Sentry.init`, no hay transporte (cero red) y el bridge de
 *   `error-report` NO se registra ⇒ CI y dev sin cambios (comportamiento
 *   histórico: solo console).
 * - **Con DSN**: init con `tracesSampleRate: 0` (solo errores; sin tracing
 *   de rendimiento), `dataCollection` mínimo (v11 reemplaza al antiguo
 *   `sendDefaultPii`: sin user, cookies, headers, bodies ni query params) y
 *   `beforeSend` = scrubber puro (`./scrub`): última línea de defensa de la
 *   disciplina de logging de AGENTS.md §5.
 * - **Cableado**: el init registra el bridge de `error-report` — TODO
 *   `reportError` (rutas, vistas, global, undo, MCP) envía su payload
 *   SANEADO (`scope`/`name`/`digest`/`stack`), jamás el error crudo. Los
 *   boundaries (error.tsx, view-error-boundary, global-error) ya llaman a
 *   `reportError`: no se les toca (el bridge cubre el "Sentry.captureException"
 *   del plan con un payload más seguro que el error crudo).
 *
 * Los DSN viven en el entorno: `SENTRY_DSN` (servidor, vía
 * `instrumentation.ts`) y `NEXT_PUBLIC_SENTRY_DSN` (cliente, vía
 * `instrumentation-client.ts`). El proyecto/DSN de Sentry los crea el dueño
 * (pendiente — ver README).
 */

let sentryEnabled = false;

/** ¿El SDK está inicializado (hay DSN)? Solo lectura — para tests/diagnóstico. */
export function isSentryEnabled(): boolean {
  return sentryEnabled;
}

/**
 * Inicializa Sentry SOLO si hay DSN. Idempotente. Devuelve si quedó
 * habilitado (false = no-op total: sin init, sin transporte, sin bridge).
 */
export function initSentry(dsn: string | undefined): boolean {
  if (sentryEnabled) return true;
  if (!dsn || dsn.trim().length === 0) return false;

  Sentry.init({
    dsn,
    enabled: true,
    // Solo errores: sin traces de rendimiento (superficie y coste).
    tracesSampleRate: 0,
    // v11: `dataCollection` reemplaza al `sendDefaultPii` antiguo (la
    // migración v10→v11 lo documenta). Todo lo que puede llevar PII/datos
    // financieros OFF; el scrubber de `beforeSend` es la segunda capa.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    beforeSend: (event) => {
      scrubSentryEvent(event);
      return event;
    },
  });

  sentryEnabled = true;

  // Cableado T2.1: reportError envía su reporte saneado a Sentry.
  registerErrorBridge(captureReport);
  return true;
}

/**
 * Captura una excepción cruda. Solo se usa en código que YA decidió que el
 * error no contiene datos de usuario (los boundaries usan el bridge de
 * `reportError`, que nunca envía el mensaje crudo). Sin DSN = no-op.
 */
export function captureException(error: unknown): void {
  if (!sentryEnabled) return;
  try {
    Sentry.captureException(error);
  } catch {
    // La telemetría jamás lanza hacia el llamador.
  }
}

/**
 * Envía un `ErrorReport` saneado (scope/name/digest/stack) como excepción
 * sintética: el `message` es el TIPO del error (sin PII) y el `stack` es el
 * del reporte (sin su primera línea). Sentry renderiza los frames.
 */
export function captureReport(report: ErrorReport): void {
  if (!sentryEnabled) return;
  try {
    const synthetic = new Error(report.name);
    synthetic.name = report.name;
    if (report.stack) {
      synthetic.stack = `${report.name}\n${report.stack}`;
    }
    Sentry.captureException(synthetic, {
      tags: { 'shikin.scope': report.scope, 'shikin.name': report.name },
      extra: { digest: report.digest },
    });
  } catch {
    // La telemetría jamás lanza hacia el llamador.
  }
}