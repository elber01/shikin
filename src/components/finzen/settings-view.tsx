'use client';

import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { useTheme } from 'next-themes';
import { useSession, signOut } from 'next-auth/react';
import { useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  User,
  Users,
  Tags,
  ShieldCheck,
  Building2,
  Palette,
  Globe,
  Moon,
  Download,
  Trash2,
  LogOut,
  FileText,
  Database,
  Loader2,
  Eye,
  EyeOff,
  ArrowLeftRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { useFinZenStore, type UserPreferences } from '@/store/finzen-store';
import { translations, type TranslationKey } from '@/lib/finzen/i18n';
import { REGISTER_PASSWORD_MIN_LENGTH } from '@/lib/auth/schemas';
import {
  CURRENCIES,
  CURRENCY_CODES,
  formatDate,
  type CurrencyCode,
  type Locale,
} from '@/lib/finzen/currency';
import {
  downloadTransactions,
} from '@/lib/finzen/export';
import { intlLocale, localeFlag, localizedPair } from '@/lib/finzen/localize';
import { cn } from '@/lib/utils';
import { CategoriesManager } from '@/components/finzen/categories-manager';
import { ApiKeyManager } from '@/components/finzen/api-key-manager';
import { TelegramManager } from '@/components/finzen/telegram-manager';
import { ConfirmDelete } from '@/components/finzen/ui/confirm-delete';
import { CurrencySelect } from '@/components/finzen/ui/currency-select';
import packageJson from '../../../package.json';

// [UX fix, auditoría P2-2] Las filas de cuenta eran botones muertos: ahora son
// acordeones con información REAL de la sesión y del store.

/** Suscripción no-op: la detección de hidratación no observa ningún sistema externo. */
const subscribeNoop = () => () => {};

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium text-right break-all min-w-0 pl-4">{value}</span>
    </div>
  );
}

function ComingSoon({ label }: { label: string }) {
  return (
    <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-surface-2 text-muted-foreground shrink-0">
      {label}
    </span>
  );
}

/**
 * T2.2 (ola 2): códigos snake_case ⇒ clave i18n. La UI muestra la causa real
 * TRADUCIDA, nunca el texto crudo del servidor (convención 10-U0 — mismo
 * patrón que `REGISTER_ERROR_I18N` en auth-form).
 */
const UPDATE_ME_ERROR_I18N: Record<string, TranslationKey> = {
  unauthorized: 'auth.error.sessionExpired',
  not_found: 'auth.error.sessionExpired',
  invalid_name: 'auth.error.invalidName',
  invalid_json: 'auth.errorGeneric',
};

const CHANGE_PASSWORD_ERROR_I18N: Record<string, TranslationKey> = {
  unauthorized: 'auth.error.sessionExpired',
  invalid_credentials: 'auth.error.wrongCurrentPassword',
  invalid_password: 'auth.error.invalidPassword',
  invalid_json: 'auth.errorGeneric',
  rate_limited: 'auth.error.rateLimited',
  internal_error: 'auth.errorGeneric',
};

/** Extrae el `error` (snake_case) de un body de error desconocido. */
function extractErrorCode(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('error' in data)) return null;
  const code: unknown = data.error;
  return typeof code === 'string' ? code : null;
}

// ── Ola 3 — tarjeta de tasas FX (spec `docs/specs/fx-rates.md` §7) ──
// Nombres de proveedor (marcas, idénticas en es/en) para el aria-label.
const FX_SOURCE_NAMES: Record<string, string> = {
  er_api: 'ExchangeRate API',
  coingecko: 'CoinGecko',
};

/**
 * Formatea una tasa FX (NO es dinero: precisión fija + `tabular-nums`, nunca
 * un `toFixed` suelto). Los decimales salen de `CURRENCIES` (BTC=8, resto=2).
 */
function formatFxRate(rate: number, code: CurrencyCode, locale: Locale): string {
  return new Intl.NumberFormat(intlLocale(locale), {
    minimumFractionDigits: CURRENCIES[code].decimals,
    maximumFractionDigits: CURRENCIES[code].decimals,
  }).format(rate);
}

