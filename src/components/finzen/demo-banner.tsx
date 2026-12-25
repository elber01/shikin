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
 */
export function DemoBanner() {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];

  return (
    <div
      role="status"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="text-sm text-foreground">{t['demo.banner']}</p>
      <Button size="sm" className="h-11 min-h-11 shrink-0" asChild>
        <Link href="/login">{t['demo.createAccount']}</Link>
      </Button>
    </div>
  );
}