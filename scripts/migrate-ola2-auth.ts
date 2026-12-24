#!/usr/bin/env bun
/**
 * migrate-ola2-auth.ts — Ola 2 · Paso 3: crea el objeto del reset de
 * contraseña (`PasswordResetToken`) con sus índices. Espejo EXACTO de
 * `prisma/schema.prisma` (spec: `docs/specs/auth-hardening.md` §6.4).
 *
 * Solo opera sobre la tabla NUEVA y sus 3 índices: **nunca** toca los modelos
 * existentes (ni una columna, ni un índice, ni una fila).
 *
 * ── Uso ──────────────────────────────────────────────────────────────────────
 *   bun run scripts/migrate-ola2-auth.ts              # dry-run (por defecto)
 *   bun run scripts/migrate-ola2-auth.ts --dry-run    # dry-run explícito
 *   bun run scripts/migrate-ola2-auth.ts --apply      # crea el objeto (con manifest)
 *   bun run scripts/migrate-ola2-auth.ts --verify     # comprueba estructura + conteos
 *   bun run scripts/migrate-ola2-auth.ts --rollback db/ola2-auth.<ts>.backup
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
 *   el dueño por separado).
 * - **Manifiesto preexistente**: `--apply` escribe ANTES del DDL un manifest
 *   con el estado previo (existencia + conteo de filas — jamás datos de filas,
 *   hashes ni tokens): `db/ola2-auth.<ts>.backup` (ignorado por git vía
 *   `db/*.backup`).
 * - **Idempotente**: `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT
 *   EXISTS`; re-aplicar sobre una BD ya migrada es un no-op.
 * - **Rollback conservador**: desde el manifest, SOLO elimina la tabla si NO
 *   existía antes del apply Y hoy está VACÍA. Si tiene filas —o existía antes—
 *   se conserva (nunca se borran datos); el reporte lo deja visible.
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

/** Estado previo de la tabla nueva, tal como queda registrado en el manifest. */
interface TablePreState {
  table: string;
  existedBefore: boolean;
  rows: number;
}

/** Contenido del manifest que `--apply` escribe ANTES de tocar la BD. */
interface BackupManifest {
  createdAt: string;
  migration: 'ola2-auth';
  objects: TablePreState[];
}

/** La tabla nueva (única — el reset de contraseña de la Ola 2). */
const TABLES = ['PasswordResetToken'] as const;

/**
 * Índices de la tabla (el `*_key` es el unique del schema; el resto son
 * índices de consulta/purga — espejo de `prisma/schema.prisma`).
 */
const INDEXES_BY_TABLE: Record<(typeof TABLES)[number], string[]> = {
  PasswordResetToken: [
    'PasswordResetToken_tokenHash_key',
    'PasswordResetToken_userId_idx',
    'PasswordResetToken_expiresAt_idx',
  ],
};

const DEFAULT_FILE_URL = 'file:db/custom.db';
const BACKUP_DIR = 'db';
const BACKUP_PREFIX = 'ola2-auth';

/**
 * DDL espejo de `prisma/schema.prisma` (modelo `PasswordResetToken`, §6.4 de
 * la spec — generado con `prisma migrate diff --from-empty --to-schema-datamodel`).
 * Si el schema cambia, este DDL cambia con él (misma fuente de verdad).
 */
