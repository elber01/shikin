#!/usr/bin/env bun
/**
 * migrate-ola3.ts — Ola 3 (Fase 0): schema aditivo de «confianza financiera».
 * Espejo EXACTO de `prisma/schema.prisma` (spec: `SDD.md` §4.4).
 *
 * Cuatro secciones, TODAS aditivas (ninguna fila existente cambia de forma
 * ni de valores; las tablas nuevas las ignora el código actual):
 *
 *   1. `fx`        — CREATE TABLE `FxRateSnapshot` (+ índice unique por fecha)
 *                    + ALTER TABLE `Transaction` ADD COLUMN `fxRateUsd` REAL
 *                    (tasa FX guardada al escribir el asiento —
 *                    docs/specs/fx-rates.md).
 *   2. `budgets`   — ALTER TABLE `BudgetItem` ADD COLUMN `currency` TEXT
 *                    NOT NULL DEFAULT 'USD' (docs/specs/budgets.md §6 regla 9).
 *   3. `accounts`  — ALTER TABLE `Account` ADD COLUMN `openingBalance` REAL
 *                    NOT NULL DEFAULT 0 + UPDATE de backfill explícito
 *                    (docs/specs/reconciliation.md).
 *   4. `recurring` — CREATE TABLE `RecurringRule` + `RecurringRun` (+ índices
 *                    y unique `[ruleId, scheduledFor]` de idempotencia —
 *                    docs/specs/recurring.md).
 *
 * ── Uso ──────────────────────────────────────────────────────────────────────
 *   bun run scripts/migrate-ola3.ts              # dry-run (por defecto)
 *   bun run scripts/migrate-ola3.ts --dry-run    # dry-run explícito
 *   bun run scripts/migrate-ola3.ts --apply      # DDL + backfill (con manifest)
 *   bun run scripts/migrate-ola3.ts --verify     # comprueba estructura
 *   bun run scripts/migrate-ola3.ts --rollback db/ola3.<ts>.backup
 *
 * ── Conexión ─────────────────────────────────────────────────────────────────
 * `DATABASE_URL` explícita (Turso `libsql://` → `@prisma/adapter-libsql`;
 * `file:` → SQLite local). Sin `DATABASE_URL`, en dev usa `file:db/custom.db`.
 * NO importa `src/lib/db.ts` a propósito: ese módulo hace fail-fast en
 * producción y copiaría la BD de seed; aquí la conexión es explícita.
 *
 * ── Garantías ───────────────────────────────────────────────────────────────
 * - **Dry-run por defecto**: sin `--apply` no se escribe NADA (solo lectura +
 *   el DDL propuesto en pantalla).
 * - **Gate de producción ANTES de conectar**: cualquier operación contra un
 *   destino `libsql://` exige `--allow-production`; sin la flag el script
 *   aborta antes de abrir conexión (la ejecución en producción la autoriza
 *   el dueño por separado — pendiente, como las migraciones de Telegram y
 *   OFX).
 * - **Manifest preexistente**: `--apply` escribe ANTES del DDL un manifest
 *   con el estado previo (existencia de cada objeto + CONTEOS únicamente —
 *   jamás datos de filas): `db/ola3.<ts>.backup` (ignorado por git vía
 *   `db/*.backup`).
 * - **Idempotente**: las columnas se comprueban con `PRAGMA table_info` (el
 *   mecanismo de `migrate-ofx-fitid.ts` — **NO** con `SELECT "<col>"`: el
 *   DQS de SQLite convierte un identificador inexistente entre comillas en
 *   string literal y el chequeo mentiría «existe»; ver el docstring de
 *   `columnExists`), y las tablas/índices usan `CREATE TABLE IF NOT EXISTS`
 *   / `CREATE [UNIQUE] INDEX IF NOT EXISTS`; re-aplicar sobre una BD ya
 *   migrada es un no-op.
 * - **DDL validado**: las sentencias DDL son espejo de la salida de
 *   `bunx prisma migrate diff --from-empty --to-schema-datamodel
 *   prisma/schema.prisma --script` (nombres de tabla/columna/índice entre
 *   comillas dobles — requisito Turso).
 * - **Rollback conservador**: SOLO elimina columna/tabla si NO existía antes
 *   del apply Y hoy NINGUNA fila tiene datos que perder (columnas: sin
 *   valores distintos del default; tablas: vacías). Hijo antes que padre
 *   (`RecurringRun` antes que `RecurringRule` — FK); si un hijo se conserva,
 *   su padre también se conserva (nota visible). El rollback jamás borra
 *   datos.
 * - **Nombres de índice = los de Prisma** (`FxRateSnapshot_date_key`,
 *   `RecurringRule_userId_status_nextRunAt_idx`, `RecurringRun_userId_idx`,
 *   `RecurringRun_ruleId_scheduledFor_key`) ⇒ la BD migrada queda ≡ a lo que
 *   `prisma migrate diff` esperaría (sin drift de nombres).
 * - **Sin secretos/PII en la salida**: el destino Turso se imprime sin
 *   `authToken`/credenciales y los reportes son solo conteos.
 */

