#!/usr/bin/env bun
/**
 * audit-x-undefined.ts — auditoría SOLO LECTURA de filas históricas con el
 * lado virtual corrupto `x_undefined` (T1.1, ola 1).
 *
 * Contexto: antes de T1.1, un payload v1 SIN categoría materializaba
 * `x_undefined` en el lado virtual del asiento (bug latente del contrato v1
 * congelado, deuda D8). T1.1 impide que escrituras NUEVAS lo produzcan
 * (categoría fallback por usuario), pero las filas históricas NO se
 * remedian aquí: esta auditoría solo las CUENTA para que el dueño decida una
 * fase de remediación aparte (patrón `audit-cross-tenant-references.ts`).
 *
 * También cuenta el sentinel heredado `x_uncategorized` (flujo de
 * importación pre-T1.1): misma familia de lado virtual no convencional,
 * mismo criterio de decisión.
 *
 * Uso:
 *   DATABASE_URL=file:/ruta/audit.db bun run scripts/audit-x-undefined.ts
 *   DATABASE_URL=libsql://... bun run scripts/audit-x-undefined.ts --allow-production
 *
 * No importa `src/lib/db.ts`: así nunca ejecuta ensureDb, seeds ni DDL. Usa
 * `@libsql/client` directamente y TODAS las consultas corren dentro de una
 * transacción `read`; no existe modo apply ni ninguna sentencia de escritura.
 * La salida contiene exclusivamente conteos (filas y usuarios distintos —
 * jamás ids, descripciones, importes ni ningún dato de fila).
 */

import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  createClient,
  type Client,
  type Row,
  type Transaction as LibsqlTransaction,
} from '@libsql/client';

interface CliOptions {
  readonly allowProduction: boolean;
  readonly help: boolean;
}

interface DatabaseTarget {
  readonly url: string;
  readonly authToken?: string;
  readonly kind: 'file' | 'libsql';
}

interface SentinelCount {
  readonly transactions: number;
  readonly users: number;
}

interface AuditOutput {
  readonly audit: 'x_undefined_rows';
  readonly mode: 'read_only';
  readonly targetKind: 'file' | 'libsql';
  readonly xUndefined: SentinelCount;
  readonly xUncategorized: SentinelCount;
}

class AuditUsageError extends Error {}

function printHelp(): void {
  console.log(
    [
      'audit-x-undefined — informe de solo lectura (dry-run por naturaleza)',
      '',
      'Cuenta filas históricas con lado virtual `x_undefined` (y el sentinel',
      'heredado `x_uncategorized`). NO remedia nada: la corrección de filas',
      'históricas es una fase aparte con aprobación del dueño.',
      '',
      'Requiere DATABASE_URL explícita (file: o libsql:); nunca usa una BD por defecto.',
      'Un destino libsql exige --allow-production ANTES de crear el cliente/conectar.',
      'El token puede venir en ?authToken=... de DATABASE_URL o en TURSO_AUTH_TOKEN.',
      'No hay modo apply ni escrituras. La salida solo incluye conteos agregados.',
    ].join('\n')
  );
}

function parseArgs(argv: readonly string[]): CliOptions {
  let allowProduction = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--allow-production') {
      allowProduction = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new AuditUsageError(
        'Argumentos no válidos. Esta auditoría no tiene modo de escritura; usa --help.'
      );
    }
  }

  return { allowProduction, help };
}

function resolveExistingFileUrl(rawUrl: string): string {
  const rest = rawUrl.slice('file:'.length);
  const pathPart = rest.split('?')[0];
  if (!pathPart) throw new AuditUsageError('DATABASE_URL file: no contiene una ruta.');

  const absolutePath = isAbsolute(pathPart) ? pathPart : resolve(process.cwd(), pathPart);
  // Un fichero ausente se rechaza ANTES de abrir el cliente: abrirlo podría
  // crear una SQLite nueva, lo que sería incompatible con una auditoría RO.
  if (!existsSync(absolutePath)) {
    throw new AuditUsageError('El fichero SQLite indicado no existe; no se creará uno nuevo.');
  }

  const normalized = absolutePath.replace(/\\/g, '/');
  return `file:${normalized}${rest.slice(pathPart.length)}`;
}

