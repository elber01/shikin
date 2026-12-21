'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Copy, Check, ExternalLink, Link2, RefreshCw, Send, Unlink } from 'lucide-react';
import { toast } from 'sonner';
import { useFinZenStore } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';
import { intlLocale } from '@/lib/finzen/localize';
import type { Locale } from '@/lib/finzen/currency';
import { ConfirmDelete } from '@/components/finzen/ui/confirm-delete';
import { IconButton } from '@/components/finzen/ui/icon-button';
import {
  TELEGRAM_ERROR_FALLBACK_KEY,
  TelegramProtocolError,
  formatTelegramCountdown,
  parseTelegramConnectionResponse,
  parseTelegramLinkCodeResponse,
  resolveTelegramConnectionState,
  telegramCodeRemainingMs,
  telegramErrorCodeOf,
  telegramErrorI18nKey,
  telegramMaskedChatId,
  type TelegramConnectionWire,
  type TelegramLinkCodeWire,
} from '@/lib/telegram/ui-state';

/**
 * `TelegramManager` — panel del piloto Telegram en Ajustes (Incremento C8).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` §6.8 (los 6 estados honestos),
 * §7 (i18n/a11y) y §3.1/§3.2/§3.5 (contratos de las rutas internas de sesión).
 *
 * - **Estado local del componente** (como `ApiKeyManager`): NADA en Zustand —
 *   el estado del vínculo y el código efímero no son dato global del shell.
 * - **Estados honestos (§6.8):** `no configurado` (env ausente — sin CTA
 *   falso), `cargando` (Skeleton), `error` (mensaje i18n + Reintentar — jamás
 *   un empty state financiero), `desconectado` (explica el piloto + CTA),
 *   `conectado` (sufijo enmascarado, fecha, hint + Revocar con confirmación) y
 *   `revocado` (CTA de re-vínculo). La máquina de estados vive en el módulo
 *   puro `src/lib/telegram/ui-state.ts` (testable en Node).
 * - **El código se ve UNA sola vez (§3.2/§6.8):** solo existe en la respuesta
 *   201 del POST; pantalla dedicada con countdown de 10 min, copiar, deep link
 *   si existe y aviso explícito de no revisible. Al salir, se re-consulta el
 *   estado (el bot pudo consumirlo mientras tanto).
 * - **Errores por código (§4):** los códigos snake_case del servidor se
 *   proyectan a claves i18n `telegram.error.*` — jamás el mensaje crudo.
 * - **GET con `no-store` manual:** el estado del vínculo es dato de sesión;
 *   las rutas ya responden `Cache-Control: no-store` (C4) y el fetch no se
 *   apoya en la caché HTTP.
 */

type LoadState = 'loading' | 'ready' | 'error';

/** Resultado de una llamada de red, clasificado SIN estado intermedio falso. */
type ConnectionOutcome =
  | { kind: 'loaded'; connection: TelegramConnectionWire | null }
  | { kind: 'failed'; code: string | null };

async function fetchConnectionState(): Promise<ConnectionOutcome> {
  try {
    const res = await fetch('/api/telegram/connection', { cache: 'no-store' });
    if (!res.ok) {
      const body: unknown = await res.json().catch(() => null);
      return { kind: 'failed', code: telegramErrorCodeOf(body) };
    }
    const body: unknown = await res.json();
    return { kind: 'loaded', connection: parseTelegramConnectionResponse(body) };
  } catch (error) {
    if (error instanceof TelegramProtocolError) {
      // Nuestro propio contrato se desvió: error interno saneado (§4).
      return { kind: 'failed', code: 'internal_error' };
    }
    return { kind: 'failed', code: null };
  }
}

