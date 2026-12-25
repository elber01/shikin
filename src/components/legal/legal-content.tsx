'use client';

import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ArrowLeft, Mail, HelpCircle, Book } from 'lucide-react';
import Link from 'next/link';
import { useFinZenStore } from '@/store/finzen-store';
import { translations } from '@/lib/finzen/i18n';
import { cn } from '@/lib/utils';

/**
 * Contenido legal `/privacy`, `/terms`, `/support` (T2.4, ola 2 — Q5: es+en).
 *
 * Decisión de diseño (plan T2.4): las páginas SIGUEN siendo server
 * components (metadata + SSG); este componente cliente lee el `locale` del
 * store (fuente única — `<html lang>` lo sigue vía `DocumentLocale`) y el
 * conmutador usa `setLocale` (mismo camino que el resto de la app; para
 * visitantes anónimos el cambio es en memoria, sin persistencia). El render
 * inicial es el default del store (`es`) ⇒ el SSG se conserva.
 *
 * Todo el texto visible vive en `src/lib/finzen/i18n.ts` (claves `legal.*`,
 * es + en). Correcciones de exactitud vs el stack real (revisión T2.4):
 * proveedores reales (Vercel/Turso/Resend/Google), sin promesa de
 * notificación por email de cambios (no existe ese mecanismo), sin mención
 * de facturación (no hay pasarela de pago).
 */

function LanguageToggle() {
  const locale = useFinZenStore((s) => s.locale);
  const setLocale = useFinZenStore((s) => s.setLocale);
  const t = translations[locale];

  const buttonClass = (active: boolean) =>
    cn(
      'h-11 min-h-11 px-3 rounded-md text-sm font-medium transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
      active
        ? 'bg-surface-2 text-foreground'
        : 'text-muted-foreground hover:text-foreground'
    );

  return (
    <div
      className="flex items-center gap-1 shrink-0"
      role="group"
      aria-label={t['legal.language']}
    >
      <button
        type="button"
        onClick={() => setLocale('es')}
        aria-pressed={locale === 'es'}
        className={buttonClass(locale === 'es')}
      >
        {t['legal.langEs']}
      </button>
      <button
        type="button"
        onClick={() => setLocale('en')}
        aria-pressed={locale === 'en'}
        className={buttonClass(locale === 'en')}
      >
        {t['legal.langEn']}
      </button>
    </div>
  );
}

function LegalShell({
  title,
  updated = true,
  children,
}: {
  title: string;
  updated?: boolean;
  children: ReactNode;
}) {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];

  return (
    <div className="min-h-screen bg-surface">
      <div className="mx-auto max-w-3xl px-4 py-12">
        <Link href="/login">
          <Button variant="ghost" size="sm" className="mb-6">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t['legal.backToLogin']}
          </Button>
        </Link>

        <Card className="p-8">
          <div className="mb-2 flex flex-wrap items-start justify-between gap-3">
            <h1 className="text-3xl font-bold text-foreground">{title}</h1>
            <LanguageToggle />
          </div>
          {updated ? (
            <p className="mb-8 text-sm text-muted-foreground">
              {t['legal.lastUpdated']}
            </p>
          ) : (
            <div className="mb-2" />
          )}
          {children}
        </Card>
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-3 text-xl font-semibold text-foreground">{children}</h2>
  );
}