/**
 * Resuelve el destino sin imprimirlo. En libsql separa el token de la URL y
 * aplica el gate de producción antes de que `createClient` pueda ejecutarse.
 */
function resolveTarget(rawUrl: string, allowProduction: boolean): DatabaseTarget {
  if (rawUrl.startsWith('libsql:')) {
    if (!allowProduction) {
      throw new AuditUsageError(
        'Destino libsql rechazado antes de conectar: añade --allow-production solo con autorización expresa.'
      );
    }

    let url = rawUrl;
    let authToken = process.env.TURSO_AUTH_TOKEN;
    try {
      const parsed = new URL(rawUrl);
      authToken = parsed.searchParams.get('authToken') ?? authToken;
      parsed.searchParams.delete('authToken');
      url = parsed.toString();
    } catch {
      // El cliente validará el formato sin que el script registre la URL.
    }

    return { url, authToken, kind: 'libsql' };
  }

  if (rawUrl.startsWith('file:')) {
    return { url: resolveExistingFileUrl(rawUrl), kind: 'file' };
  }

  throw new AuditUsageError('DATABASE_URL debe empezar por file: o libsql:.');
}

function requiredNumber(row: Row, column: string): number {
  const value = row[column];
  const asNumber = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(asNumber)) {
    throw new Error(`Columna ${column} con tipo inesperado`);
  }
  return asNumber;
}

/**
 * Cuenta filas de un sentinel en los dos lados del asiento (sin leer jamás
 * datos de fila: solo COUNT). El patrón `LIKE '%x_undefined%'` cubre además
 * variaciones heredadas (p.ej. `x_undefined ` con espacios).
 */
async function countSentinel(
  transaction: LibsqlTransaction,
  sentinel: string
): Promise<SentinelCount> {
  const pattern = `%${sentinel}%`;
  // `@libsql/client` recibe los parámetros como `{ sql, args }` (nunca
  // interpolados en la cadena: el patrón viaja como parámetro ligado).
  const rows = await transaction.execute({
    sql: `SELECT
       (SELECT COUNT(*) FROM "Transaction"
         WHERE "fromAccountId" LIKE ? OR "toAccountId" LIKE ?) AS rows_n,
       (SELECT COUNT(DISTINCT "userId") FROM "Transaction"
         WHERE "fromAccountId" LIKE ? OR "toAccountId" LIKE ?) AS users_n`,
    args: [pattern, pattern, pattern, pattern],
  });
  const row = rows.rows[0];
  if (!row) throw new Error('Consulta de conteo sin fila');
  return {
    transactions: requiredNumber(row, 'rows_n'),
    users: requiredNumber(row, 'users_n'),
  };
}

async function runAudit(target: DatabaseTarget): Promise<Omit<AuditOutput, 'targetKind'>> {
  const client: Client = createClient({
    url: target.url,
    authToken: target.authToken,
    intMode: 'number',
  });

  try {
    // `read` emite BEGIN TRANSACTION READONLY en libSQL: una escritura sería
    // rechazada por el propio motor, incluso si alguien alterara las queries.
    const transaction = await client.transaction('read');
    try {
      const xUndefined = await countSentinel(transaction, 'x_undefined');
      const xUncategorized = await countSentinel(transaction, 'x_uncategorized');
      return {
        audit: 'x_undefined_rows',
        mode: 'read_only',
        xUndefined,
        xUncategorized,
      };
    } finally {
      transaction.close();
    }
  } finally {
    client.close();
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const rawUrl = process.env.DATABASE_URL?.trim();
  if (!rawUrl) {
    throw new AuditUsageError(
      'DATABASE_URL es obligatoria y explícita; no se usará db/custom.db ni ningún destino por defecto.'
    );
  }

  const target = resolveTarget(rawUrl, options.allowProduction);
  const summary = await runAudit(target);
  const output: AuditOutput = { ...summary, targetKind: target.kind };
  console.log(JSON.stringify(output, null, 2));
}

main().catch((error: unknown) => {
  if (error instanceof AuditUsageError) {
    console.error(`[audit-x-undefined] ${error.message}`);
  } else {
    // Nunca imprimir message/stack crudos: pueden contener SQL, rutas o URL con credenciales.
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error(`[audit-x-undefined] Lectura abortada (${name}); 0 escrituras ejecutadas.`);
  }
  process.exitCode = 1;
});