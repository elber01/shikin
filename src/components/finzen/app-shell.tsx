'use client';

import { useEffect } from 'react';
import type { ComponentType } from 'react';
import { useFinZenStore } from '@/store/finzen-store';
import { Sidebar } from './sidebar';
import { BottomTabBar, MobileTopBar } from './bottom-tab-bar';
import { AddTransactionSheet } from './add-transaction-sheet';
import { DashboardView } from './dashboard-view';
import { TransactionsView } from './transactions-view';
import { AccountsView } from './accounts-view';
import { BudgetsView } from './budgets-view';
import { ReportsView } from './reports-view';
import { ImportView } from './import-view';
import { SettingsView } from './settings-view';
import { RecurringView } from './recurring-view';
import { ViewTransition } from './view-transition';
import { ViewRouteSync } from './view-route-sync';
import { CommandPalette } from './command-palette';
import { ShortcutsDialog } from './shortcuts-dialog';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { cn } from '@/lib/utils';
import { Loader2 } from 'lucide-react';
import { translations } from '@/lib/finzen/i18n';
import type { ViewKey } from '@/lib/finzen/views';
import { ViewErrorBoundary } from '@/components/finzen/view-error-boundary';
import { DemoBanner } from '@/components/finzen/demo-banner';

// `Record<ViewKey, …>` → `tsc` falla si falta una vista (anti-drift 10-U2).
const VIEWS: Record<ViewKey, ComponentType> = {
  dashboard: DashboardView,
  transactions: TransactionsView,
  accounts: AccountsView,
  budgets: BudgetsView,
  reports: ReportsView,
  import: ImportView,
  settings: SettingsView,
  recurring: RecurringView,
};

export function AppShell() {
  const {
    activeView,
    sidebarCollapsed,
    loadData,
    loading,
    hasLoaded,
    loadError,
    locale,
    // T2.3: en la demo en vivo (/demo) el banner persistente vive en la
    // columna de contenido (nunca choca con el sidebar fixed).
    demoMode,
  } = useFinZenStore();
  const t = translations[locale];

  // Atajos globales — se activan UNA sola vez (no en cada vista).
  useGlobalShortcuts();

  // Load data from API on mount
  useEffect(() => {
    loadData();
  }, [loadData]);

  // Antes del primer éxito nunca se presenta una colección vacía como si
  // fuera el estado financiero real del usuario.
  if (!hasLoaded) {
    if (loadError === 'load_failed') {
      return (
        <div className="min-h-screen bg-background text-foreground flex items-center justify-center px-4">
          <div
            className="w-full max-w-md rounded-xl border border-border bg-surface p-6 text-center"
            role="alert"
          >
            <h1 className="text-xl font-semibold">{t['load.failedTitle']}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{t['load.failedBody']}</p>
            <button
              type="button"
              onClick={() => void loadData()}
              className="mt-6 h-11 min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {t['common.retry']}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        className="min-h-screen flex items-center justify-center"
        role="status"
        aria-label={t['a11y.loadingPanel']}
        aria-busy={loading}
      >
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const ActiveView = VIEWS[activeView];

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Deep-link: la URL (?view=…) y el store (activeView) quedan sincronizados. */}
      <ViewRouteSync />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-md focus:bg-primary focus:text-primary-foreground focus:text-sm focus:font-medium focus:shadow-lg"
      >
        {t['a11y.skipToContent']}
      </a>

      <Sidebar />

      <MobileTopBar />

      <main
        id="main-content"
        className={cn(
          'min-h-screen pb-24 lg:pb-0',
          'lg:pl-[256px]',
          sidebarCollapsed && 'lg:pl-16'
        )}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6">
          {demoMode && <DemoBanner />}
          {loadError === 'load_failed' && (
            <div
              role="alert"
              className="mb-4 flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-sm text-muted-foreground">{t['load.refreshFailed']}</p>
              <button
                type="button"
                onClick={() => void loadData()}
                className="h-11 min-h-11 shrink-0 rounded-md border border-border px-4 text-sm font-medium transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {t['common.retry']}
              </button>
            </div>
          )}
          <ViewErrorBoundary key={activeView}>
            <ViewTransition key={activeView}>
              <ActiveView />
            </ViewTransition>
          </ViewErrorBoundary>
        </div>
      </main>

      <BottomTabBar />
      <AddTransactionSheet />
      <CommandPalette />
      <ShortcutsDialog />
    </div>
  );
}
