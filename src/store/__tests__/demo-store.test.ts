import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T2.3 (ola 2, Q3 opción A) — guard de la demo en el store.
 *
 * Contrato:
 * - `startDemo` carga fixtures con **cero fetch**.
 * - `loadData` en demo carga fixtures (**cero fetch** — la demo nunca toca
 *   la red; el guard de `apiFetch` es la última línea).
 * - TODOS los mutadores en demo ⇒ `DemoModeError` + toast "solo lectura"
 *   (dedupe por id) + **0 escrituras** (estado intacto) + **0 fetch**.
 * - `exitDemo`/`resetStore` devuelven el store a su estado.
 *
 * Control (no-demo): los mismos mutadores SÍ alcanzan la red — prueba que el
 * guard es específico del modo demo y no un break general.
 *
 * `sonner` se mockea (toast en entorno Node + aserción del copy).
 */

const toastMock = vi.hoisted(() => ({
  info: vi.fn(),
  dismiss: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMock }));

import { DemoModeError, useFinZenStore } from '@/store/finzen-store';

const fetchMock = vi.hoisted(() => vi.fn());

function snapshot() {
  const s = useFinZenStore.getState();
  return {
    transactions: s.transactions.length,
    accounts: s.accounts.length,
    categories: s.categories.length,
    budgetItems: s.budget?.items.length ?? 0,
    demoMode: s.demoMode,
  };
}

/** Mutadores con un payload válido cada uno (el guard debe saltar ANTES). */
const mutatorAttempts: Array<{ name: string; run: () => Promise<unknown> }> = [
  {
    name: 'addTransaction',
    run: () =>
      useFinZenStore.getState().addTransaction({
        type: 'expense',
        amount: 10,
        currency: 'DOP',
        fromAccountId: 'demo-acc-dop',
        toAccountId: 'x_demo-cat-food',
        categoryId: 'demo-cat-food',
        occurredOn: '2026-12-01T12:00:00.000Z',
      }),
  },
  {
    name: 'updateTransaction',
    run: () =>
      useFinZenStore
        .getState()
        .updateTransaction('demo-tx-01', { amount: 999 }),
  },
  {
    name: 'deleteTransaction',
    run: () => useFinZenStore.getState().deleteTransaction('demo-tx-01'),
  },
  {
    name: 'addAccount',
    run: () =>
      useFinZenStore.getState().addAccount({
        name: 'Cuenta fantasma',
        currency: 'DOP',
      }),
  },
  {
    name: 'updateAccount',
    run: () =>
      useFinZenStore.getState().updateAccount('demo-acc-dop', { currentBalance: 0 }),
  },
  {
    name: 'deleteAccount',
    run: () => useFinZenStore.getState().deleteAccount('demo-acc-dop'),
  },
  {
    name: 'addBudgetItem',
    run: () =>
      useFinZenStore
        .getState()
        .addBudgetItem({ categoryId: 'demo-cat-food', plannedAmount: 1 }),
  },
  {
    name: 'updateBudgetItem',
    run: () =>
      useFinZenStore
        .getState()
        .updateBudgetItem('demo-budget', 'demo-budget-item-food', {
          plannedAmount: 1,
        }),
  },
  {
    name: 'deleteBudgetItem',
    run: () =>
      useFinZenStore.getState().deleteBudgetItem('demo-budget-item-food'),
  },
  {
    name: 'addCategory',
    run: () =>
      useFinZenStore.getState().addCategory({ name: 'Categoría fantasma' }),
  },
  {
    name: 'updateCategory',
    run: () =>
      useFinZenStore.getState().updateCategory('demo-cat-food', { name: 'Hackeada' }),
  },
  {
    name: 'deleteCategory',
    run: () => useFinZenStore.getState().deleteCategory('demo-cat-food'),
  },
  {
    name: 'updatePreferences',
    run: () => useFinZenStore.getState().updatePreferences({ baseCurrency: 'EUR' }),
  },
  {
    name: 'issueImportBatchUndoReceipt',
    run: () =>
      useFinZenStore
        .getState()
        .issueImportBatchUndoReceipt({ batchId: 'demo', transactions: [] }),
  },
];

