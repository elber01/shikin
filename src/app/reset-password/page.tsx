'use client';

import { Suspense, useMemo, useState } from 'react';
import Image from 'next/image';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Loader2, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useFinZenStore } from '@/store/finzen-store';
import { translations, type TranslationKey } from '@/lib/finzen/i18n';
import { passwordStrength } from '@/lib/auth/password-strength';

/**
 * Página «Nueva contraseña» (Ola 2 · Paso 3 — spec
 * `docs/specs/auth-hardening.md` §2). Lee el token de `?token=…` (el enlace
 * del email) y envía `POST /api/auth/reset-password`.
 *
 * Estados honestos: formulario → éxito (CTA a /login) o panel de error por
 * código (`invalid_token` / `expired_token` / token ausente / 429). El
 * medidor de fortaleza reutiliza la fuente ÚNICA (`password-strength.ts`).
 *
 * `useSearchParams()` vive DENTRO del límite `<Suspense>` (la ruta puede ser
 * prerenderizada estáticamente; sin el límite el build falla con
 * `missing-suspense-with-csr-bailout` — convención 10-U2).
 */

/** Códigos del endpoint ⇒ clave i18n (causa real TRADUCIDA, 10-U0). */
const RESET_ERROR_I18N: Record<string, TranslationKey> = {
  invalid_token: 'resetPassword.invalidToken',
  expired_token: 'resetPassword.expiredToken',
  invalid_password: 'auth.error.invalidPassword',
  rate_limited: 'auth.error.rateLimited',
};

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  const { locale } = useFinZenStore();
  const t = translations[locale];
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [panelError, setPanelError] = useState<TranslationKey | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const strength = useMemo(() => passwordStrength(password), [password]);
  const strengthLabel =
    strength === 0
      ? null
      : strength === 1
      ? t['auth.strength.weak']
      : strength === 2
      ? t['auth.strength.fair']
      : t['auth.strength.strong'];
  const strengthColor =
    strength <= 1 ? 'var(--expense)' : strength === 2 ? 'var(--warning)' : 'var(--income)';

  // Token ausente: no hay nada que enviar — panel honesto, sin formulario.
  if (!token) {
    return <ErrorPanel message={t['resetPassword.tokenMissing']} />;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setInlineError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data: unknown = await res.json().catch(() => null);

      if (res.ok) {
        setDone(true);
        setLoading(false);
        return;
      }

      // Códigos de PANEL (token inválido/caducado): el formulario ya no tiene
      // sentido — se reemplaza por el panel con la causa TRADUCIDA.
      const code =
        typeof data === 'object' && data !== null && 'error' in data
          ? String((data as { error: unknown }).error)
          : null;
      const panelKey = code ? RESET_ERROR_I18N[code] : undefined;
      if (panelKey === 'resetPassword.invalidToken' || panelKey === 'resetPassword.expiredToken') {
        setPanelError(panelKey);
        setLoading(false);
        return;
      }
      // El resto (contraseña débil, cubeto, genérico): error inline.
      const errorKey = code ? RESET_ERROR_I18N[code] : undefined;
      setInlineError(errorKey ? t[errorKey] : t['auth.errorGeneric']);
      setLoading(false);
    } catch {
      setInlineError(t['auth.errorGeneric']);
      setLoading(false);
    }
  }

  // Token inválido/caducado confirmado por el endpoint: el formulario ya no
  // tiene sentido — panel con la causa TRADUCIDA.
  if (panelError) {
    return <ErrorPanel message={t[panelError]} />;
  }

  if (done) {
    return (
      <div className="space-y-4 text-center" aria-live="polite">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-income-soft text-income">
          <ShieldCheck className="h-6 w-6" aria-hidden />
        </div>
        <h2 className="text-lg font-semibold text-foreground">
          {t['resetPassword.successTitle']}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t['resetPassword.successDescription']}
        </p>
        <Button
          type="button"
          className="w-full h-11 min-h-11 font-semibold"
          onClick={() => {
            router.push('/login');
            router.refresh();
          }}
        >
          {t['resetPassword.goToLogin']}
        </Button>
      </div>
    );
  }

  return (
    <>
      <p className="text-sm text-muted-foreground mb-6">{t['resetPassword.subtitle']}</p>
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <Label htmlFor="reset-password">{t['resetPassword.newPassword']}</Label>
          <div className="relative">
            <Input
              id="reset-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t['auth.passwordHint']}
              className="h-11 pr-11"
              autoComplete="new-password"
              required
              aria-describedby={strength > 0 ? 'reset-pw-strength' : undefined}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              aria-label={showPassword ? t['auth.hidePassword'] : t['auth.showPassword']}
              aria-pressed={showPassword}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {/* Medidor de fortaleza — misma fuente que el registro (10-U1) */}
          {strength > 0 && (
            <div id="reset-pw-strength" className="flex items-center gap-2 pt-1" aria-live="polite">
              <div
                className="flex gap-1 flex-1"
                role="img"
                aria-label={`${t['auth.passwordStrength']}: ${strengthLabel}`}
              >
                {[1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className="h-1 flex-1 rounded-full transition-colors"
                    style={{ background: i <= strength ? strengthColor : 'var(--border)' }}
                  />
                ))}
              </div>
              <span className="text-xs font-medium" style={{ color: strengthColor }}>
                {strengthLabel}
              </span>
            </div>
          )}
        </div>

        {inlineError && (
          <div
            role="alert"
            aria-live="polite"
            className="text-sm text-expense bg-expense-soft px-3 py-2.5 rounded-md"
          >
            {inlineError}
          </div>
        )}

        <Button
          type="submit"
          disabled={loading}
          className="w-full h-11 min-h-11 text-base font-semibold"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
          ) : null}
          {loading ? t['resetPassword.saving'] : t['resetPassword.submit']}
        </Button>
      </form>

      <div className="mt-6 text-center">
        <a
          href="/login"
          className="text-sm text-muted-foreground hover:text-foreground hover:underline transition-colors"
        >
          {t['forgotPassword.backToLogin']}
        </a>
      </div>
    </>
  );
}

