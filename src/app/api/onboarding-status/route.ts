import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/auth/session';
import { isNewUser } from '@/lib/services/user-service';

/**
 * GET /api/onboarding-status — ¿el usuario de la sesión es nuevo (cero
 * cuentas)? Lo consume el AuthForm tras un login/registro exitoso para
 * decidir el destino: `/onboarding` (usuario nuevo) o `/` (dashboard) —
 * spec `docs/specs/landing-onboarding-implementation.md` §2/§4.
 *
 * Adaptador delgado (convención 12): la regla vive en `isNewUser`
 * (`src/lib/services/user-service.ts`). `getSessionUserId` resuelve la
 * sesión interna y ejecuta `ensureDb()` (infraestructura del adaptador,
 * nunca del servicio) antes de cualquier acceso Prisma.
 *
 * Ruta interna (sesión NextAuth): NO forma parte del contrato v1 ni de las
 * rutas legacy — no toca `authenticateV1Request` ni los locks de v1.
 */
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json(
      { success: false, error: 'unauthorized', message: 'Authentication required' },
      { status: 401 }
    );
  }

  const newUser = await isNewUser(userId);
  return NextResponse.json({ success: true, isNewUser: newUser });
}