import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaLibSQL } from '@prisma/adapter-libsql';

type Mode = 'dry-run' | 'apply' | 'verify' | 'rollback';
type Section = 'fx' | 'budgets' | 'accounts' | 'recurring';

interface CliOptions {
  mode: Mode;
  rollbackFile?: string;
  allowProduction: boolean;
}

/** Un objeto que la migración crea (tabla, columna o índice). */
interface MigrationObject {
  section: Section;
  kind: 'table' | 'column' | 'index';
  /** Identificador estable: tabla (`FxRateSnapshot`) o columna (`Transaction.fxRateUsd`). */
  name: string;
  existedBefore: boolean;
  /** Conteo de filas asociado (tablas: total; columnas: filas con datos no-default). */
  rows: number;
}

/** Contenido del manifest que `--apply` escribe ANTES de tocar la BD. */
interface BackupManifest {
  createdAt: string;
  migration: 'ola3';
  objects: MigrationObject[];
  /** Filas de `Transaction` CON `fxRateUsd` no-NULL al momento del manifest. */
  rowsWithFxRateUsd: number;
  /** Filas de `BudgetItem` con `currency` distinta del default ('USD'). */
  rowsWithNonDefaultCurrency: number;
  /** Filas de `Account` con `openingBalance` distinto del default (0). */
  rowsWithNonDefaultOpeningBalance: number;
}

const DEFAULT_FILE_URL = 'file:db/custom.db';
const BACKUP_DIR = 'db';
const BACKUP_PREFIX = 'ola3';

/** Tablas base que deben existir (la migración es aditiva sobre una BD creada). */
const BASE_TABLES = ['Transaction', 'BudgetItem', 'Account', 'User'] as const;

// ─────────────────────────────────────────────────────────────────────────────
// DDL — espejo de `prisma migrate diff --from-empty --to-schema-datamodel
// prisma/schema.prisma --script` (validado 26-dic-2026). Nombres entre
// comillas dobles (requisito Turso). `ALTER TABLE ADD COLUMN` NO tiene forma
// idempotente en SQLite: la idempotencia se logra comprobando la columna
// antes (ver apply).
// ─────────────────────────────────────────────────────────────────────────────

const FX_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "FxRateSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "date" TEXT NOT NULL,
    "rates" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;
const FX_INDEX_SQL = `CREATE UNIQUE INDEX IF NOT EXISTS "FxRateSnapshot_date_key" ON "FxRateSnapshot"("date")`;
const TX_COLUMN_SQL = `ALTER TABLE "Transaction" ADD COLUMN "fxRateUsd" REAL`;

const BUDGET_COLUMN_SQL = `ALTER TABLE "BudgetItem" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'USD'`;
const BUDGET_BACKFILL_SQL = `UPDATE "BudgetItem" SET "currency" = 'USD' WHERE "currency" IS NULL`;

const ACCOUNT_COLUMN_SQL = `ALTER TABLE "Account" ADD COLUMN "openingBalance" REAL NOT NULL DEFAULT 0`;
const ACCOUNT_BACKFILL_SQL = `UPDATE "Account" SET "openingBalance" = 0 WHERE "openingBalance" IS NULL`;

const RECURRING_RULE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "RecurringRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "categoryId" TEXT,
    "fromAccountId" TEXT,
    "toAccountId" TEXT,
    "description" TEXT,
    "frequency" TEXT NOT NULL,
    "anchorDate" TEXT NOT NULL,
    "endDate" TEXT,
    "nextRunAt" DATETIME NOT NULL,
    "lastRunAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RecurringRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`;
const RECURRING_RUN_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "RecurringRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ruleId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scheduledFor" DATETIME NOT NULL,
    "transactionId" TEXT,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecurringRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "RecurringRule" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`;
const RECURRING_INDEXES_SQL = [
  `CREATE INDEX IF NOT EXISTS "RecurringRule_userId_status_nextRunAt_idx" ON "RecurringRule"("userId", "status", "nextRunAt")`,
  `CREATE INDEX IF NOT EXISTS "RecurringRun_userId_idx" ON "RecurringRun"("userId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "RecurringRun_ruleId_scheduledFor_key" ON "RecurringRun"("ruleId", "scheduledFor")`,
];

const TAG = '[migrate-ola3]';

// ─────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────