/** Panel de error por estado (token ausente / inválido / caducado). */
function ErrorPanel({ message }: { message: string }) {
  const { locale } = useFinZenStore();
  const t = translations[locale];
  return (
    <div className="space-y-4 text-center" role="alert" aria-live="polite">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-expense-soft text-expense">
        <ShieldCheck className="h-6 w-6" aria-hidden />
      </div>
      <p className="text-sm text-muted-foreground">{message}</p>
      <a
        href="/forgot-password"
        className="block text-sm font-medium text-foreground underline underline-offset-2 hover:text-primary transition-colors"
      >
        {t['auth.forgotPassword']}
      </a>
      <a
        href="/login"
        className="block text-sm text-muted-foreground hover:text-foreground hover:underline transition-colors"
      >
        {t['forgotPassword.backToLogin']}
      </a>
    </div>
  );
}

/**
 * Título de la página — componente propio porque vive FUERA del límite
 * `<Suspense>` y consume el locale con el hook (no con `getState()`, que no
 * suscribe al cambio de idioma).
 */
function ResetPasswordHeading() {
  const { locale } = useFinZenStore();
  return (
    <h1 className="text-2xl font-bold text-primary">
      {translations[locale]['resetPassword.title']}
    </h1>
  );
}

function ResetPasswordSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-11 w-full" />
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="relative min-h-screen flex items-center justify-center p-4 overflow-hidden bg-gradient-to-br from-surface via-surface-2 to-primary/10">
      <div aria-hidden className="absolute -top-24 -left-24 w-96 h-96 rounded-full bg-primary/10 blur-3xl pointer-events-none" />
      <div aria-hidden className="absolute -bottom-32 -right-24 w-96 h-96 rounded-full bg-info/10 blur-3xl pointer-events-none" />
      <Card className="relative w-full max-w-md p-8 shadow-card">
        <div className="flex flex-col items-center mb-6">
          <Image
            src="/brand/shikin-logo.png"
            alt=""
            width={64}
            height={64}
            priority
            className="w-16 h-16 rounded-2xl ring-1 ring-border mb-3"
          />
          <ResetPasswordHeading />
        </div>
        <Suspense fallback={<ResetPasswordSkeleton />}>
          <ResetPasswordForm />
        </Suspense>
      </Card>
    </div>
  );
}