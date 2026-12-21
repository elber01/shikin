import { PrismaClient } from '@prisma/client'
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
// Note: We import PrismaLibSQL (the adapter factory) from @prisma/adapter-libsql.
// The factory accepts a CONFIG object ({url, authToken}) — not a pre-instantiated
// libsql client — and internally calls @libsql/client's createClient(config).
import { PrismaLibSQL } from '@prisma/adapter-libsql'

/**
 * DATABASE_URL resolution — three modes:
 *
 * 1. **Turso / libSQL (production)**: if `DATABASE_URL` starts with `libsql:`,
 *    use the `@prisma/adapter-libsql` driver. This is the persistent path —
 *    writes survive cold starts because Turso is a real (serverless) DB.
 *
 * 2. **Local file SQLite (sandbox dev)**: if `DATABASE_URL` starts with `file:`,
 *    use Prisma's default SQLite driver against that file. This is the
 *    sandbox dev path.
 *
 * 3. **Vercel fallback (explicit opt-in only)**: detect a writable tmp dir and
 *    use a bundled `db/seed.db` as the initial data. Writes don't survive cold
 *    starts in this mode — only useful for disposable demos.
 *
 * The Turso mode (1) is the required production path because it gives real
 * persistence without cold-start data loss.
 */

// Use OS tmpdir() — in Vercel serverless this is /tmp on Linux
const OS_TMP = tmpdir() || '/tmp'

function detectWritableDir(): string {
  const candidates = [OS_TMP, '/tmp', process.cwd(), join(process.cwd(), 'db'), '.']
  for (const dir of candidates) {
    try {
      try { mkdirSync(dir, { recursive: true }) } catch {}
      const testFile = join(dir, `.finzen-write-test-${Date.now()}.txt`)
      writeFileSync(testFile, 'ok', { flag: 'w' })
      try { writeFileSync(testFile, '', { flag: 'w' }) } catch {}
      return dir
    } catch {}
  }
  return process.cwd()
}

const WRITABLE_DIR = detectWritableDir()
const RESOLVED_DB_PATH = join(WRITABLE_DIR, 'finzen.db')

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
  __finzenDbInitialized?: boolean
  __finzenDbInitPromise?: Promise<void>
}

/**
 * Descripción segura de la URL de BD para los logs: elimina el query string
 * (p. ej. `?authToken=…` de Turso) y trunca. Los secretos de conexión
 * (authToken) NUNCA se loguean.
 */
function safeDbUrlLabel(rawUrl: string): string {
  if (!rawUrl) return '(unset)'
  const withoutQuery = rawUrl.split('?')[0]
  return withoutQuery.length > 60 ? `${withoutQuery.substring(0, 60)}...` : withoutQuery
}

/**
 * Log de infraestructura saneado: solo ámbito y tipo de error. Nunca mensajes
 * crudos de SQL, URLs, tokens, ids, correos ni datos de filas.
 */
function logDbFailure(scope: string, error: unknown): void {
  const name = error instanceof Error ? error.name : 'UnknownError'
  console.error(`[finzen] ${scope}`, { name })
}

/**
 * Initialize the DB on cold start.
 *
 * - Turso/libSQL: run a read-only health check. The initialized flag is set
 *   ONLY after that check succeeds; failures propagate so no data access is
 *   attempted with a broken connection.
 * - File SQLite: retain the legacy local seed-file/schema preparation. The
 *   development seed may create its local user and demo key. Production NEVER
 *   creates users or API keys (existing keys are neither read nor revoked).
 *
 * The promise memoization lives in `ensureDb`, which shares concurrent cold
 * starts and clears both promise and flag after a failure for an honest retry.
 */
