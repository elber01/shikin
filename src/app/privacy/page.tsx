import { LegalPrivacyContent } from '@/components/legal/legal-content';

/**
 * `/privacy` (T2.4, ola 2): página server (metadata + SSG) que renderiza el
 * contenido bilingüe es/en del componente cliente (conmutador de idioma
 * mínimo — el render inicial es el default del store, se conserva el SSG).
 * El contenido y sus correcciones de exactitud viven en `legal-content.tsx`
 * + claves `legal.*` de i18n.
 */
export const metadata = {
  title: 'Política de Privacidad | Shikin',
  description: 'Política de privacidad de Shikin — cómo protegemos tus datos financieros.',
};

export default function PrivacyPage() {
  return <LegalPrivacyContent />;
}