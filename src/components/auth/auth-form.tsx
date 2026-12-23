'use client';

import { useMemo, useState } from 'react';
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

type Strength = 0 | 1 | 2 | 3;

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

function passwordStrength(pw: string): Strength {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= REGISTER_PASSWORD_MIN_LENGTH) score++;
  if (pw.length >= 10) score++;
  if (/[0-9]/.test(pw) && /[a-zA-Z]/.test(pw)) score++;
  return Math.min(score, 3) as Strength;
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
      router.push('/');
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
              href="mailto:hamilton.edwin@gmail.com?subject=Shikin%20-%20Restablecer%20contrase%C3%B1a"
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
