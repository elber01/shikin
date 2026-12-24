'use client';

import { useState } from 'react';
import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Loader2, MailCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useFinZenStore } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';

/**
 * Página «¿Olvidaste tu contraseña?» (Ola 2 · Paso 3 — spec
 * `docs/specs/auth-hardening.md` §2).
 *
 * Estados honestos: formulario → «revisa tu correo» (SIEMPRE el mismo
 * mensaje, exista o no el email — anti-enumeración) o error (429/fallo).
 * El envío real lo hace `POST /api/auth/forgot-password`.
 */
export default function ForgotPasswordPage() {
  const { locale } = useFinZenStore();
  const t = translations[locale];
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) {
      toast.error(t['forgotPassword.emailRequired']);
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      if (!res.ok) {
        // 429 (cubeto agotado) o fallo inesperado: causa genérica traducida.
        setError(
          res.status === 429 ? t['auth.error.rateLimited'] : t['auth.errorGeneric']
        );
        setLoading(false);
        return;
      }
      // La respuesta es 200 también si el email no existe (anti-enumeración):
      // el estado «enviado» NO revela si el correo está registrado.
      setSent(true);
      setLoading(false);
    } catch {
      setError(t['auth.errorGeneric']);
      setLoading(false);
    }
  }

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
          <h1 className="text-2xl font-bold text-primary">{t['app.name']}</h1>
        </div>

        {sent ? (
          <div className="space-y-4 text-center" aria-live="polite">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-income-soft text-income">
              <MailCheck className="h-6 w-6" aria-hidden />
            </div>
            <h2 className="text-lg font-semibold text-foreground">
              {t['forgotPassword.sentTitle']}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t['forgotPassword.sentDescription']}
            </p>
            <a
              href="/login"
              className="block text-sm font-medium text-foreground underline underline-offset-2 hover:text-primary transition-colors"
            >
              {t['forgotPassword.backToLogin']}
            </a>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground mb-6">
              {t['forgotPassword.subtitle']}
            </p>
            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div className="space-y-2">
                <Label htmlFor="forgot-email">{t['auth.email']}</Label>
                <Input
                  id="forgot-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t['auth.emailPlaceholder']}
                  className="h-11"
                  autoComplete="email"
                  required
                />
              </div>

              {error && (
                <div
                  role="alert"
                  aria-live="polite"
                  className="text-sm text-expense bg-expense-soft px-3 py-2.5 rounded-md"
                >
                  {error}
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
                {loading ? t['forgotPassword.sending'] : t['forgotPassword.submit']}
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
        )}
      </Card>
    </div>
  );
}