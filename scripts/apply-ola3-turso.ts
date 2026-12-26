#!/usr/bin/env bun
/**
 * Aplica la migración de Ola 3 a Turso usando @libsql/client directamente
 * (espejo de apply-turso-migration.ts que funcionó para fitid)
 */

import { createClient } from '@libsql/client';

const DATABASE_URL = process.env.DATABASE_URL;
const TURSO_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN;

if (!DATABASE_URL || !TURSO_AUTH_TOKEN) {
  console.error('❌ Error: DATABASE_URL y TURSO_AUTH_TOKEN son requeridos');
  process.exit(1);
}

console.log('🔌 Conectando a Turso...');
console.log('   URL:', DATABASE_URL);

const client = createClient({
  url: DATABASE_URL,
  authToken: TURSO_AUTH_TOKEN,
});

async function main() {
  try {
    // 1. Crear tabla FxRateSnapshot
    console.log('\n📦 Sección fx: Creando tabla FxRateSnapshot...');
    await client.execute({
      sql: `CREATE TABLE IF NOT EXISTS "FxRateSnapshot" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "date" TEXT NOT NULL,
        "rates" TEXT NOT NULL,
        "source" TEXT NOT NULL,
        "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "FxRateSnapshot_date_key" UNIQUE ("date")
      )`,
    });
    console.log('   ✅ Tabla FxRateSnapshot creada');

    // 2. Agregar columna fxRateUsd a Transaction
    console.log('\n📦 Sección fx: Agregando columna fxRateUsd a Transaction...');
    const txColumns = await client.execute({
      sql: 'PRAGMA table_info("Transaction")',
    });
    const hasFxRateUsd = txColumns.rows.some((row: any) => row.name === 'fxRateUsd');
    
    if (!hasFxRateUsd) {
      await client.execute({
        sql: 'ALTER TABLE "Transaction" ADD COLUMN "fxRateUsd" REAL',
      });
      console.log('   ✅ Columna fxRateUsd agregada');
    } else {
      console.log('   ℹ️  Columna fxRateUsd ya existe');
    }

    // 3. Agregar columna currency a BudgetItem
    console.log('\n📦 Sección budgets: Agregando columna currency a BudgetItem...');
    const budgetColumns = await client.execute({
      sql: 'PRAGMA table_info("BudgetItem")',
    });
    const hasCurrency = budgetColumns.rows.some((row: any) => row.name === 'currency');
    
    if (!hasCurrency) {
      await client.execute({
        sql: `ALTER TABLE "BudgetItem" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'USD'`,
      });
      console.log('   ✅ Columna currency agregada');
    } else {
      console.log('   ℹ️  Columna currency ya existe');
    }

    // 4. Agregar columna openingBalance a Account
    console.log('\n📦 Sección accounts: Agregando columna openingBalance a Account...');
    const accountColumns = await client.execute({
      sql: 'PRAGMA table_info("Account")',
    });
    const hasOpeningBalance = accountColumns.rows.some((row: any) => row.name === 'openingBalance');
    
    if (!hasOpeningBalance) {
      await client.execute({
        sql: `ALTER TABLE "Account" ADD COLUMN "openingBalance" REAL NOT NULL DEFAULT 0`,
      });
      console.log('   ✅ Columna openingBalance agregada');
    } else {
      console.log('   ℹ️  Columna openingBalance ya existe');
    }

    // 5. Crear tabla RecurringRule
    console.log('\n📦 Sección recurring: Creando tabla RecurringRule...');
    await client.execute({
      sql: `CREATE TABLE IF NOT EXISTS "RecurringRule" (
        "id" TEXT PRIMARY KEY NOT NULL,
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
      )`,
    });
    
    await client.execute({
      sql: 'CREATE INDEX IF NOT EXISTS "RecurringRule_userId_status_nextRunAt_idx" ON "RecurringRule"("userId", "status", "nextRunAt")',
    });
    console.log('   ✅ Tabla RecurringRule creada con índice');

    // 6. Crear tabla RecurringRun
    console.log('\n📦 Sección recurring: Creando tabla RecurringRun...');
    await client.execute({
      sql: `CREATE TABLE IF NOT EXISTS "RecurringRun" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "ruleId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "scheduledFor" DATETIME NOT NULL,
        "transactionId" TEXT,
        "status" TEXT NOT NULL,
        "reason" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "RecurringRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "RecurringRule" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "RecurringRun_ruleId_scheduledFor_key" UNIQUE ("ruleId", "scheduledFor")
      )`,
    });
    
    await client.execute({
      sql: 'CREATE INDEX IF NOT EXISTS "RecurringRun_userId_idx" ON "RecurringRun"("userId")',
    });
    console.log('   ✅ Tabla RecurringRun creada con índice');

    console.log('\n✅ Migración de Ola 3 completada exitosamente');
    console.log('   La base de datos de producción ahora está sincronizada con el schema');

  } catch (error) {
    console.error('\n❌ Error durante la migración:', error);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();