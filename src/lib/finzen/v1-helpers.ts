/**
 * Shared helpers for /api/v1/* endpoints.
 *
 * - matchCategoryByName: READ-ONLY category matcher (exact `name` → exact
 *   `nameEs` → case-insensitive contains). Same strategy as
 *   `resolveCategoryByName` but WITHOUT auto-creating — used by the Telegram
 *   preview, which must never write (spec §3.3/§5).
 * - resolveCategoryByName: given a free-text category (e.g. "Alimentación",
 *   "Food", "Aporte"), finds or auto-creates the user's category and returns
 *   its id. Supports both expense and income directions.
 * - resolveAccountForUser: resolve an account by ID (account_id field),
 *   by name, or fall back to the user's default asset account.
 * - getDefaultExpenseAccount: returns the user's default asset account.
 *
 * Incremento C2 (spec docs/specs/telegram-agent.md §6.4/§6.5): every helper
 * accepts an optional Prisma transaction client as its LAST parameter. When
 * provided, ALL its queries run inside that interactive transaction (they
 * would otherwise escape it via the global `db`); the default is the global
 * `db`, which keeps the v1 behavior byte-identical.
 */

import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';

/**
 * READ-ONLY category matcher — the EXACT same matching strategy as
 * `resolveCategoryByName` (1. exact `name`, 2. exact `nameEs`, 3.
 * case-insensitive contains on either field) but WITHOUT auto-creating.
 *
 * Extracted for the Telegram preview (spec docs/specs/telegram-agent.md
 * §3.3/§5): the preview shows validated data and must NEVER write a
 * `Category`, so an unmatched name simply returns `null` and the caller
 * decides how to present the "will be created on confirm" state.
 *
 * Matching is scoped to the user's own categories (same as v1 — global
 * system categories are NOT matched here, preserving the historical v1
 * behavior of `resolveCategoryByName`).
 *
 * Returns null when `category` is empty/null or nothing matches.
 */
export async function matchCategoryByName(
  userId: string,
  category: string | undefined,
  client: Prisma.TransactionClient = db
): Promise<{ id: string; name: string } | null> {
  if (!category || !category.trim()) return null;

  const trimmed = category.trim();

  // 1. Exact match on name (canonical). SQLite's default string equality is
  //    case-sensitive for non-ASCII but case-insensitive for ASCII.
  const byName = await client.category.findFirst({
    where: { userId, name: trimmed },
    select: { id: true, name: true },
  });
  if (byName) return { id: byName.id, name: byName.name };

  // 2. Exact match on nameEs
  const byNameEs = await client.category.findFirst({
    where: { userId, nameEs: trimmed },
    select: { id: true, name: true, nameEs: true },
  });
  if (byNameEs) return { id: byNameEs.id, name: byNameEs.nameEs || byNameEs.name };

  // 3. Case-insensitive contains match using LOWER() (SQLite-compatible).
  //    We use raw SQL because Prisma's `mode: 'insensitive'` is Postgres-only.
  const lowerTrimmed = trimmed.toLowerCase();
  const contains = await client.$queryRaw<Array<{ id: string; name: string; nameEs: string | null }>>`SELECT id, name, nameEs FROM Category WHERE userId = ${userId} AND (LOWER(name) LIKE ${'%' + lowerTrimmed + '%'} OR LOWER(nameEs) LIKE ${'%' + lowerTrimmed + '%'}) LIMIT 1`;
  if (contains && contains.length > 0) {
    return { id: contains[0].id, name: contains[0].nameEs || contains[0].name };
  }

  return null;
}

/**
 * Resolve a free-text category name to a categoryId.
 *
 * Strategy:
 * 1. Look for an exact match on `name` (English canonical) within the user's
 *    categories (including system categories scoped to the user).
 * 2. If not found, look for an exact match on `nameEs` (Spanish).
 * 3. If still not found, case-insensitive contains match on either field.
 * 4. Otherwise: auto-create a new user-scoped category with that
 *    name (so the user's data isn't lost — we don't reject external writes
 *    just because the category string doesn't exist yet).
 *
 * Steps 1–3 are the shared read-only `matchCategoryByName` (same order, same
 * projections); only step 4 writes. With a transaction `client`, the
 * auto-created category is born INSIDE that transaction and rolls back with
 * it (Telegram confirmation, spec §6.4).
 *
 * The `direction` parameter controls whether the auto-created category is
 * an expense or income category. For existing categories, direction is NOT
 * enforced (we trust the user knows what they're sending).
 *
 * Returns null if `category` is empty/null (which is allowed — the
 * transaction will then have categoryId=null, same as the in-app flow when
 * no category is selected).
 */
