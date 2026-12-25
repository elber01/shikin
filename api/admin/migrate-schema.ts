import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@libsql/client';

/**
 * Vercel Function temporal para aplicar migraciones de schema a Turso
 * 
 * POST /api/admin/migrate-schema
 * 
 * Requiere: Authorization header con el secret "migrate-2026"
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Solo permitir POST
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Verificar secret
  const authHeader = req.headers.authorization;
  if (authHeader !== 'Bearer migrate-2026') {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const databaseUrl = process.env.DATABASE_URL;
  const tursoAuthToken = process.env.TURSO_AUTH_TOKEN;

  if (!databaseUrl || !tursoAuthToken) {
    return res.status(500).json({ 
      error: 'DATABASE_URL or TURSO_AUTH_TOKEN not configured' 
    });
  }

  try {
    const client = createClient({
      url: databaseUrl,
      authToken: tursoAuthToken,
    });

    // Verificar si la tabla Transaction existe
    const tablesResult = await client.execute({
      sql: "SELECT name FROM sqlite_master WHERE type='table' AND name='Transaction'",
    });
    
    if (tablesResult.rows.length === 0) {
      return res.status(400).json({ error: 'Transaction table not found' });
    }

    // Verificar si la columna fitid ya existe
    const columnsResult = await client.execute({
      sql: "PRAGMA table_info(Transaction)",
    });
    
    const hasFitid = columnsResult.rows.some((row: any) => row.name === 'fitid');
    
    if (hasFitid) {
      await client.close();
      return res.status(200).json({ 
        message: 'Migration already applied',
        status: 'already_applied'
      });
    }

    // Aplicar migración
    await client.execute({
      sql: 'ALTER TABLE Transaction ADD COLUMN fitid TEXT',
    });

    await client.execute({
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS Transaction_userId_fitid_key ON Transaction(userId, fitid)',
    });

    await client.close();

    return res.status(200).json({ 
      message: 'Migration applied successfully',
      status: 'success',
      changes: [
        'Added column: Transaction.fitid (TEXT)',
        'Created index: Transaction_userId_fitid_key (userId, fitid)'
      ]
    });

  } catch (error) {
    console.error('Migration error:', error);
    return res.status(500).json({ 
      error: 'Migration failed',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}