/**
 * Tasas de cambio con procedencia honesta: fuente (`source`), fecha de
 * actualización y aviso degradado cuando el dato es estático o viejo. Si no
 * hay tasa, no se pinta una cifra inventada (AGENTS.md §5/§7).
 */
function FxRatesCard() {
  const { locale, fxRates, fxMeta } = useFinZenStore();
  const t = translations[locale];
  const isStatic = fxMeta.source === 'static';
  const providerName = FX_SOURCE_NAMES[fxMeta.source] ?? fxMeta.source;

  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 mb-1">
        <ArrowLeftRight className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold">{t['fx.title']}</h2>
      </div>
      <p className="text-xs text-muted-foreground mb-3">{t['fx.ratesPerUsd']}</p>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-3 *:min-w-0">
        {CURRENCY_CODES.map((code) => (
          <div key={code} className="rounded-lg bg-surface-2 px-3 py-2">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {code}
            </div>
            <div className="text-sm font-medium tabular-nums break-words">
              {formatFxRate(fxRates[code], code, locale)}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            'px-2 py-0.5 rounded-full font-medium',
            isStatic
              ? 'bg-surface-2 text-muted-foreground'
              : 'bg-primary/10 text-primary'
          )}
          aria-label={
            isStatic
              ? t['fx.sourceAriaStatic']
              : t['fx.sourceAriaLive'].replace('{source}', providerName)
          }
        >
          {isStatic ? t['fx.sourceStatic'] : t['fx.sourceLive']}
        </span>
        {fxMeta.fetchedAt ? (
          <span className="text-muted-foreground">
            {t['fx.lastUpdated'].replace('{date}', formatDate(fxMeta.fetchedAt, locale))}
          </span>
        ) : null}
      </div>

      {isStatic ? (
        <p className="mt-2 text-xs text-muted-foreground">{t['fx.approximate']}</p>
      ) : null}

      {fxMeta.stale ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {t['fx.stale']}
        </p>
      ) : null}
    </Card>
  );
}