async function ensureSchemaIfVercel(prisma: PrismaClient): Promise<void> {
  if (globalForPrisma.__finzenDbInitialized) return

  try {
    // Re-evaluate DATABASE_URL at runtime (Vercel env vars are injected here)
    const runtimeDbUrl = process.env.DATABASE_URL || ''
    const isLibsql = runtimeDbUrl.startsWith('libsql:')
    console.log(`[finzen] ensureSchema starting. DB URL: ${safeDbUrlLabel(runtimeDbUrl)}${isLibsql ? ' (libsql/Turso)' : ' (file SQLite)'}`)
    console.log(`[finzen] process.cwd(): ${process.cwd()}`)

    // ── Turso path: external persistent DB, no need to copy seed files ──
    // The schema is managed outside runtime. This query is the health gate:
    // no write happens here and a failure leaves the instance uninitialized.
    if (isLibsql) {
      const userCount = await prisma.user.count()
      console.log(`[finzen] Turso DB healthy. Users: ${userCount}`)
      globalForPrisma.__finzenDbInitialized = true
      console.log('[finzen] DB initialization complete (Turso mode)')
      return
    }

    // ── File SQLite path: copy seed DB to /tmp on cold start ──────────
    const seedCandidatePaths = [
      join(process.cwd(), 'db/seed.db'),
      join(process.cwd(), 'seed.db'),
      '/var/task/db/seed.db',
      '/var/task/seed.db',
      join(process.cwd(), 'db/custom.db'),
      '/var/task/db/custom.db',
    ]

    let seedDbPath: string | null = null
    for (const p of seedCandidatePaths) {
      try {
        if (existsSync(p)) {
          const stat = readFileSync(p)
          if (stat.length > 0) {
            seedDbPath = p
            console.log(`[finzen] Found seed DB at ${p} (${stat.length} bytes)`)
            break
          }
        }
      } catch {}
    }

    // Check if the resolved file DB is empty (size 0) — if so, populate it.
    let needsPopulation = true
    if (existsSync(RESOLVED_DB_PATH)) {
      const stat = readFileSync(RESOLVED_DB_PATH)
      if (stat.length > 0) {
        needsPopulation = false
        console.log(`[finzen] File DB already exists (${stat.length} bytes) — skipping seed`)
      }
    }

    if (needsPopulation) {
      if (seedDbPath) {
        const seedData = readFileSync(seedDbPath)
        writeFileSync(RESOLVED_DB_PATH, seedData)
        console.log(`[finzen] Copied seed DB (${seedData.length} bytes)`)
      } else {
        // Fall back to creating an empty DB + applying schema.sql
        console.warn('[finzen] No seed DB found — creating empty DB from schema.sql')
        try {
          writeFileSync(RESOLVED_DB_PATH, '', { flag: 'w' })
        } catch (error) {
          logDbFailure('Failed to create DB file', error)
        }

        const schemaCandidatePaths = [
          join(process.cwd(), 'db/schema.sql'),
          join(process.cwd(), 'schema.sql'),
          '/var/task/db/schema.sql',
          '/var/task/schema.sql',
        ]
        let schemaSql: string | null = null
        for (const p of schemaCandidatePaths) {
          try {
            if (existsSync(p)) {
              schemaSql = readFileSync(p, 'utf-8')
              console.log(`[finzen] Loaded schema.sql from ${p}`)
              break
            }
          } catch {}
        }
        if (schemaSql) {
          const noComments = schemaSql
            .split('\n')
            .filter((line) => !line.trim().startsWith('--'))
            .join('\n')
          const statements = noComments
            .split(';')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
          console.log(`[finzen] Found ${statements.length} DDL statements to execute`)
          for (const stmt of statements) {
            try {
              await prisma.$executeRawUnsafe(stmt)
            } catch (error) {
              const msg = error instanceof Error ? error.message : ''
              if (!msg.includes('already exists')) {
                logDbFailure('DDL error', error)
              }
            }
          }
        }
      }
    }

    if (process.env.NODE_ENV === 'production') {
      // The explicit ephemeral-demo opt-in may prepare a file/schema, but
      // production never auto-provisions identities or credentials.
      await prisma.user.count()
      console.log('[finzen] Production DB healthy; automatic user/API key seed is disabled')
    } else {
      // ── Development-only local seed (idempotent) ─────────────────────
      const existing = await prisma.user.findUnique({
        where: { email: 'hamilton.edwin@gmail.com' },
        select: { id: true },
      })

      let userId: string
      if (existing) {
        userId = existing.id
        console.log('[finzen] Local seed user already present')
      } else {
        const { default: bcrypt } = await import('bcryptjs')
        // The local seed password is never a real production credential.
        const passwordHash = await bcrypt.hash(process.env.FINZEN_DEV_SEED_PASSWORD || 'finzen-dev-only', 10)
        const user = await prisma.user.create({
          data: {
            email: 'hamilton.edwin@gmail.com',
            name: 'Edwin',
            passwordHash,
            baseCurrency: 'DOP',
            preferredLang: 'es',
          },
          select: { id: true },
        })
        userId = user.id
        console.log('[finzen] Seeded local development user')
      }

      // Development may create a disposable local demo key. The raw key is
      // NEVER logged; production does not execute any part of this block.
      const existingKeys = await prisma.apiKey.findMany({
        where: { userId },
        select: { id: true, name: true, keyPrefix: true, isActive: true },
      })
      console.log(`[finzen] Local seed user has ${existingKeys.length} existing API key(s)`)

      const hasDemoKey = existingKeys.some((k) => k.name === 'Production demo key')
      if (!hasDemoKey) {
        const { createHash, randomBytes } = await import('crypto')
        const rawKey = 'fz_prod_demo_' + randomBytes(8).toString('hex')
        const keyHash = createHash('sha256').update(rawKey).digest('hex')
        const keyPrefix = rawKey.substring(0, 12) + '...'
        await prisma.apiKey.create({
          data: {
            userId,
            name: 'Production demo key',
            keyHash,
            keyPrefix,
            permissions: 'read,write',
          },
        })
        console.log('[finzen] Created local development demo API key; use the in-app manager for usable keys')
      } else {
        console.log('[finzen] Local development demo key already exists')
      }
    }

    globalForPrisma.__finzenDbInitialized = true
    console.log('[finzen] DB initialization complete')
  } catch (error) {
    globalForPrisma.__finzenDbInitialized = false
    logDbFailure('DB initialization/health check failed', error)
    throw new Error('[finzen] Database initialization failed')
  }
}

