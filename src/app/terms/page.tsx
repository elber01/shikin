import { LegalTermsContent } from '@/components/legal/legal-content';

/**
 * `/terms` (T2.4, ola 2): página server (metadata + SSG) que renderiza el
 * contenido bilingüe es/en del componente cliente. Sin promesas de
 * facturación (no hay pasarela de pago — política "sin placeholders" de
 * `docs/specs/public-site.md` §6.1).
 */
export const metadata = {
  title: 'Términos y Condiciones | Shikin',
  description: 'Términos y condiciones de uso de Shikin.',
};

export default function TermsPage() {
  return <LegalTermsContent />;
}