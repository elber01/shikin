import { initSentry } from '@/lib/observability/sentry';

/**
 * Instrumentación de servidor (Next 16: `register()` corre UNA vez al
 * arrancar la instancia, antes de atender requests).
 *
 * T2.1 (ola 2): Sentry solo se inicializa si existe `SENTRY_DSN` — sin DSN
 * es un no-op total (cero red, cero cambios en CI/dev). El SDK de Node se
 * usa solo en el runtime `nodejs` (Prisma/libSQL no corren en Edge).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    initSentry(process.env.SENTRY_DSN);
  }
}