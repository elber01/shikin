import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFinZenStore, type UserPreferences } from '@/store/finzen-store';

const ME = {
  preferredLang: 'es',
  baseCurrency: 'USD',
  theme: 'system',
};

const ACCOUNT = {
  id: 'acc-1',
  userId: 'user-1',
  name: 'Cuenta corriente',
  accountType: 'asset',
  subType: 'checking',
  currency: 'DOP',
  currentBalance: 1247.02,
  institution: null,
  lastFour: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
};

const CATEGORY = {
  id: 'cat-1',
  userId: 'user-1',
  name: 'Food',
  nameEs: 'Comida',
  nameEn: 'Food',
  icon: '🍔',
  color: 'cat-3',
  direction: 'expense',
  isSystem: false,
  sortOrder: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
};

const TRANSACTION = {
  id: 'tx-1',
  userId: 'user-1',
  type: 'expense',
  amount: 300,
  currency: 'USD',
  fromAccountId: 'acc-1',
  toAccountId: 'x_cat-1',
  categoryId: 'cat-1',
  category: null,
  description: 'Comida',
  occurredOn: '2026-11-05T12:00:00.000Z',
  tags: 'manual',
  importSource: 'manual',
  createdAt: '2026-11-05T12:00:00.000Z',
  updatedAt: '2026-11-05T12:00:00.000Z',
};

