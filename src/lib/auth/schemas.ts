/**
 * Esquemas zod de ENTRADA de las rutas de auth internas (Ola 2 — spec
 * `docs/specs/auth-hardening.md` §2).
 * ------------------------------------------------------------------
 * Módulo PURO (zod + dominio): cero Next, cero DB. Lo consumen:
 * - `POST /api/auth/register` (registro validado con consentimiento).
 * - `PATCH /api/me` (preferencias parciales validadas).
 * - `src/components/auth/auth-form.tsx` (solo la constante
 *   `REGISTER_PASSWORD_MIN_LENGTH` — el cliente refleja la misma política).
 *
 * REGLAS:
 * - Cada campo inválido se traduce a un código **snake_case** de la spec
 *   (§4): `invalid_email` · `invalid_password` · `invalid_name` ·
 *   `consent_required` (registro) e `invalid_currency` · `invalid_language`
 *   · `invalid_theme` · `invalid_name` (perfil). Los helpers `parse*` hacen
 *   ese mapeo a partir del primer issue de zod.
 * - `baseCurrency` se valida con el guard **canónico** `isCurrencyCode` de
 *   `src/lib/finzen/domain.ts` (prohibido re-implementar el guard —
 *   AGENTS.md §5).
 * - La validación es **antes** de cualquier escritura: un body inválido no
 *   produce escrituras (spec §6.1).
 */

import { z } from 'zod';
import { isCurrencyCode, type CurrencyCode } from '@/lib/finzen/domain';
import type { Locale } from '@/lib/finzen/currency';

/**
 * Política de contraseña (spec §6.5 — decisión del dueño 22-dic-2026):
 * mínimo 8 caracteres al ESCRIBIR (registro/reset/cambio). Los usuarios
 * existentes con contraseña más corta no se ven afectados al iniciar
 * sesión (la política se aplica al escribir, no al verificar).
 */
export const REGISTER_PASSWORD_MIN_LENGTH = 8;

/** Longitud máxima de email (límite práctico RFC 5321). */
const EMAIL_MAX_LENGTH = 254;

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/register
// ─────────────────────────────────────────────────────────────────────────────

export const registerSchema = z.object({
  /** Se normaliza `trim()` aquí; el servicio aplica además `toLowerCase()`. */
  email: z.string().trim().max(EMAIL_MAX_LENGTH).check(z.email()),
  password: z.string().min(REGISTER_PASSWORD_MIN_LENGTH),
  /** Opcional: si viene, 1–100 caracteres (`null`/ausente ⇒ sin nombre). */
  name: z.string().trim().min(1).max(100).nullish(),
  /** Obligatorio y solo válido como `true` (spec §2 — consentimiento). */
  consent: z.literal(true),
});

export type RegisterInput = z.infer<typeof registerSchema>;

export type RegisterErrorCode =
  | 'invalid_email'
  | 'invalid_password'
  | 'invalid_name'
  | 'consent_required';

/** Campo del schema ⇒ código de error público (spec §4). */
const REGISTER_FIELD_TO_CODE: Record<string, RegisterErrorCode> = {
  email: 'invalid_email',
  password: 'invalid_password',
  name: 'invalid_name',
  consent: 'consent_required',
};

const REGISTER_ERROR_MESSAGES: Record<RegisterErrorCode, string> = {
  invalid_email: 'A valid email is required (max 254 characters)',
  invalid_password: `Password must be at least ${REGISTER_PASSWORD_MIN_LENGTH} characters`,
  invalid_name: 'Name must be between 1 and 100 characters',
  consent_required: 'You must accept the terms and the privacy policy',
};

export type RegisterParseResult =
  | { ok: true; data: RegisterInput }
  | {
      ok: false;
      /** `invalid_json` solo cubre un body que no es un objeto JSON (transporte). */
      code: RegisterErrorCode | 'invalid_json';
      message: string;
    };

/**
 * Valida el body de registro y traduce el primer issue al código snake_case
 * de la spec. Un body que no es objeto JSON plano (p. ej. un array o un
 * escalar) casa como `invalid_json`: no hay campo que auditar.
 */
export function parseRegisterInput(body: unknown): RegisterParseResult {
  const result = registerSchema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };

  const issue = result.error.issues[0];
  const field = issue?.path[0];
  const code = typeof field === 'string' ? REGISTER_FIELD_TO_CODE[field] : undefined;
  if (!code) {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Request body must be a JSON object with email, password and consent',
    };
  }
  return { ok: false, code, message: REGISTER_ERROR_MESSAGES[code] };
}

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/me (actualizaciones parciales)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `baseCurrency` validada con el guard canónico del dominio (fuente única:
 * `src/lib/finzen/domain.ts`). El generic fija el tipo de salida.
 */
const currencyCodeSchema = z.custom<CurrencyCode>(
  (value): value is CurrencyCode => isCurrencyCode(value),
  'baseCurrency must be one of USD, DOP, EUR, USDT, BTC'
);

export const updateMeSchema = z.object({
  baseCurrency: currencyCodeSchema.optional(),
  preferredLang: z.enum(['es', 'en']).optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  name: z.string().trim().min(1).max(100).optional(),
});

export type UpdateMeInput = z.infer<typeof updateMeSchema>;
/** Tipo canónico de idioma (el schema produce exactamente `Locale`). */
export type UpdateMeLanguage = Locale;

export type UpdateMeErrorCode =
  | 'invalid_currency'
  | 'invalid_language'
  | 'invalid_theme'
  | 'invalid_name';

/** Campo del schema ⇒ código de error público (spec §4). */
const UPDATE_ME_FIELD_TO_CODE: Record<string, UpdateMeErrorCode> = {
  baseCurrency: 'invalid_currency',
  preferredLang: 'invalid_language',
  theme: 'invalid_theme',
  name: 'invalid_name',
};

