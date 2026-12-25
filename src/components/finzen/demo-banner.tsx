'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { useFinZenStore } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';

/**
 * Banner persistente del modo demo (T2.3, ola 2 — Q3 opción A).
 *
 * Se renderiza en la columna de contenido del app-shell (nunca choca con el
 * sidebar `fixed`), no descartable, `role="status"` + CTA "Crear cuenta" →
 * `/login`. Tokens semánticos (tinte primario, mismo patrón que el aviso de
 * refresco fallido del shell) — dark mode lo resuelve el tema.
 * 
 * Mejoras de UX (25-dic-2026):
 * - Mejor jerarquía visual: título + descripción + acciones
 * - Link "Volver al inicio" además del CTA principal
 * - Texto más claro y accionable
 */
export function DemoBanner() {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];

  return (
    <div
      role="status"
      className="mb-4 rounded-lg border border-primary/30 bg-primary/5 p-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex-1 space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {t['demo.bannerTitle']}
          </h3>
          <p className="text-sm text-muted-foreground">
            {t['demo.banner']}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button 
            size="sm" 
            variant="ghost"
            className="h-11 min-h-11 shrink-0" 
            asChild
          >
            <Link href="/">{t['demo.backToHome']}</Link>
          </Button>
          <Button 
            size="sm" 
            className="h-11 min-h-11 shrink-0" 
            asChild
          >
            <Link href="/login">{t['demo.createAccount']}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}