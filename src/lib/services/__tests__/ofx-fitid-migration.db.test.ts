import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

/**
 * T1.3 (ola 1) — migración `Transaction.fitid` contra SQLite TEMPORALES.
 *
 * Ejercita el script REAL (`scripts/migrate-ofx-fitid.ts`) como proceso
 * `bun`, con una `DATABASE_URL` de prueba explícita por test y `cwd` temporal
 * (los manifests caen en el temporal, nunca en el repo). Garantías de
 * aislamiento (AGENTS.md §5): ni `db/custom.db` ni Turso son alcanzables.
 *
 * Fixture PRE-migración: `db/schema.sql` MENOS la columna `fitid` y el
 * índice unique (el schema.sql versionado ya es post-T1.3; se eliminan esas
 * dos líneas para simular el estado anterior). El cliente Prisma generado ya
 * incluye `fitid`, así que las filas de `Transaction` del fixture se
 * insertan por SQL crudo (el modelo Prisma no matchearía la BD pre-migración).
 *
 * Cubierto:
 * - dry-run (por defecto) NO altera la BD.
 * - --apply crea columna + índice, es idempotente y preserva filas existentes.
 * - --verify detecta el estado pre-migración (exit 1) y confirma el OK (exit 0).
 * - --rollback elimina columna + índice SOLO si eran nuevos y no hay datos;
 *   con filas que tienen fitid, la columna se conserva (nunca borra datos).
 * - El gate `libsql://` aborta ANTES de conectar sin `--allow-production` y
 *   la salida jamás contiene el token.
 */

const SCRIPT_PATH = resolve(process.cwd(), 'scripts', 'migrate-ofx-fitid.ts');
const SCHEMA_SQL_PATH = resolve(process.cwd(), 'db', 'schema.sql');
const INDEX_NAME = 'Transaction_userId_fitid_key';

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

/**
 * DDL PRE-T1.3: el schema.sql versionado (post-migración) menos la columna
 * `fitid` y su índice unique. Si alguien mueve/renombra esas líneas en el
 * schema.sql, este fixture deja de simular el estado anterior y los tests de
 * rollback/verify fallan (el fixture NO puede silently divergir).
 */
function preMigrationDdl(): string {
  const ddl = readFileSync(SCHEMA_SQL_PATH, 'utf8');
  const kept = ddl
    .split('\n')
    .filter((line) => !line.includes('"fitid" TEXT'))
    .filter((line) => !line.includes(INDEX_NAME));
  // Salvaguarda: el fixture debe haber QUITADO exactamente las 2 líneas.
  const removed = ddl.split('\n').length - kept.length;
  if (removed !== 2) {
    throw new Error(
      `El fixture pre-migración esperaba quitar 2 líneas de db/schema.sql (columna + índice) ` +
        `pero encontró ${removed}. Actualiza preMigrationDdl().`
    );
  }
  return kept.join('\n');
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
 * Crea un SQLite temporal en estado PRE-T1.3 (schema.sql menos fitid) con un
 * usuario y UNA fila de Transaction existente (que debe sobrevivir a apply y
 * rollback con sus datos intactos).
 */
async function createPreMigrationFixture(): Promise<Fixture> {
  fixtureSeq += 1;
  const workDir = mkdtempSync(join(tmpdir(), `shikin-fitid-mig-${fixtureSeq}-`));
  const dbPath = join(workDir, 'pre-migration.db');
  const dbUrl = `file:${dbPath}`;
  const userId = `user-fitid-${fixtureSeq}`;

  await withClient(dbUrl, async (client) => {
    for (const statement of splitStatements(preMigrationDdl())) {
      await client.$executeRawUnsafe(statement);
    }
    await client.user.create({
      data: {
        id: userId,
        email: `fitid-mig-${fixtureSeq}@example.invalid`,
        passwordHash: 'not-a-real-hash',
      },
    });
    // Fila Transaction pre-existente vía SQL CRUDO: el cliente Prisma
    // generado ya incluye `fitid` y la BD del fixture NO tiene la columna.
    await client.$executeRawUnsafe(
      `INSERT INTO "Transaction"
         (id, userId, type, amount, currency, fromAccountId, toAccountId, occurredOn, tags, createdAt, updatedAt)
       VALUES (?, ?, 'expense', 42.5, 'USD', ?, 'x_cat-fixture', '2026-12-01T12:00:00.000Z', '', '2026-12-01T12:00:00.000Z', '2026-12-01T12:00:00.000Z')`,
      `tx-fitid-${fixtureSeq}`,
      userId,
      `acc-fitid-${fixtureSeq}`
    );
  });

  const fixture: Fixture = { workDir, dbPath, dbUrl, userId };
  fixtures.push(fixture);
  return fixture;
}

// ─────────────────────────────────────────────────────────────────────────────
// Inspección de estado (cliente efímero por llamada)
// ─────────────────────────────────────────────────────────────────────────────

async function transactionHasFitidColumn(dbUrl: string): Promise<boolean> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ name: string }>>(
      'PRAGMA table_info("Transaction")'
    );
    return rows.some((row) => row.name === 'fitid');
  });
}