function Body({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground">{children}</p>;
}

function ItemList({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-2 pl-6 text-muted-foreground">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

const LINK_CLASS =
  'text-primary underline underline-offset-2 hover:text-primary/80';

export function LegalPrivacyContent() {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];

  return (
    <LegalShell title={t['legal.privacy.title']}>
      <div className="space-y-6 text-foreground">
        <section>
          <SectionTitle>{t['legal.privacy.s1.title']}</SectionTitle>
          <Body>{t['legal.privacy.s1.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                <strong key="i1" className="text-foreground">
                  {t['legal.privacy.s1.i1']}
                </strong>,
                <strong key="i2" className="text-foreground">
                  {t['legal.privacy.s1.i2']}
                </strong>,
                <strong key="i3" className="text-foreground">
                  {t['legal.privacy.s1.i3']}
                </strong>,
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s2.title']}</SectionTitle>
          <ItemList
            items={[
              t['legal.privacy.s2.i1'],
              t['legal.privacy.s2.i2'],
              t['legal.privacy.s2.i3'],
              t['legal.privacy.s2.i4'],
            ]}
          />
          <p className="mt-3 text-muted-foreground">
            <strong className="text-foreground">
              {t['legal.privacy.s2.p1']}
            </strong>
          </p>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s3.title']}</SectionTitle>
          <Body>{t['legal.privacy.s3.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                t['legal.privacy.s3.i1'],
                t['legal.privacy.s3.i2'],
                t['legal.privacy.s3.i3'],
                t['legal.privacy.s3.i4'],
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s4.title']}</SectionTitle>
          <Body>{t['legal.privacy.s4.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                <strong key="i1" className="text-foreground">
                  {t['legal.privacy.s4.i1']}
                </strong>,
                <strong key="i2" className="text-foreground">
                  {t['legal.privacy.s4.i2']}
                </strong>,
                <strong key="i3" className="text-foreground">
                  {t['legal.privacy.s4.i3']}
                </strong>,
                <strong key="i4" className="text-foreground">
                  {t['legal.privacy.s4.i4']}
                </strong>,
                <strong key="i5" className="text-foreground">
                  {t['legal.privacy.s4.i5']}
                </strong>,
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s5.title']}</SectionTitle>
          <Body>{t['legal.privacy.s5.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                <strong key="i1" className="text-foreground">
                  {t['legal.privacy.s5.i1']}
                </strong>,
                <strong key="i2" className="text-foreground">
                  {t['legal.privacy.s5.i2']}
                </strong>,
                <strong key="i3" className="text-foreground">
                  {t['legal.privacy.s5.i3']}
                </strong>,
                <strong key="i4" className="text-foreground">
                  {t['legal.privacy.s5.i4']}
                </strong>,
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s6.title']}</SectionTitle>
          <Body>{t['legal.privacy.s6.p1']}</Body>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s7.title']}</SectionTitle>
          <Body>{t['legal.privacy.s7.p1']}</Body>
        </section>

        <section>
          <SectionTitle>{t['legal.privacy.s8.title']}</SectionTitle>
          <Body>
            {t['legal.privacy.s8.p1']}{' '}
            <Link href="/support" className={LINK_CLASS}>
              {t['legal.contact.linkLabel']}
            </Link>
            {t['legal.contact.p2']}
          </Body>
        </section>
      </div>
    </LegalShell>
  );
}

export function LegalTermsContent() {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];

  return (
    <LegalShell title={t['legal.terms.title']}>
      <div className="space-y-6 text-foreground">
        <section>
          <SectionTitle>{t['legal.terms.s1.title']}</SectionTitle>
          <Body>
            {t['legal.terms.s1.p1']}{' '}
            <Link href="/privacy" className={LINK_CLASS}>
              {t['legal.terms.s1.link']}
            </Link>
            {t['legal.terms.s1.p2']}
          </Body>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s2.title']}</SectionTitle>
          <Body>{t['legal.terms.s2.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                t['legal.terms.s2.i1'],
                t['legal.terms.s2.i2'],
                t['legal.terms.s2.i3'],
                t['legal.terms.s2.i4'],
                t['legal.terms.s2.i5'],
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s3.title']}</SectionTitle>
          <ItemList
            items={[
              <strong key="i1" className="text-foreground">
                {t['legal.terms.s3.i1']}
              </strong>,
              <strong key="i2" className="text-foreground">
                {t['legal.terms.s3.i2']}
              </strong>,
              <strong key="i3" className="text-foreground">
                {t['legal.terms.s3.i3']}
              </strong>,
            ]}
          />
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s4.title']}</SectionTitle>
          <Body>{t['legal.terms.s4.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                t['legal.terms.s4.i1'],
                t['legal.terms.s4.i2'],
                t['legal.terms.s4.i3'],
                t['legal.terms.s4.i4'],
                t['legal.terms.s4.i5'],
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s5.title']}</SectionTitle>
          <Body>
            {t['legal.terms.s5.p1']}{' '}
            <Link href="/privacy" className={LINK_CLASS}>
              {t['legal.terms.s5.link']}
            </Link>
            {t['legal.terms.s5.p2']}
          </Body>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s6.title']}</SectionTitle>
          <Body>{t['legal.terms.s6.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                t['legal.terms.s6.i1'],
                t['legal.terms.s6.i2'],
                t['legal.terms.s6.i3'],
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s7.title']}</SectionTitle>
          <Body>{t['legal.terms.s7.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                t['legal.terms.s7.i1'],
                t['legal.terms.s7.i2'],
                t['legal.terms.s7.i3'],
              ]}
            />
          </div>
          <p className="mt-3 text-muted-foreground">{t['legal.terms.s7.p2']}</p>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s8.title']}</SectionTitle>
          <Body>{t['legal.terms.s8.p1']}</Body>
          <div className="mt-3">
            <ItemList
              items={[
                t['legal.terms.s8.i1'],
                t['legal.terms.s8.i2'],
                t['legal.terms.s8.i3'],
              ]}
            />
          </div>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s9.title']}</SectionTitle>
          <Body>{t['legal.terms.s9.p1']}</Body>
        </section>

        <section>
          <SectionTitle>{t['legal.terms.s10.title']}</SectionTitle>
          <Body>
            {t['legal.terms.s10.p1']}{' '}
            <Link href="/support" className={LINK_CLASS}>
              {t['legal.contact.linkLabel']}
            </Link>
            {t['legal.contact.p2']}
          </Body>
        </section>
      </div>
    </LegalShell>
  );
}

export function LegalSupportContent() {
  const locale = useFinZenStore((s) => s.locale);
  const t = translations[locale];

  return (
    <LegalShell title={t['legal.support.title']} updated={false}>
      <div className="space-y-6">
        <section className="rounded-lg border border-border bg-surface-2 p-6">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <Mail className="h-5 w-5 text-primary" />
            </div>
            <h2 className="text-xl font-semibold text-foreground">
              {t['legal.support.emailTitle']}
            </h2>
          </div>
          <p className="mb-4 text-muted-foreground">
            {t['legal.support.emailBody']}
          </p>
          <a
            href={`mailto:${t['legal.support.emailAddress']}`}
            className="inline-flex items-center gap-2 text-primary underline underline-offset-2 hover:text-primary/80"
          >
            <Mail className="h-4 w-4" />
            {t['legal.support.emailAddress']}
          </a>
        </section>

        <section className="rounded-lg border border-border bg-surface-2 p-6">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <HelpCircle className="h-5 w-5 text-primary" />
            </div>
            <h2 className="text-xl font-semibold text-foreground">
              {t['legal.support.faqTitle']}
            </h2>
          </div>
          <div className="space-y-4 text-muted-foreground">
            {(
              [
                ['faq1q', 'faq1a'],
                ['faq2q', 'faq2a'],
                ['faq3q', 'faq3a'],
                ['faq4q', 'faq4a'],
              ] as const
            ).map(([q, a]) => (
              <div key={q}>
                <h3 className="mb-2 font-medium text-foreground">
                  {t[`legal.support.${q}`]}
                </h3>
                <p className="text-sm">{t[`legal.support.${a}`]}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-border bg-surface-2 p-6">
          <div className="mb-3 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <Book className="h-5 w-5 text-primary" />
            </div>
            <h2 className="text-xl font-semibold text-foreground">
              {t['legal.support.docsTitle']}
            </h2>
          </div>
          <p className="mb-4 text-muted-foreground">
            {t['legal.support.docsBody']}
          </p>
          <ItemList
            items={[
              t['legal.support.docsI1'],
              t['legal.support.docsI2'],
              t['legal.support.docsI3'],
              t['legal.support.docsI4'],
            ]}
          />
          <p className="mt-4 text-sm text-muted-foreground">
            {t['legal.support.docsSoon']}
          </p>
        </section>

        <section className="rounded-lg border border-border bg-surface-2 p-6">
          <h2 className="mb-3 text-xl font-semibold text-foreground">
            {t['legal.support.linksTitle']}
          </h2>
          <div className="space-y-2">
            <Link href="/privacy" className={`block ${LINK_CLASS}`}>
              {t['legal.support.linkPrivacy']}
            </Link>
            <Link href="/terms" className={`block ${LINK_CLASS}`}>
              {t['legal.support.linkTerms']}
            </Link>
          </div>
        </section>
      </div>
    </LegalShell>
  );
}