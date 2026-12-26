import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

/**
 * Incremento C1 — migración del piloto Telegram contra SQLite TEMPORALES.
 *
 * Ejercita el script REAL (`scripts/migrate-telegram-agent.ts`) como proceso
 * `bun`, con una `DATABASE_URL` de prueba explícita por test y `cwd` temporal
 * (los manifests caen en el temporal, nunca en el repo). Garantías de
 * aislamiento (AGENTS.md §5): ni `db/custom.db` ni Turso son alcanzables.
 *
 * Cubierto:
 * - dry-run (por defecto) NO altera la BD.
 * - --apply crea las 4 tablas + 12 índices, es idempotente y no toca datos.
 * - --verify detecta objetos faltantes (exit 1) y confirma el estado OK.
 * - --rollback elimina SOLO objetos nuevos y vacíos; nunca tablas viejas ni
 *   con datos.
 * - El gate `libsql://` aborta ANTES de conectar sin `--allow-production` y
 *   la salida jamás contiene el token.
 */

const SCRIPT_PATH = resolve(process.cwd(), 'scripts', 'migrate-telegram-agent.ts');
const SCHEMA_SQL_PATH = resolve(process.cwd(), 'db', 'schema.sql');

/**
 * Resuelve el binario REAL de bun (no los shims `.cmd`/`.ps1` de npm, que
 * `spawnSync` no puede ejecutar sin shell). Cubre la instalación estándar
 * (`~/.bun/bin`), la global de npm (`%APPDATA%/npm/node_modules/bun/bin`) y
 * el PATH. `bun run verify` garantiza que bun existe en el entorno.
 */
function resolveBunBinary(): string {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates: string[] = [];
  const bunInstall = process.env.BUN_INSTALL;
  if (bunInstall) candidates.push(join(bunInstall, 'bin', exe));
  const appData = process.env.APPDATA;
  if (appData) candidates.push(join(appData, 'npm', 'node_modules', 'bun', 'bin', exe));
  const userProfile = process.env.USERPROFILE ?? process.env.HOME;
  if (userProfile) candidates.push(join(userProfile, '.bun', 'bin', exe));
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir) candidates.push(join(dir, exe));
  }
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(
      'bun no está disponible para los tests de migración: `bun run verify` lo requiere.'
    );
  }
  return found;
}

const BUN = resolveBunBinary();

/** Las 4 tablas nuevas (orden de dependencia de FK: padres primero). */
const TG_TABLES = [
  'TelegramConnection',
  'TelegramLinkCode',
  'TelegramUpdate',
  'TelegramDraft',
] as const;

/** Índices espejo de `prisma/schema.prisma` (4 unique `_key` + 8 de consulta/purga). */
const TG_INDEXES = [
  'TelegramConnection_chatId_key',
  'TelegramConnection_userId_status_idx',
  'TelegramLinkCode_codeHash_key',
  'TelegramLinkCode_userId_idx',
  'TelegramLinkCode_expiresAt_idx',
  'TelegramUpdate_telegramUpdateId_key',
  'TelegramUpdate_callbackId_key',
  'TelegramUpdate_connectionId_idx',
  'TelegramUpdate_receivedAt_idx',
  'TelegramDraft_transactionId_key',
  'TelegramDraft_userId_status_idx',
  'TelegramDraft_confirmBy_idx',
];

/** Columnas exactas por tabla nueva (espejo del schema — detecta drift del DDL). */
const TG_COLUMNS: Record<(typeof TG_TABLES)[number], string[]> = {
  TelegramConnection: [
    'id:TEXT',
    'userId:TEXT',
    'chatId:TEXT',
    'status:TEXT',
    'linkedAt:DATETIME',
    'revokedAt:DATETIME',
  ],
  TelegramLinkCode: [
    'id:TEXT',
    'userId:TEXT',
    'codeHash:TEXT',
    'expiresAt:DATETIME',
    'usedAt:DATETIME',
    'revokedAt:DATETIME',
  ],
  TelegramUpdate: [
    'id:TEXT',
    'connectionId:TEXT',
    'telegramUpdateId:BIGINT',
    'kind:TEXT',
    'callbackId:TEXT',
    'body:TEXT',
    'status:TEXT',
    'ignoreReason:TEXT',
    'receivedAt:DATETIME',
  ],
  TelegramDraft: [
    'id:TEXT',
    'userId:TEXT',
    'connectionId:TEXT',
    'updateId:TEXT',
    'status:TEXT',
    'payload:TEXT',
    'confirmBy:DATETIME',
    'confirmedAt:DATETIME',
    'transactionId:TEXT',
  ],
};

