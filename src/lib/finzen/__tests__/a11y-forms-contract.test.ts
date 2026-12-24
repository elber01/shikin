import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CurrencySelect } from '@/components/finzen/ui/currency-select';

function readSource(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8');
}

const FORM_CONTRACTS = [
  {
    path: 'src/components/finzen/add-transaction-sheet.tsx',
    ids: [
      'amountInputId',
      'currencySelectId',
      'fromAccountSelectId',
      'toAccountSelectId',
      'categorySelectId',
      'descriptionInputId',
      'dateButtonId',
    ],
  },
  {
    path: 'src/components/finzen/budgets-view.tsx',
    ids: ['categorySelectId', 'plannedAmountInputId', 'alertThresholdInputId'],
  },
  {
    path: 'src/components/finzen/accounts-view.tsx',
    internalLabelIds: ['currencySelectId'],
    ids: [
      'nameInputId',
      'accountTypeSelectId',
      'subTypeSelectId',
      'currencySelectId',
      'balanceInputId',
      'institutionInputId',
    ],
  },
  {
    path: 'src/components/finzen/ocr-flow.tsx',
    internalLabelIds: ['currencySelectId'],
    ids: [
      'merchantInputId',
      'amountInputId',
      'currencySelectId',
      'categorySelectId',
      'accountSelectId',
      'dateInputId',
    ],
  },
] as const;

describe('A3a — labels de formularios (contrato estático)', () => {
  for (const contract of FORM_CONTRACTS) {
    it(`${contract.path} asocia todos sus labels y controles`, () => {
      const source = readSource(contract.path);
      const labels = source.match(/<Label\b[^>]*>/g) ?? [];
      const inputs = source.match(/<Input\b[^>]*>/g) ?? [];
      const selectTriggers = source.match(/<SelectTrigger\b[^>]*>/g) ?? [];
      const currencySelects = source.match(/<CurrencySelect\b[^>]*>/g) ?? [];

      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) expect(label).toContain('htmlFor={');
      for (const control of [...inputs, ...selectTriggers, ...currencySelects]) {
        expect(control).toContain('id={');
      }
      const internalLabelIds: readonly string[] =
        'internalLabelIds' in contract ? contract.internalLabelIds : [];
      for (const id of contract.ids) {
        // Cuando el Label vive dentro de CurrencySelect, su htmlFor se valida
        // en el SSR del propio componente, no en el archivo consumidor.
        if (!internalLabelIds.includes(id)) {
          expect(source).toContain(`htmlFor={${id}}`);
        }
        expect(source).toContain(`id={${id}}`);
      }
    });
  }

  it('Ajustes conecta su etiqueta externa con CurrencySelect', () => {
    const source = readSource('src/components/finzen/settings-view.tsx');
    expect(source).toContain('htmlFor={baseCurrencySelectId}');
    expect(source).toContain('id={baseCurrencySelectId}');
  });
});

describe('CurrencySelect — asociación accesible en Node/SSR', () => {
  it('usa el id explícito tanto en Label como en SelectTrigger', () => {
    const html = renderToStaticMarkup(
      createElement(CurrencySelect, {
        id: 'account-currency',
        label: 'Moneda',
        value: 'USD',
        onChange: () => undefined,
      })
    );

    expect(html).toContain('for="account-currency"');
    expect(html).toContain('id="account-currency"');
    // Radix no imprime el texto seleccionado en SSR; el slot sí está presente.
    expect(html).toContain('data-slot="select-value"');
  });

  it('genera un id cuando el consumidor con label no proporciona uno', () => {
    const html = renderToStaticMarkup(
      createElement(CurrencySelect, {
        label: 'Currency',
        value: 'EUR',
        onChange: () => undefined,
      })
    );
    const labelTarget = /<label[^>]*for="([^"]+)"/.exec(html)?.[1];

    expect(labelTarget).toBeTruthy();
    if (!labelTarget) throw new Error('CurrencySelect no emitió htmlFor');
    expect(html).toContain(`id="${labelTarget}"`);
  });

  it('admite un nombre accesible opcional conservando el slot del valor', () => {
    const html = renderToStaticMarkup(
      createElement(CurrencySelect, {
        value: 'DOP',
        onChange: () => undefined,
        'aria-label': 'Moneda',
      })
    );

    expect(html).toContain('aria-label="Moneda"');
    expect(html).toContain('data-slot="select-value"');
  });
});

describe('DocumentLocale — contrato de idioma del documento', () => {
  it('sincroniza html lang con store.locale sin estado local', () => {
    const source = readSource('src/components/providers/document-locale.tsx');

    expect(source).toContain("'use client'");
    expect(source).toContain('useFinZenStore((state) => state.locale)');
    expect(source).toContain('document.documentElement.lang = locale;');
    expect(source).toContain('}, [locale]);');
    expect(source).toContain('return null;');
    expect(source).not.toMatch(/\buseState\b|\bsetState\b/);
  });

  it('se monta en el root layout sin dinamizarlo ni alterar el fallback SSR', () => {
    const source = readSource('src/app/layout.tsx');

    expect(source).toContain('<DocumentLocale />');
    // scroll-smooth es válido para landing y onboarding (commit 39185e6)
    expect(source).toMatch(/<html[^>]*lang="es"[^>]*suppressHydrationWarning[^>]*>/);
    expect(source).not.toContain('next/dynamic');
    expect(source).not.toContain('export const dynamic');
  });
});

describe('A3a — estado aria-pressed', () => {
  it('tema e idioma de Ajustes exponen la opción seleccionada', () => {
    const source = readSource('src/components/finzen/settings-view.tsx');

    expect(source).toContain('aria-pressed={mounted && theme === mode}');
    expect(source).toContain('aria-pressed={locale === l}');
    expect(source).toContain('role="group"');
    expect(source).toContain('aria-labelledby={themeGroupLabelId}');
    expect(source).toContain('aria-labelledby={languageGroupLabelId}');
    expect(source).toContain('id={themeGroupLabelId}');
    expect(source).toContain('id={languageGroupLabelId}');
  });

  it('la paleta persiste el idioma por la misma vía que el resto del shell', () => {
    const source = readSource('src/components/finzen/command-palette.tsx');

    expect(source).toContain('.updatePreferences({ preferredLang: otherLocale(locale) })');
    expect(source).toContain("toast.error(t['settings.preferencesSaveFailed'])");
    expect(source).not.toContain('.setLocale(otherLocale(locale))');
  });

  it('el rango de Reportes expone la opción seleccionada', () => {
    const source = readSource('src/components/finzen/reports-view.tsx');
    const rangeStart = source.indexOf("{(['6m', '1y', 'all'] as const).map");
    const rangeEnd = source.indexOf('</div>', rangeStart);
    const rangeSelector = source.slice(rangeStart, rangeEnd);

    expect(rangeStart).toBeGreaterThan(-1);
    expect(rangeSelector).toContain('onClick={() => setRange(r)}');
    expect(rangeSelector).toContain('aria-pressed={range === r}');
  });
});