export async function resolveCategoryByName(
  userId: string,
  category: string | undefined,
  direction: 'expense' | 'income' = 'expense',
  client: Prisma.TransactionClient = db
): Promise<{ id: string | null; created: boolean; name: string | null }> {
  if (!category || !category.trim()) {
    return { id: null, created: false, name: null };
  }

  const trimmed = category.trim();

  // 1–3. Shared read-only matcher (exact name → exact nameEs → contains).
  const matched = await matchCategoryByName(userId, trimmed, client);
  if (matched) return { id: matched.id, created: false, name: matched.name };

  // 4. Auto-create a new category for this user with the requested direction
  const created = await client.category.create({
    data: {
      userId,
      name: trimmed,
      nameEs: trimmed,
      direction,
      isSystem: false,
    },
    select: { id: true, name: true },
  });
  return { id: created.id, created: true, name: created.name };
}

/**
 * Nombres canónicos de la categoría FALLBACK por usuario (T1.1, ola 1 —
 * decisión Q1-A del dueño). Cuando un payload v1 llega SIN categoría
 * (vacía/ausente/tratada-blank), el asiento usa esta categoría real en vez
 * de materializar `x_undefined` en el lado virtual: la doble entrada queda
 * satisfecha por construcción y el contrato v1 (201 + shape + 9 códigos)
 * NO cambia.
 *
 * Búsqueda EXACTA (sin contains/fuzzy): `name` o `nameEs` en cualquiera de
 * los dos idiomas. Idempotente: la segunda llamada reutiliza la misma fila.
 *
 * ⚠️ Límite conocido (documentado en el plan T1.1): dos escrituras
 * simultáneas sin categoría podrían crear dos fallbacks a la vez — la misma
 * carrera que ya existe en la autocreación v1 de `resolveCategoryByName`
 * (aceptable; el unique de nombre no existe en el schema de Category).
 */
export const FALLBACK_CATEGORY_NAME = 'Uncategorized';
export const FALLBACK_CATEGORY_NAME_ES = 'Sin categoría';

/**
 * Resuelve (o crea) la categoría fallback del usuario. Se usa SOLO cuando la
 * categoría del payload viene vacía/ausente (T1.1). Con `client`, la creación
 * ocurre DENTRO de la transacción interactiva del llamador (mismo patrón que
 * la autocreación de `resolveCategoryByName`, spec Telegram §6.4.2).
 *
 * Returns `{ id, created, name }` — `name` es el nombre localizado preferente
 * (`nameEs || name`), coherente con `resolveCategoryByName`.
 */
export async function resolveFallbackCategoryForUser(
  userId: string,
  direction: 'expense' | 'income',
  client: Prisma.TransactionClient = db
): Promise<{ id: string; created: boolean; name: string }> {
  const existing = await client.category.findFirst({
    where: {
      userId,
      OR: [
        { name: FALLBACK_CATEGORY_NAME },
        { name: FALLBACK_CATEGORY_NAME_ES },
        { nameEs: FALLBACK_CATEGORY_NAME },
        { nameEs: FALLBACK_CATEGORY_NAME_ES },
      ],
    },
    select: { id: true, name: true, nameEs: true },
  });
  if (existing) {
    return { id: existing.id, created: false, name: existing.nameEs || existing.name };
  }

  const created = await client.category.create({
    data: {
      userId,
      name: FALLBACK_CATEGORY_NAME,
      nameEs: FALLBACK_CATEGORY_NAME_ES,
      direction,
      isSystem: false,
    },
    select: { id: true, name: true, nameEs: true },
  });
  return { id: created.id, created: true, name: created.nameEs || created.name };
}

/**
 * Returns the user's default account to debit/credit when an external API
 * request doesn't specify one. Prefers, in order:
 *   1. Asset account in the preferred currency (cash/checking)
 *   2. Asset account in any currency
 *   3. Any asset account
 *
 * Returns null if the user has no asset accounts.
 */
