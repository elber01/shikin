import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  userCount: vi.fn(),
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  apiKeyFindMany: vi.fn(),
  apiKeyCreate: vi.fn(),
  apiKeyUpdate: vi.fn(),
  apiKeyDelete: vi.fn(),
  apiKeyDeleteMany: vi.fn(),
  executeRawUnsafe: vi.fn(),
}));

const fsMock = vi.hoisted(() => ({
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(function PrismaClientMock() {
    return {
      user: {
        count: prismaMock.userCount,
        findUnique: prismaMock.userFindUnique,
        create: prismaMock.userCreate,
      },
      apiKey: {
        findMany: prismaMock.apiKeyFindMany,
        create: prismaMock.apiKeyCreate,
        update: prismaMock.apiKeyUpdate,
        delete: prismaMock.apiKeyDelete,
        deleteMany: prismaMock.apiKeyDeleteMany,
      },
      $executeRawUnsafe: prismaMock.executeRawUnsafe,
    };
  }),
}));

vi.mock('@prisma/adapter-libsql', () => ({
  PrismaLibSQL: vi.fn(function PrismaLibSQLMock() {
    return {};
  }),
}));

vi.mock('bcryptjs', () => ({
  default: { hash: async () => 'synthetic-password-hash' },
}));

// El bootstrap se prueba sin escribir ficheros reales ni leer seeds del repo.
vi.mock('fs', () => ({
  existsSync: fsMock.existsSync,
  readFileSync: fsMock.readFileSync,
  writeFileSync: fsMock.writeFileSync,
  mkdirSync: fsMock.mkdirSync,
}));

interface DbGlobalState {
  prisma?: unknown;
  __finzenDbInitialized?: boolean;
  __finzenDbInitPromise?: Promise<void>;
}

const dbGlobals = globalThis as unknown as DbGlobalState;
const originalNodeEnv = process.env.NODE_ENV;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalEphemeralOptIn = process.env.FINZEN_ALLOW_EPHEMERAL_DB;

function setNodeEnv(value: string): void {
  Reflect.set(process.env, 'NODE_ENV', value);
}

function resetDbGlobals(): void {
  delete dbGlobals.prisma;
  delete dbGlobals.__finzenDbInitialized;
  delete dbGlobals.__finzenDbInitPromise;
}

async function loadDbModule(): Promise<typeof import('@/lib/db')> {
  return import('@/lib/db');
}