function createPrismaClient(): PrismaClient {
  // Re-read DATABASE_URL at function call time (not at module load time).
  // Next.js standalone bundle in Vercel evaluates env vars at runtime, but
  // they may not be available at module-eval time during the build phase.
  const runtimeDbUrl = process.env.DATABASE_URL || ''
  const isLibsql = runtimeDbUrl.startsWith('libsql:')
  console.log(`[finzen] Creating PrismaClient. URL: ${safeDbUrlLabel(runtimeDbUrl)} libsql=${isLibsql}`)

  // ── Turso / libSQL path ────────────────────────────────────────
  if (isLibsql) {
    try {
      console.log('[finzen] Creating libsql client with URL from env')
      // PrismaLibSQL accepts a CONFIG object ({ url, authToken }), not a client.
      const libsqlConfig: { url: string; authToken?: string; syncUrl?: string; syncInterval?: number; offline?: boolean } = {
        url: runtimeDbUrl,
      }

      // Extract a query-string token defensively and pass it as config instead.
      try {
        const urlObj = new URL(runtimeDbUrl)
        const authToken = urlObj.searchParams.get('authToken')
        if (authToken) {
          urlObj.searchParams.delete('authToken')
          libsqlConfig.url = urlObj.toString()
          libsqlConfig.authToken = authToken
        }
      } catch {
        // URL parsing might fail for some formats; keep original
      }

      const adapter = new PrismaLibSQL(libsqlConfig as any)
      console.log('[finzen] Using libsql adapter (Turso), URL: ' + safeDbUrlLabel(libsqlConfig.url))
      // Prisma Driver Adapters handle the connection entirely. The schema's
      // hardcoded file URL only satisfies build-time validation.
      return new PrismaClient({ adapter, log: ['error', 'warn'] })
    } catch (error) {
      // [P0-1] Never silently fall back to ephemeral SQLite in production.
      if (process.env.NODE_ENV === 'production') {
        logDbFailure('libsql adapter initialization failed in production', error)
        throw new Error(
          '[finzen] El adapter libsql/Turso falló al inicializar en producción. ' +
            'Rehusando el fallback a SQLite efímero. Revisa DATABASE_URL y las credenciales de Turso.'
        )
      }
      logDbFailure('libsql adapter failed in development; falling back to file SQLite', error)
    }
  }

  // ── File SQLite path (sandbox dev / explicit disposable fallback) ──
  const fallbackUrl = runtimeDbUrl || `file:${RESOLVED_DB_PATH}`
  return new PrismaClient({
    log: ['error', 'warn'],
    datasources: {
      db: {
        url: fallbackUrl,
      },
    },
  })
}

export const db = globalForPrisma.prisma ?? createPrismaClient()

export async function ensureDb(): Promise<void> {
  // ── [P0-1] Fail-fast in production ───────────────────────────────────
  // Ephemeral SQLite gives every lambda its own divergent DB. Production only
  // serves hosted libSQL unless the explicit disposable-demo opt-in is set.
  const runtimeDbUrl = process.env.DATABASE_URL || ''
  const isLibsql = runtimeDbUrl.startsWith('libsql:')
  if (
    process.env.NODE_ENV === 'production' &&
    !isLibsql &&
    !process.env.FINZEN_ALLOW_EPHEMERAL_DB
  ) {
    throw new Error(
      '[finzen] PRODUCCIÓN SIN DB HOSTED: DATABASE_URL no es libsql:// (Turso). ' +
        'Rehusando servir con SQLite efímero (cada lambda tendría su propia DB y se ' +
        'perderían datos — ver auditoría P0-1). Configura DATABASE_URL=libsql://... ' +
        'en Vercel → Project → Settings → Environment Variables.'
    )
  }

  if (globalForPrisma.__finzenDbInitialized) return

  // Share one cold-start initialization between concurrent requests. A failed
  // promise is cleared together with the flag so the NEXT invocation retries;
  // a late caller can never install a stale promise over a newer attempt.
  const pending = globalForPrisma.__finzenDbInitPromise
  if (pending) {
    await pending
    return
  }

  const initialization = ensureSchemaIfVercel(db)
  globalForPrisma.__finzenDbInitPromise = initialization
  try {
    await initialization
    if (globalForPrisma.__finzenDbInitPromise === initialization) {
      globalForPrisma.__finzenDbInitPromise = undefined
    }
  } catch (error) {
    if (globalForPrisma.__finzenDbInitPromise === initialization) {
      globalForPrisma.__finzenDbInitPromise = undefined
      globalForPrisma.__finzenDbInitialized = false
    }
    throw error
  }
}

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
