'use client';

import { Suspense, useEffect } from 'react';
import { useFinZenStore } from '@/store/finzen-store';
import { AppShell } from '@/components/finzen/app-shell';
import { translations } from '@/lib/finzen/i18n';
import { Loader2 } from 'lucide-react';

/**
 * `/demo` — demo en vivo sin login (T2.3, ola 2 — Q3 opción A del dueño:
 * fixtures EN CLIENTE, escrituras bloqueadas, cero servidor).
 *
 * El shell es el real (`AppShell`): vistas, deep-links `?view=` (la base de
 * navegación pasa por `usePathname` → nunca abandona `/demo`), dark/light y
 * teclado funcionan igual — pero TODA escritura está bloqueada
 * (`assertNotDemoMode` en el store: toast "La demo es de solo lectura" +
 * `DemoModeError`) y la red cero (guard en `apiFetch`). El banner
 * persistente ("Modo demo… + Crear cuenta") lo renderiza el shell en modo
 * demo (columna de contenido).
 *
 * Salir: abandonar `/demo` (CTA del banner, atrás, link) desmonta esta
 * página y `exitDemo()` devuelve el store a su estado — la demo nunca arrastra
 * fixtures a la app real. Recargar/cerrar la pestaña reinicia la demo por
 * diseño (estado efímero en memoria).
 */
export default function DemoPage() {
  const demoMode = useFinZenStore((s) => s.demoMode);
  const locale = useFinZenStore((s) => s.locale);
  const startDemo = useFinZenStore((s) => s.startDemo);
  const exitDemo = useFinZenStore((s) => s.exitDemo);
  const t = translations[locale];

  useEffect(() => {
    if (!useFinZenStore.getState().demoMode) {
      startDemo();
    }
    // Cleanup: al abandonar /demo se sale del modo demo (el store no conserva
    // datos de demo para la app real).
    return () => {
      useFinZenStore.getState().exitDemo();
    };
  }, [startDemo, exitDemo]);

  if (!demoMode) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        role="status"
        aria-label={t['demo.loading']}
      >
        <Loader2 className="w-8 h-8 animate-spin text-primary" aria-hidden="true" />
      </div>
    );
  }

  return (
    // AppShell usa useSearchParams (deep-link ?view=): necesita el límite
    // <Suspense> (misma restricción que la ruta `/` — convención 10-U2).
    <Suspense fallback={null}>
      <AppShell />
    </Suspense>
  );
}