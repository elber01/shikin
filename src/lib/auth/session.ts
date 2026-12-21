import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth/auth-options';
import { ensureDb } from '@/lib/db';

/**
 * Resolve the internal session user and initialize the DB infrastructure
 * before the route performs any Prisma access (directly or through a service).
 *
 * Transport responses stay in each route: `null` preserves every existing
 * 401 body. An `ensureDb` failure propagates instead of allowing a request to
 * bypass the production fail-fast or run against an unhealthy database.
 */
export async function getSessionUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return null;

  await ensureDb();
  return userId;
}