export async function getDefaultExpenseAccount(
  userId: string,
  preferredCurrency: string = 'DOP',
  client: Prisma.TransactionClient = db
) {
  // 1. Asset account in the preferred currency
  const inCurrency = await client.account.findFirst({
    where: { userId, accountType: 'asset', currency: preferredCurrency },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, currency: true, subType: true },
  });
  if (inCurrency) return inCurrency;

  // 2. Any asset account
  const anyAsset = await client.account.findFirst({
    where: { userId, accountType: 'asset' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, currency: true, subType: true },
  });
  if (anyAsset) return anyAsset;

  // 3. Any account at all
  const any = await client.account.findFirst({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, currency: true, subType: true },
  });
  return any;
}

/**
 * Resolve an account by name OR id (case-insensitive on name).
 * Returns null if not found / doesn't belong to the user.
 *
 * Accepts:
 *  - A cuid-like ID (20+ alphanumeric chars), or
 *  - An account name (case-insensitive match on exact name first, then partial contains).
 */
export async function resolveAccount(
  userId: string,
  accountIdOrName?: string | null,
  client: Prisma.TransactionClient = db
) {
  if (!accountIdOrName || !accountIdOrName.trim()) return null;

  const trimmed = accountIdOrName.trim();

  // If it looks like a cuid, look up by id
  if (/^[a-z0-9]{20,}$/i.test(trimmed)) {
    return client.account.findFirst({
      where: { id: trimmed, userId },
      select: { id: true, name: true, currency: true, accountType: true, subType: true },
    });
  }

  // Otherwise treat as name — try exact match first, then case-insensitive
  const exact = await client.account.findFirst({
    where: { userId, name: trimmed },
    select: { id: true, name: true, currency: true, accountType: true, subType: true },
  });
  if (exact) return exact;

  const lowerTrimmed = trimmed.toLowerCase();
  const lowerMatch: any = await client.$queryRaw`SELECT id, name, currency, accountType, subType FROM Account WHERE userId = ${userId} AND LOWER(name) = ${lowerTrimmed} LIMIT 1`;
  if (lowerMatch && lowerMatch.length > 0) {
    const r = lowerMatch[0];
    return { id: r.id, name: r.name, currency: r.currency, accountType: r.accountType, subType: r.subType };
  }

  // Partial contains match
  const containsMatch: any = await client.$queryRaw`SELECT id, name, currency, accountType, subType FROM Account WHERE userId = ${userId} AND LOWER(name) LIKE ${'%' + lowerTrimmed + '%'} LIMIT 1`;
  if (containsMatch && containsMatch.length > 0) {
    const r = containsMatch[0];
    return { id: r.id, name: r.name, currency: r.currency, accountType: r.accountType, subType: r.subType };
  }

  return null;
}

/**
 * Resolve an account from a payload that may contain `account_id`, `accountId`,
 * or `account` (id or name). This is the public-API-friendly entry point.
 *
 * Resolution order:
 *   1. If `account_id` (or `accountId`) is provided and looks like a cuid,
 *      look it up by id. If not found, returns null (don't silently fall back
 *      to default — the user explicitly asked for a specific account).
 *   2. If `account` is provided (id or name), resolve via resolveAccount().
 *   3. Otherwise, return null (caller should fall back to default).
 *
 * Returns { account, source } where `source` is 'account_id' | 'account' | null.
 */
export async function resolveAccountFromPayload(
  userId: string,
  payload: { account_id?: string | null; accountId?: string | null; account?: string | null },
  client: Prisma.TransactionClient = db
): Promise<{ account: any | null; source: 'account_id' | 'account' | null }> {
  // 1. account_id (preferred field name per the user's spec)
  if (payload.account_id && payload.account_id.trim()) {
    const acc = await resolveAccount(userId, payload.account_id, client);
    if (acc) return { account: acc, source: 'account_id' };
    // Not found — caller will get null and decide what to do
    return { account: null, source: 'account_id' };
  }
  // 1b. accountId (alternative casing)
  if (payload.accountId && payload.accountId.trim()) {
    const acc = await resolveAccount(userId, payload.accountId, client);
    if (acc) return { account: acc, source: 'account_id' };
    return { account: null, source: 'account_id' };
  }
  // 2. account (name or id, free-form)
  if (payload.account && payload.account.trim()) {
    const acc = await resolveAccount(userId, payload.account, client);
    if (acc) return { account: acc, source: 'account' };
    return { account: null, source: 'account' };
  }
  // 3. Nothing provided
  return { account: null, source: null };
}
