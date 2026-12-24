'use client';

import { useEffect, useMemo, useState } from 'react';
import { signIn } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Loader2, Languages, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useFinZenStore } from '@/store/finzen-store';
import { translations, type TranslationKey } from '@/lib/finzen/i18n';
import { REGISTER_PASSWORD_MIN_LENGTH } from '@/lib/auth/schemas';
import { passwordStrength, type PasswordStrength } from '@/lib/auth/password-strength';

type Strength = PasswordStrength;

/**
 * Códigos snake_case del registro (`POST /api/auth/register`) ⇒ clave i18n.
 * La UI muestra la causa real TRADUCIDA, nunca el texto crudo del servidor
 * (convención 10-U0 — spec `docs/specs/auth-hardening.md` §7).
 */
const REGISTER_ERROR_I18N: Record<string, TranslationKey> = {
  invalid_email: 'auth.error.invalidEmail',
  invalid_password: 'auth.error.invalidPassword',
  invalid_name: 'auth.error.invalidName',
  email_taken: 'auth.error.emailTaken',
  consent_required: 'auth.error.consentRequired',
  rate_limited: 'auth.error.rateLimited',
};

/** Extrae el `error` (snake_case) de un body de error desconocido. */
function extractErrorCode(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('error' in data)) return null;
  const code: unknown = data.error;
  return typeof code === 'string' ? code : null;
}

/**
 * Destino post-autenticación (spec
 * `docs/specs/landing-onboarding-implementation.md` §2): consulta
 * `GET /api/onboarding-status` — usuario nuevo (cero cuentas) ⇒
 * `/onboarding`; usuario existente ⇒ `/` (dashboard).
 *
 * Ante cualquier fallo (red, 4xx/5xx, body inválido) se devuelve `/`: es el
 * destino seguro y la ruta `/onboarding` vuelve a validar en servidor
 * (autenticación + `isNewUser`), así que un fallo aquí nunca deja a un
 * usuario nuevo fuera del onboarding de forma irreversible ni expone la
 * ruta protegida.
 */
async function resolvePostAuthDestination(): Promise<'/' | '/onboarding'> {
  try {
    const res = await fetch('/api/onboarding-status');
    if (!res.ok) return '/';
    const data: unknown = await res.json();
    if (
      typeof data === 'object' &&
      data !== null &&
      'isNewUser' in data &&
      data.isNewUser === true
    ) {
      return '/onboarding';
    }
  } catch {
    // Sin respuesta utilizable ⇒ dashboard (ver docstring).
  }
  return '/';
}

/**
 * Marca oficial de Google (brand logo — NO es un color de UI: como el logo de
 * Shikin, conserva los colores del proveedor en claro y oscuro, según sus
 * guidelines de marca).
 */
function GoogleMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden focusable="false">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export function AuthForm() {
  const router = useRouter();
  const { locale, setLocale } = useFinZenStore();
  const t = translations[locale];
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [googleConfigured, setGoogleConfigured] = useState(false);

  // UI honesta (Ola 2 · Paso 3): el botón de Google SOLO se muestra si el
  // servidor tiene el provider configurado. `/api/auth/providers` es el
  // endpoint default de NextAuth (no es una API nueva). Ante cualquier fallo
  // se queda oculto — nunca un botón muerto.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/providers')
      .then((res) => (res.ok ? res.json() : null))
      .then((providers: unknown) => {
        if (
          !cancelled &&
          typeof providers === 'object' &&
          providers !== null &&
          'google' in providers
        ) {
          setGoogleConfigured(true);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const strength = useMemo(() => passwordStrength(password), [password]);
  const strengthLabel = strength === 0 ? null : strength === 1
    ? t['auth.strength.weak']
    : strength === 2
    ? t['auth.strength.fair']
    : t['auth.strength.strong'];
  const strengthColor = strength <= 1 ? 'var(--expense)' : strength === 2 ? 'var(--warning)' : 'var(--income)';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) {
      toast.error(t['auth.errorRequired']);
      return;
    }
    if (mode === 'register') {
      if (password.length < REGISTER_PASSWORD_MIN_LENGTH) {
        toast.error(t['auth.weakPassword']);
        return;
      }
      // Consentimiento obligatorio (spec auth-hardening §2/§6.1): sin él el
      // servidor responde 400 consent_required y no hay escritura alguna.
      if (!consent) {
        toast.error(t['auth.consentRequiredToast']);
        return;
      }
    }

    setAuthError(null);
    setLoading(true);

    try {
      if (mode === 'register') {
        const trimmedName = name.trim();
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            password,
            name: trimmedName.length > 0 ? trimmedName : null,
            consent: true,
          }),
        });

        if (!res.ok) {
          // La causa real se muestra TRADUCIDA por código snake_case
          // (convención 10-U0); nunca el texto crudo del servidor.
          const data: unknown = await res.json().catch(() => null);
          const code = extractErrorCode(data);
          const errorKey = code ? REGISTER_ERROR_I18N[code] : undefined;
          setAuthError(errorKey ? t[errorKey] : t['auth.errorGeneric']);
          setLoading(false);
          return;
        }
      }

      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      });

      if (result?.error) {
        setAuthError(t['auth.invalidCredentials']);
        setLoading(false);
        return;
      }

      toast.success(mode === 'register' ? t['auth.welcome'] : t['auth.welcomeBack']);
      // Usuario nuevo ⇒ onboarding; usuario existente ⇒ dashboard directo
      // (spec `docs/specs/landing-onboarding-implementation.md` §2).
      const destination = await resolvePostAuthDestination();
      router.push(destination);
      router.refresh();
    } catch (err) {
      setAuthError(t['auth.errorGeneric']);
      setLoading(false);
    }
  }

  return (
    <div className="relative min-h-screen flex items-center justify-center p-4 overflow-hidden bg-gradient-to-br from-surface via-surface-2 to-primary/10">
      {/* Acentos de fondo sutiles — profundidad sin ruido */}
      <div aria-hidden className="absolute -top-24 -left-24 w-96 h-96 rounded-full bg-primary/10 blur-3xl pointer-events-none" />
      <div aria-hidden className="absolute -bottom-32 -right-24 w-96 h-96 rounded-full bg-info/10 blur-3xl pointer-events-none" />
      <Card className="relative w-full max-w-md p-8 shadow-card">
        {/* Idioma — accesible antes del login */}
        <button
          onClick={() => setLocale(locale === 'es' ? 'en' : 'es')}
          className="absolute top-4 right-4 flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-2 transition-colors"
          aria-label={locale === 'es' ? 'Switch to English' : 'Cambiar a Español'}
        >
          <Languages className="w-3.5 h-3.5" />
          {locale === 'es' ? 'EN' : 'ES'}
        </button>

        {/* Logo — marca Shikin, alineada con el favicon */}
        <div className="flex flex-col items-center mb-6">
          <Image
            src="/brand/shikin-logo.png"
            alt=""
            width={64}
            height={64}
            priority
            className="w-16 h-16 rounded-2xl ring-1 ring-border mb-3"
          />
          <h1 className="text-2xl font-bold text-primary">{t['app.name']}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {mode === 'register' ? t['auth.registerSubtitle'] : t['auth.loginSubtitle']}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div className="space-y-2">
              <Label htmlFor="name">{t['auth.name']}</Label>
              <Input
                id="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={locale === 'es' ? 'Tu nombre' : 'Your name'}
                className="h-11"
                autoComplete="name"
              />
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="email">{t['auth.email']}</Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t['auth.emailPlaceholder']}
              className="h-11"
              autoComplete="email"
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="password">{t['auth.password']}</Label>
            <div className="relative">
              <Input
                id="password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t['auth.passwordHint']}
                className="h-11 pr-11"
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                required
                aria-describedby={mode === 'register' && strength > 0 ? 'pw-strength' : undefined}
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
            {/* Medidor de fortaleza — solo en registro y con valor escrito */}
            {mode === 'register' && strength > 0 && (
              <div id="pw-strength" className="flex items-center gap-2 pt-1" aria-live="polite">
                <div className="flex gap-1 flex-1" role="img" aria-label={`${t['auth.passwordStrength']}: ${strengthLabel}`}>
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

          {/* Consentimiento obligatorio — solo en registro (spec
              auth-hardening §2). Los enlaces legales se abren en una
              pestaña nueva; al ser contenido interactivo dentro del label,
              el navegador NO activa el checkbox al pulsarlos. */}
          {mode === 'register' && (
            <label className="flex min-h-11 cursor-pointer select-none items-center gap-3">
              <input
                id="register-consent"
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="h-4 w-4 shrink-0 accent-primary"
              />
              <span className="text-sm text-muted-foreground">
                {t['auth.consentPrefix']}{' '}
                <a
                  href="/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                >
                  {t['auth.consentTerms']}
                </a>{' '}
                {t['auth.consentMiddle']}{' '}
                <a
                  href="/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
                >
                  {t['auth.consentPrivacy']}
                </a>
              </span>
            </label>
          )}

          {authError && (
            <div
              role="alert"
              aria-live="polite"
              className="text-sm text-expense bg-expense-soft px-3 py-2.5 rounded-md"
            >
              {authError}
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
            {mode === 'register' ? t['auth.signUp'] : t['auth.signIn']}
          </Button>
        </form>

        {/* OAuth con Google (Ola 2 · Paso 3 — spec auth-hardening §2.2): solo
            si el servidor tiene el provider configurado (UI honesta). El
            vínculo por email verificado lo resuelve el callback `signIn` de
            `auth-options.ts`. */}
        {googleConfigured && (
          <div className="mt-6">
            <div className="relative">
              <div className="absolute inset-0 flex items-center" aria-hidden>
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center">
                <span className="bg-card px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {t['auth.orSeparator']}
                </span>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              className="mt-4 w-full h-11 min-h-11 font-semibold"
              onClick={() => {
                void signIn('google');
              }}
              aria-label={t['auth.continueWithGoogle']}
            >
              <GoogleMark className="mr-2 h-4 w-4" />
              {t['auth.continueWithGoogle']}
            </Button>
          </div>
        )}

        <div className="mt-6 text-center">
          <button
            onClick={() => { setAuthError(null); setConsent(false); setMode(mode === 'login' ? 'register' : 'login'); }}
            className={cn(
              'text-sm text-muted-foreground hover:text-foreground transition-colors'
            )}
          >
            {mode === 'login' ? t['auth.noAccount'] : t['auth.hasAccount']}
          </button>
          {mode === 'login' && (
            <a
              href="/forgot-password"
              className="block mt-2 text-sm text-muted-foreground hover:text-foreground hover:underline transition-colors"
            >
              {t['auth.forgotPassword']}
            </a>
          )}
        </div>
      </Card>
    </div>
  );
}