/** Los 9 modelos preexistentes (deben quedar intactos durante todo el ciclo). */
const LEGACY_TABLES = [
  'Account',
  'ApiKey',
  'Budget',
  'BudgetItem',
  'Category',
  'RateLimitBucket',
  'Session',
  'Transaction',
  'User',
];

/**
 * Tablas NO Telegram: las 9 originales + `PasswordResetToken` (Ola 2 · Paso 3,
 * añadida DESPUÉS del incremento C1) + las 3 de la Ola 3 (`FxRateSnapshot`,
 * `RecurringRule`, `RecurringRun`, añadidas DESPUÉS del incremento C1). Son
 * ortogonales a la migración del piloto (no las tocó y no las toca), así que
 * también viven en el fixture pre-migración — el fixture se construye de
 * `db/schema.sql` menos las 4 tablas del piloto.
 */
const NON_TG_TABLES = [
  ...LEGACY_TABLES,
  'PasswordResetToken',
  'FxRateSnapshot',
  'RecurringRule',
  'RecurringRun',
];

// ─────────────────────────────────────────────────────────────────────────────
// Fixture: BD temporal en estado PRE-migración (tablas no-Telegram) + cwd
// ─────────────────────────────────────────────────────────────────────────────

interface Fixture {
  workDir: string;
  dbPath: string;
  dbUrl: string;
  userId: string;
}

let fixtureSeq = 0;
const fixtures: Fixture[] = [];

/** Divide el DDL en sentencias ejecutables (SQLite: una por `;`). */
function splitStatements(ddl: string): string[] {
  return ddl
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function withClient<T>(dbUrl: string, fn: (client: PrismaClient) => Promise<T>): Promise<T> {
  const client = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    return await fn(client);
  } finally {
    // Windows: liberar el lock del fichero ANTES de cualquier spawn del script.
    await client.$disconnect();
  }
}

/**
 * Crea un SQLite temporal con las tablas no-Telegram (el DDL versionado de
 * `db/schema.sql` menos las 4 tablas del piloto: las 9 originales +
 * `PasswordResetToken`, ortogonal a esta migración) y una fila real en
 * `User` que debe sobrevivir a apply y rollback.
 */
async function createPreMigrationFixture(): Promise<Fixture> {
  fixtureSeq += 1;
  const workDir = mkdtempSync(join(tmpdir(), `shikin-tg-mig-${fixtureSeq}-`));
  const dbPath = join(workDir, 'pre-migration.db');
  const dbUrl = `file:${dbPath}`;
  const userId = `user-mig-${fixtureSeq}`;

  const ddl = readFileSync(SCHEMA_SQL_PATH, 'utf8');
  await withClient(dbUrl, async (client) => {
    for (const statement of splitStatements(ddl)) {
      await client.$executeRawUnsafe(statement);
    }
    // Estado PRE-migración: fuera las 4 tablas nuevas (hijos primero).
    for (const table of [...TG_TABLES].reverse()) {
      await client.$executeRawUnsafe(`DROP TABLE IF EXISTS "${table}"`);
    }
    await client.user.create({
      data: {
        id: userId,
        email: `tg-mig-${fixtureSeq}@example.invalid`,
        passwordHash: 'not-a-real-hash',
      },
    });
  });

  const fixture: Fixture = { workDir, dbPath, dbUrl, userId };
  fixtures.push(fixture);
  return fixture;
}

// ─────────────────────────────────────────────────────────────────────────────
// Inspección de estado (cliente efímero por llamada)
// ─────────────────────────────────────────────────────────────────────────────

async function sqliteTables(dbUrl: string): Promise<string[]> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    );
    return rows.map((row) => row.name).sort();
  });
}