const CREATE_TABLE_SQL: Record<(typeof TABLES)[number], string> = {
  PasswordResetToken: `CREATE TABLE IF NOT EXISTS "PasswordResetToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PasswordResetToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
};

const CREATE_INDEX_SQL: string[] = [
  `CREATE UNIQUE INDEX IF NOT EXISTS "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash")`,
  `CREATE INDEX IF NOT EXISTS "PasswordResetToken_userId_idx" ON "PasswordResetToken"("userId")`,
  `CREATE INDEX IF NOT EXISTS "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken"("expiresAt")`,
];

const TAG = '[migrate-ola2-auth]';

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
          'migrate-ola2-auth — Ola 2 · Paso 3 (reset de contraseña)',
          '',
          '  (sin flags)         dry-run: estado + DDL propuesto, no escribe',
          '  --dry-run           dry-run explícito',
          '  --apply             crea PasswordResetToken + 3 índices (idempotente, con manifest)',
          '  --verify            comprueba estructura y conteos del objeto',
          '  --rollback <file>   elimina SOLO el objeto nuevo si quedó vacío',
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
// Estado del objeto (solo lectura — SQLite/Turso comparten sqlite_master)
// ─────────────────────────────────────────────────────────────────────────────

async function tableExists(prisma: PrismaClient, table: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    table
  );
  return rows.length > 0;
}

async function indexExists(prisma: PrismaClient, index: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='index' AND name = ?",
    index
  );
  return rows.length > 0;
}

async function rowCount(prisma: PrismaClient, table: string): Promise<number> {
  // `table` viene de la constante TABLES (nunca de entrada externa).
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM "${table}"`
  );
  return Number(rows[0]?.n ?? 0);
}

/** Estado preexistente de la tabla nueva (existencia + conteos — sin datos). */
async function readPreState(prisma: PrismaClient): Promise<TablePreState[]> {
  const state: TablePreState[] = [];
  for (const table of TABLES) {
    const existed = await tableExists(prisma, table);
    state.push({
      table,
      existedBefore: existed,
      rows: existed ? await rowCount(prisma, table) : 0,
    });
  }
  return state;
}

