import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { DEFAULT_CATEGORIES } from '@/lib/finzen/default-categories';
import type { UpdateMeInput } from '@/lib/auth/schemas';

export type DeleteUserAccountResult =
  | { ok: true }
  | { ok: false; code: 'not_found'; message: string };

/**
 * Siembra las 12 categorías por defecto del usuario. Compartido por el
 * registro con contraseña (`createUserWithDefaults`) y por el vínculo OAuth
 * (`findOrCreateOAuthUserForProfile`) — mismo seed, misma transacción.
 */
async function seedDefaultCategories(
  tx: Prisma.TransactionClient,
  userId: string
): Promise<void> {
  await tx.category.createMany({
    data: DEFAULT_CATEGORIES.map((cat, index) => ({
      userId,
      name: cat.name,
      nameEs: cat.nameEs,
      nameEn: cat.nameEn,
      icon: cat.icon,
      color: cat.color,
      direction: cat.direction,
      isSystem: true,
      sortOrder: index,
    })),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Registro (Ola 2 — spec `docs/specs/auth-hardening.md` §2/§6.1)
// ─────────────────────────────────────────────────────────────────────────────

/** Coste bcrypt del hash de contraseña (idéntico al registro histórico). */
const BCRYPT_COST = 12;

export interface CreateUserInput {
  /** Email SIN normalizar: el servicio aplica `trim().toLowerCase()`. */
  email: string;
  /** Contraseña en claro (ya validada por `registerSchema` — mínimo 8). */
  password: string;
  /** Nombre opcional (1–100, ya validado); `null`/ausente ⇒ sin nombre. */
  name?: string | null;
}

/** Forma pública del usuario creado (la proyecta `POST /api/auth/register`). */
export interface CreatedUser {
  id: string;
  email: string;
  name: string | null;
}

export type CreateUserResult =
  | { ok: true; user: CreatedUser }
  | { ok: false; code: 'email_taken'; message: string };

/**
 * ¿El error es una violación de constraint UNIQUE de Prisma (P2002)?
 * Sin importar clases de Prisma: el `code` viaja en el propio error.
 */
function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'P2002';
}

/**
 * Crea el usuario del registro **y** siembra las 12 categorías por defecto
 * en UNA sola transacción Prisma (registro atómico — spec §6.1): un fallo a
 * mitad revierte ambos, el usuario no queda huérfano de categorías ni las
 * categorías de un usuario inexistente.
 *
 * El email se normaliza (`trim().toLowerCase()`) antes de buscar/crear. Un
 * email ya registrado (o una carrera entre dos registros simultáneos con el
 * mismo email) devuelve `email_taken` **sin escrituras**: los caminos de
 * error no escriben nada.
 *
 * Los errores inesperados se propagan (la transacción revierte sola) para
 * que el adaptador responda su 500 saneado.
 */
export async function createUserWithDefaults(input: CreateUserInput): Promise<CreateUserResult> {
  const email = input.email.trim().toLowerCase();

  return db.$transaction(async (tx): Promise<CreateUserResult> => {
    const existing = await tx.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      return {
        ok: false,
        code: 'email_taken',
        message: 'An account with this email already exists',
      };
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);

    let user: CreatedUser;
    try {
      user = await tx.user.create({
        data: { email, name: input.name ?? null, passwordHash },
        select: { id: true, email: true, name: true },
      });
    } catch (error) {
      // Carrera: dos registros simultáneos con el mismo email pasa el
      // `findUnique` de ambos; el UNIQUE de `email` decide. Cero escrituras
      // parciales: la transacción no llegó a sembrar categorías.
      if (isUniqueConstraintError(error)) {
        return {
          ok: false,
          code: 'email_taken',
          message: 'An account with this email already exists',
        };
      }
      throw error;
    }

    // Seed de categorías por defecto — MISMA transacción que el usuario.
    await seedDefaultCategories(tx, user.id);

    return { ok: true, user };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// OAuth (Ola 2 · Paso 3 — spec `docs/specs/auth-hardening.md` §2.2/§6.2)
// ─────────────────────────────────────────────────────────────────────────────

export interface OAuthUserProfile {
  /** Email del perfil OAuth — el servicio normaliza `trim().toLowerCase()`. */
  email: string;
  /** Nombre del perfil OAuth (puede ser null). */
  name: string | null;
}

export interface OAuthLinkedUser {
  id: string;
  email: string;
  name: string | null;
}

/**
 * Vincula o crea el usuario Shikin de un perfil OAuth (spec §2.2 — «vínculo
 * por email verificado»): si el email ya existe como usuario, el inicio de
 * sesión continúa en ESA cuenta; si no, se crea el usuario.
 *
 * El `passwordHash` de un usuario creado por OAuth es el hash bcrypt de un
 * secreto ALEATORIO (`randomBytes(32)`) — imposible de adivinar, así que el
 * login por credentials es IMPOSIBLE por construcción (spec §6.2: es el
 * comportamiento deseado, no un bug). El usuario puede fijar una contraseña
 * real vía «olvidé mi contraseña» (tiene acceso al email). El seed de las 12
 * categorías por defecto ocurre en la MISMA transacción que la creación
 * (mismo onboarding que el registro con contraseña).
 *
 * Carrera: dos inicios OAuth simultáneos con el mismo email nuevo pasan el
 * `findUnique` de ambos; el UNIQUE de `email` decide y el perdedor reclasifica
 * sobre el usuario ganador (cero usuarios duplicados).
 */
export async function findOrCreateOAuthUserForProfile(
  profile: OAuthUserProfile
): Promise<OAuthLinkedUser> {
  const email = profile.email.trim().toLowerCase();

  return db.$transaction(async (tx): Promise<OAuthLinkedUser> => {
    const existing = await tx.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true },
    });
    if (existing) {
      return existing;
    }

    // Secreto aleatorio imposible de adivinar ⇒ sin login por credentials.
    const randomPasswordHash = await bcrypt.hash(
      randomBytes(32).toString('hex'),
      BCRYPT_COST
    );

    try {
      const created = await tx.user.create({
        data: {
          email,
          name: profile.name,
          passwordHash: randomPasswordHash,
        },
        select: { id: true, email: true, name: true },
      });
      await seedDefaultCategories(tx, created.id);
      return created;
    } catch (error) {
      // Carrera: el otro inicio OAuth ganó la creación — se vincula a él.
      if (isUniqueConstraintError(error)) {
        const winner = await tx.user.findUnique({
          where: { email },
          select: { id: true, email: true, name: true },
        });
        if (winner) {
          return winner;
        }
      }
      throw error;
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Onboarding (spec `docs/specs/landing-onboarding-implementation.md` §4)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ¿Es el usuario nuevo (primer registro)? Criterio determinista: **cero
 * cuentas**. Lo consumen el login (destino post-autenticación: `/onboarding`
 * para usuarios nuevos, dashboard para existentes — vía
 * `GET /api/onboarding-status`) y el guard en servidor de la ruta
 * `/onboarding`.
 *
 * El conteo lleva `userId` en el `where` (scoping por usuario — convención de
 * Incremento B): una cuenta de otro usuario jamás marca a este como
 * existente.
 */
export async function isNewUser(userId: string): Promise<boolean> {
  const accountCount = await db.account.count({ where: { userId } });
  return accountCount === 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Perfil (Ola 2 — spec `docs/specs/auth-hardening.md` §2, PATCH /api/me)
// ─────────────────────────────────────────────────────────────────────────────

/** Forma pública del perfil (la proyectan GET/PATCH `/api/me`). */
export interface PublicUserProfile {
  id: string;
  email: string;
  name: string | null;
  preferredLang: string;
  baseCurrency: string;
  theme: string;
}

const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  preferredLang: true,
  baseCurrency: true,
  theme: true,
} as const;

export type UpdateUserPreferencesResult =
  | { ok: true; user: PublicUserProfile }
  | { ok: false; code: 'not_found'; message: string };

/**
 * Aplica las preferencias YA validadas (`updateMeSchema`) del usuario de la
 * sesión. Solo se escriben las claves presentes (Prisma omite las
 * `undefined`); una sesión válida cuyo usuario ya no existe devuelve
 * `not_found` **sin escribir** (mismo patrón que el borrado de cuenta).
 */
export async function updateUserPreferencesForUser(
  userId: string,
  input: UpdateMeInput
): Promise<UpdateUserPreferencesResult> {
  const existing = await db.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  if (!existing) {
    return { ok: false, code: 'not_found', message: 'User not found' };
  }

  const user = await db.user.update({
    where: { id: userId },
    data: {
      baseCurrency: input.baseCurrency,
      preferredLang: input.preferredLang,
      theme: input.theme,
      name: input.name,
    },
    select: PUBLIC_USER_SELECT,
  });

  return { ok: true, user };
}

/**
 * Permanently deletes a user and every manually cascaded dependency
 * (including the Telegram pilot graph — C1).
 *
 * All writes share one Prisma transaction and retain the historical dependency
 * order. Unexpected failures propagate so the transport can return its
 * historical 500 response; Prisma rolls back every write before that happens.
 *
 * A stale session whose user no longer exists returns `not_found` deliberately,
 * without deleting orphaned rows or reporting a success that did not happen.
 * The route maps that result to the existing `{ error: 'Not found' }` shape.
 */
export async function deleteUserAccountForUser(
  userId: string
): Promise<DeleteUserAccountResult> {
  return db.$transaction(async (tx): Promise<DeleteUserAccountResult> => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) {
      return { ok: false, code: 'not_found', message: 'User not found' };
    }

    // Grafo Telegram (C1 — piloto, spec §6.6): dependientes primero.
    // - `telegramDraft` referencia update, connection y transaction ⇒ se borra
    //   antes que ellos (así el FK `transactionId` nunca dispara su ON DELETE).
    // - `telegramUpdate` no tiene userId propio: cuelga de la conexión.
    // - El borrado del User NO se deja al cascade: el orden explícito conserva
    //   la semántica histórica (una transacción, rollback completo).
    await tx.telegramDraft.deleteMany({ where: { userId } });
    await tx.telegramUpdate.deleteMany({ where: { connection: { userId } } });
    await tx.telegramLinkCode.deleteMany({ where: { userId } });
    await tx.telegramConnection.deleteMany({ where: { userId } });

    await tx.transaction.deleteMany({ where: { userId } });

    const budgets = await tx.budget.findMany({
      where: { userId },
      select: { id: true },
    });
    if (budgets.length > 0) {
      await tx.budgetItem.deleteMany({
        where: { budgetId: { in: budgets.map((budget) => budget.id) } },
      });
    }
    await tx.budget.deleteMany({ where: { userId } });

    await tx.account.deleteMany({ where: { userId } });
    await tx.category.deleteMany({ where: { userId } });
    await tx.apiKey.deleteMany({ where: { userId } });
    await tx.session.deleteMany({ where: { userId } });

    await tx.user.delete({ where: { id: userId } });

    return { ok: true };
  });
}
