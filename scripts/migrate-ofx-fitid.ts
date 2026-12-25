#!/usr/bin/env bun
/**
 * migrate-ofx-fitid.ts — T1.3 (ola 1): columna ADITIVA `Transaction.fitid`
 * + índice único `(userId, fitid)` para el dedup de importaciones OFX.
 * Espejo EXACTO de `prisma/schema.prisma` (spec: `SDD.md` §4.2).
 *
 * Solo opera sobre la tabla `Transaction` (una columna + un índice):
 * **nunca** toca otras tablas, ni filas existentes (la columna es nullable
 * y SQLite/libSQL permiten NULOS múltiples en un unique ⇒ las filas sin
 * FITID no chocan entre sí).
 *
 * ── Uso ──────────────────────────────────────────────────────────────────────
 *   bun run scripts/migrate-ofx-fitid.ts              # dry-run (por defecto)
 *   bun run scripts/migrate-ofx-fitid.ts --dry-run    # dry-run explícito
 *   bun run scripts/migrate-ofx-fitid.ts --apply      # columna + índice (con manifest)
 *   bun run scripts/migrate-ofx-fitid.ts --verify     # comprueba estructura + conteos
 *   bun run scripts/migrate-ofx-fitid.ts --rollback db/ofx-fitid.<ts>.backup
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
 *   el dueño por separado — pendiente, como la migración de Telegram).
 * - **Manifest preexistente**: `--apply` escribe ANTES del DDL un manifest
 *   con el estado previo (existencia de la columna/índice + conteo de filas
 *   CON fitid — jamás datos de filas): `db/ofx-fitid.<ts>.backup`
 *   (ignorado por git vía `db/*.backup`).
 * - **Idempotente**: la columna se comprueba con `PRAGMA table_info` antes de
 *   `ALTER TABLE ADD COLUMN` (que fallaría si existiera) y el índice usa
 *   `CREATE UNIQUE INDEX IF NOT EXISTS`; re-aplicar sobre una BD ya migrada
 *   es un no-op.
 * - **Rollback conservador**: SOLO elimina el índice y la columna si NO
 *   existían antes del apply Y hoy NINGUNA fila tiene fitid (sin datos que
 *   perder). Si hay filas con fitid, la columna se conserva y el reporte lo
 *   deja visible (el rollback jamás borra datos). Orden: índice primero
 *   (SQLite no puede droppear una columna indexada).
 * - **Nombre del índice = el de Prisma** (`Transaction_userId_fitid_key`,
 *   convención `*_key` para `@@unique`) ⇒ la BD migrada queda ≡ a lo que
 *   `prisma migrate diff` esperaría (sin drift de nombres).
 * - **Sin secretos/PII en la salida**: el destino Turso se imprime sin
 *   `authToken`/credenciales y los reportes son solo conteos.
 */

import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { PrismaLibSQL } from '@prisma/adapter-libsql';

type Mode = 'dry-run' | 'apply' | 'verify' | 'rollback';

interface CliOptions {
  mode: Mode;
  rollbackFile?: string;
  allowProduction: boolean;
}

/** Contenido del manifest que `--apply` escribe ANTES de tocar la BD. */
interface BackupManifest {
  createdAt: string;
  migration: 'ofx-fitid';
  /** La columna `fitid` existía antes del apply. */
  columnExistedBefore: boolean;
  /** El índice unique existía antes del apply. */
  indexExistedBefore: boolean;
  /** Filas de `Transaction` CON fitid no-NULL al momento del manifest. */
  rowsWithFitid: number;
}

const TABLE = 'Transaction';
const COLUMN = 'fitid';
/** Nombre EXACTO que Prisma genera para `@@unique([userId, fitid])`. */
const INDEX = 'Transaction_userId_fitid_key';

const DEFAULT_FILE_URL = 'file:db/custom.db';
const BACKUP_DIR = 'db';
const BACKUP_PREFIX = 'ofx-fitid';

/**
 * DDL espejo de `prisma/schema.prisma` (model Transaction, SDD.md §4.2).
 * `ALTER TABLE ADD COLUMN` NO tiene forma idempotente en SQLite: la
 * idempotencia se logra comprobando `PRAGMA table_info` antes (ver apply).
 */
const ADD_COLUMN_SQL = `ALTER TABLE "Transaction" ADD COLUMN "fitid" TEXT`;
const CREATE_INDEX_SQL = `CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_userId_fitid_key" ON "Transaction"("userId", "fitid")`;