function parseArgs(argv: string[]): CliOptions {
  let mode: Mode = 'dry-run';
  let rollbackFile: string | undefined;
  let allowProduction = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      mode = 'dry-run';
    } else if (arg === '--apply') {
      mode = 'apply';
    } else if (arg === '--verify') {
      mode = 'verify';
    } else if (arg === '--rollback') {
      mode = 'rollback';
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--rollback requiere la ruta del archivo de manifest');
      }
      rollbackFile = next;
      i++;
    } else if (arg === '--allow-production') {
      allowProduction = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'migrate-ola3 — Ola 3 Fase 0 (schema aditivo de confianza financiera)',
          '',
          '  (sin flags)         dry-run: estado + DDL propuesto, no escribe',
          '  --dry-run           dry-run explícito',
          '  --apply             fx + budgets + accounts + recurring (idempotente, con manifest)',
          '  --verify            comprueba tablas/columnas/índices de las 4 secciones',
          '  --rollback <file>   elimina objetos SOLO si eran nuevos y no hay datos',
          '  --allow-production  requerido para CUALQUIER operación contra Turso',
        ].join('\n')
      );
      process.exit(0);
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }

  return { mode, rollbackFile, allowProduction };
}

// ─────────────────────────────────────────────────────────────────────────────
// Conexión
// ─────────────────────────────────────────────────────────────────────────────

/** Convierte un `file:` relativo en absoluto (Prisma los resuelve contra el schema). */
function resolveFileUrl(url: string): string {
  if (!url.startsWith('file:')) return url;
  const rest = url.slice('file:'.length);
  const pathPart = rest.split('?')[0];
  if (!pathPart || isAbsolute(pathPart)) return url;
  const absolute = resolve(process.cwd(), pathPart).replace(/\\/g, '/');
  return `file:${absolute}${rest.slice(pathPart.length)}`;
}

/** Descripción legible del destino — NUNCA imprime el token de Turso. */
function describeTarget(url: string): string {
  if (url.startsWith('libsql:')) {
    try {
      const parsed = new URL(url);
      parsed.searchParams.delete('authToken');
      parsed.username = '';
      parsed.password = '';
      return `Turso/libSQL → ${parsed.toString()}`;
    } catch {
      return 'Turso/libSQL → (URL no parseable, oculta)';
    }
  }
  return `SQLite local → ${url}`;
}

function createPrisma(url: string): PrismaClient {
  if (url.startsWith('libsql:')) {
    const parsed = new URL(url);
    const authToken = parsed.searchParams.get('authToken') ?? undefined;
    parsed.searchParams.delete('authToken');
    const adapter = new PrismaLibSQL({ url: parsed.toString(), authToken });
    return new PrismaClient({ adapter });
  }
  return new PrismaClient({ datasources: { db: { url } } });
}

// ─────────────────────────────────────────────────────────────────────────────
// Estado de los objetos (solo lectura — SQLite/Turso comparten sqlite_master)
// ─────────────────────────────────────────────────────────────────────────────

async function tableExists(prisma: PrismaClient, table: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    table
  );
  return rows.length > 0;
}

/**
 * ¿Existe la columna? Vía `PRAGMA table_info` — el MISMO mecanismo aprobado
 * de `migrate-ofx-fitid.ts` (y el único fiable en SQLite/Turso).
 *
 * ⚠️ **Por qué NO es `SELECT "<col>" FROM "<tabla>" LIMIT 1`** (verificado
 * empíricamente el 26-dic-2026 contra `db/custom.db`): SQLite tiene el
 * *Double-Quoted String* misfeature (DQS) — un identificador entre comillas
 * dobles que NO resuelve a una columna cae a **string literal**, así que
 * `SELECT "fxRateUsd" FROM "Transaction"` TRIUNFA sobre una tabla SIN esa
 * columna (devuelve el literal fila a fila) y el chequeo de idempotencia
 * respondería «existe» siempre. Peor: `WHERE "fxRateUsd" IS NOT NULL` sobre
 * una columna inexistente cuenta TODAS las filas (el literal nunca es NULL).
 * `PRAGMA table_info` lee el catálogo real (sqlite_master/PRAGMA no dependen
 * de DQS) y funciona igual en SQLite local y Turso/libSQL.
 */
async function columnExists(prisma: PrismaClient, table: string, column: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `PRAGMA table_info("${table}")`
  );
  return rows.some((row) => row.name === column);
}

async function indexExists(prisma: PrismaClient, index: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='index' AND name = ?",
    index
  );
  return rows.length > 0;
}