describe('ciclo de vida de BD (B2a/A2)', () => {
  beforeEach(() => {
    vi.resetModules();
    resetDbGlobals();

    for (const mock of Object.values(prismaMock)) mock.mockReset();
    for (const mock of Object.values(fsMock)) mock.mockReset();

    prismaMock.userCount.mockResolvedValue(1);
    prismaMock.userFindUnique.mockResolvedValue({ id: 'local-user' });
    prismaMock.userCreate.mockResolvedValue({ id: 'created-local-user' });
    prismaMock.apiKeyFindMany.mockResolvedValue([
      { id: 'local-key', name: 'Production demo key', keyPrefix: 'fz_test...', isActive: true },
    ]);
    prismaMock.apiKeyCreate.mockResolvedValue({ id: 'created-local-key' });
    prismaMock.executeRawUnsafe.mockResolvedValue(0);

    fsMock.existsSync.mockReturnValue(false);
    fsMock.readFileSync.mockImplementation(() => {
      throw new Error('Unexpected file read in isolated db test');
    });
    fsMock.writeFileSync.mockReturnValue(undefined);
    fsMock.mkdirSync.mockReturnValue(undefined);

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDbGlobals();
    if (originalNodeEnv === undefined) {
      Reflect.deleteProperty(process.env, 'NODE_ENV');
    } else {
      setNodeEnv(originalNodeEnv);
    }
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    if (originalEphemeralOptIn === undefined) {
      delete process.env.FINZEN_ALLOW_EPHEMERAL_DB;
    } else {
      process.env.FINZEN_ALLOW_EPHEMERAL_DB = originalEphemeralOptIn;
    }
  });

  it('health check fallido no marca inicializado, no escribe y reintenta con log saneado', async () => {
    setNodeEnv('production');
    process.env.DATABASE_URL = 'libsql://unit-test.invalid/?authToken=secret-token-never-log';
    delete process.env.FINZEN_ALLOW_EPHEMERAL_DB;
    prismaMock.userCount.mockRejectedValueOnce(
      new Error('SQLITE_ERROR: secret-token-never-log raw SQL must not be logged')
    );

    const { ensureDb } = await loadDbModule();

    await expect(ensureDb()).rejects.toThrow('[finzen] Database initialization failed');
    expect(dbGlobals.__finzenDbInitialized).toBe(false);
    expect(prismaMock.userCreate).not.toHaveBeenCalled();
    expect(prismaMock.apiKeyCreate).not.toHaveBeenCalled();
    expect(prismaMock.executeRawUnsafe).not.toHaveBeenCalled();

    const errorLog = vi.mocked(console.error).mock.calls.flat().map(String).join(' ');
    expect(errorLog).toContain('DB initialization/health check failed');
    expect(errorLog).not.toContain('secret-token-never-log');
    expect(errorLog).not.toContain('SQLITE_ERROR');
    expect(errorLog).not.toContain('raw SQL');

    prismaMock.userCount.mockResolvedValueOnce(2);
    await expect(ensureDb()).resolves.toBeUndefined();
    expect(dbGlobals.__finzenDbInitialized).toBe(true);
    expect(prismaMock.userCount).toHaveBeenCalledTimes(2);

    await ensureDb();
    expect(prismaMock.userCount).toHaveBeenCalledTimes(2);
  });

  it('memoiza una inicialización concurrente exitosa', async () => {
    setNodeEnv('production');
    process.env.DATABASE_URL = 'libsql://unit-test.invalid/';
    delete process.env.FINZEN_ALLOW_EPHEMERAL_DB;

    let resolveHealth: ((count: number) => void) | undefined;
    prismaMock.userCount.mockImplementationOnce(
      () => new Promise<number>((resolve) => { resolveHealth = resolve; })
    );
    const { ensureDb } = await loadDbModule();

    const first = ensureDb();
    const concurrent = ensureDb();
    expect(prismaMock.userCount).toHaveBeenCalledTimes(1);

    resolveHealth?.(1);
    await expect(Promise.all([first, concurrent])).resolves.toEqual([undefined, undefined]);
    expect(dbGlobals.__finzenDbInitialized).toBe(true);
    expect(dbGlobals.__finzenDbInitPromise).toBeUndefined();
  });

  it('comparte el fallo en curso y limpia la promesa para el siguiente intento', async () => {
    setNodeEnv('production');
    process.env.DATABASE_URL = 'libsql://unit-test.invalid/';
    delete process.env.FINZEN_ALLOW_EPHEMERAL_DB;

    let rejectHealth: ((error: Error) => void) | undefined;
    prismaMock.userCount
      .mockImplementationOnce(
        () => new Promise<number>((_resolve, reject) => { rejectHealth = reject; })
      )
      .mockResolvedValueOnce(1);
    const { ensureDb } = await loadDbModule();

    const first = ensureDb().catch((error: unknown) => error);
    const concurrent = ensureDb().catch((error: unknown) => error);
    expect(prismaMock.userCount).toHaveBeenCalledTimes(1);

    rejectHealth?.(new Error('synthetic health failure'));
    expect(await first).toBeInstanceOf(Error);
    expect(await concurrent).toBeInstanceOf(Error);
    expect(dbGlobals.__finzenDbInitialized).toBe(false);
    expect(dbGlobals.__finzenDbInitPromise).toBeUndefined();

    await expect(ensureDb()).resolves.toBeUndefined();
    expect(prismaMock.userCount).toHaveBeenCalledTimes(2);
    expect(dbGlobals.__finzenDbInitialized).toBe(true);
  });

  it('producción sin libsql no sirve salvo opt-in y nunca autocrea usuario/key', async () => {
    setNodeEnv('production');
    process.env.DATABASE_URL = 'file:synthetic-production-test.db';
    delete process.env.FINZEN_ALLOW_EPHEMERAL_DB;
    const { ensureDb } = await loadDbModule();

    await expect(ensureDb()).rejects.toThrow('PRODUCCIÓN SIN DB HOSTED');
    expect(prismaMock.userCount).not.toHaveBeenCalled();
    expect(dbGlobals.__finzenDbInitialized).toBeUndefined();

    process.env.FINZEN_ALLOW_EPHEMERAL_DB = '1';
    await expect(ensureDb()).resolves.toBeUndefined();

    expect(prismaMock.userCount).toHaveBeenCalledTimes(1);
    expect(prismaMock.userFindUnique).not.toHaveBeenCalled();
    expect(prismaMock.userCreate).not.toHaveBeenCalled();
    expect(prismaMock.apiKeyFindMany).not.toHaveBeenCalled();
    expect(prismaMock.apiKeyCreate).not.toHaveBeenCalled();
    expect(prismaMock.apiKeyUpdate).not.toHaveBeenCalled();
    expect(prismaMock.apiKeyDelete).not.toHaveBeenCalled();
    expect(prismaMock.apiKeyDeleteMany).not.toHaveBeenCalled();
    expect(dbGlobals.__finzenDbInitialized).toBe(true);
  });

  it('conserva el seed local fuera de producción sin loguear la key cruda', async () => {
    setNodeEnv('development');
    process.env.DATABASE_URL = 'file:synthetic-development-test.db';
    delete process.env.FINZEN_ALLOW_EPHEMERAL_DB;
    prismaMock.userFindUnique.mockResolvedValueOnce(null);
    prismaMock.apiKeyFindMany.mockResolvedValueOnce([]);
    const { ensureDb } = await loadDbModule();

    await expect(ensureDb()).resolves.toBeUndefined();

    expect(prismaMock.userCreate).toHaveBeenCalledTimes(1);
    expect(prismaMock.apiKeyCreate).toHaveBeenCalledTimes(1);
    const logs = [
      ...vi.mocked(console.log).mock.calls,
      ...vi.mocked(console.warn).mock.calls,
      ...vi.mocked(console.error).mock.calls,
    ].flat().map(String).join(' ');
    expect(logs).not.toContain('fz_prod_demo_');
    expect(dbGlobals.__finzenDbInitialized).toBe(true);
  });
});
