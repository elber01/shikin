#!/usr/bin/env bun
/**
 * Aplica los cambios de schema a la base de datos de Turso directamente
 * usando @libsql/client, ya que Prisma db push no funciona con URLs libsql://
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
    // Verificar si la tabla Transaction existe
    console.log('\n📋 Verificando esquema actual...');
    const tablesResult = await client.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'Transaction'",
    });
    
    if (tablesResult.rows.length === 0) {
      console.log('❌ Error: La tabla Transaction no existe');
      process.exit(1);
    }
    
    console.log('✅ Tabla Transaction encontrada');
    
    // Verificar si la columna fitid ya existe usando una consulta simple
    console.log('   Verificando si la columna fitid existe...');
    let hasFitid = false;
    try {
      await client.execute({
        sql: 'SELECT fitid FROM Transaction LIMIT 1',
      });
      hasFitid = true;
    } catch (err) {
      // Si la columna no existe, esta consulta fallará
      hasFitid = false;
    }
    
    if (hasFitid) {
      console.log('✅ La columna fitid ya existe');
      console.log('   No se需要做 cambios');
      return;
    }
    
    console.log('   La columna fitid no existe, procediendo con la migración...');
    
    console.log('\n📝 Aplicando cambios de schema...');
    
    // 1. Agregar la columna fitid
    console.log('   1. Agregando columna fitid...');
    await client.execute({
      sql: 'ALTER TABLE "Transaction" ADD COLUMN fitid TEXT',
    });
    console.log('   ✅ Columna fitid agregada');
    
    // 2. Crear el índice único
    console.log('   2. Creando índice único [userId, fitid]...');
    await client.execute({
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_userId_fitid_key" ON "Transaction"(userId, fitid)',
    });
    console.log('   ✅ Índice único creado');
    
    console.log('\n✅ Migración completada exitosamente');
    console.log('   La base de datos de producción ahora está sincronizada');
    
  } catch (error) {
    console.error('\n❌ Error durante la migración:', error);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();