async function countRows(prisma: PrismaClient, table: string): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM "${table}"`
  );
  return Number(rows[0]?.n ?? 0);
}

/** Filas de Transaction CON fxRateUsd no-NULL (conteo — jamás datos). */
async function rowsWithFxRateUsd(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM "Transaction" WHERE "fxRateUsd" IS NOT NULL`
  );
  return Number(rows[0]?.n ?? 0);
}

/** Filas de BudgetItem con currency distinta del default (conteo). */
async function rowsWithNonDefaultCurrency(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM "BudgetItem" WHERE "currency" <> 'USD'`
  );
  return Number(rows[0]?.n ?? 0);
}

/** Filas de Account con openingBalance distinto del default (conteo). */
async function rowsWithNonDefaultOpeningBalance(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM "Account" WHERE "openingBalance" <> 0`
  );
  return Number(rows[0]?.n ?? 0);
}

/** Estado preexistente completo (solo conteos — jamás datos de filas). */
interface PreState {
  tables: Record<string, boolean>;
  /** Filas de cada tabla nueva QUE YA EXISTÍA (informativo; 0 si era nuevo). */
  tableRows: Record<string, number>;
  columns: Record<string, boolean>;
  indexes: Record<string, boolean>;
  rowsWithFxRateUsd: number;
  rowsWithNonDefaultCurrency: number;
  rowsWithNonDefaultOpeningBalance: number;
}

const NEW_TABLES = ['FxRateSnapshot', 'RecurringRule', 'RecurringRun'] as const;
const NEW_COLUMNS = [
  ['Transaction', 'fxRateUsd'],
  ['BudgetItem', 'currency'],
  ['Account', 'openingBalance'],
] as const;
const NEW_INDEXES = [
  'FxRateSnapshot_date_key',
  'RecurringRule_userId_status_nextRunAt_idx',
  'RecurringRun_userId_idx',
  'RecurringRun_ruleId_scheduledFor_key',
] as const;

function columnKey(table: string, column: string): string {
  return `${table}.${column}`;
}

async function readPreState(prisma: PrismaClient): Promise<PreState> {
  const tables: Record<string, boolean> = {};
  const tableRows: Record<string, number> = {};
  for (const table of NEW_TABLES) {
    tables[table] = await tableExists(prisma, table);
    tableRows[table] = tables[table] ? await countRows(prisma, table) : 0;
  }
  const columns: Record<string, boolean> = {};
  for (const [table, column] of NEW_COLUMNS) {
    columns[columnKey(table, column)] = await columnExists(prisma, table, column);
  }
  const indexes: Record<string, boolean> = {};
  for (const index of NEW_INDEXES) {
    indexes[index] = await indexExists(prisma, index);
  }
  return {
    tables,
    tableRows,
    columns,
    indexes,
    // Sin columna no puede haber filas con datos no-default.
    rowsWithFxRateUsd: columns[columnKey('Transaction', 'fxRateUsd')]
      ? await rowsWithFxRateUsd(prisma)
      : 0,
    rowsWithNonDefaultCurrency: columns[columnKey('BudgetItem', 'currency')]
      ? await rowsWithNonDefaultCurrency(prisma)
      : 0,
    rowsWithNonDefaultOpeningBalance: columns[columnKey('Account', 'openingBalance')]
      ? await rowsWithNonDefaultOpeningBalance(prisma)
      : 0,
  };
}

