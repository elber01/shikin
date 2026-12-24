/**
 * Reset user password in Turso.
 * 
 * Usage:
 *   bun scripts/reset-user-password.js <email> <new-password>
 * 
 * Required environment variables:
 *   TURSO_URL - Your Turso database URL
 *   TURSO_AUTH_TOKEN - Your Turso auth token (MUST be read-write, not read-only)
 */

import { createClient } from '@libsql/client';
import bcrypt from 'bcryptjs';

const TURSO_URL = process.env.TURSO_URL;
const TURSO_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN;

if (!TURSO_URL || !TURSO_AUTH_TOKEN) {
  console.error('❌ Error: TURSO_URL and TURSO_AUTH_TOKEN environment variables required');
  process.exit(1);
}

const email = process.argv[2];
const newPassword = process.argv[3];

if (!email || !newPassword) {
  console.error('❌ Error: Email and new password required');
  console.log('\nUsage:');
  console.log('  bun scripts/reset-user-password.js <email> <new-password>');
  console.log('\nExample:');
  console.log('  bun scripts/reset-user-password.js vicalexcarwash@gmail.com NuevaPassword123');
  console.log('\n⚠️  WARNING: TURSO_AUTH_TOKEN must be a READ-WRITE token, not read-only.');
  process.exit(1);
}

const client = createClient({
  url: TURSO_URL,
  authToken: TURSO_AUTH_TOKEN,
});

async function resetPassword() {
  try {
    console.log(`🔐 Resetting password for: ${email}\n`);
    
    // 1. Find user
    const userResult = await client.execute({
      sql: `SELECT id, email, name, passwordHash FROM User WHERE email = ?`,
      args: [email.toLowerCase()],
    });
    
    if (userResult.rows.length === 0) {
      console.log('❌ User not found in database');
      process.exit(1);
    }
    
    const user = userResult.rows[0];
    console.log(`✅ User found:`);
    console.log(`   ID: ${user.id}`);
    console.log(`   Email: ${user.email}`);
    console.log(`   Name: ${user.name || '(not set)'}`);
    console.log(`   Current hash: ${user.passwordHash.substring(0, 20)}...`);
    
    // 2. Generate new bcrypt hash
    console.log(`\n🔑 Generating new bcrypt hash (12 rounds)...`);
    const newHash = await bcrypt.hash(newPassword, 12);
    console.log(`   New hash: ${newHash.substring(0, 20)}...`);
    
    // 3. Update password in database
    console.log(`\n💾 Updating password in database...`);
    const updateResult = await client.execute({
      sql: `UPDATE User SET passwordHash = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?`,
      args: [newHash, user.id],
    });
    
    if (updateResult.rowsAffected === 0) {
      console.log('❌ Failed to update password (no rows affected)');
      process.exit(1);
    }
    
    console.log(`✅ Password updated successfully!`);
    console.log(`\n📋 Summary:`);
    console.log(`   Email: ${email}`);
    console.log(`   New password: ${newPassword}`);
    console.log(`   You can now login with these credentials.`);
    
  } catch (error) {
    console.error('\n❌ Error resetting password:');
    console.error(`   ${error.message}`);
    
    if (error.message.includes('readonly') || error.message.includes('read-only')) {
      console.log('\n💡 The TURSO_AUTH_TOKEN appears to be read-only.');
      console.log('   You need a read-write token to update the password.');
    }
  } finally {
    await client.close();
  }
}

resetPassword();