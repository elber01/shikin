'use client';

import { useMemo } from 'react';
import { useFinZenStore } from '@/store/finzen-store';
import { computeAlerts, type Alert } from '@/lib/finzen/alerts';

export type { Alert } from '@/lib/finzen/alerts';

/**
 * Hook that computes the 5 alert rules from loaded transactions.
 *
 * DELGADO POR DISEÑO (Fase 1): la lógica de las reglas vive UNA sola vez en
 * el motor puro `src/lib/finzen/alerts.ts`, que consume también el servidor
 * (`src/lib/services/alerts-service.ts`). Este hook solo mapea el store →
 * `AlertEngineInput` → `computeAlerts`.
 *
 * La salida visible (ids, tipos, severidades, títulos y mensajes) es
 * IDÉNTICA a la del motor histórico que vivía aquí (contrato visible).
 */
export function useAlerts(): Alert[] {
  const { transactions, budget, accounts, baseCurrency, categories } = useFinZenStore();

  return useMemo(() => {
    return computeAlerts({
      transactions,
      budget,
      categories,
      baseCurrency,
      referenceDate: new Date(),
    });
  }, [transactions, budget, accounts, baseCurrency, categories]);
}
