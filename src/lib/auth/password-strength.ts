import { REGISTER_PASSWORD_MIN_LENGTH } from '@/lib/auth/schemas';

/**
 * Medidor de fortaleza de contraseña (0–3) — fuente ÚNICA compartida por el
 * formulario de registro (`src/components/auth/auth-form.tsx`) y la página de
 * restablecimiento (`src/app/reset-password/page.tsx`), Ola 2 · Paso 3.
 *
 * Módulo PURO: cero React, cero Next, cero DB. La política mínima vive en
 * `REGISTER_PASSWORD_MIN_LENGTH` (spec `docs/specs/auth-hardening.md` §6.5).
 */

export type PasswordStrength = 0 | 1 | 2 | 3;

/**
 * Puntúa la contraseña: 1 punto por alcanzar el mínimo, 1 por ≥ 10 caracteres
 * y 1 por mezclar dígitos y letras. Devuelve 0–3 (0 = vacía).
 */
export function passwordStrength(pw: string): PasswordStrength {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= REGISTER_PASSWORD_MIN_LENGTH) score++;
  if (pw.length >= 10) score++;
  if (/[0-9]/.test(pw) && /[a-zA-Z]/.test(pw)) score++;
  return Math.min(score, 3) as PasswordStrength;
}