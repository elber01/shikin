import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { db } from '@/lib/db';
import { deleteUserAccountForUser } from '@/lib/services/user-service';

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

// Update user preferences (lang, currency, theme)
export async function PATCH(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json();
  const { preferredLang, baseCurrency, theme, name } = body;

  const updated = await db.user.update({
    where: { id: userId },
    data: {
      preferredLang: preferredLang ?? undefined,
      baseCurrency: baseCurrency ?? undefined,
      theme: theme ?? undefined,
      name: name ?? undefined,
    },
    select: {
      id: true,
      email: true,
      name: true,
      preferredLang: true,
      baseCurrency: true,
      theme: true,
    },
  });

  return NextResponse.json(updated);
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
