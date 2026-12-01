/**
 * GET /api/v1/categories
 *
 * Las categorías PROPIAS del usuario (las de sistema no se listan: la
 * resolución de categorías de la API solo resuelve las propias).
 *
 * `color` es una CLAVE de token (`cat-1`..`cat-12`), nunca un HEX: se
 * normaliza al leer (`normalizeCategoryColor`).
 *
 * AUTH: `X-API-Key: fz_...` (o `Authorization: Bearer fz_...`) — misma key,
 * mismo cubeto de rate limit que el resto de `/api/v1/*`.
 *
 * Response 200:
 *   {
 *     success, count,
 *     categories: [{ id, name, nameEs, nameEn, icon, color, direction, isSystem }]
 *   }
 * Errors: 401 · 403 · 429
 */

import { NextResponse } from 'next/server';
import { ensureDb } from '@/lib/db';
import { authenticateV1Request, hasPermission } from '@/lib/auth/v1-api';
import { normalizeCategoryColor } from '@/lib/finzen/category-color';
import { listCategoriesForUser } from '@/lib/services/categories-service';

export async function GET(req: Request) {
  // 1. Auth + rate limit (cubeto compartido `key:<sha256>`)
  const auth = await authenticateV1Request(req);
  if (!auth.ok) return auth.response!;
  const user = auth.user!;

  await ensureDb();

  // 2. Permiso
  if (!hasPermission(user, 'read')) {
    return NextResponse.json(
      { success: false, error: 'forbidden', message: 'This API key does not have read permission' },
      { status: 403 }
    );
  }

  // 3. Servicio (solo las categorías propias del usuario)
  const categories = await listCategoriesForUser(user.userId, { includeSystem: false });

  // 4. Shape (`color` siempre como clave de token)
  return NextResponse.json({
    success: true,
    count: categories.length,
    categories: categories.map(c => ({
      id: c.id,
      name: c.name,
      nameEs: c.nameEs,
      nameEn: c.nameEn,
      icon: c.icon,
      color: normalizeCategoryColor(c.color),
      direction: c.direction,
      isSystem: c.isSystem,
    })),
  });
}