const TAG = '[migrate-ofx-fitid]';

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
          'migrate-ofx-fitid — T1.3 (dedup OFX por FITID)',
          '',
          '  (sin flags)         dry-run: estado + DDL propuesto, no escribe',
          '  --dry-run           dry-run explícito',
          '  --apply             agrega Transaction.fitid + índice unique (idempotente, con manifest)',
          '  --verify            comprueba columna + índice y cuenta filas con fitid',
          '  --rollback <file>   elimina columna/índice SOLO si eran nuevos y no hay datos',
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

/** Filas de Transaction CON fitid no-NULL (conteo — jamás datos). */
async function rowsWithFitid(prisma: PrismaClient): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM "Transaction" WHERE "fitid" IS NOT NULL`
  );
  return Number(rows[0]?.n ?? 0);
}

interface PreState {
  tableExists: boolean;
  columnExistedBefore: boolean;
  indexExistedBefore: boolean;
  rowsWithFitid: number;
}

async function readPreState(prisma: PrismaClient): Promise<PreState> {
  const table = await tableExists(prisma, TABLE);
  if (!table) {
    return {
      tableExists: false,
      columnExistedBefore: false,
      indexExistedBefore: false,
      rowsWithFitid: 0,
    };
  }
  const column = await columnExists(prisma, TABLE, COLUMN);
  return {
    tableExists: true,
    columnExistedBefore: column,
    indexExistedBefore: await indexExists(prisma, INDEX),
    // Sin columna no puede haber filas con fitid.
    rowsWithFitid: column ? await rowsWithFitid(prisma) : 0,
  };
}

function describePreState(state: PreState): string {
  if (!state.tableExists) return `tabla ${TABLE}: NO existe`;
  const column = state.columnExistedBefore ? 'existe' : 'NO existe';
  const index = state.indexExistedBefore ? 'existe' : 'NO existe';
  return `columna ${COLUMN}: ${column} · índice ${INDEX}: ${index} · filas con fitid: ${state.rowsWithFitid}`;
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

// ─────────────────────────────────────────────────────────────────────────────
// Operaciones
// ─────────────────────────────────────────────────────────────────────────────

/** Escribe el manifest del estado preexistente (conteos — jamás datos de filas). */
function writeManifest(preState: PreState): string {
  const backupDir = join(process.cwd(), BACKUP_DIR);
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const backupPath = join(backupDir, `${BACKUP_PREFIX}.${timestampSlug()}.backup`);

  const manifest: BackupManifest = {
    createdAt: new Date().toISOString(),
    migration: BACKUP_PREFIX,
    columnExistedBefore: preState.columnExistedBefore,
    indexExistedBefore: preState.indexExistedBefore,
    rowsWithFitid: preState.rowsWithFitid,
  };
  writeFileSync(backupPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  console.log(`${TAG} manifest del estado preexistente: ${backupPath}`);
  return backupPath;
}

/** DDL idempotente: columna (vía PRAGMA) + índice unique (IF NOT EXISTS). */
async function applyDdl(prisma: PrismaClient, preState: PreState): Promise<void> {
  if (preState.columnExistedBefore) {
    console.log(`${TAG} columna "${COLUMN}": ya existía (no-op)`);
  } else {
    await prisma.$executeRawUnsafe(ADD_COLUMN_SQL);
    console.log(`${TAG} columna "${TABLE}.${COLUMN}": agregada (ALTER TABLE ADD COLUMN)`);
  }
  await prisma.$executeRawUnsafe(CREATE_INDEX_SQL);
  console.log(`${TAG} índice unique "${INDEX}": garantizado (IF NOT EXISTS)`);
}

async function applyChanges(prisma: PrismaClient, preState: PreState): Promise<string> {
  // 1. Manifest ANTES de escribir.
  const backupPath = writeManifest(preState);

  // 2. DDL idempotente.
  await applyDdl(prisma, preState);

  // 3. Verify inmediato (apply = manifest + DDL + verify).
  const missing = await verifyObjects(prisma);
  if (missing.length > 0) {
    throw new Error(`VERIFY tras apply FALLIDO — faltan: ${missing.join(', ')}`);
  }
  const withFitid = await rowsWithFitid(prisma);
  console.log(`${TAG} verify tras apply OK — filas con fitid: ${withFitid}`);
  console.log(
    `${TAG} rollback: bun run scripts/migrate-ofx-fitid.ts --rollback "${backupPath}"`
  );
  return backupPath;
}

/** Objetos faltantes (vacío ⇒ verify OK). */
async function verifyObjects(prisma: PrismaClient): Promise<string[]> {
  const missing: string[] = [];
  if (!(await columnExists(prisma, TABLE, COLUMN))) {
    missing.push(`columna ${TABLE}.${COLUMN}`);
  }
  if (!(await indexExists(prisma, INDEX))) {
    missing.push(`índice ${INDEX}`);
  }
  return missing;
}

/**
 * Rollback desde el manifest, CONSERVADOR y en dos pasos:
 *
 * 1. **Dato primero**: si hoy hay filas CON fitid, NO se toca NADA (ni la
 *    columna ni el índice — el rollback jamás borra contenido, y dejar la
 *    columna sin su índice sería un estado a medias).
 * 2. Sin datos: se elimina el índice SOLO si lo creó esta migración, y la
 *    columna SOLO si era nueva (índice primero: SQLite no puede droppear
 *    una columna que participa de un índice).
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
    (parsed as BackupManifest).migration !== 'ofx-fitid'
  ) {
    throw new Error(`Manifest con formato inválido: ${absolute}`);
  }
  const manifest = parsed as BackupManifest;

  if (!(await tableExists(prisma, TABLE))) {
    console.log(`${TAG} rollback: la tabla ${TABLE} no existe (nada que hacer)`);
    return;
  }

  const notes: string[] = [];
  const hasColumn = await columnExists(prisma, TABLE, COLUMN);
  const hasIndex = await indexExists(prisma, INDEX);
  const columnWasNew = !manifest.columnExistedBefore;
  const indexWasNew = !manifest.indexExistedBefore;

  // 1. Dato primero: filas con fitid ⇒ no se toca nada.
  const withFitid = hasColumn ? await rowsWithFitid(prisma) : 0;
  if (withFitid > 0) {
    notes.push(
      `columna ${COLUMN}: conserva ${withFitid} fila(s) con fitid (tiene datos — se conserva)`
    );
    if (hasIndex) {
      notes.push(`índice ${INDEX}: se conserva junto con la columna (tiene datos)`);
    }
    for (const line of notes) {
      console.log(`${TAG} rollback: ${line}`);
    }
    console.log(`${TAG} rollback completado desde ${absolute} — nada eliminado (hay datos)`);
    return;
  }

  // 2. Sin datos: índice (solo si lo creó esta migración) + columna (solo si
  //    era nueva). Índice primero.
  if (hasIndex && indexWasNew) {
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "${INDEX}"`);
    console.log(`${TAG} rollback: índice "${INDEX}" eliminado (lo creó esta migración)`);
  } else if (hasIndex) {
    notes.push(`índice ${INDEX}: existía antes del apply (se conserva)`);
  }

  if (!hasColumn) {
    notes.push(`columna ${COLUMN}: ya no existe (nada que hacer)`);
  } else if (!columnWasNew) {
    notes.push(`columna ${COLUMN}: existía antes del apply (se conserva)`);
  } else {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${TABLE}" DROP COLUMN "${COLUMN}"`);
    console.log(
      `${TAG} rollback: columna "${TABLE}.${COLUMN}" eliminada (era nueva y sin datos)`
    );
  }

  for (const line of notes) {
    console.log(`${TAG} rollback: ${line}`);
  }
  console.log(`${TAG} rollback completado desde ${absolute}`);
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

    if (!(await tableExists(prisma, TABLE))) {
      throw new Error(
        `La tabla "${TABLE}" no existe en el destino. Aplica primero el esquema base ` +
          '(esta migración es aditiva sobre una BD ya creada).'
      );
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
      const withFitid = await rowsWithFitid(prisma);
      console.log(
        `${TAG} VERIFY OK — columna ${TABLE}.${COLUMN} + índice ${INDEX} presentes · filas con fitid: ${withFitid}`
      );
      return;
    }

    if (options.mode === 'dry-run') {
      console.log(`${TAG} DDL propuesto (no se ejecuta):`);
      if (!preState.columnExistedBefore) {
        console.log(`${ADD_COLUMN_SQL};`);
      } else {
        console.log(`-- columna "${COLUMN}" ya existe: ALTER omitido (idempotente)`);
      }
      console.log(`${CREATE_INDEX_SQL};`);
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