async function fitidIndexExists(dbUrl: string): Promise<boolean> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type='index' AND name = ?",
      INDEX_NAME
    );
    return rows.length > 0;
  });
}

async function countTransactions(dbUrl: string): Promise<number> {
  return withClient(dbUrl, async (client) => {
    const rows = await client.$queryRawUnsafe<Array<{ n: number }>>(
      'SELECT COUNT(*) AS n FROM "Transaction"'
    );
    return Number(rows[0]?.n ?? 0);
  });
}

/** Simula una importación OFX: fija fitid en la fila existente. */
async function setFitidOnFirstRow(dbUrl: string, fixture: Fixture, fitid: string): Promise<void> {
  await withClient(dbUrl, async (client) => {
    await client.$executeRawUnsafe(
      'UPDATE "Transaction" SET "fitid" = ? WHERE "userId" = ?',
      fitid,
      fixture.userId
    );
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

/** Manifest escrito por --apply en `<workDir>/db/ofx-fitid.<ts>.backup`. */
function manifestPath(fixture: Fixture): string {
  const backupDir = join(fixture.workDir, 'db');
  const files = readdirSync(backupDir).filter(
    (name) => name.startsWith('ofx-fitid.') && name.endsWith('.backup')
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

describe('migrate-ofx-fitid — T1.3 sobre SQLite temporal', () => {
  it(
    'dry-run (por defecto) informa el DDL y NO altera la BD',
    async () => {
      const fixture = await createPreMigrationFixture();

      const dryRun = runScript(fixture, []);
      expect(dryRun.status).toBe(0);
      expect(dryRun.output).toContain('DRY-RUN');
      expect(dryRun.output).toContain('ALTER TABLE "Transaction" ADD COLUMN "fitid" TEXT');
      expect(dryRun.output).toContain(`CREATE UNIQUE INDEX IF NOT EXISTS "${INDEX_NAME}"`);

      // La BD sigue en el estado pre-migración.
      expect(await transactionHasFitidColumn(fixture.dbUrl)).toBe(false);
      expect(await fitidIndexExists(fixture.dbUrl)).toBe(false);
      expect(await countTransactions(fixture.dbUrl)).toBe(1);
    },
    30_000
  );

  it(
    '--apply crea columna + índice, es idempotente y preserva las filas existentes',
    async () => {
      const fixture = await createPreMigrationFixture();

      const first = runScript(fixture, ['--apply']);
      expect(first.status).toBe(0);
      expect(first.output).toContain('verify tras apply OK');

      expect(await transactionHasFitidColumn(fixture.dbUrl)).toBe(true);
      expect(await fitidIndexExists(fixture.dbUrl)).toBe(true);
      // La fila pre-existente sobrevive (fitid NULL — no fue tocada).
      expect(await countTransactions(fixture.dbUrl)).toBe(1);

      // Manifest sin PII: solo conteos/estados.
      const manifest = JSON.parse(readFileSync(manifestPath(fixture), 'utf8')) as {
        createdAt: string;
        migration: string;
        columnExistedBefore: boolean;
        indexExistedBefore: boolean;
        rowsWithFitid: number;
      };
      expect(manifest.migration).toBe('ofx-fitid');
      expect(manifest.columnExistedBefore).toBe(false);
      expect(manifest.indexExistedBefore).toBe(false);
      expect(manifest.rowsWithFitid).toBe(0);

      // Re-apply: idempotente (no-op visible) y la fila sigue intacta.
      const second = runScript(fixture, ['--apply']);
      expect(second.status).toBe(0);
      expect(second.output).toContain('ya existía (no-op)');
      expect(await countTransactions(fixture.dbUrl)).toBe(1);
    },
    30_000
  );

  it(
    '--verify detecta el estado pre-migración (exit 1) y confirma el migrado (exit 0)',
    async () => {
      const fixture = await createPreMigrationFixture();

      const missing = runScript(fixture, ['--verify']);
      expect(missing.status).toBe(1);
      expect(missing.output).toContain('VERIFY FALLIDO');
      expect(missing.output).toContain('Transaction.fitid');

      const apply = runScript(fixture, ['--apply']);
      expect(apply.status).toBe(0);

      const ok = runScript(fixture, ['--verify']);
      expect(ok.status).toBe(0);
      expect(ok.output).toContain('VERIFY OK');
    },
    30_000
  );

  it(
    '--rollback SIN datos elimina columna + índice y conserva la fila pre-existente',
    async () => {
      const fixture = await createPreMigrationFixture();

      const apply = runScript(fixture, ['--apply']);
      expect(apply.status).toBe(0);

      const rollback = runScript(fixture, ['--rollback', manifestPath(fixture)]);
      expect(rollback.status).toBe(0);
      expect(rollback.output).toContain('eliminada (era nueva y sin datos)');

      expect(await transactionHasFitidColumn(fixture.dbUrl)).toBe(false);
      expect(await fitidIndexExists(fixture.dbUrl)).toBe(false);
      // La fila legacy y su dato: intactos.
      expect(await countTransactions(fixture.dbUrl)).toBe(1);
    },
    30_000
  );

  it(
    '--rollback CON filas que tienen fitid CONSERVA la columna (nunca borra datos)',
    async () => {
      const fixture = await createPreMigrationFixture();

      const apply = runScript(fixture, ['--apply']);
      expect(apply.status).toBe(0);

      // Simula una importación OFX realizada después del apply.
      await setFitidOnFirstRow(fixture.dbUrl, fixture, 'FITID-12345');

      const rollback = runScript(fixture, ['--rollback', manifestPath(fixture)]);
      expect(rollback.status).toBe(0);
      // Con datos el objeto se conserva y el reporte lo deja visible.
      expect(rollback.output).toContain('conserva 1 fila(s) con fitid');

      // La columna (y el dato) siguen ahí; el índice lo creó la migración
      // pero la columna se conserva ⇒ SQLite exige el índice: se mantiene.
      expect(await transactionHasFitidColumn(fixture.dbUrl)).toBe(true);
      expect(await fitidIndexExists(fixture.dbUrl)).toBe(true);
      const withFitid = await withClient(fixture.dbUrl, async (client) => {
        const rows = await client.$queryRawUnsafe<Array<{ n: number }>>(
          'SELECT COUNT(*) AS n FROM "Transaction" WHERE "fitid" IS NOT NULL'
        );
        return Number(rows[0]?.n ?? 0);
      });
      expect(withFitid).toBe(1);
    },
    30_000
  );

  it(
    'el gate libsql:// aborta ANTES de conectar sin --allow-production y sin filtrar el token',
    async () => {
      const fixture = await createPreMigrationFixture();
      const fakeUrl = 'libsql://gate-fitid.turso.io?authToken=super-secret-token-value';

      const refused = runScript(fixture, [], { DATABASE_URL: fakeUrl });
      expect(refused.status).toBe(1);
      expect(refused.output).toContain('--allow-production');
      // El destino se imprime saneado (host sin credenciales).
      expect(refused.output).toContain('gate-fitid.turso.io');
      expect(refused.output).not.toContain('super-secret-token-value');

      // La BD local no fue tocada (el gate no abre conexión).
      expect(await transactionHasFitidColumn(fixture.dbUrl)).toBe(false);
    },
    30_000
  );
});