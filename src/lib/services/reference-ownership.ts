import type { Category, Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { isVirtualAccountId } from '@/lib/services/reference-ownership-core';

export { isVirtualAccountId } from '@/lib/services/reference-ownership-core';

/**
 * Shared ownership rules for references used by transactions (and reusable by
 * the remaining hardening work). Real accounts must belong to the caller. A
 * category is available only when it belongs to the caller or is a GLOBAL
 * system row (`userId: null` AND `isSystem: true`).
 *
 * Virtual `x_<categoryId>` account ids are a string convention, not Account
 * rows, so they are deliberately excluded from real-account lookups.
 */

const realAccountReferenceSelect = {
  id: true,
  name: true,
  currency: true,
} satisfies Prisma.AccountSelect;

export type RealAccountReference = Prisma.AccountGetPayload<{
  select: typeof realAccountReferenceSelect;
}>;

export interface RealAccountQuery {
  id: string;
  userId: string;
}

export interface RealAccountsQuery {
  ids: readonly string[];
  userId: string;
}

export interface AvailableCategoryQuery {
  id: string;
  userId: string;
}

export interface AvailableCategoriesQuery {
  ids: readonly string[];
  userId: string;
}

export interface TransactionReferences {
  fromAccountId?: string | null;
  toAccountId?: string | null;
  categoryId?: string | null;
}

export type TransactionReferenceValidation =
  | { ok: true }
  | { ok: false; reference: 'account' | 'category' };

/**
 * Canonical availability predicate for categories. Keeping the two conditions
 * together prevents a private `isSystem: true` row owned by somebody else from
 * being mistaken for a global category.
 */
export function availableCategoryWhere(userId: string): Prisma.CategoryWhereInput {
  return {
    OR: [{ userId }, { userId: null, isSystem: true }],
  };
}

/**
 * Resolve one real account strictly by `{ id, userId }`.
 *
 * The optional Prisma transaction client (Increment C2, spec
 * docs/specs/telegram-agent.md §6.4/§6.5) lets the shared executor re-read the
 * reference INSIDE the caller's interactive transaction; the default global
 * `db` keeps existing callers byte-identical.
 */
export async function findRealAccountForUser(
  { id, userId }: RealAccountQuery,
  client: Prisma.TransactionClient = db
): Promise<RealAccountReference | null> {
  return client.account.findFirst({
    where: { id, userId },
    select: realAccountReferenceSelect,
  });
}

/** Resolve a batch of real accounts, always scoped to their owner. */
export async function listRealAccountsForUser({
  ids,
  userId,
}: RealAccountsQuery): Promise<RealAccountReference[]> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];

  return db.account.findMany({
    where: { id: { in: uniqueIds }, userId },
    select: realAccountReferenceSelect,
  });
}

/**
 * Resolve one own-or-global category. Other users' rows are indistinguishable
 * from missing rows. The optional transaction client scopes the re-read inside
 * the caller's interactive transaction (Telegram executor, C2).
 */
export async function findAvailableCategoryForUser(
  { id, userId }: AvailableCategoryQuery,
  client: Prisma.TransactionClient = db
): Promise<Category | null> {
  return client.category.findFirst({
    where: { id, ...availableCategoryWhere(userId) },
  });
}

/** Resolve categories for projections without reading unavailable metadata. */
export async function listAvailableCategoriesForUser({
  ids,
  userId,
}: AvailableCategoriesQuery): Promise<Category[]> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];

  return db.category.findMany({
    where: { id: { in: uniqueIds }, ...availableCategoryWhere(userId) },
  });
}

/**
 * Validate every real account and the category referenced by a transaction.
 * Both lookups complete before the result is returned; callers must invoke
 * this before any write. The failure contains only the reference kind, never
 * metadata from the missing or cross-tenant row.
 */
export async function validateTransactionReferencesForUser(
  userId: string,
  references: TransactionReferences
): Promise<TransactionReferenceValidation> {
  const realAccountIds = [references.fromAccountId, references.toAccountId].filter(
    (id): id is string => typeof id === 'string' && !isVirtualAccountId(id)
  );
  const categoryId = references.categoryId ?? null;

  const [accounts, category] = await Promise.all([
    listRealAccountsForUser({ ids: realAccountIds, userId }),
    categoryId !== null
      ? findAvailableCategoryForUser({ id: categoryId, userId })
      : Promise.resolve(null),
  ]);

  const ownedAccountIds = new Set(accounts.map((account) => account.id));
  if (realAccountIds.some((id) => !ownedAccountIds.has(id))) {
    return { ok: false, reference: 'account' };
  }

  if (categoryId !== null && !category) {
    return { ok: false, reference: 'category' };
  }

  return { ok: true };
}