function formatLinkedDate(iso: string, locale: Locale): string {
  return new Date(iso).toLocaleDateString(intlLocale(locale), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function TelegramManager() {
  const locale = useFinZenStore((state) => state.locale);
  const t = translations[locale];

  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [connection, setConnection] = useState<TelegramConnectionWire | null>(null);
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState<TelegramLinkCodeWire | null>(null);
  const [generating, setGenerating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [copied, setCopied] = useState(false);
  // Reloj del countdown: `null` antes del primer tick (la pantalla nace con el
  // TTL completo — `telegramCodeRemainingMs`). Se alimenta desde el handler del
  // POST y desde el intervalo; jamás con `new Date()` durante el render.
  const [nowMs, setNowMs] = useState<number | null>(null);

  // Sin setState síncrono en el efecto: el estado inicial YA es «cargando».
  const refreshConnection = useCallback(async () => {
    const outcome = await fetchConnectionState();
    if (outcome.kind === 'loaded') {
      setConnection(outcome.connection);
      setLoadState('ready');
    } else {
      setLastErrorCode(outcome.code);
      setLoadState('error');
    }
  }, []);

  // Carga inicial del estado del vínculo (mismo patrón que api-key-manager).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial; el setState ocurre tras await
    void refreshConnection();
  }, [refreshConnection]);

  // Countdown del código: un intervalo por código mostrado, limpiado al salir.
  useEffect(() => {
    if (!linkCode) return;
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(id);
    };
  }, [linkCode]);

  const remainingMs = linkCode ? telegramCodeRemainingMs(linkCode, nowMs) : 0;
  const codeExpired = linkCode !== null && remainingMs <= 0;

  function handleRetry() {
    setLoadState('loading');
    void refreshConnection();
  }

  async function handleGenerate() {
    setGenerating(true);
    try {
      const res = await fetch('/api/telegram/link-code', { method: 'POST' });
      if (res.ok) {
        const body: unknown = await res.json();
        setLinkCode(parseTelegramLinkCodeResponse(body));
        setCopied(false);
        setNowMs(Date.now());
      } else {
        const body: unknown = await res.json().catch(() => null);
        toast.error(t['telegram.linkFailed'], {
          description: t[telegramErrorI18nKey(telegramErrorCodeOf(body))],
        });
        // El estado puede haber cambiado (p. ej. 409 ya vinculado): re-consulta.
        await refreshConnection();
      }
    } catch {
      // Red caída o contrato desviado (TelegramProtocolError): mismo saneo.
      toast.error(t['telegram.linkFailed'], {
        description: t[TELEGRAM_ERROR_FALLBACK_KEY],
      });
    } finally {
      setGenerating(false);
    }
  }

  async function handleRevoke() {
    setRevoking(true);
    try {
      const res = await fetch('/api/telegram/connection', { method: 'DELETE' });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        toast.error(t['telegram.revokeFailed'], {
          description: t[telegramErrorI18nKey(telegramErrorCodeOf(body))],
        });
      }
      // Éxito y fallo re-consultan: el 404 (revocado en otro sitio) y el 200
      // dejan la misma verdad — GET §3.1 devuelve la fila revocada.
      await refreshConnection();
    } catch {
      toast.error(t['telegram.revokeFailed'], {
        description: t[TELEGRAM_ERROR_FALLBACK_KEY],
      });
    } finally {
      setRevoking(false);
    }
  }

  async function handleCopy() {
    if (!linkCode) return;
    try {
      await navigator.clipboard.writeText(linkCode.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Portapapeles no disponible: el código sigue visible y seleccionable.
      toast.error(t['common.failed']);
    }
  }

  function handleCodeDone() {
    setLinkCode(null);
    setCopied(false);
    // El código pudo ser consumido por el bot mientras tanto: estado real.
    void refreshConnection();
  }

  const generateCta = (
    <Button
      size="sm"
      className="h-11 min-h-11"
      onClick={() => void handleGenerate()}
      disabled={generating}
      aria-label={t['telegram.link.aria']}
    >
      <Link2 className="w-4 h-4 mr-1.5" />
      {t['telegram.link.cta']}
    </Button>
  );

  let content: ReactNode;
  if (loadState === 'loading') {
    content = (
      <div className="space-y-2" aria-busy="true">
        <p className="sr-only">{t['telegram.state.loading']}</p>
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-11 w-full" />
      </div>
    );
  } else if (loadState === 'error') {
    content = (
      <div role="alert" className="space-y-2">
        <p className="text-sm font-medium">{t['telegram.state.error']}</p>
        <p className="text-xs text-muted-foreground">
          {lastErrorCode ? t[telegramErrorI18nKey(lastErrorCode)] : t['telegram.loadFailed']}
        </p>
        <Button variant="outline" size="sm" className="h-11 min-h-11" onClick={handleRetry}>
          <RefreshCw className="w-4 h-4 mr-1.5" />
          {t['telegram.retry']}
        </Button>
      </div>
    );
  } else if (linkCode) {
    // Pantalla dedicada: el código se ve UNA vez (§6.8).
    content = (
      <div className="space-y-3">
        <div>
          <p className="text-xs font-medium text-muted-foreground">
            {t['telegram.link.codeLabel']}
          </p>
          <div className="relative mt-1.5">
            <Input
              value={linkCode.code}
              readOnly
              aria-label={t['telegram.link.codeLabel']}
              className="font-mono text-sm pr-20"
            />
            <IconButton
              icon={
                copied ? (
                  <Check className="w-3.5 h-3.5 text-income" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )
              }
              label={t['telegram.copy.aria']}
              title={t['telegram.link.copy']}
              onClick={() => void handleCopy()}
              size="sm"
              className="absolute right-2 top-1/2 -translate-y-1/2"
            />
          </div>
        </div>
        <p className="text-xs font-medium text-expense" role="alert">
          {t['telegram.link.codeOnce']}
        </p>
        {codeExpired ? (
          <p className="text-xs text-muted-foreground tabular-nums" role="status">
            {t['telegram.link.expired']}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground tabular-nums">
            {t['telegram.link.expires'].replace('{time}', formatTelegramCountdown(remainingMs))}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {linkCode.deepLink && (
            <Button asChild variant="outline" size="sm" className="h-11 min-h-11">
              <a href={linkCode.deepLink} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="w-4 h-4 mr-1.5" />
                {t['telegram.link.open']}
              </a>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-11 min-h-11"
            onClick={handleCodeDone}
          >
            {t['telegram.link.done']}
          </Button>
        </div>
      </div>
    );
  } else if (!connection) {
    // Sin fila §3.1 ⇒ desconectado: explica el piloto + CTA de vínculo (§6.8).
    content = (
      <div className="space-y-3">
        <div>
          <p className="text-sm font-medium">{t['telegram.state.disconnected']}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t['telegram.pilotHint']}</p>
        </div>
        {generateCta}
      </div>
    );
  } else {
    const state = resolveTelegramConnectionState(connection);
    if (state === 'not_configured') {
      content = (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t['telegram.state.notConfigured']}</p>
          <p className="text-xs text-muted-foreground">{t['telegram.notConfiguredHint']}</p>
        </div>
      );
    } else if (state === 'revoked') {
      content = (
        <div className="space-y-3">
          <div>
            <p className="text-sm font-medium">{t['telegram.state.revoked']}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t['telegram.revokedHint']}</p>
          </div>
          {generateCta}
        </div>
      );
    } else {
      content = (
        <div className="space-y-3">
          <div className="divide-y divide-border">
            <div className="flex items-center justify-between gap-3 py-2">
              <span className="text-xs text-muted-foreground shrink-0">
                {t['telegram.chatId']}
              </span>
              <span className="font-mono text-sm tabular-nums break-all min-w-0 pl-4 text-right">
                {telegramMaskedChatId(connection.externalIdSuffix)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 py-2">
              <span className="text-xs text-muted-foreground shrink-0">
                {t['telegram.linkedAt']}
              </span>
              <span className="text-sm break-words min-w-0 pl-4 text-right">
                {formatLinkedDate(connection.linkedAt, locale)}
              </span>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t['telegram.usageHint']}</p>
          <ConfirmDelete
            trigger={
              <Button
                variant="outline"
                size="sm"
                className="h-11 min-h-11 text-expense hover:text-expense"
                disabled={revoking}
                aria-label={t['telegram.revoke.aria']}
              >
                <Unlink className="w-4 h-4 mr-1.5" />
                {t['telegram.revoke.cta']}
              </Button>
            }
            title={t['telegram.revoke.confirmTitle']}
            description={t['telegram.revoke.confirmBody']}
            confirmLabel={t['telegram.revoke.confirm']}
            cancelLabel={t['telegram.revoke.cancel']}
            onConfirm={() => handleRevoke()}
            pending={revoking}
          />
        </div>
      );
    }
  }

  return (
    <Card className="px-4">
      <Accordion type="single" collapsible className="w-full">
        <AccordionItem value="telegram" className="border-border">
          <AccordionTrigger className="py-3 hover:no-underline group">
            <div className="flex items-center gap-3 flex-1 min-w-0 text-left">
              <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center shrink-0">
                <Send className="w-4 h-4 text-muted-foreground" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium group-hover:no-underline">
                  {t['settings.telegram']}
                </div>
                <div className="text-xs text-muted-foreground truncate">
                  {t['settings.telegramSubtitle']}
                </div>
              </div>
            </div>
          </AccordionTrigger>
          <AccordionContent className="pb-4 pt-1">
            {/* Los cambios de estado se anuncian (criterio manual 7, spec §8). */}
            <div aria-live="polite">{content}</div>
            {copied && (
              <p role="status" className="mt-2 text-xs text-income">
                {t['telegram.link.copied']}
              </p>
            )}
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </Card>
  );
}
