import { redirect } from 'next/navigation';
import { getSessionUserId } from '@/lib/auth/session';
import { isNewUser } from '@/lib/services/user-service';
import { OnboardingWizard } from '@/components/onboarding/onboarding-wizard';

/**
 * Ruta protegida de onboarding (spec
 * `docs/specs/landing-onboarding-implementation.md` §3). El guard es en
 * SERVIDOR — sin flash de contenido protegido:
 *
 * - Sin sesión ⇒ `/login`.
 * - Sesión con cuentas (usuario existente) ⇒ `/` (dashboard).
 * - Sesión nueva (cero cuentas) ⇒ el wizard de onboarding.
 *
 * `getSessionUserId` inicializa la infraestructura de BD (`ensureDb`) antes
 * de cualquier acceso Prisma; la regla de negocio vive en `isNewUser`
 * (convención 12 — esta página es un adaptador delgado). La UI vive en
 * `OnboardingWizard` (cliente).
 */
export default async function OnboardingPage() {
  const userId = await getSessionUserId();
  if (!userId) {
    redirect('/login');
  }

  const newUser = await isNewUser(userId);
  if (!newUser) {
    redirect('/');
  }

  return <OnboardingWizard />;
}