function describePreState(state: TablePreState[]): string {
  return state
    .map((entry) => {
      if (!entry.existedBefore) return `${entry.table}: NO existe`;
      return `${entry.table}: existe · filas: ${entry.rows}`;
    })
    .join(' · ');
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

// ─────────────────────────────────────────────────────────────────────────────
// Operaciones
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verifica que la tabla y sus 3 índices existen. Devuelve la lista de objetos
 * faltantes (vacía ⇒ verify OK) junto con los conteos de filas.
 */
async function verifyObjects(
  prisma: PrismaClient
): Promise<{ missing: string[]; counts: Record<string, number> }> {
  const missing: string[] = [];
  const counts: Record<string, number> = {};

  for (const table of TABLES) {
    if (!(await tableExists(prisma, table))) {
      missing.push(`tabla ${table}`);
      continue;
    }
    counts[table] = await rowCount(prisma, table);
    for (const index of INDEXES_BY_TABLE[table]) {
      if (!(await indexExists(prisma, index))) {
        missing.push(`índice ${index}`);
      }
    }
  }

  return { missing, counts };
}

/** Escribe el manifest del estado preexistente (conteos — jamás datos de filas). */
function writeManifest(preState: TablePreState[]): string {
  const backupDir = join(process.cwd(), BACKUP_DIR);
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const backupPath = join(backupDir, `${BACKUP_PREFIX}.${timestampSlug()}.backup`);

  const manifest: BackupManifest = {
    createdAt: new Date().toISOString(),
    migration: BACKUP_PREFIX,
    objects: preState,
  };
  writeFileSync(backupPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  console.log(`${TAG} manifest del estado preexistente: ${backupPath}`);
  return backupPath;
}

/** DDL idempotente (una tabla + sus índices). */
async function applyDdl(prisma: PrismaClient): Promise<void> {
  for (const table of TABLES) {
    await prisma.$executeRawUnsafe(CREATE_TABLE_SQL[table]);
    console.log(`${TAG} tabla "${table}": lista (CREATE TABLE IF NOT EXISTS)`);
  }
  for (const statement of CREATE_INDEX_SQL) {
    await prisma.$executeRawUnsafe(statement);
  }
  console.log(`${TAG} índices: ${CREATE_INDEX_SQL.length} garantizados (IF NOT EXISTS)`);
}

async function applyChanges(prisma: PrismaClient): Promise<string> {
  // 1. Estado preexistente y manifest ANTES de escribir.
  const preState = await readPreState(prisma);
  const backupPath = writeManifest(preState);

  // 2. DDL idempotente.
  await applyDdl(prisma);

  // 3. Verify inmediato (apply = backup + DDL + verify).
  const { missing, counts } = await verifyObjects(prisma);
  if (missing.length > 0) {
    throw new Error(`VERIFY tras apply FALLIDO — faltan: ${missing.join(', ')}`);
  }
  const summary = TABLES.map((table) => `${table}: ${counts[table]}`).join(' · ');
  console.log(`${TAG} verify tras apply OK — filas por tabla → ${summary}`);
  console.log(
    `${TAG} rollback: bun run scripts/migrate-ola2-auth.ts --rollback "${backupPath}"`
  );
  return backupPath;
}

/**
 * Rollback desde el manifest: SOLO elimina la tabla si NO existía antes del
 * apply Y hoy está vacía. Si tiene filas (o existía antes) se conserva — el
 * pre-scan es previo a CUALQUIER drop. Las tablas ajenas a esta migración no
 * están en el manifest ⇒ jamás se tocan. Sus índices se eliminan con la tabla.
 */
async function rollback(prisma: PrismaClient, backupPath: string): Promise<void> {
  const absolute = isAbsolute(backupPath) ? backupPath : resolve(process.cwd(), backupPath);
  if (!existsSync(absolute)) {
    throw new Error(`No existe el manifest: ${absolute}`);
  }
  const parsed: unknown = JSON.parse(readFileSync(absolute, 'utf-8'));
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as BackupManifest).objects)) {
    throw new Error(`Manifest con formato inválido: ${absolute}`);
  }
  const manifest = parsed as BackupManifest;

  const known = new Set<string>(TABLES);
  const droppable: string[] = [];
  const preserved: string[] = [];

  for (const entry of manifest.objects) {
    // Defensa en profundidad: el manifest solo puede nombrar la tabla nueva —
    // cualquier otra entrada se ignora (nunca se borra nada ajeno).
    if (!known.has(entry.table)) {
      preserved.push(`${entry.table}: ajena a esta migración (ignorada)`);
      continue;
    }
    if (entry.existedBefore) {
      preserved.push(`${entry.table}: existía antes del apply (se conserva)`);
      continue;
    }
    if (!(await tableExists(prisma, entry.table))) {
      preserved.push(`${entry.table}: ya no existe (nada que hacer)`);
      continue;
    }
    const rows = await rowCount(prisma, entry.table);
    if (rows > 0) {
      // Con datos NO se toca: el rollback jamás borra contenido.
      preserved.push(`${entry.table}: conserva ${rows} fila(s) (tiene datos)`);
    } else {
      droppable.push(entry.table);
    }
  }

  for (const table of droppable) {
    await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${table}"`);
    console.log(`${TAG} rollback: tabla "${table}" eliminada (nueva y vacía; índices incluidos)`);
  }

  for (const line of preserved) {
    console.log(`${TAG} rollback: ${line}`);
  }
  console.log(
    `${TAG} rollback completado desde ${absolute} — eliminadas: ${droppable.length} · conservadas: ${preserved.length}`
  );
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

    const preState = await readPreState(prisma);
    console.log(`${TAG} estado de la tabla nueva → ${describePreState(preState)}`);

    if (options.mode === 'verify') {
      const { missing, counts } = await verifyObjects(prisma);
      if (missing.length > 0) {
        console.error(`${TAG} VERIFY FALLIDO — faltan: ${missing.join(', ')}. Usa --apply.`);
        process.exitCode = 1;
        return;
      }
      const summary = TABLES.map((table) => `${table}: ${counts[table]}`).join(' · ');
      console.log(`${TAG} VERIFY OK — 1 tabla + 3 índices presentes · filas → ${summary}`);
      return;
    }

    if (options.mode === 'dry-run') {
      console.log(`${TAG} DDL propuesto (no se ejecuta):`);
      for (const table of TABLES) {
        console.log(CREATE_TABLE_SQL[table]);
      }
      for (const statement of CREATE_INDEX_SQL) {
        console.log(`${statement};`);
      }
      console.log(`${TAG} DRY-RUN: no se escribió nada. Usa --apply para aplicar.`);
      return;
    }

    await applyChanges(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(`${TAG} ERROR:`, error instanceof Error ? error.message : error);
  process.exit(1);
});