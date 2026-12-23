/**
 * IP del cliente para los cubetos de auth (Ola 2 — spec
 * `docs/specs/auth-hardening.md` §2.1).
 * ------------------------------------------------------------------
 * Módulo PURO: cero Next, cero DB. Lo consumen:
 * - `POST /api/auth/register` (Request fetch de Next).
 * - `authorize(credentials, req)` de `auth-options.ts` (req de NextAuth).
 *
 * Vercel inyecta `x-forwarded-for` como lista separada por comas
 * (`"client, proxy1, proxy2"`); se toma el **primer** valor. El fallback
 * `'unknown'` agrupa en un solo cubeto las peticiones sin header (dev
 * local): en producción el header siempre existe, y un cubeto compartido
 * en dev es aceptable (no hay usuarios reales).
 *
 * La IP NUNCA se usa en claro: quien la necesita para un scope la pasa por
 * `authScope(kind, identifier)`, que la hashea (SHA-256).
 */

/** Valor de fallback cuando no hay IP disponible (se hashea como cualquier identificador). */
export const FALLBACK_IP = 'unknown';

/**
 * Normaliza el header `x-forwarded-for` (string, lista o ausente) a una IP.
 * Acepta `unknown` a propósito: los headers del `req` de NextAuth están
 * tipados como `Record<string, any>` y la normalización no debe propagar
 * `any`.
 */
export function resolveClientIp(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw === 'string') {
    const first = raw.split(',')[0]?.trim();
    if (first) return first;
  }
  return FALLBACK_IP;
}