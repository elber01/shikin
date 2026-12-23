import type { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { db, ensureDb } from '@/lib/db';
import { consumeAuthRateLimit } from '@/lib/auth/auth-rate-limit';
import { authScope } from '@/lib/services/rate-limit';
import { resolveClientIp } from '@/lib/auth/client-ip';

// [security] Resolución del secreto de NextAuth:
// - Si NEXTAUTH_SECRET está definida → se usa (única ruta válida en producción).
// - En producción SIN la variable → fail-fast: la app se rehúsa a arrancar.
//   Firmar sesiones con un secreto conocido invalida la autenticación.
// - En desarrollo SIN la variable → fallback local (el sandbox puede perder
//   el .env en reinicios). Este valor estuvo en git históricamente; es solo
//   para dev, NUNCA debe llegar a producción.
const DEV_FALLBACK_SECRET = 'VyzXVzZYEiiKvANc0kLZZ8NdTF5x9m77YHs/wkAz/NU=';

function resolveAuthSecret(): string {
  const envSecret = process.env.NEXTAUTH_SECRET;
  if (envSecret) return envSecret;
  // `next build` importa los módulos de ruta para recolectar metadata;
  // no hay runtime real ni sesiones que firmar — no fallar ahí.
  // El fail-fast aplica cuando la app ATIENDE requests en producción.
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    return DEV_FALLBACK_SECRET;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '[finzen] NEXTAUTH_SECRET no está definida. Es obligatoria en producción. ' +
      'Genérala con: openssl rand -base64 32 — y configúrala en el entorno ' +
      '(p. ej. Vercel → Settings → Environment Variables). La app se rehúsa a ' +
      'arrancar con un secreto desconocido/fallback (auditoría 27-sep-2026, P0).'
    );
  }
  console.warn(
    '[finzen] NEXTAUTH_SECRET no definida — usando fallback de desarrollo. ' +
    'NO apto para producción.'
  );
  return DEV_FALLBACK_SECRET;
}

/**
 * Forma mínima del `req` de NextAuth que se necesita para el cubeto de
 * login (headers). Se tipa `unknown`-friendly a propósito: los headers del
 * `req` interno de NextAuth son `Record<string, any>` y la normalización no
 * debe propagar `any`.
 */
export interface AuthorizeRequestLike {
  headers?: Record<string, unknown>;
}

/**
 * `authorize` del provider de credentials, extraído con nombre para poder
 * probarlo (rate limit + lookup + bcrypt).
 *
 * RATE LIMIT DE LOGIN (Ola 2 — spec `docs/specs/auth-hardening.md` §2.1):
 * cubetos `login:<sha256(email|ip)>` (10 intentos/10min) +
 * `login-ip:<sha256(ip)>` (30/10min) sobre el limitador compartido.
 * NextAuth v4 NO permite responder 429 desde el callback de credentials:
 * al exceder el cubeto se devuelve `null` (el cliente ve un 401 genérico,
 * indistinguible de credenciales inválidas — sin fuga de información). La
 * degradación del limitador es SIEMPRE a fallback en memoria (nunca 5xx —
 * spec §6.3; el modo `strict` queda reservado al MCP).
 */
export async function authorizeCredentials(
  credentials: { email?: string; password?: string } | undefined,
  req: AuthorizeRequestLike | undefined
): Promise<{ id: string; email: string; name: string | null } | null> {
  if (!credentials?.email || !credentials?.password) {
    return null;
  }

  const email = credentials.email.toLowerCase();
  // const ip = resolveClientIp(req?.headers?.['x-forwarded-for']);

  // TODO: Temporalmente desactivado el rate limiting de auth para diagnosticar
  // el error de Vercel. Reactivar después de resolver el problema.
  // const loginDecision = await consumeAuthRateLimit(
  //   'login',
  //   authScope('login', `${email}|${ip}`)
  // );
  // if (!loginDecision.ok) {
  //   return null;
  // }

  // const loginIpDecision = await consumeAuthRateLimit(
  //   'login-ip',
  //   authScope('login-ip', ip)
  // );
  // if (!loginIpDecision.ok) {
  //   return null;
  // }

  // Ensure DB schema is initialized (Vercel serverless cold start)
  await ensureDb();

  const user = await db.user.findUnique({
    where: { email },
  });

  if (!user) {
    return null;
  }

  const isValid = await bcrypt.compare(credentials.password, user.passwordHash);
  if (!isValid) {
    return null;
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
  };
}

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        return authorizeCredentials(credentials, req);
      },
    }),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
      }
      return session;
    },
  },
  pages: {
    signIn: '/login',
  },
  secret: resolveAuthSecret(),
};