function describePreState(state: PreState): string {
  const parts: string[] = [];
  for (const table of NEW_TABLES) {
    parts.push(`tabla ${table}: ${state.tables[table] ? 'existe' : 'NO existe'}`);
  }
  for (const [table, column] of NEW_COLUMNS) {
    const key = columnKey(table, column);
    parts.push(`columna ${key}: ${state.columns[key] ? 'existe' : 'NO existe'}`);
  }
  return (
    parts.join(' · ') +
    ` · filas con fxRateUsd: ${state.rowsWithFxRateUsd}` +
    ` · filas con currency≠USD: ${state.rowsWithNonDefaultCurrency}` +
    ` · filas con openingBalance≠0: ${state.rowsWithNonDefaultOpeningBalance}`
  );
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

// ─────────────────────────────────────────────────────────────────────────────
// Operaciones
// ─────────────────────────────────────────────────────────────────────────────

function buildManifest(preState: PreState): BackupManifest {
  const objects: MigrationObject[] = [];
  for (const table of NEW_TABLES) {
    objects.push({
      section: table === 'FxRateSnapshot' ? 'fx' : 'recurring',
      kind: 'table',
      name: table,
      existedBefore: preState.tables[table],
      // Conteo informativo (tablas nuevas ⇒ 0). El rollback re-cuenta en vivo.
      rows: preState.tableRows[table] ?? 0,
    });
  }
  for (const [table, column] of NEW_COLUMNS) {
    const key = columnKey(table, column);
    let rows = 0;
    if (preState.columns[key]) {
      if (key === columnKey('Transaction', 'fxRateUsd')) rows = preState.rowsWithFxRateUsd;
      if (key === columnKey('BudgetItem', 'currency')) rows = preState.rowsWithNonDefaultCurrency;
      if (key === columnKey('Account', 'openingBalance')) rows = preState.rowsWithNonDefaultOpeningBalance;
    }
    objects.push({
      section:
        table === 'Transaction' ? 'fx' : table === 'BudgetItem' ? 'budgets' : 'accounts',
      kind: 'column',
      name: key,
      existedBefore: preState.columns[key],
      rows,
    });
  }
  for (const index of NEW_INDEXES) {
    objects.push({
      section: index.startsWith('FxRate') ? 'fx' : 'recurring',
      kind: 'index',
      name: index,
      existedBefore: preState.indexes[index],
      rows: 0,
    });
  }
  return {
    createdAt: new Date().toISOString(),
    migration: BACKUP_PREFIX,
    objects,
    rowsWithFxRateUsd: preState.rowsWithFxRateUsd,
    rowsWithNonDefaultCurrency: preState.rowsWithNonDefaultCurrency,
    rowsWithNonDefaultOpeningBalance: preState.rowsWithNonDefaultOpeningBalance,
  };
}

/** Escribe el manifest del estado preexistente (conteos — jamás datos de filas). */
function writeManifest(preState: PreState): string {
  const backupDir = join(process.cwd(), BACKUP_DIR);
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const backupPath = join(backupDir, `${BACKUP_PREFIX}.${timestampSlug()}.backup`);

  const manifest = buildManifest(preState);
  writeFileSync(backupPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  console.log(`${TAG} manifest del estado preexistente: ${backupPath}`);
  return backupPath;
}

/**
 * DDL idempotente por sección. Cada objeto se crea SOLO si no existía (las
 * tablas/índices además llevan IF NOT EXISTS — doble red de seguridad); los
 * backfills son no-ops si la columna ya traía el default en las filas
 * existentes (SQLite rellena el default al addear) o si ya se aplicaron.
 */
async function applyDdl(prisma: PrismaClient, preState: PreState): Promise<void> {
  // 1. fx — tabla de tasas + columna fxRateUsd.
  await prisma.$executeRawUnsafe(FX_TABLE_SQL);
  console.log(`${TAG} [fx] tabla "FxRateSnapshot": garantizada (IF NOT EXISTS)`);
  await prisma.$executeRawUnsafe(FX_INDEX_SQL);
  console.log(`${TAG} [fx] índice unique "FxRateSnapshot_date_key": garantizado (IF NOT EXISTS)`);
  if (preState.columns[columnKey('Transaction', 'fxRateUsd')]) {
    console.log(`${TAG} [fx] columna "Transaction.fxRateUsd": ya existía (no-op)`);
  } else {
    await prisma.$executeRawUnsafe(TX_COLUMN_SQL);
    console.log(`${TAG} [fx] columna "Transaction.fxRateUsd": agregada (ALTER TABLE ADD COLUMN)`);
  }

  // 2. budgets — currency de la partida.
  if (preState.columns[columnKey('BudgetItem', 'currency')]) {
    console.log(`${TAG} [budgets] columna "BudgetItem.currency": ya existía (no-op)`);
  } else {
    await prisma.$executeRawUnsafe(BUDGET_COLUMN_SQL);
    console.log(`${TAG} [budgets] columna "BudgetItem.currency": agregada (ALTER TABLE ADD COLUMN)`);
  }
  await prisma.$executeRawUnsafe(BUDGET_BACKFILL_SQL);
  console.log(`${TAG} [budgets] backfill "currency"='USD' en filas NULL: aplicado (idempotente)`);

  // 3. accounts — openingBalance.
  if (preState.columns[columnKey('Account', 'openingBalance')]) {
    console.log(`${TAG} [accounts] columna "Account.openingBalance": ya existía (no-op)`);
  } else {
    await prisma.$executeRawUnsafe(ACCOUNT_COLUMN_SQL);
    console.log(`${TAG} [accounts] columna "Account.openingBalance": agregada (ALTER TABLE ADD COLUMN)`);
  }
  await prisma.$executeRawUnsafe(ACCOUNT_BACKFILL_SQL);
  console.log(`${TAG} [accounts] backfill "openingBalance"=0 en filas NULL: aplicado (idempotente)`);

  // 4. recurring — reglas + ejecuciones (hijos primero no aplica al CREATE;
  //    la FK se resuelve en DML, no en DDL).
  await prisma.$executeRawUnsafe(RECURRING_RULE_TABLE_SQL);
  console.log(`${TAG} [recurring] tabla "RecurringRule": garantizada (IF NOT EXISTS)`);
  await prisma.$executeRawUnsafe(RECURRING_RUN_TABLE_SQL);
  console.log(`${TAG} [recurring] tabla "RecurringRun": garantizada (IF NOT EXISTS)`);
  for (const sql of RECURRING_INDEXES_SQL) {
    await prisma.$executeRawUnsafe(sql);
  }
  console.log(`${TAG} [recurring] índices (2 consulta + 1 unique de idempotencia): garantizados`);
}

async function applyChanges(prisma: PrismaClient, preState: PreState): Promise<string> {
  // 1. Manifest ANTES de escribir.
  const backupPath = writeManifest(preState);

  // 2. DDL idempotente + backfills.
  await applyDdl(prisma, preState);

  // 3. Verify inmediato (apply = manifest + DDL + verify).
  const missing = await verifyObjects(prisma);
  if (missing.length > 0) {
    throw new Error(`VERIFY tras apply FALLIDO — faltan: ${missing.join(', ')}`);
  }
  const withFx = await rowsWithFxRateUsd(prisma);
  console.log(`${TAG} verify tras apply OK — filas con fxRateUsd: ${withFx}`);
  console.log(
    `${TAG} rollback: bun run scripts/migrate-ola3.ts --rollback "${backupPath}"`
  );
  return backupPath;
}

/** Objetos faltantes (vacío ⇒ verify OK). */
async function verifyObjects(prisma: PrismaClient): Promise<string[]> {
  const missing: string[] = [];
  for (const table of NEW_TABLES) {
    if (!(await tableExists(prisma, table))) missing.push(`tabla ${table}`);
  }
  for (const [table, column] of NEW_COLUMNS) {
    if (!(await columnExists(prisma, table, column))) {
      missing.push(`columna ${columnKey(table, column)}`);
    }
  }
  for (const index of NEW_INDEXES) {
    if (!(await indexExists(prisma, index))) missing.push(`índice ${index}`);
  }
  return missing;
}

/**
 * Rollback desde el manifest, CONSERVADOR y por objeto:
 *
 * 1. **Dato primero**: una columna solo se elimina si era NUEVA y NINGUNA
 *    fila tiene un valor distinto del default; una tabla solo si era NUEVA y
 *    está VACÍA. El rollback jamás borra contenido.
 * 2. **Hijo antes que padre**: `RecurringRun` antes que `RecurringRule`
 *    (FK). Si el hijo se conserva (datos o preexistente), el padre también
 *    se conserva — eliminar un padre referenciado dejaría un estado a medias.
 * 3. Los índices de las tablas nuevas caen con `DROP TABLE` (no se dropean
 *    sueltos); los índices/columnas de secciones mixtas se tratan por objeto.
 *
 * Cualquier señal contraria ⇒ se conserva y el reporte lo deja visible.
 */
async function rollback(prisma: PrismaClient, backupPath: string): Promise<void> {
  const absolute = isAbsolute(backupPath) ? backupPath : resolve(process.cwd(), backupPath);
  if (!existsSync(absolute)) {
    throw new Error(`No existe el manifest: ${absolute}`);
  }
  const parsed: unknown = JSON.parse(readFileSync(absolute, 'utf-8'));
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as BackupManifest).migration !== 'ola3'
  ) {
    throw new Error(`Manifest con formato inválido: ${absolute}`);
  }
  const manifest = parsed as BackupManifest;
  const byName = new Map(manifest.objects.map((object) => [object.name, object]));

  const notes: string[] = [];

  // ── Sección fx: columna fxRateUsd + tabla FxRateSnapshot (independientes).
  if (await tableExists(prisma, 'Transaction')) {
    const hasColumn = await columnExists(prisma, 'Transaction', 'fxRateUsd');
    const wasNew = byName.get(columnKey('Transaction', 'fxRateUsd'))?.existedBefore === false;
    const withFx = hasColumn ? await rowsWithFxRateUsd(prisma) : 0;
    if (!hasColumn) {
      notes.push('columna Transaction.fxRateUsd: ya no existe (nada que hacer)');
    } else if (!wasNew) {
      notes.push('columna Transaction.fxRateUsd: existía antes del apply (se conserva)');
    } else if (withFx > 0) {
      notes.push(
        `columna Transaction.fxRateUsd: conserva ${withFx} fila(s) con tasa (tiene datos — se conserva)`
      );
    } else {
      await prisma.$executeRawUnsafe(`ALTER TABLE "Transaction" DROP COLUMN "fxRateUsd"`);
      console.log(
        `${TAG} rollback: columna "Transaction.fxRateUsd" eliminada (era nueva y sin datos)`
      );
    }
  }

  if (await tableExists(prisma, 'FxRateSnapshot')) {
    const wasNew = byName.get('FxRateSnapshot')?.existedBefore === false;
    const rows = await countRows(prisma, 'FxRateSnapshot');
    if (!wasNew) {
      notes.push('tabla FxRateSnapshot: existía antes del apply (se conserva)');
    } else if (rows > 0) {
      notes.push(`tabla FxRateSnapshot: conserva ${rows} fila(s) (tiene datos — se conserva)`);
    } else {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "FxRateSnapshot"`);
      console.log(
        `${TAG} rollback: tabla "FxRateSnapshot" (con su índice unique) eliminada (era nueva y vacía)`
      );
    }
  }

  // ── Sección budgets: columna currency.
  if (await tableExists(prisma, 'BudgetItem')) {
    const hasColumn = await columnExists(prisma, 'BudgetItem', 'currency');
    const wasNew = byName.get(columnKey('BudgetItem', 'currency'))?.existedBefore === false;
    const nonDefault = hasColumn ? await rowsWithNonDefaultCurrency(prisma) : 0;
    if (!hasColumn) {
      notes.push('columna BudgetItem.currency: ya no existe (nada que hacer)');
    } else if (!wasNew) {
      notes.push('columna BudgetItem.currency: existía antes del apply (se conserva)');
    } else if (nonDefault > 0) {
      notes.push(
        `columna BudgetItem.currency: conserva ${nonDefault} fila(s) con moneda distinta de USD (tiene datos — se conserva)`
      );
    } else {
      await prisma.$executeRawUnsafe(`ALTER TABLE "BudgetItem" DROP COLUMN "currency"`);
      console.log(
        `${TAG} rollback: columna "BudgetItem.currency" eliminada (era nueva y sin datos)`
      );
    }
  }

  // ── Sección accounts: columna openingBalance.
  if (await tableExists(prisma, 'Account')) {
    const hasColumn = await columnExists(prisma, 'Account', 'openingBalance');
    const wasNew =
      byName.get(columnKey('Account', 'openingBalance'))?.existedBefore === false;
    const nonDefault = hasColumn ? await rowsWithNonDefaultOpeningBalance(prisma) : 0;
    if (!hasColumn) {
      notes.push('columna Account.openingBalance: ya no existe (nada que hacer)');
    } else if (!wasNew) {
      notes.push('columna Account.openingBalance: existía antes del apply (se conserva)');
    } else if (nonDefault > 0) {
      notes.push(
        `columna Account.openingBalance: conserva ${nonDefault} fila(s) con apertura distinta de 0 (tiene datos — se conserva)`
      );
    } else {
      await prisma.$executeRawUnsafe(`ALTER TABLE "Account" DROP COLUMN "openingBalance"`);
      console.log(
        `${TAG} rollback: columna "Account.openingBalance" eliminada (era nueva y sin datos)`
      );
    }
  }

  // ── Sección recurring: hijos antes que padres (FK).
  let ruleMustStay = false;
  if (await tableExists(prisma, 'RecurringRun')) {
    const wasNew = byName.get('RecurringRun')?.existedBefore === false;
    const rows = await countRows(prisma, 'RecurringRun');
    if (!wasNew) {
      notes.push('tabla RecurringRun: existía antes del apply (se conserva)');
      ruleMustStay = true;
    } else if (rows > 0) {
      notes.push(`tabla RecurringRun: conserva ${rows} fila(s) (tiene datos — se conserva)`);
      ruleMustStay = true;
    } else {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "RecurringRun"`);
      console.log(
        `${TAG} rollback: tabla "RecurringRun" (con sus índices) eliminada (era nueva y vacía)`
      );
    }
  }

  if (await tableExists(prisma, 'RecurringRule')) {
    const wasNew = byName.get('RecurringRule')?.existedBefore === false;
    const rows = await countRows(prisma, 'RecurringRule');
    if (ruleMustStay) {
      notes.push('tabla RecurringRule: se conserva junto con RecurringRun (hijo con datos/preexistente)');
    } else if (!wasNew) {
      notes.push('tabla RecurringRule: existía antes del apply (se conserva)');
    } else if (rows > 0) {
      notes.push(`tabla RecurringRule: conserva ${rows} fila(s) (tiene datos — se conserva)`);
    } else {
      await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "RecurringRule"`);
      console.log(
        `${TAG} rollback: tabla "RecurringRule" (con su índice) eliminada (era nueva y vacía)`
      );
    }
  }

  for (const line of notes) {
    console.log(`${TAG} rollback: ${line}`);
  }
  console.log(`${TAG} rollback completado desde ${absolute}`);
}

/** DDL propuesto en dry-run (solo lo que FALTA — lo existente se omite). */
function proposeDdl(preState: PreState): string[] {
  const lines: string[] = [];
  lines.push('-- [fx]');
  lines.push(`${preState.tables.FxRateSnapshot ? '-- tabla "FxRateSnapshot" ya existe: CREATE omitido (idempotente)' : FX_TABLE_SQL + ';'}`);
  lines.push(`${preState.indexes.FxRateSnapshot_date_key ? '-- índice "FxRateSnapshot_date_key" ya existe: CREATE omitido (idempotente)' : FX_INDEX_SQL + ';'}`);
  lines.push(
    preState.columns[columnKey('Transaction', 'fxRateUsd')]
      ? '-- columna "Transaction.fxRateUsd" ya existe: ALTER omitido (idempotente)'
      : TX_COLUMN_SQL + ';'
  );
  lines.push('-- [budgets]');
  lines.push(
    preState.columns[columnKey('BudgetItem', 'currency')]
      ? '-- columna "BudgetItem.currency" ya existe: ALTER omitido (idempotente)'
      : BUDGET_COLUMN_SQL + ';'
  );
  lines.push(BUDGET_BACKFILL_SQL + ';');
  lines.push('-- [accounts]');
  lines.push(
    preState.columns[columnKey('Account', 'openingBalance')]
      ? '-- columna "Account.openingBalance" ya existe: ALTER omitido (idempotente)'
      : ACCOUNT_COLUMN_SQL + ';'
  );
  lines.push(ACCOUNT_BACKFILL_SQL + ';');
  lines.push('-- [recurring]');
  lines.push(
    preState.tables.RecurringRule
      ? '-- tabla "RecurringRule" ya existe: CREATE omitido (idempotente)'
      : RECURRING_RULE_TABLE_SQL + ';'
  );
  lines.push(
    preState.tables.RecurringRun
      ? '-- tabla "RecurringRun" ya existe: CREATE omitido (idempotente)'
      : RECURRING_RUN_TABLE_SQL + ';'
  );
  for (const sql of RECURRING_INDEXES_SQL) {
    lines.push(sql + ';');
  }
  return lines;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  const rawUrl = process.env.DATABASE_URL?.trim() || DEFAULT_FILE_URL;
  const url = resolveFileUrl(rawUrl);
  const isProductionTarget = url.startsWith('libsql:');

  console.log(`${TAG} destino: ${describeTarget(url)}`);
  console.log(`${TAG} modo: ${options.mode}`);

  if (isProductionTarget) {
    console.warn(`${TAG} ⚠️  DESTINO DE PRODUCCIÓN (Turso). La ejecución la autoriza el dueño.`);
    // Gate ANTES de `createPrisma()`: sin la flag no se abre NINGUNA conexión
    // contra Turso — tampoco en dry-run (que solo lee, pero ya abre sesión).
    if (!options.allowProduction) {
      throw new Error(
        `Refusando ${options.mode} contra un destino de producción: ` +
          'añade --allow-production si el dueño lo autorizó.'
      );
    }
  }

  const prisma = createPrisma(url);

  try {
    if (options.mode === 'rollback') {
      if (!options.rollbackFile) {
        throw new Error('--rollback requiere la ruta del archivo de manifest');
      }
      await rollback(prisma, options.rollbackFile);
      return;
    }

    for (const table of BASE_TABLES) {
      if (!(await tableExists(prisma, table))) {
        throw new Error(
          `La tabla base "${table}" no existe en el destino. Aplica primero el esquema base ` +
            '(esta migración es aditiva sobre una BD ya creada).'
        );
      }
    }

    const preState = await readPreState(prisma);
    console.log(`${TAG} estado → ${describePreState(preState)}`);

    if (options.mode === 'verify') {
      const missing = await verifyObjects(prisma);
      if (missing.length > 0) {
        console.error(`${TAG} VERIFY FALLIDO — faltan: ${missing.join(', ')}. Usa --apply.`);
        process.exitCode = 1;
        return;
      }
      const withFx = await rowsWithFxRateUsd(prisma);
      console.log(
        `${TAG} VERIFY OK — 3 tablas + 3 columnas + 4 índices presentes · filas con fxRateUsd: ${withFx}`
      );
      return;
    }

    if (options.mode === 'dry-run') {
      console.log(`${TAG} DDL propuesto (no se ejecuta):`);
      for (const line of proposeDdl(preState)) {
        console.log(line);
      }
      console.log(`${TAG} DRY-RUN: no se escribió nada. Usa --apply para aplicar.`);
      return;
    }

    await applyChanges(prisma, preState);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(`${TAG} ERROR:`, error instanceof Error ? error.message : error);
  process.exit(1);
});