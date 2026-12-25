import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { translations } from '@/lib/finzen/i18n';

/**
 * T2.2 (ola 2) — contrato ESTÁTICO del perfil/contraseña en Ajustes.
 *
 * No hay jsdom (tests de Node puro), así que este suite verifica lo
 * verificable sin DOM (patrón `overlay-contract.test.ts`): el form existe y
 * llama a los endpoints correctos, el error es accesible (`role="alert"`),
 * el toggle de visibilidad usa `aria-pressed` + `aria-label` i18n, y las
 * claves i18n usadas existen en es Y en (la paridad global la garantiza tsc
 * con `Record<TranslationKey, string>`).
 */

const SETTINGS_SOURCE = readFileSync(
  resolve(process.cwd(), 'src', 'components', 'finzen', 'settings-view.tsx'),
  'utf8'
);

const PASSWORD_FORM_KEYS = [
  'settings.profile.nameSaved',
  'settings.profile.emailLocked',
  'settings.security.changePassword.title',
  'settings.security.changePassword.current',
  'settings.security.changePassword.new',
  'settings.security.changePassword.confirm',
  'settings.security.changePassword.submit',
  'settings.security.changePassword.success',
  'settings.security.changePassword.mismatch',
  'settings.security.changePassword.rateLimitedRetry',
] as const;

describe('T2.2 — Ajustes: perfil y contraseña (contrato estático)', () => {
  it('el nombre se guarda vía PATCH /api/me', () => {
    expect(SETTINGS_SOURCE).toContain("fetch('/api/me'");
    expect(SETTINGS_SOURCE).toContain("method: 'PATCH'");
    expect(SETTINGS_SOURCE).toContain('name: trimmed');
  });

  it('la contraseña se cambia vía POST /api/auth/change-password', () => {
    expect(SETTINGS_SOURCE).toContain("fetch('/api/auth/change-password'");
    expect(SETTINGS_SOURCE).toContain('currentPassword, newPassword');
  });

  it('el email se muestra como solo-lectura con la nota del límite declarado', () => {
    // Spec aprobada onboarding-profile §2/§6.4: sin ruta de cambio de email.
    expect(SETTINGS_SOURCE).toContain("t['settings.profile.emailLocked']");
  });

  it('el error del form es accesible (role="alert" + aria-live implícito)', () => {
    expect(SETTINGS_SOURCE).toContain('role="alert"');
    expect(SETTINGS_SOURCE).toContain('pwdErrorId');
  });

  it('el toggle de visibilidad usa aria-pressed + aria-label i18n (patrón auth-form)', () => {
    expect(SETTINGS_SOURCE).toContain('aria-pressed={showNewPassword}');
    expect(SETTINGS_SOURCE).toContain("t['auth.hidePassword']");
    expect(SETTINGS_SOURCE).toContain("t['auth.showPassword']");
  });

  it('los labels de los campos están conectados (htmlFor/id)', () => {
    for (const id of ['profileNameId', 'currentPwdId', 'newPwdId', 'confirmPwdId']) {
      expect(SETTINGS_SOURCE).toContain(`htmlFor={${id}}`);
      expect(SETTINGS_SOURCE).toContain(`id={${id}}`);
    }
  });

  it('las claves i18n del form existen en es Y en', () => {
    for (const key of PASSWORD_FORM_KEYS) {
      expect(translations.es[key], `es.${key}`).toBeTruthy();
      expect(translations.en[key], `en.${key}`).toBeTruthy();
    }
  });

  it('los códigos de error del endpoint tienen su clave i18n (causa traducida, 10-U0)', () => {
    // El mapa CHANGE_PASSWORD_ERROR_I18N cubre los códigos del endpoint
    // (spec auth-hardening §4): unauthorized, invalid_credentials,
    // invalid_password, invalid_json, rate_limited, internal_error.
    expect(SETTINGS_SOURCE).toContain('CHANGE_PASSWORD_ERROR_I18N');
    expect(SETTINGS_SOURCE).toContain('invalid_credentials');
    expect(SETTINGS_SOURCE).toContain('invalid_password');
    expect(SETTINGS_SOURCE).toContain('rate_limited');
    // El 429 muestra el Retry-After cuando viene (plan T2.2).
    expect(SETTINGS_SOURCE).toContain("res.headers.get('retry-after')");
  });
});