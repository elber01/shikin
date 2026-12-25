export type ErrorReportScope = 'route' | 'global' | 'view' | 'undo' | 'mcp';

export interface ErrorReport {
  scope: ErrorReportScope;
  name: string;
  digest?: string;
  stack?: string;
}

export interface ErrorReportContext {
  digest?: string;
}

function stackWithoutMessage(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const lines = stack.split('\n');
  if (lines.length <= 1) return undefined;
  return lines.slice(1).join('\n');
}

/**
 * Puente opcional hacia la telemetría externa (T2.1, ola 2 — Sentry).
 *
 * `error-report.ts` es el seam de console-only del repo (deuda #27): NO
 * importa el SDK de Sentry (mantenerlo ligero y testeable). El módulo de
 * observabilidad REGISTRA aquí su bridge al inicializar (con DSN); sin
 * bridge, `reportError` conserva el comportamiento histórico exacto (solo
 * console). El bridge recibe SIEMPRE el reporte saneado (`scope`/`name`/
 * `digest`/`stack`) — jamás el error crudo.
 */
export type ErrorBridge = (report: ErrorReport) => void;

let bridge: ErrorBridge | null = null;

/** Registra (o quita con `null`) el bridge de telemetría externa. */
export function registerErrorBridge(fn: ErrorBridge | null): void {
  bridge = fn;
}

/**
 * Registra un error sin datos financieros ni identificadores personales.
 *
 * Solo se conserva el tipo, el digest y el stack sin su primera línea (que
 * contiene el mensaje). Nunca se incluyen cuerpos de request, emails,
 * descripciones, nombres de cuenta, API keys, headers ni snapshots de undo.
 */
export function reportError(
  scope: ErrorReportScope,
  error: unknown,
  context: ErrorReportContext = {}
): ErrorReport {
  const errorObject = error instanceof Error ? error : null;
  const report: ErrorReport = {
    scope,
    name: errorObject?.name ?? 'UnknownError',
  };

  if (typeof context.digest === 'string' && context.digest.length > 0) {
    report.digest = context.digest;
  }

  const stack = stackWithoutMessage(errorObject?.stack);
  if (stack) report.stack = stack;

  console.error('[shikin:error]', report);
  // T2.1: bridge de telemetría externa (Sentry) — solo si se registró (con
  // DSN). Recibe el reporte saneado, nunca el error crudo.
  if (bridge) bridge(report);
  return report;
}
