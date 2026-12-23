import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { db } from '@/lib/db';
import { parseUpdateMeInput } from '@/lib/auth/schemas';
import {
  deleteUserAccountForUser,
  updateUserPreferencesForUser,
} from '@/lib/services/user-service';

// Get current user profile (including preferences)
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      preferredLang: true,
      baseCurrency: true,
      theme: true,
    },
  });

  if (!user) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  return NextResponse.json(user);
}

// Update user preferences (lang, currency, theme) — validado (Ola 2, spec
// `docs/specs/auth-hardening.md` §2): cada clave presente se valida con
// `updateMeSchema` ANTES de cualquier escritura (cero escrituras en los
// caminos de error). `email` NO es editable por esta ruta.
export async function PATCH(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(
      { success: false, error: 'unauthorized', message: 'Authentication required' },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'invalid_json', message: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  // Validación zod ⇒ códigos snake_case de la spec §4
  // (invalid_currency | invalid_language | invalid_theme | invalid_name).
  const parsed = parseUpdateMeInput(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { success: false, error: parsed.code, message: parsed.message },
      { status: 400 }
    );
  }

  // Lógica de update al servicio (convención 12 — adaptador delgado).
  const result = await updateUserPreferencesForUser(userId, parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { success: false, error: result.code, message: result.message },
      { status: 404 }
    );
  }

  return NextResponse.json({ success: true, user: result.user });
}

// Delete account permanently (settings → danger zone).
export async function DELETE() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await deleteUserAccountForUser(userId);
    if (!result.ok) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    console.error('[finzen] DELETE /api/me failed', { name });
    return NextResponse.json({ error: 'Failed to delete account' }, { status: 500 });
  }
}
