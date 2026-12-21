import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { db } from '@/lib/db';

export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const accounts = await db.account.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
  });

  return NextResponse.json(accounts);
}

export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json();
  const { name, subType, accountType, currency, currentBalance, institution } = body;

  if (!name) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 });
  }

  const account = await db.account.create({
    data: {
      userId,
      name,
      accountType: accountType || 'asset',
      subType: subType || 'checking',
      currency: currency || 'USD',
      currentBalance: Number(currentBalance) || 0,
      institution: institution || null,
    },
  });

  return NextResponse.json(account);
}