const BUDGET = {
  id: 'budget-1',
  userId: 'user-1',
  name: 'Presupuesto',
  period: 'monthly',
  startDate: '2026-11-01T12:00:00.000Z',
  endDate: '2026-11-30T12:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  items: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Simula las lecturas internas de `loadData`; ninguna prueba toca una BD real.
 * Incluye las de la Ola 3: `/api/fx/rates` (best-effort), el conteo de
 * paginación y las de recurrencias (`/api/recurring` + el disparo del motor
 * `/api/recurring/run-due`, fire-and-forget tras la carga).
 */
function stubLoadFetch(options?: { populated?: boolean; failUrl?: string }) {
  const populated = options?.populated ?? false;
  const payloads: Record<string, unknown> = {
    '/api/accounts': populated ? [ACCOUNT] : [],
    '/api/transactions': populated ? [TRANSACTION] : [],
    '/api/transactions/count': { count: populated ? 1 : 0 },
    '/api/categories': populated ? [CATEGORY] : [],
    '/api/budgets': populated ? [BUDGET] : [],
    '/api/me': ME,
    // Ola 3 · F6 — recurrencias: colección vacía + motor sin vencimientos.
    '/api/recurring': [],
    '/api/recurring/run-due': {
      success: true,
      created: 0,
      skipped: 0,
      rulesProcessed: 0,
      capped: 0,
    },
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === options?.failUrl) {
      return jsonResponse(
        { success: false, error: 'load_failed', message: 'Server text is not UI copy' },
        500
      );
    }
    const payload = payloads[url];
    if (payload === undefined) {
      return jsonResponse({ success: false, error: 'not_found' }, 404);
    }
    return jsonResponse(payload);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  useFinZenStore.getState().resetStore();
  useFinZenStore.setState({ locale: 'es', baseCurrency: 'USD', themePref: 'system' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('finzen-store — estado de carga A1', () => {
  it('un éxito con colecciones vacías marca hasLoaded y limpia el error de un reintento', async () => {
    useFinZenStore.setState({ loading: false, hasLoaded: false, loadError: 'load_failed' });
    stubLoadFetch();

    const pending = useFinZenStore.getState().loadData();
    expect(useFinZenStore.getState()).toMatchObject({
      loading: true,
      hasLoaded: false,
      loadError: null,
    });

    await expect(pending).resolves.toBe(true);
    expect(useFinZenStore.getState()).toMatchObject({
      loading: false,
      hasLoaded: true,
      loadError: null,
      accounts: [],
      transactions: [],
      categories: [],
      budget: null,
    });
  });

  it('un fallo antes del primer éxito conserva hasLoaded=false y expone load_failed', async () => {
    stubLoadFetch({ failUrl: '/api/accounts' });

    await expect(useFinZenStore.getState().loadData()).resolves.toBe(false);
    expect(useFinZenStore.getState()).toMatchObject({
      loading: false,
      hasLoaded: false,
      loadError: 'load_failed',
      accounts: [],
      transactions: [],
      categories: [],
      budget: null,
    });
  });

  it('un fallo de refresco conserva TODOS los datos previos y hasLoaded=true', async () => {
    stubLoadFetch({ populated: true });
    await expect(useFinZenStore.getState().loadData()).resolves.toBe(true);
    const previous = useFinZenStore.getState();
    const previousData = {
      accounts: previous.accounts,
      transactions: previous.transactions,
      categories: previous.categories,
      budget: previous.budget,
    };
    expect(previousData.accounts).toHaveLength(1);
    expect(previousData.transactions).toHaveLength(1);
    expect(previousData.categories).toHaveLength(1);
    expect(previousData.budget).not.toBeNull();

    stubLoadFetch({ populated: true, failUrl: '/api/transactions' });
    const pending = useFinZenStore.getState().loadData();
    expect(useFinZenStore.getState()).toMatchObject({
      loading: true,
      hasLoaded: true,
      loadError: null,
      ...previousData,
    });

    await expect(pending).resolves.toBe(false);
    const state = useFinZenStore.getState();
    expect(state).toMatchObject({
      loading: false,
      hasLoaded: true,
      loadError: 'load_failed',
    });
    // Identidad de referencia: el camino de error no proyecta ni reconstruye datos.
    expect(state.accounts).toBe(previousData.accounts);
    expect(state.transactions).toBe(previousData.transactions);
    expect(state.categories).toBe(previousData.categories);
    expect(state.budget).toBe(previousData.budget);
  });

  it('resetStore descarta los datos y vuelve al estado de carga inicial coherente', async () => {
    stubLoadFetch({ populated: true });
    await expect(useFinZenStore.getState().loadData()).resolves.toBe(true);
    useFinZenStore.setState({
      activeView: 'settings',
      addSheetOpen: true,
      editingTransactionId: 'tx-1',
      loadError: 'load_failed',
    });

    useFinZenStore.getState().resetStore();
    expect(useFinZenStore.getState()).toMatchObject({
      loading: true,
      hasLoaded: false,
      loadError: null,
      accounts: [],
      transactions: [],
      categories: [],
      budget: null,
      activeView: 'dashboard',
      addSheetOpen: false,
      editingTransactionId: null,
    });
  });
});

describe('finzen-store — persistencia de preferencias A1', () => {
  it('solo cambia idioma y moneda después de un PATCH exitoso', async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('/api/me');
      return new Promise<Response>((resolve) => {
        expect(init?.method).toBe('PATCH');
        resolveRequest = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const prefs: UserPreferences = { preferredLang: 'en', baseCurrency: 'EUR' };

    const pending = useFinZenStore.getState().updatePreferences(prefs);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(prefs));
    expect(useFinZenStore.getState()).toMatchObject({ locale: 'es', baseCurrency: 'USD' });

    resolveRequest?.(jsonResponse({ preferredLang: 'en', baseCurrency: 'EUR' }));
    await expect(pending).resolves.toBeUndefined();
    expect(useFinZenStore.getState()).toMatchObject({ locale: 'en', baseCurrency: 'EUR' });
  });

  it('un PATCH fallido conserva las preferencias anteriores y propaga el error', async () => {
    useFinZenStore.setState({ locale: 'en', baseCurrency: 'DOP' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { success: false, error: 'preference_write_failed', message: 'Raw server text' },
          500
        )
      )
    );

    await expect(
      useFinZenStore.getState().updatePreferences({ preferredLang: 'es', baseCurrency: 'EUR' })
    ).rejects.toMatchObject({ name: 'ApiError' });
    expect(useFinZenStore.getState()).toMatchObject({ locale: 'en', baseCurrency: 'DOP' });
  });
});