const UPDATE_ME_ERROR_MESSAGES: Record<UpdateMeErrorCode, string> = {
  invalid_currency: 'baseCurrency must be one of USD, DOP, EUR, USDT, BTC',
  invalid_language: 'preferredLang must be es or en',
  invalid_theme: 'theme must be light, dark or system',
  invalid_name: 'Name must be between 1 and 100 characters',
};

export type UpdateMeParseResult =
  | { ok: true; data: UpdateMeInput }
  | {
      ok: false;
      /** `invalid_json` solo cubre un body que no es un objeto JSON (transporte). */
      code: UpdateMeErrorCode | 'invalid_json';
      message: string;
    };

/**
 * Valida el body de `PATCH /api/me` (parcial: solo se escriben las claves
 * presentes) y traduce el primer issue al código snake_case de la spec.
 */
export function parseUpdateMeInput(body: unknown): UpdateMeParseResult {
  const result = updateMeSchema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };

  const issue = result.error.issues[0];
  const field = issue?.path[0];
  const code = typeof field === 'string' ? UPDATE_ME_FIELD_TO_CODE[field] : undefined;
  if (!code) {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Request body must be a JSON object with known preference fields',
    };
  }
  return { ok: false, code, message: UPDATE_ME_ERROR_MESSAGES[code] };
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/reset-password (Ola 2 · Paso 3)
// ─────────────────────────────────────────────────────────────────────────────

export const resetPasswordSchema = z.object({
  /** Token de un solo uso (en BD solo su hash — spec §6.4). */
  token: z.string().trim().min(1).max(512),
  /** Nueva contraseña: misma política que el registro (§6.5 — mínimo 8). */
  password: z.string().min(REGISTER_PASSWORD_MIN_LENGTH),
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export type ResetPasswordErrorCode = 'invalid_token' | 'invalid_password';

/** Campo del schema ⇒ código de error público (spec §4). */
const RESET_PASSWORD_FIELD_TO_CODE: Record<string, ResetPasswordErrorCode> = {
  token: 'invalid_token',
  password: 'invalid_password',
};

const RESET_PASSWORD_ERROR_MESSAGES: Record<ResetPasswordErrorCode, string> = {
  invalid_token: 'Reset token is missing or malformed',
  invalid_password: `Password must be at least ${REGISTER_PASSWORD_MIN_LENGTH} characters`,
};

export type ResetPasswordParseResult =
  | { ok: true; data: ResetPasswordInput }
  | {
      ok: false;
      /** `invalid_json` solo cubre un body que no es un objeto JSON (transporte). */
      code: ResetPasswordErrorCode | 'invalid_json';
      message: string;
    };

/**
 * Valida el body de `POST /api/auth/reset-password` y traduce el primer issue
 * al código snake_case de la spec §4. Un token ausente/mal formado casa como
 * `invalid_token` (el servicio lo reclasifica tras el lookup); la contraseña
 * por debajo de la política casa como `invalid_password`.
 */
export function parseResetPasswordInput(body: unknown): ResetPasswordParseResult {
  const result = resetPasswordSchema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };

  const issue = result.error.issues[0];
  const field = issue?.path[0];
  const code = typeof field === 'string' ? RESET_PASSWORD_FIELD_TO_CODE[field] : undefined;
  if (!code) {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Request body must be a JSON object with token and password',
    };
  }
  return { ok: false, code, message: RESET_PASSWORD_ERROR_MESSAGES[code] };
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/auth/change-password (Ola 2 · Paso 3)
// ─────────────────────────────────────────────────────────────────────────────

export const changePasswordSchema = z.object({
  /** Contraseña actual (se verifica con bcrypt — nunca se devuelve/loguea). */
  currentPassword: z.string().min(1),
  /** Nueva contraseña: misma política que el registro (§6.5 — mínimo 8). */
  newPassword: z.string().min(REGISTER_PASSWORD_MIN_LENGTH),
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export type ChangePasswordErrorCode = 'invalid_credentials' | 'invalid_password';

/**
 * Campo del schema ⇒ código de error público (spec §4). Una `currentPassword`
 * ausente/mal formada casa como `invalid_credentials`: el mensaje es único y
 * no revela cuál de los dos campos falló.
 */
const CHANGE_PASSWORD_FIELD_TO_CODE: Record<string, ChangePasswordErrorCode> = {
  currentPassword: 'invalid_credentials',
  newPassword: 'invalid_password',
};

const CHANGE_PASSWORD_ERROR_MESSAGES: Record<ChangePasswordErrorCode, string> = {
  invalid_credentials: 'Current password is incorrect',
  invalid_password: `Password must be at least ${REGISTER_PASSWORD_MIN_LENGTH} characters`,
};

export type ChangePasswordParseResult =
  | { ok: true; data: ChangePasswordInput }
  | {
      ok: false;
      /** `invalid_json` solo cubre un body que no es un objeto JSON (transporte). */
      code: ChangePasswordErrorCode | 'invalid_json';
      message: string;
    };

/** Valida el body de `POST /api/auth/change-password` (spec §4). */
export function parseChangePasswordInput(body: unknown): ChangePasswordParseResult {
  const result = changePasswordSchema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };

  const issue = result.error.issues[0];
  const field = issue?.path[0];
  const code = typeof field === 'string' ? CHANGE_PASSWORD_FIELD_TO_CODE[field] : undefined;
  if (!code) {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Request body must be a JSON object with currentPassword and newPassword',
    };
  }
  return { ok: false, code, message: CHANGE_PASSWORD_ERROR_MESSAGES[code] };
}