async function telegramIndexes(dbUrl: string): Promise<string[]> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'Telegram%' ORDER BY name"
    );
    return rows.map((row) => row.name).sort();
  });
}

async function tableColumns(dbUrl: string, table: string): Promise<string[]> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ name: string; type: string }>>(
      'SELECT "name", "type" FROM pragma_table_info(?) ORDER BY "cid"',
      table
    );
    return rows.map((row) => `${row.name}:${row.type}`).sort();
  });
}

async function countRows(dbUrl: string, table: string): Promise<number> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT COUNT(*) AS n FROM "${table}"`
    );
    return Number(rows[0]?.n ?? 0);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Ejecución del script REAL (bun) contra el fixture
// ─────────────────────────────────────────────────────────────────────────────

interface RunResult {
  status: number | null;
  output: string;
}

function runScript(
  fixture: Fixture,
  args: string[],
  envOverrides: Record<string, string> = {}
): RunResult {
  const result = spawnSync(BUN, [SCRIPT_PATH, ...args], {
    cwd: fixture.workDir, // los manifests caen en el temporal, no en el repo
    env: { ...process.env, DATABASE_URL: fixture.dbUrl, ...envOverrides },
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.error) {
    throw new Error(`No se pudo ejecutar el script con ${BUN}: ${String(result.error)}`);
  }
  return {
    status: result.status,
    output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
  };
}

/** Manifest escrito por --apply en `<workDir>/db/telegram-agent.<ts>.backup`. */
function manifestPath(fixture: Fixture): string {
  const backupDir = join(fixture.workDir, 'db');
  const files = readdirSync(backupDir).filter(
    (name) => name.startsWith('telegram-agent.') && name.endsWith('.backup')
  );
  expect(files.length, 'el manifest de --apply debe existir').toBeGreaterThan(0);
  return join(backupDir, files[files.length - 1]);
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

afterAll(async () => {
  for (const fixture of fixtures) {
    rmSync(fixture.workDir, { recursive: true, force: true });
  }
});

describe('migrate-telegram-agent — migración C1 sobre SQLite temporal', () => {
  it(
    'dry-run (por defecto) informa el DDL y NO altera la BD',
    async () => {
      const fixture = await createPreMigrationFixture();

      const dryRun = runScript(fixture, []);
      expect(dryRun.status).toBe(0);
      expect(dryRun.output).toContain('DRY-RUN');
      expect(dryRun.output).toContain('CREATE TABLE IF NOT EXISTS "TelegramDraft"');

      // La BD sigue exactamente en el estado pre-migración.
      expect(await sqliteTables(fixture.dbUrl)).toEqual([...NON_TG_TABLES].sort());
      expect(await countRows(fixture.dbUrl, 'User')).toBe(1);
    },
    30_000
  );

  it(
    '--apply crea las 4 tablas + 12 índices, es idempotente y preserva datos',
    async () => {
      const fixture = await createPreMigrationFixture();

      const first = runScript(fixture, ['--apply']);
      expect(first.status).toBe(0);
      expect(first.output).toContain('verify tras apply OK');

      expect(await sqliteTables(fixture.dbUrl)).toEqual(
        [...NON_TG_TABLES, ...TG_TABLES].sort()
      );
      expect(await telegramIndexes(fixture.dbUrl)).toEqual([...TG_INDEXES].sort());

      // Columnas exactas por tabla (el DDL del script es espejo del schema).
      for (const table of TG_TABLES) {
        expect(await tableColumns(fixture.dbUrl, table)).toEqual(
          [...TG_COLUMNS[table]].sort()
        );
      }

      // El manifest del estado preexistente existe y NO contiene PII.
      const manifest = JSON.parse(readFileSync(manifestPath(fixture), 'utf8')) as {
        createdAt: string;
        migration: string;
        objects: Array<{ table: string; existedBefore: boolean; rows: number }>;
      };
      expect(manifest.migration).toBe('telegram-agent');
      expect(manifest.objects.map((object) => object.table).sort()).toEqual(
        [...TG_TABLES].sort()
      );
      expect(manifest.objects.every((object) => object.existedBefore === false)).toBe(true);
      expect(JSON.stringify(manifest)).not.toContain('chatId');

      // Dato real en una tabla NUEVA + re-apply: idempotente, nada se pierde.
      await withClient(fixture.dbUrl, async (client) => {
        await client.telegramConnection.create({
          data: {
            id: 'tg-conn-keep',
            userId: fixture.userId,
            chatId: 'tg-chat-keep',
            status: 'connected',
          },
        });
      });
      const second = runScript(fixture, ['--apply']);
      expect(second.status).toBe(0);
      expect(await countRows(fixture.dbUrl, 'TelegramConnection')).toBe(1);

      // Las tablas viejas y su dato siguen intactas.
      expect(await countRows(fixture.dbUrl, 'User')).toBe(1);
    },
    30_000
  );

  it(
    '--verify detecta objetos faltantes (exit 1) y confirma el estado migrado (exit 0)',
    async () => {
      const fixture = await createPreMigrationFixture();

      const missing = runScript(fixture, ['--verify']);
      expect(missing.status).toBe(1);
      expect(missing.output).toContain('VERIFY FALLIDO');
      expect(missing.output).toContain('tabla TelegramDraft');

      const apply = runScript(fixture, ['--apply']);
      expect(apply.status).toBe(0);

      const ok = runScript(fixture, ['--verify']);
      expect(ok.status).toBe(0);
      expect(ok.output).toContain('VERIFY OK');
    },
    30_000
  );

  it(
    '--rollback elimina SOLO los objetos nuevos y vacíos; jamás tablas viejas o con datos',
    async () => {
      const fixture = await createPreMigrationFixture();

      const apply = runScript(fixture, ['--apply']);
      expect(apply.status).toBe(0);

      // TelegramConnection queda CON datos; las otras 3 nuevas quedan vacías.
      await withClient(fixture.dbUrl, async (client) => {
        await client.telegramConnection.create({
          data: {
            id: 'tg-conn-data',
            userId: fixture.userId,
            chatId: 'tg-chat-data',
            status: 'connected',
          },
        });
      });

      const rollback = runScript(fixture, ['--rollback', manifestPath(fixture)]);
      expect(rollback.status).toBe(0);
      // Con datos el objeto se conserva y el reporte lo deja visible.
      expect(rollback.output).toContain('TelegramConnection: conserva 1 fila(s)');

      // Con datos ⇒ se conserva (nunca se borra contenido).
      expect(await countRows(fixture.dbUrl, 'TelegramConnection')).toBe(1);

      // Nuevas y vacías ⇒ eliminadas (sus índices, con la tabla).
      const tables = await sqliteTables(fixture.dbUrl);
      expect(tables).toContain('TelegramConnection');
      expect(tables).not.toContain('TelegramUpdate');
      expect(tables).not.toContain('TelegramLinkCode');
      expect(tables).not.toContain('TelegramDraft');
      expect(await telegramIndexes(fixture.dbUrl)).toEqual(
        ['TelegramConnection_chatId_key', 'TelegramConnection_userId_status_idx'].sort()
      );

      // Las 9 tablas viejas y su dato: intactas.
      expect(tables).toEqual(expect.arrayContaining(LEGACY_TABLES));
      expect(await countRows(fixture.dbUrl, 'User')).toBe(1);
    },
    30_000
  );

  it(
    'el gate libsql:// aborta ANTES de conectar sin --allow-production y sin filtrar el token',
    async () => {
      const fixture = await createPreMigrationFixture();
      const fakeUrl = 'libsql://gate-test.turso.io?authToken=super-secret-token-value';

      const refused = runScript(fixture, [], { DATABASE_URL: fakeUrl });
      expect(refused.status).toBe(1);
      expect(refused.output).toContain('--allow-production');
      // El destino se imprime saneado (host sin credenciales).
      expect(refused.output).toContain('gate-test.turso.io');
      expect(refused.output).not.toContain('super-secret-token-value');

      // La BD local no fue tocada (el gate no abre conexión).
      expect(await sqliteTables(fixture.dbUrl)).toEqual([...NON_TG_TABLES].sort());
    },
    30_000
  );
});
