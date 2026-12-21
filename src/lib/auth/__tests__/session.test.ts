import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const state = vi.hoisted(() => ({
  events: [] as string[],
  session: null as { user: { id: string } } | null,
  ensureError: null as Error | null,
  accounts: [] as Array<Record<string, unknown>>,
}));

vi.mock('next-auth', () => ({
  getServerSession: async () => {
    state.events.push('session');
    return state.session;
  },
}));

vi.mock('@/lib/auth/auth-options', () => ({ authOptions: {} }));

vi.mock('@/lib/db', () => ({
  ensureDb: async () => {
    state.events.push('ensureDb');
    if (state.ensureError) throw state.ensureError;
  },
  db: {
    account: {
      findMany: async () => {
        state.events.push('prisma');
        return state.accounts;
      },
    },
  },
}));

const { getSessionUserId } = await import('@/lib/auth/session');
const { GET: getAccounts } = await import('@/app/api/accounts/route');

const INTERNAL_SESSION_ROUTES = [
  'accounts/route.ts',
  'accounts/[id]/route.ts',
  'transactions/route.ts',
  'transactions/[id]/route.ts',
  'categories/route.ts',
  'categories/[id]/route.ts',
  'budgets/route.ts',
  'budgets/[budgetId]/items/route.ts',
  'budgets/[budgetId]/items/[itemId]/route.ts',
  'me/route.ts',
  'api-keys/route.ts',
  'api-keys/[id]/route.ts',
  'restore/route.ts',
  'undo/route.ts',
  'undo/import-batch-receipt/route.ts',
] as const;

describe('infraestructura de sesión interna (B2a/A2)', () => {
  beforeEach(() => {
    state.events = [];
    state.session = { user: { id: 'user-session-test' } };
    state.ensureError = null;
    state.accounts = [];
  });

  it('sin sesión devuelve null sin inicializar ni tocar datos', async () => {
    state.session = null;

    await expect(getSessionUserId()).resolves.toBeNull();
    expect(state.events).toEqual(['session']);
  });

  it('con sesión ejecuta ensureDb antes de devolver el userId', async () => {
    await expect(getSessionUserId()).resolves.toBe('user-session-test');
    expect(state.events).toEqual(['session', 'ensureDb']);
  });

  it('propaga un fallo de ensureDb en lugar de permitir acceso a datos', async () => {
    state.ensureError = new Error('synthetic DB bootstrap failure');

    await expect(getSessionUserId()).rejects.toBe(state.ensureError);
    expect(state.events).toEqual(['session', 'ensureDb']);
  });

  it('las 15 rutas internas objetivo usan el helper y no duplican auth', () => {
    const apiRoot = resolve(process.cwd(), 'src', 'app', 'api');

    for (const relativePath of INTERNAL_SESSION_ROUTES) {
      const source = readFileSync(resolve(apiRoot, relativePath), 'utf8');
      expect(source, relativePath).toContain("import { getSessionUserId } from '@/lib/auth/session'");
      expect(source, relativePath).not.toContain('getServerSession');
      expect(source, relativePath).not.toContain('authOptions');
    }
  });

  it('una ruta real ejecuta sesión → ensureDb → Prisma y conserva su éxito', async () => {
    state.accounts = [{ id: 'account-session-test', userId: 'user-session-test' }];

    const response = await getAccounts();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(state.accounts);
    expect(state.events).toEqual(['session', 'ensureDb', 'prisma']);
  });

  it('el 401 histórico de la ruta queda intacto y no toca Prisma', async () => {
    state.session = null;

    const response = await getAccounts();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' });
    expect(state.events).toEqual(['session']);
  });
});
