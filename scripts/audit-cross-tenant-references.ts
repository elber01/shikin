#!/usr/bin/env bun
/**
 * Auditoría B4 de referencias cross-tenant — SOLO LECTURA / dry-run natural.
 *
 * Uso:
 *   DATABASE_URL=file:/ruta/audit.db bun scripts/audit-cross-tenant-references.ts
 *   DATABASE_URL=libsql://... bun scripts/audit-cross-tenant-references.ts --allow-production
 *
 * No importa `src/lib/db.ts`: así nunca ejecuta ensureDb, seeds ni DDL. Usa
 * `@libsql/client` directamente y TODAS las consultas corren dentro de una
 * transacción `read`; no existe modo apply ni ninguna sentencia de escritura.
 * La salida contiene exclusivamente conteos y buckets de tipos conocidos.
 */

import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  createClient,
  type Client,
  type Row,
  type Transaction as LibsqlTransaction,
  type Value,
} from '@libsql/client';
import {
  summarizeReferenceAudit,
  type AuditAccountRow,
  type AuditBudgetItemRow,
  type AuditBudgetRow,
  type AuditCategoryRow,
  type AuditTransactionRow,
  type ReferenceAuditData,
  type ReferenceAuditSummary,
} from '../src/lib/services/reference-ownership-core';

interface CliOptions {
  readonly allowProduction: boolean;
  readonly help: boolean;
}

interface DatabaseTarget {
  readonly url: string;
  readonly authToken?: string;
  readonly kind: 'file' | 'libsql';
}

class AuditUsageError extends Error {}

function printHelp(): void {
  console.log(
    [
      'audit-cross-tenant-references — informe de solo lectura (dry-run por naturaleza)',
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

function requiredString(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') {
    throw new Error(`Columna ${column} con tipo inesperado`);
  }
  return value;
}

function nullableString(row: Row, column: string): string | null {
  const value = row[column];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`Columna ${column} con tipo inesperado`);
  }
  return value;
}

function requiredBoolean(row: Row, column: string): boolean {
  const value: Value = row[column];
  if (value === 1 || value === BigInt(1) || value === '1') return true;
  if (value === 0 || value === BigInt(0) || value === '0') return false;
  throw new Error(`Columna ${column} con tipo inesperado`);
}

async function readAuditData(transaction: LibsqlTransaction): Promise<ReferenceAuditData> {
  // Solo columnas mínimas de ownership/clasificación: nunca nombres, emails,
  // descripciones, importes, monedas, tags ni timestamps.
  const accountRows = await transaction.execute('SELECT id, userId FROM "Account"');
  const accounts: AuditAccountRow[] = accountRows.rows.map((row) => ({
    id: requiredString(row, 'id'),
    userId: requiredString(row, 'userId'),
  }));

  const categoryRows = await transaction.execute('SELECT id, userId, isSystem FROM "Category"');
  const categories: AuditCategoryRow[] = categoryRows.rows.map((row) => ({
    id: requiredString(row, 'id'),
    userId: nullableString(row, 'userId'),
    isSystem: requiredBoolean(row, 'isSystem'),
  }));

  const transactionRows = await transaction.execute(
    'SELECT userId, type, fromAccountId, toAccountId, categoryId FROM "Transaction"'
  );
  const transactions: AuditTransactionRow[] = transactionRows.rows.map((row) => ({
    userId: requiredString(row, 'userId'),
    type: requiredString(row, 'type'),
    fromAccountId: requiredString(row, 'fromAccountId'),
    toAccountId: requiredString(row, 'toAccountId'),
    categoryId: nullableString(row, 'categoryId'),
  }));

  const budgetRows = await transaction.execute('SELECT id, userId FROM "Budget"');
  const budgets: AuditBudgetRow[] = budgetRows.rows.map((row) => ({
    id: requiredString(row, 'id'),
    userId: requiredString(row, 'userId'),
  }));

  const budgetItemRows = await transaction.execute('SELECT budgetId, categoryId FROM "BudgetItem"');
  const budgetItems: AuditBudgetItemRow[] = budgetItemRows.rows.map((row) => ({
    budgetId: requiredString(row, 'budgetId'),
    categoryId: requiredString(row, 'categoryId'),
  }));

  return { accounts, categories, transactions, budgets, budgetItems };
}

async function runAudit(target: DatabaseTarget): Promise<ReferenceAuditSummary> {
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
      const data = await readAuditData(transaction);
      return summarizeReferenceAudit(data);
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
  console.log(
    JSON.stringify(
      {
        audit: 'cross_tenant_references',
        mode: 'read_only',
        targetKind: target.kind,
        ...summary,
      },
      null,
      2
    )
  );
}

main().catch((error: unknown) => {
  if (error instanceof AuditUsageError) {
    console.error(`[audit-cross-tenant] ${error.message}`);
  } else {
    // Nunca imprimir message/stack crudos: pueden contener SQL, rutas o URL con credenciales.
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error(`[audit-cross-tenant] Lectura abortada (${name}); 0 escrituras ejecutadas.`);
  }
  process.exitCode = 1;
});