beforeEach(() => {
  useFinZenStore.getState().resetStore();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  );
  vi.stubGlobal('fetch', fetchMock);
  toastMock.info.mockClear();
  toastMock.dismiss.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('demo-store — entrada y carga', () => {
  it('startDemo carga fixtures con cero fetch', () => {
    useFinZenStore.getState().startDemo();

    const state = useFinZenStore.getState();
    expect(state.demoMode).toBe(true);
    expect(state.hasLoaded).toBe(true);
    expect(state.loading).toBe(false);
    expect(state.transactions.length).toBeGreaterThan(0);
    expect(state.accounts).toHaveLength(2);
    expect(state.categories).toHaveLength(8);
    expect(state.budget).not.toBeNull();
    // Cero red: la demo nunca toca la red.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loadData en demo reload fixtures con cero fetch', async () => {
    useFinZenStore.getState().startDemo();
    fetchMock.mockClear();

    const ok = await useFinZenStore.getState().loadData();

    expect(ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useFinZenStore.getState().transactions.length).toBeGreaterThan(0);
  });

  it('startDemo es idempotente', () => {
    useFinZenStore.getState().startDemo();
    const first = useFinZenStore.getState().transactions;
    useFinZenStore.getState().startDemo();
    expect(useFinZenStore.getState().transactions).toBe(first);
  });
});

describe('demo-store — mutadores bloqueados (0 escrituras, 0 fetch)', () => {
  it.each(mutatorAttempts)(
    '$name ⇒ DemoModeError + toast + estado intacto + 0 fetch',
    async (attempt) => {
      useFinZenStore.getState().startDemo();
      fetchMock.mockClear();
      const before = snapshot();

      await expect(attempt.run()).rejects.toThrow(DemoModeError);

      // Estado intacto: ninguna escritura local.
      expect(snapshot()).toEqual(before);
      // Cero red.
      expect(fetchMock).not.toHaveBeenCalled();
      // Toast "solo lectura" (copy localizado, dedupe por id).
      expect(toastMock.info).toHaveBeenCalled();
      const calls = toastMock.info.mock.calls;
      const lastCall = calls[calls.length - 1];
      expect(typeof lastCall?.[0]).toBe('string');
      expect((lastCall?.[0] as string).length).toBeGreaterThan(0);
      expect(lastCall?.[1]).toMatchObject({ id: 'demo-readonly' });
    }
  );
});

describe('demo-store — salida', () => {
  it('exitDemo limpia el estado y vuelve a loading', () => {
    useFinZenStore.getState().startDemo();
    useFinZenStore.getState().exitDemo();

    const state = useFinZenStore.getState();
    expect(state.demoMode).toBe(false);
    expect(state.transactions).toHaveLength(0);
    expect(state.accounts).toHaveLength(0);
    expect(state.categories).toHaveLength(0);
    expect(state.budget).toBeNull();
    expect(state.hasLoaded).toBe(false);
    expect(state.loading).toBe(true);
  });

  it('resetStore también sale del modo demo (belt-and-suspenders del logout)', () => {
    useFinZenStore.getState().startDemo();
    useFinZenStore.getState().resetStore();
    expect(useFinZenStore.getState().demoMode).toBe(false);
  });

  it('CONTROL (no-demo): los mutadores SÍ alcanzan la red — el guard es del modo demo', async () => {
    // Sin startDemo: addTransaction llega a fetch (el mock responde 200 {}).
    await useFinZenStore
      .getState()
      .addTransaction({
        type: 'expense',
        amount: 10,
        currency: 'DOP',
        fromAccountId: 'acc-real',
        toAccountId: 'x_cat-real',
        categoryId: 'cat-real',
        occurredOn: '2026-12-01T12:00:00.000Z',
      })
      .catch(() => undefined);

    expect(fetchMock).toHaveBeenCalled();
    expect(useFinZenStore.getState().demoMode).toBe(false);
  });
});