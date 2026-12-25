import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { translations } from '@/lib/finzen/i18n';

/**
 * T2.4 (ola 2, Q5) — contrato estático del contenido legal.
 *
 * Patrón `v1-contract.test.ts` / `overlay-contract.test.ts` (sin DOM):
 * 1. Los enlaces internos resueltos: `/privacy`, `/terms`, `/support` y el
 *    mailto de soporte existen y son consistentes entre páginas.
 * 2. Sin `lorem`/placeholders/CTAs mock en el contenido legal.
 * 3. Paridad es/en de TODAS las claves `legal.*` (la global la garantiza tsc
 *    con `Record<TranslationKey, string>`; aquí se fija el conjunto legal).
 * 4. Exactitud vs el stack real: las páginas NO prometen facturación (no hay
 *    pasarela de pago) ni notificación por email de cambios de política
 *    (no existe ese mecanismo).
 */

const LEGAL_PAGES = ['privacy', 'terms', 'support'] as const;

function readSource(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

/** Todas las claves `legal.*` presentes en un locale. */
function legalKeys(locale: 'es' | 'en'): string[] {
  return Object.keys(translations[locale]).filter((key) => key.startsWith('legal.'));
}

describe('T2.4 — contenido legal (contrato estático)', () => {
  it('las 3 páginas existen en disco (enlaces internos resueltos)', () => {
    for (const page of LEGAL_PAGES) {
      expect(existsSync(resolve(process.cwd(), 'src', 'app', page, 'page.tsx')), page).toBe(
        true
      );
    }
  });

  it('el contenido legal vive en el componente bilingüe (no en texto suelto)', () => {
    const component = readSource(
      resolve(process.cwd(), 'src', 'components', 'legal', 'legal-content.tsx')
    );
    // Las páginas son adaptadores delgados (server components con metadata).
    for (const page of LEGAL_PAGES) {
      const source = readSource(resolve(process.cwd(), 'src', 'app', page, 'page.tsx'));
      expect(source).toContain('components/legal/legal-content');
      // Sin JSX de contenido en la página (todo viene del componente/i18n).
      expect(source).not.toContain('<p');
      expect(source).not.toContain('<section');
    }
    // El componente consume claves `legal.*` del i18n.
    expect(component).toContain("legal.privacy.title");
    expect(component).toContain("legal.terms.title");
    expect(component).toContain("legal.support.title");
  });

  it('sin lorem, placeholders ni CTAs mock en las claves legal.*', () => {
    // Prosa vetada (case-insensitive). Los MARCADORES (`TODO`/`FIXME`) se
    // comprueban case-sensitive con límites de palabra: el español legítimo
    // contiene "todo/todos/toda" y un regex case-insensitive daría falsos
    // positivos (bug del primer draft de este test).
    const forbiddenProse = /lorem|ipsum|placeholder|coming soon|próximamente en/i;
    const forbiddenMarkers = /\bTODO\b|\bFIXME\b/;
    for (const locale of ['es', 'en'] as const) {
      for (const key of legalKeys(locale)) {
        const value = translations[locale][key];
        // `docs.shikin.app` "próximamente" es un futuro honesto declarado en
        // la página (gate del dueño); el resto de placeholders está vetado.
        if (key === 'legal.support.docsSoon') continue;
        expect(forbiddenProse.test(value), `${locale}.${key}: ${value}`).toBe(false);
        expect(forbiddenMarkers.test(value), `${locale}.${key}: ${value}`).toBe(false);
      }
    }
  });

  it('paridad es/en completa de las claves legal.*', () => {
    const es = legalKeys('es').sort();
    const en = legalKeys('en').sort();
    expect(es.length).toBeGreaterThan(50);
    expect(en).toEqual(es);
  });

  it('sin promesas de facturación (no hay pasarela de pago)', () => {
    // Política "sin placeholders" de public-site.md §6.1: los legales no
    // deben mencionar billing/facturación/cobros.
    const forbidden = /facturaci|billing|cobro|payment|pricing plan/i;
    for (const locale of ['es', 'en'] as const) {
      for (const key of legalKeys(locale)) {
        const value = translations[locale][key];
        expect(forbidden.test(value), `${locale}.${key}: ${value}`).toBe(false);
      }
    }
  });

  it('sin promesa de notificación por email de cambios (no existe el mecanismo)', () => {
    // La política/terms decían "Te notificaremos por email" — corrección
    // T2.4: los cambios se publican en la página con su fecha.
    const forbidden = /notificaremos por email|notify you (by|via) email/i;
    for (const locale of ['es', 'en'] as const) {
      for (const key of legalKeys(locale)) {
        const value = translations[locale][key];
        expect(forbidden.test(value), `${locale}.${key}: ${value}`).toBe(false);
      }
    }
  });

  it('el canal de soporte es único y consistente (soporte@shikin.app)', () => {
    expect(translations.es['legal.support.emailAddress']).toBe('soporte@shikin.app');
    expect(translations.en['legal.support.emailAddress']).toBe('soporte@shikin.app');
    // Consistencia con el footer de la landing (mismo buzón publicado).
    const landing = readSource(
      resolve(process.cwd(), 'src', 'components', 'landing', 'landing-page.tsx')
    );
    expect(landing).toContain('soporte@shikin.app');
  });

  it('los legales mencionan el stack real (exactitud T2.4)', () => {
    const privacy = [
      'legal.privacy.s3.i1',
      'legal.privacy.s3.i2',
      'legal.privacy.s3.i3',
      'legal.privacy.s3.i4',
    ].map((key) => translations.es[key]).join(' ');
    expect(privacy).toContain('Vercel');
    expect(privacy).toContain('Turso');
    expect(privacy).toContain('Resend');
    expect(privacy).toContain('Google');
  });
});