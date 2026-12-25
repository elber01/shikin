import { LegalSupportContent } from '@/components/legal/legal-content';

/**
 * `/support` (T2.4, ola 2): página server (metadata + SSG) que renderiza el
 * contenido bilingüe es/en del componente cliente. El canal de soporte
 * publicado (`soporte@shikin.app`) es consistente con el footer de la
 * landing; su confirmación como buzón real queda pendiente del dueño
 * (gate de revisión de `docs/specs/public-site.md` §2).
 */
export const metadata = {
  title: 'Soporte | Shikin',
  description: 'Centro de ayuda y soporte de Shikin.',
};

export default function SupportPage() {
  return <LegalSupportContent />;
}