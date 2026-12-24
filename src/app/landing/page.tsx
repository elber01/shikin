import { redirect } from 'next/navigation';

/**
 * Compatibilidad: la landing page vive ahora en `/`
 * (spec `docs/specs/landing-onboarding-implementation.md` §1). `/landing`
 * redirige allí de forma permanente del lado del servidor.
 */
export default function LandingPage() {
  redirect('/');
}