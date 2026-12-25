import type { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import GoogleProvider from 'next-auth/providers/google';
import bcrypt from 'bcryptjs';
import { db, ensureDb } from '@/lib/db';
import { consumeAuthRateLimit } from '@/lib/auth/auth-rate-limit';
import { authScope } from '@/lib/services/rate-limit';
import { resolveClientIp } from '@/lib/auth/client-ip';
import { findOrCreateOAuthUserForProfile } from '@/lib/services/user-service';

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
  const ip = resolveClientIp(req?.headers?.['x-forwarded-for']);

  const loginDecision = await consumeAuthRateLimit(
    'login',
    authScope('login', `${email}|${ip}`)
  );
  if (!loginDecision.ok) {
    return null;
  }

  const loginIpDecision = await consumeAuthRateLimit(
    'login-ip',
    authScope('login-ip', ip)
  );
  if (!loginIpDecision.ok) {
    return null;
  }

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

/**
 * Forma mínima del `user` de NextAuth que necesita el vínculo OAuth. Se tipa
 * abierta a propósito: el `user` del callback `signIn` de NextAuth trae más
 * campos (image, etc.) y la tipamos por lo que este flujo consume.
 */
export interface OAuthSignInUser {
  id?: string;
  email?: string | null;
  name?: string | null;
}

/**
 * Vínculo OAuth ↔ usuario Shikin (Ola 2 · Paso 3 — spec
 * `docs/specs/auth-hardening.md` §2.2 «vínculo por email verificado»).
 *
 * Solo actúa sobre el provider `google` (el único registrado — decisión Q2:
 * Google únicamente); cualquier otro provider pasa sin cambios. Si el email
 * del perfil ya existe como usuario, el inicio de sesión continúa en ESA
 * cuenta; si no, `findOrCreateOAuthUserForProfile` lo crea con un
 * `passwordHash` aleatorio imposible de adivinar (§6.2: los usuarios OAuth no
 * pueden entrar por credentials, por construcción).
 *
 * En éxito reescribe `user.id` con el id de Shikin — el callback `jwt` lo
 * propaga al token y a la sesión (la augmentación `session.user.id` ya
 * existe). Un perfil Google SIN email se rechaza (no hay con qué vincular).
 *
 * `ensureDb()` es transporte/infra: se queda AQUÍ (el callback), no en el
 * servicio (convención 12).
 */
export async function linkOAuthUserToAccount(
  account: { provider?: string } | null | undefined,
  user: OAuthSignInUser
): Promise<boolean> {
  if (account?.provider !== 'google') {
    return true;
  }

  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!email) {
    return false;
  }

  await ensureDb();
  const linked = await findOrCreateOAuthUserForProfile({
    email,
    name: typeof user.name === 'string' ? user.name : null,
  });

  user.id = linked.id;
  user.email = linked.email;
  return true;
}

/**
 * Credenciales de Google OAuth desde el entorno (spec §2.2 — NUNCA en código).
 *
 * Nombres: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (convención del plan de
 * la Ola 2 · Paso 3) con fallback a `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET`
 * (nombres históricos de la spec §2.2) — se leen ambos para que la
 * configuración funcione con cualquiera de las dos convenciones. Sin las
 * dos variables (de cualquiera de las convenciones) el provider NO se
 * registra: cero crash en entornos sin configurar.
 */
function resolveGoogleCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId =
    process.env.GOOGLE_CLIENT_ID?.trim() || process.env.AUTH_GOOGLE_ID?.trim() || '';
  const clientSecret =
    process.env.GOOGLE_CLIENT_SECRET?.trim() || process.env.AUTH_GOOGLE_SECRET?.trim() || '';
  if (!clientId || !clientSecret) {
    return null;
  }
  return { clientId, clientSecret };
}

const googleCredentials = resolveGoogleCredentials();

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
    // Google solo si sus credenciales existen en el entorno (spec §2.2).
    ...(googleCredentials
      ? [
          GoogleProvider({
            clientId: googleCredentials.clientId,
            clientSecret: googleCredentials.clientSecret,
          }),
        ]
      : []),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  callbacks: {
    // Vínculo OAuth ↔ usuario Shikin (spec §2.2): en un inicio de sesión con
    // Google, el `user.id` se reescribe con el id de la BD antes de emitir el
    // token. El login por credentials no lleva `account.provider === 'google'`
    // ⇒ pasa sin cambios.
    async signIn({ user, account }) {
      return linkOAuthUserToAccount(account, user);
    },
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        const userId = token.id as string;
        session.user.id = userId;
        // T2.2 (ola 2): el token JWT conserva el `name` del inicio de sesión;
        // sin esta lectura, un cambio de nombre vía `PATCH /api/me` no se
        // reflejaría hasta re-login (el token no se refresca solo). La lectura
        // va en try/catch: si la BD no responde, la sesión SIGUE funcionando
        // con el nombre del token (mejor nombre stálido que sesión rota).
        try {
          const fresh = await db.user.findUnique({
            where: { id: userId },
            select: { name: true },
          });
          if (fresh) session.user.name = fresh.name;
        } catch {
          // Sesión preservada con el nombre del token (ver comentario).
        }
      }
      return session;
    },
  },
  pages: {
    signIn: '/login',
  },
  secret: resolveAuthSecret(),
};
