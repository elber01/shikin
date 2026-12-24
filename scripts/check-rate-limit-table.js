/**
 * Check if RateLimitBucket table exists in Turso.
 * 
 * Usage:
 *   bun scripts/check-rate-limit-table.js
 * 
 * Required environment variables:
 *   TURSO_URL - Your Turso database URL
 *   TURSO_AUTH_TOKEN - Your Turso auth token
 */

import { createClient } from '@libsql/client';

const TURSO_URL = process.env.TURSO_URL;
const TURSO_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN;

if (!TURSO_URL || !TURSO_AUTH_TOKEN) {
  console.error('❌ Error: TURSO_URL and TURSO_AUTH_TOKEN environment variables required');
  process.exit(1);
}

const client = createClient({
  url: TURSO_URL,
  authToken: TURSO_AUTH_TOKEN,
});

async function checkTable() {
  try {
    console.log('🔍 Checking if RateLimitBucket table exists in Turso...\n');
    
    // Check if table exists
    const tableCheck = await client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type='table' AND name='RateLimitBucket'`,
      args: [],
    });
    
    if (tableCheck.rows.length === 0) {
      console.log('❌ Table RateLimitBucket DOES NOT EXIST in Turso');
      console.log('\n💡 Solution: Run the migration to create the table');
      return;
    }
    
    console.log('✅ Table RateLimitBucket EXISTS in Turso');
    
    // Check table structure
    const tableInfo = await client.execute({
      sql: `PRAGMA table_info(RateLimitBucket)`,
      args: [],
    });
    
    console.log('\n📋 Table structure:');
    for (const row of tableInfo.rows) {
      console.log(`   - ${row.name} (${row.type})`);
    }
    
    // Count rows
    const countResult = await client.execute({
      sql: `SELECT COUNT(*) as count FROM RateLimitBucket`,
      args: [],
    });
    
    const count = countResult.rows[0]?.count || 0;
    console.log(`\n📊 Rows in table: ${count}`);
    
    if (count > 0) {
      // Show sample rows
      const sample = await client.execute({
        sql: `SELECT id, hits, windowStartMs, expiresAtMs FROM RateLimitBucket LIMIT 3`,
        args: [],
      });
      
      console.log('\n📋 Sample rows:');
      for (const row of sample.rows) {
        console.log(`   - id: ${row.id}, hits: ${row.hits}, expiresAt: ${new Date(Number(row.expiresAtMs)).toISOString()}`);
      }
    }
    
  } catch (error) {
    console.error('\n❌ Error checking table:');
    console.error(`   ${error.message}`);
  } finally {
    await client.close();
  }
}

checkTable();