export function SettingsView() {
  const {
    locale,
    baseCurrency,
    categories,
    accounts,
    transactions,
    resetStore,
    updatePreferences,
  } = useFinZenStore();
  const { theme, setTheme } = useTheme();
  // T2.2: `update` refresca la sesión tras cambiar el nombre (sidebar/top-bar
  // lo reflejan sin re-login — el callback `session` de auth-options lee el
  // nombre fresco de la BD).
  const { data: session, update } = useSession();
  const baseCurrencySelectId = useId();
  const themeGroupLabelId = useId();
  const languageGroupLabelId = useId();
  const [deleting, setDeleting] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const preferenceSaveInFlight = useRef(false);
  // [react-hooks 7.x] Detección de hidratación sin setState en efecto: `false`
  // durante el prerender y el primer render, `true` después (mismo idiom que
  // global-error.tsx y platform.ts — sin flash de hidratación).
  const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const t = translations[locale];

  // ── T2.2 (ola 2): perfil editable + cambio de contraseña ──
  const profileNameId = useId();
  const currentPwdId = useId();
  const newPwdId = useId();
  const confirmPwdId = useId();
  const pwdErrorId = useId();
  const currentPwdRef = useRef<HTMLInputElement>(null);
  const newPwdRef = useRef<HTMLInputElement>(null);
  const confirmPwdRef = useRef<HTMLInputElement>(null);
  /**
   * `null` = sin tocar (el input sigue a la sesión); `string` = el usuario
   * está editando. Evita efectos de sincronización con la sesión asíncrona
   * (regla de hooks 7: sin setState en efectos para hidratación).
   */
  const [profileNameDraft, setProfileNameDraft] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);
  const profileName = profileNameDraft ?? session?.user?.name ?? '';

  /** T2.2: guarda el nombre vía `PATCH /api/me { name }`. */
  async function handleSaveName() {
    const trimmed = profileName.trim();
    if (savingName || trimmed.length === 0) return;
    setSavingName(true);
    try {
      const res = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        // Causa real TRADUCIDA por código snake_case (10-U0); el input
        // conserva el valor editado (plan T2.2).
        const code = extractErrorCode(data);
        const key = code ? UPDATE_ME_ERROR_I18N[code] : undefined;
        toast.error(key ? t[key] : t['auth.errorGeneric']);
        return;
      }
      toast.success(t['settings.profile.nameSaved']);
      // Fijar el draft al valor guardado (sin flash) y refrescar la sesión
      // (best-effort: un fallo aquí NO deshace el nombre ya guardado).
      setProfileNameDraft(trimmed);
      try {
        await update();
      } catch {
        // La UI sincronizará el nombre en el próximo fetch de sesión.
      }
    } catch {
      toast.error(t['auth.errorGeneric']);
    } finally {
      setSavingName(false);
    }
  }

  /**
   * T2.2: cambio de contraseña vía `POST /api/auth/change-password`
   * (Ola 2 · Paso 3 — el endpoint y sus tests ya existen). Validación cliente
   * con la misma política del registro (mín. `REGISTER_PASSWORD_MIN_LENGTH`);
   * errores mapeados código→i18n con foco gestionado al campo culpable.
   */
  async function handleChangePassword() {
    if (savingPassword) return;
    if (newPassword.length < REGISTER_PASSWORD_MIN_LENGTH) {
      setPwdError(t['auth.error.invalidPassword']);
      newPwdRef.current?.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError(t['settings.security.changePassword.mismatch']);
      confirmPwdRef.current?.focus();
      return;
    }
    setPwdError(null);
    setSavingPassword(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const code = extractErrorCode(data);
        if (res.status === 429) {
          // Rate limit: mostrar el `Retry-After` si viene (plan T2.2).
          const retryAfter = Number(res.headers.get('retry-after'));
          setPwdError(
            Number.isFinite(retryAfter) && retryAfter > 0
              ? t['settings.security.changePassword.rateLimitedRetry'].replace(
                  '{n}',
                  String(retryAfter)
                )
              : t['auth.error.rateLimited']
          );
        } else {
          const key = code ? CHANGE_PASSWORD_ERROR_I18N[code] : undefined;
          setPwdError(key ? t[key] : t['auth.errorGeneric']);
        }
        // Foco gestionado al campo culpable.
        if (code === 'invalid_credentials' || code === 'unauthorized') {
          currentPwdRef.current?.focus();
        } else if (code === 'invalid_password') {
          newPwdRef.current?.focus();
        }
        return;
      }
      toast.success(t['settings.security.changePassword.success']);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowNewPassword(false);
    } catch {
      setPwdError(t['auth.errorGeneric']);
    } finally {
      setSavingPassword(false);
    }
  }

  async function savePreferences(prefs: UserPreferences) {
    // El ref bloquea también dos eventos que lleguen antes del próximo render;
    // el estado mantiene los controles deshabilitados y anuncia el progreso.
    if (preferenceSaveInFlight.current) return;
    preferenceSaveInFlight.current = true;
    setSavingPreferences(true);
    try {
      await updatePreferences(prefs);
      const currentLocale = useFinZenStore.getState().locale;
      toast.success(translations[currentLocale]['settings.preferencesSaved']);
    } catch {
      toast.error(t['settings.preferencesSaveFailed']);
    } finally {
      preferenceSaveInFlight.current = false;
      setSavingPreferences(false);
    }
  }

  // [UX fix, auditoría P2-2] Exportar datos desde Ajustes: era un botón muerto.
  // Misma lógica probada del Import Center (export completo, sin filtros).
  function exportData(format: 'csv' | 'json') {
    if (transactions.length === 0 && accounts.length === 0) {
      toast.error(t['common.noData']);
      return;
    }
    const ctx = { categories, accounts, locale, baseCurrency: baseCurrency as CurrencyCode };
    downloadTransactions({
      rows: transactions,
      ctx,
      format,
      prefix: 'shikin-export',
      envelope: {
        exportedAt: new Date().toISOString(),
        accounts,
      },
    });
    toast.success(t['common.exported'].replace('{format}', format.toUpperCase()));
  }

  // [UX fix, auditoría P2-2] Eliminar cuenta: era un botón muerto sin confirmación.
  // Ahora: DELETE /api/me (cascada) + confirmación explícita + logout.
  async function handleDeleteAccount() {
    setDeleting(true);
    try {
      const res = await fetch('/api/me', { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      resetStore();
      toast.success(t['settings.accountDeleted']);
      signOut({ callbackUrl: '/login' });
    } catch (err) {
      toast.error(t['settings.deleteAccountFailed'], {
        description: String(err),
      });
      setDeleting(false);
    }
  }

  const items = [
    {
      icon: User,
      label: t['settings.profile'],
      subtitle: session?.user?.name || t['settings.myProfile'],
      content: (
        <div className="divide-y divide-border">
          {/* T2.2: nombre editable (PATCH /api/me { name }); éxito ⇒ toast +
              sesión refrescada; fallo ⇒ toast con causa traducida y el input
              conserva el valor. */}
          <div className="py-3">
            <Label htmlFor={profileNameId} className="text-xs text-muted-foreground">
              {t['settings.name']}
            </Label>
            <div className="mt-1.5 flex items-center gap-2">
              <Input
                id={profileNameId}
                value={profileName}
                onChange={(e) => setProfileNameDraft(e.target.value)}
                className="h-11"
                maxLength={100}
                autoComplete="name"
                disabled={savingName}
              />
              <Button
                type="button"
                className="h-11 min-h-11 shrink-0"
                disabled={
                  savingName ||
                  profileName.trim().length === 0 ||
                  profileName.trim() === (session?.user?.name ?? '')
                }
                onClick={() => void handleSaveName()}
              >
                {savingName ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                {t['common.save']}
              </Button>
            </div>
          </div>
          {/* Email: SOLO LECTURA — sin ruta de cambio de email en la Ola 2
              (spec aprobada `docs/specs/onboarding-profile.md` §2/§6.4: el
              cambio de email sería fase propia con verificación). */}
          <div className="py-2">
            <InfoRow label={t['settings.email']} value={session?.user?.email || '—'} />
            <p className="text-[11px] text-muted-foreground">
              {t['settings.profile.emailLocked']}
            </p>
          </div>
          <InfoRow
            label={t['settings.language']}
            value={`${localeFlag(locale)} ${localizedPair(t['common.spanish'], t['common.english'], locale)}`}
          />
          <InfoRow label={t['settings.baseCurrency']} value={`${CURRENCIES[baseCurrency as CurrencyCode].symbol} ${baseCurrency}`} />
        </div>
      ),
    },
    {
      icon: Users,
      label: t['settings.household'],
      subtitle: t['settings.householdSubtitle'],
      content: (
        <div className="text-sm text-muted-foreground space-y-2">
          <InfoRow label={t['settings.members']} value={session?.user?.name || '—'} />
          <p>{t['settings.householdDev']}</p>
          <ComingSoon label={t['common.soon']} />
        </div>
      ),
    },
    {
      icon: Tags,
      label: t['settings.categories'],
      subtitle: t['settings.categoriesSubtitle'].replace('{n}', String(categories.length)),
      content: (
        <div className="text-sm text-muted-foreground space-y-2">
          <p>{t['settings.categoriesHint']}</p>
        </div>
      ),
    },
    {
      icon: ShieldCheck,
      label: t['settings.security'],
      subtitle: t['settings.twoFactorSubtitle'],
      content: (
        <div className="divide-y divide-border">
          <InfoRow label={t['settings.passwords']} value={t['settings.passwordAlgoValue']} />
          <InfoRow label={t['settings.sessions']} value={t['settings.sessionsValue']} />
          <div className="pt-2"><ComingSoon label={t['common.soon']} /><span className="text-xs text-muted-foreground ml-1.5">{t['settings.twoFactorDev']}</span></div>
          {/* T2.2: cambiar contraseña (POST /api/auth/change-password — Ola 2 ·
              Paso 3; el endpoint, su rate limit 5/10min y sus tests ya
              existen). Errores con causa TRADUCIDA + foco al campo culpable;
              el 429 muestra el `Retry-After` si viene. */}
          <form
            className="pt-3 space-y-3"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleChangePassword();
            }}
          >
            <h3 className="text-sm font-medium">
              {t['settings.security.changePassword.title']}
            </h3>
            <div className="space-y-1.5">
              <Label htmlFor={currentPwdId} className="text-xs text-muted-foreground">
                {t['settings.security.changePassword.current']}
              </Label>
              <Input
                id={currentPwdId}
                ref={currentPwdRef}
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="h-11"
                autoComplete="current-password"
                disabled={savingPassword}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={newPwdId} className="text-xs text-muted-foreground">
                {t['settings.security.changePassword.new']}
              </Label>
              <div className="relative">
                <Input
                  id={newPwdId}
                  ref={newPwdRef}
                  type={showNewPassword ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="h-11 pr-11"
                  autoComplete="new-password"
                  disabled={savingPassword}
                />
                {/* Toggle de visibilidad — patrón del auth-form (aria-pressed +
                    aria-label i18n). Compartido con el campo de confirmación. */}
                <button
                  type="button"
                  onClick={() => setShowNewPassword((v) => !v)}
                  className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  aria-label={showNewPassword ? t['auth.hidePassword'] : t['auth.showPassword']}
                  aria-pressed={showNewPassword}
                >
                  {showNewPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={confirmPwdId} className="text-xs text-muted-foreground">
                {t['settings.security.changePassword.confirm']}
              </Label>
              <Input
                id={confirmPwdId}
                ref={confirmPwdRef}
                type={showNewPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="h-11"
                autoComplete="new-password"
                disabled={savingPassword}
                aria-invalid={pwdError ? true : undefined}
                aria-describedby={pwdError ? pwdErrorId : undefined}
              />
            </div>
            {pwdError ? (
              <p id={pwdErrorId} role="alert" className="text-xs text-expense">
                {pwdError}
              </p>
            ) : null}
            <Button type="submit" className="w-full h-11" disabled={savingPassword}>
              {savingPassword ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : null}
              {t['settings.security.changePassword.submit']}
            </Button>
          </form>
        </div>
      ),
    },
    {
      icon: Building2,
      label: t['settings.bankConnections'],
      subtitle: t['settings.noConnections'],
      content: (
        <div className="text-sm text-muted-foreground space-y-2">
          <p>{t['settings.plaidHint']}</p>
          <ComingSoon label={t['common.soon']} />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4 max-w-2xl">
      <h1 className="text-xl sm:text-2xl font-bold">{t['settings.title']}</h1>

      {/* Account items — acordeones con contenido real */}
      <Card className="px-4">
        <Accordion type="single" collapsible className="w-full">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <AccordionItem key={item.label} value={item.label} className="border-border">
                <AccordionTrigger className="py-3 hover:no-underline group">
                  <div className="flex items-center gap-3 flex-1 min-w-0 text-left">
                    <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4 text-muted-foreground" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium group-hover:no-underline">{item.label}</div>
                      <div className="text-xs text-muted-foreground truncate">{item.subtitle}</div>
                    </div>
                  </div>
                </AccordionTrigger>
                <AccordionContent className="pb-4 pt-1">{item.content}</AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>
      </Card>

      {/* Appearance */}
      <Card className="p-5">
        <div className="flex items-center gap-2 mb-4">
          <Palette className="w-4 h-4 text-muted-foreground" />
          <h2 className="text-base font-semibold">{t['settings.appearance']}</h2>
        </div>

        {/* Theme */}
        <div className="mb-4">
          <span
            id={themeGroupLabelId}
            className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5 mb-2"
          >
            <Moon className="w-3 h-3" />
            {t['settings.theme']}
          </span>
          <div
            role="group"
            aria-labelledby={themeGroupLabelId}
            className="grid grid-cols-3 gap-2"
          >
            {(['light', 'dark', 'system'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setTheme(mode)}
                aria-pressed={mounted && theme === mode}
                className={cn(
                  'h-11 min-h-11 rounded-md border text-sm font-medium transition-colors',
                  mounted && theme === mode
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border hover:bg-surface-2'
                )}
              >
                {mode === 'light' ? t['common.light'] : mode === 'dark' ? t['common.dark'] : t['common.system']}
              </button>
            ))}
          </div>
        </div>

        {/* Language */}
        <div className="mb-4">
          <span
            id={languageGroupLabelId}
            className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5 mb-2"
          >
            <Globe className="w-3 h-3" />
            {t['settings.language']}
          </span>
          <div
            role="group"
            aria-labelledby={languageGroupLabelId}
            className="grid grid-cols-2 gap-2"
          >
            {(['es', 'en'] as Locale[]).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => {
                  if (l !== locale) void savePreferences({ preferredLang: l });
                }}
                disabled={savingPreferences}
                aria-pressed={locale === l}
                className={cn(
                  'h-11 min-h-11 rounded-md border text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                  locale === l
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border hover:bg-surface-2'
                )}
              >
                {localeFlag(l)} {localizedPair(t['common.spanish'], t['common.english'], l)}
              </button>
            ))}
          </div>
        </div>

        {/* Base currency */}
        <div>
          <label htmlFor={baseCurrencySelectId} className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2 block">
            {t['settings.currency']}
          </label>
          <CurrencySelect
            id={baseCurrencySelectId}
            value={baseCurrency as CurrencyCode}
            onChange={(v) => {
              if (v !== baseCurrency) void savePreferences({ baseCurrency: v });
            }}
            showName
            disabled={savingPreferences}
            className="h-11 min-h-11"
          />
          {savingPreferences && (
            <p className="mt-3 text-xs text-muted-foreground" role="status">
              {t['tx.saving']}
            </p>
          )}
        </div>
      </Card>

      {/* Ola 3 — tasas de cambio (procedencia honesta: fuente + fecha + aviso) */}
      <FxRatesCard />

      {/* Category Management */}
      <CategoriesManager />

      {/* AI Agent Integration */}
      <ApiKeyManager />

      {/* Telegram pilot — 6 estados honestos (spec §6.8, Incremento C8) */}
      <TelegramManager />

      {/* Data & danger zone */}
      <Card className="px-4 py-2">
        <Accordion type="single" collapsible className="w-full">
          <AccordionItem value="export" className="border-border">
            <AccordionTrigger className="py-3 hover:no-underline group">
              <div className="flex items-center gap-3 flex-1 min-w-0 text-left">
                <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center shrink-0">
                  <Download className="w-4 h-4 text-muted-foreground" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">{t['settings.dataExport']}</div>
                  <div className="text-xs text-muted-foreground">CSV · JSON</div>
                </div>
              </div>
            </AccordionTrigger>
            <AccordionContent className="pb-4 pt-1">
              <p className="text-xs text-muted-foreground mb-3">
                {t['settings.exportHint']}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" className="h-11 min-h-11" onClick={() => exportData('csv')}>
                  <FileText className="w-4 h-4 mr-1.5" />CSV
                </Button>
                <Button variant="outline" size="sm" className="h-11 min-h-11" onClick={() => exportData('json')}>
                  <Database className="w-4 h-4 mr-1.5" />JSON
                </Button>
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </Card>

      <Card className="p-2">
        <ConfirmDelete
          trigger={
            <button className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-expense-soft transition-colors text-left group" disabled={deleting}>
              <div className="w-9 h-9 rounded-lg bg-expense-soft flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4 text-expense" />
              </div>
              <div className="flex-1">
                <div className="text-sm font-medium text-expense">{t['settings.deleteAccount']}</div>
                <div className="text-xs text-muted-foreground">
                  {t['settings.deleteAccountHint']}
                </div>
              </div>
            </button>
          }
          title={t['settings.deleteAccountTitle']}
          description={t['settings.deleteAccountBody']}
          confirmLabel={deleting ? t['settings.deleting'] : t['settings.deleteEverything']}
          cancelLabel={t['common.cancel']}
          onConfirm={handleDeleteAccount}
          pending={deleting}
        />
      </Card>

      {/* Logout */}
      <Card className="p-2">
        <button
          onClick={() => { resetStore(); signOut({ callbackUrl: '/login' }); }}
          className="w-full flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-surface-2 transition-colors text-left"
        >
          <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center shrink-0">
            <LogOut className="w-4 h-4 text-muted-foreground" />
          </div>
          <div className="flex-1">
            <div className="text-sm font-medium">{t['settings.signOut']}</div>
            <div className="text-xs text-muted-foreground">{t['settings.signOutHint']}</div>
          </div>
        </button>
      </Card>

      {/* Footer */}
      <div className="text-center text-xs text-muted-foreground py-2">
        {t['app.name']} v{packageJson.version}
      </div>
    </div>
  );
}
