/**
 * Diagnostic script: check if a user account exists and verify password hash.
 * 
 * Usage:
 *   node scripts/diagnose-user-account.js <email>
 * 
 * Or with Bun:
 *   bun scripts/diagnose-user-account.js <email>
 * 
 * This script will:
 * 1. Check if the user exists in the database
 * 2. Verify the password hash format (without revealing the password)
 * 3. Check if there are any rate limit buckets for this user
 * 4. Report any issues found
 */

import { PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';

const prisma = new PrismaClient();

async function diagnoseUser(email) {
  console.log(`\n🔍 Diagnosing account: ${email}\n`);
  console.log('='.repeat(60));

  try {
    // 1. Check if user exists
    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      select: {
        id: true,
        email: true,
        name: true,
        passwordHash: true,
        baseCurrency: true,
        preferredLang: true,
        theme: true,
        createdAt: true,
      },
    });

    if (!user) {
      console.log('\n❌ USER NOT FOUND');
      console.log(`   The email "${email}" does not exist in the database.`);
      console.log('\n💡 Possible causes:');
      console.log('   - The account was never registered');
      console.log('   - The account was registered in a different environment (local vs production)');
      console.log('   - Typo in the email address');
      console.log('\n✅ Solution:');
      console.log('   Register the account again at /login (mode: register)');
      return;
    }

    console.log('\n✅ USER FOUND');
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
    
    const rateLimitBucket = await prisma.rateLimitBucket.findUnique({
      where: { id: loginScope },
    });

    if (rateLimitBucket) {
      const now = Date.now();
      const windowStart = Number(rateLimitBucket.windowStartMs);
      const expiresAt = Number(rateLimitBucket.expiresAtMs);
      const hits = rateLimitBucket.hits;
      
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
    console.log(`   Account exists: ✅`);
    console.log(`   Password hash format: ${hash.startsWith('$2') ? '✅ bcrypt' : '❌ invalid'}`);
    console.log(`   Rate limited: ${rateLimitBucket && Date.now() < Number(rateLimitBucket.expiresAtMs) && rateLimitBucket.hits >= 10 ? '⚠️ YES' : '✅ NO'}`);
    console.log('='.repeat(60) + '\n');

    if (hash.startsWith('$2')) {
      console.log('💡 If the user still cannot login:');
      console.log('   1. The password they are typing is incorrect');
      console.log('   2. There might be a cookie/session issue in their browser');
      console.log('   3. Try clearing browser cookies for this site');
      console.log('   4. Try incognito/private browsing mode');
    }

  } catch (error) {
    console.error('\n❌ ERROR during diagnosis:');
    console.error(`   ${error.message}`);
    console.error('\n💡 Possible causes:');
    console.error('   - Database connection issue');
    console.error('   - DATABASE_URL not set or incorrect');
    console.error('   - Prisma client not generated (run: bun run db:generate)');
  } finally {
    await prisma.$disconnect();
  }
}

// Get email from command line args
const email = process.argv[2];

if (!email) {
  console.error('❌ Error: Email address required');
  console.log('\nUsage:');
  console.log('  node scripts/diagnose-user-account.js <email>');
  console.log('  bun scripts/diagnose-user-account.js <email>');
  console.log('\nExample:');
  console.log('  bun scripts/diagnose-user-account.js vicalexcarwash@gmail.com');
  process.exit(1);
}

diagnoseUser(email);