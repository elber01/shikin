/**
 * Diagnostic script: check if a user account exists in TURSO (production).
 * 
 * Usage:
 *   bun scripts/diagnose-user-account-turso.js <email>
 * 
 * Required environment variables:
 *   TURSO_URL - Your Turso database URL (libsql://...)
 *   TURSO_AUTH_TOKEN - Your Turso auth token
 * 
 * Or set DATABASE_URL if it's already configured for Turso.
 * 
 * This script will:
 * 1. Connect to Turso (production database)
 * 2. Check if the user exists
 * 3. Verify the password hash format
 * 4. Check for rate limit buckets
 * 5. Report any issues found
 */

import { createClient } from '@libsql/client';
import { createHash } from 'crypto';

const TURSO_URL = process.env.TURSO_URL || process.env.DATABASE_URL;
const TURSO_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN;

if (!TURSO_URL) {
  console.error('❌ Error: TURSO_URL or DATABASE_URL environment variable required');
  console.log('\nUsage:');
  console.log('  set TURSO_URL=libsql://your-db-url');
  console.log('  set TURSO_AUTH_TOKEN=your-auth-token');
  console.log('  bun scripts/diagnose-user-account-turso.js <email>');
  process.exit(1);
}

const client = createClient({
  url: TURSO_URL,
  authToken: TURSO_AUTH_TOKEN,
});

async function diagnoseUser(email) {
  console.log(`\n🔍 Diagnosing account in TURSO: ${email}\n`);
  console.log('='.repeat(60));

  try {
    // 1. Check if user exists
    const userResult = await client.execute({
      sql: `SELECT id, email, name, passwordHash, baseCurrency, preferredLang, theme, createdAt 
            FROM User 
            WHERE email = ?`,
      args: [email.toLowerCase()],
    });

    if (userResult.rows.length === 0) {
      console.log('\n❌ USER NOT FOUND IN TURSO');
      console.log(`   The email "${email}" does not exist in the production database.`);
      console.log('\n💡 Possible causes:');
      console.log('   - The account was never registered in production');
      console.log('   - The account was registered in local development only');
      console.log('   - Typo in the email address');
      console.log('\n✅ Solution:');
      console.log('   Register the account at your production URL (/login, mode: register)');
      return;
    }

    const user = userResult.rows[0];
    console.log('\n✅ USER FOUND IN TURSO');
    console.log(`   ID: ${user.id}`);
    console.log(`   Email: ${user.email}`);
    console.log(`   Name: ${user.name || '(not set)'}`);
    console.log(`   Base currency: ${user.baseCurrency}`);
    console.log(`   Preferred language: ${user.preferredLang}`);
    console.log(`   Theme: ${user.theme}`);
    console.log(`   Created at: ${user.createdAt}`);

    // 2. Verify password hash format
    console.log('\n🔐 PASSWORD HASH ANALYSIS:');
    const hash = user.passwordHash;
    console.log(`   Hash length: ${hash.length} characters`);
    console.log(`   Hash prefix: ${hash.substring(0, 7)}...`);
    
    if (hash.startsWith('$2a$') || hash.startsWith('$2b$') || hash.startsWith('$2y$')) {
      console.log('   ✅ Hash format: bcrypt (valid)');
      const rounds = hash.substring(4, 6);
      console.log(`   bcrypt rounds: ${rounds}`);
    } else {
      console.log('   ❌ Hash format: UNKNOWN (invalid)');
      console.log('   This user account may be corrupted.');
    }

    // 3. Check for rate limit buckets
    console.log('\n⏱️  RATE LIMIT CHECK:');
    const emailHash = createHash('sha256').update(email.toLowerCase()).digest('hex');
    const loginScope = `login:${emailHash}`;
    
    const rateLimitResult = await client.execute({
      sql: `SELECT id, hits, windowStartMs, expiresAtMs 
            FROM RateLimitBucket 
            WHERE id = ?`,
      args: [loginScope],
    });

    if (rateLimitResult.rows.length > 0) {
      const bucket = rateLimitResult.rows[0];
      const now = Date.now();
      const windowStart = Number(bucket.windowStartMs);
      const expiresAt = Number(bucket.expiresAtMs);
      const hits = Number(bucket.hits);
      
      console.log(`   Login bucket found: ${loginScope}`);
      console.log(`   Hits: ${hits}/10`);
      console.log(`   Window start: ${new Date(windowStart).toISOString()}`);
      console.log(`   Expires at: ${new Date(expiresAt).toISOString()}`);
      
      if (now < expiresAt && hits >= 10) {
        console.log('\n   ⚠️  RATE LIMITED');
        console.log(`   This user has hit the rate limit (10 attempts per 10 minutes).`);
        console.log(`   Wait until ${new Date(expiresAt).toLocaleString()} to try again.`);
      } else if (now < expiresAt) {
        console.log('\n   ✅ Not rate limited (still has attempts available)');
      } else {
        console.log('\n   ✅ Rate limit window expired (no longer limited)');
      }
    } else {
      console.log('   ✅ No rate limit bucket found (user is not rate limited)');
    }

    // 4. Summary
    console.log('\n' + '='.repeat(60));
    console.log('📋 SUMMARY:');
    console.log(`   Account exists in Turso: ✅`);
    console.log(`   Password hash format: ${hash.startsWith('$2') ? '✅ bcrypt' : '❌ invalid'}`);
    console.log(`   Rate limited: ${rateLimitResult.rows.length > 0 && Date.now() < Number(rateLimitResult.rows[0].expiresAtMs) && Number(rateLimitResult.rows[0].hits) >= 10 ? '⚠️ YES' : '✅ NO'}`);
    console.log('='.repeat(60) + '\n');

    if (hash.startsWith('$2')) {
      console.log('💡 If the user still cannot login:');
      console.log('   1. The password they are typing is incorrect');
      console.log('   2. There might be a cookie/session issue in their browser');
      console.log('   3. Try clearing browser cookies for this site');
      console.log('   4. Try incognito/private browsing mode');
      console.log('   5. Check Vercel logs for authentication errors');
    }

  } catch (error) {
    console.error('\n❌ ERROR during diagnosis:');
    console.error(`   ${error.message}`);
    console.error('\n💡 Possible causes:');
    console.error('   - TURSO_URL or TURSO_AUTH_TOKEN not set correctly');
    console.error('   - Turso database is not accessible');
    console.error('   - Network connectivity issue');
    console.error('   - Invalid credentials');
  } finally {
    await client.close();
  }
}

// Get email from command line args
const email = process.argv[2];

if (!email) {
  console.error('❌ Error: Email address required');
  console.log('\nUsage:');
  console.log('  bun scripts/diagnose-user-account-turso.js <email>');
  console.log('\nExample:');
  console.log('  bun scripts/diagnose-user-account-turso.js vicalexcarwash@gmail.com');
  console.log('\nRequired environment variables:');
  console.log('  TURSO_URL=libsql://your-db-url');
  console.log('  TURSO_AUTH_TOKEN=your-auth-token');
  process.exit(1);
}

diagnoseUser(email);