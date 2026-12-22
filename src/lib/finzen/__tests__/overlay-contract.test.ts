import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

interface TsxControl {
  tag: string;
  text: string;
  classTokens: string[];
}

function readSource(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8');
}

/** Lee controles JSX reales: un token en un comentario o en otra vista no cuenta. */
function tsxControls(path: string): TsxControl[] {
  const source = readSource(path);
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const controls: TsxControl[] = [];

  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const className = node.attributes.properties.find(
        (attribute) =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText(sourceFile) === 'className'
      );
      const classTokens = (className?.getText(sourceFile) ?? '')
        .replace(/["'`{}]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
      controls.push({
        tag: node.tagName.getText(sourceFile),
        text: node.getText(sourceFile),
        classTokens,
      });
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return controls;
}

function oneControl(controls: TsxControl[], tag: string, marker: string): TsxControl {
  const matches = controls.filter(
    (control) => control.tag === tag && control.text.includes(marker)
  );
  expect(matches, `${tag} con ${marker}`).toHaveLength(1);
  const match = matches[0];
  if (!match) throw new Error(`No se encontró ${tag} con ${marker}`);
  return match;
}

function expect44pxTarget(control: TsxControl, icon = false) {
  expect(control.classTokens, control.text).toContain('h-11');
  expect(control.classTokens, control.text).toContain('min-h-11');
  if (icon) expect(control.classTokens, control.text).toContain('min-w-11');
}

function finZenTsxFiles(dir = resolve(process.cwd(), 'src/components/finzen')): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...finZenTsxFiles(path));
    else if (entry.name.endsWith('.tsx')) files.push(path);
  }
  return files;
}

describe('A3b — cierre localizado de overlays', () => {
  it('DialogContent y SheetContent integran closeLabel sin tocar el cierre Radix', () => {
    for (const path of [
      'src/components/ui/dialog.tsx',
      'src/components/ui/sheet.tsx',
    ]) {
      const source = readSource(path);
      expect(source).toContain('closeLabel = "Close"');
      expect(source).toContain('closeLabel?: string');
      expect(source).toContain('<span className="sr-only">{closeLabel}</span>');
      expect(source).not.toContain('<span className="sr-only">Close</span>');
    }
  });

  it('todo consumidor del dominio pasa common.close; CrudDialog lo resuelve centralmente', () => {
    const overlayConsumers = [
      ...finZenTsxFiles(),
      ...finZenTsxFiles(resolve(process.cwd(), 'src/components/ui')),
    ].flatMap((path) =>
      tsxControls(path).filter(
        (control) => control.tag === 'DialogContent' || control.tag === 'SheetContent'
      )
    );

    // Guard contra un escaneo vacío o contra perder accidentalmente los actuales.
    expect(overlayConsumers.length).toBeGreaterThanOrEqual(6);
    for (const consumer of overlayConsumers) {
      // CommandDialog recibe el label del consumidor de la primitiva; el shell
      // de dominio usa directamente la traducción activa.
      expect(consumer.text).toMatch(/closeLabel=\{(?:t\['common\.close'\]|closeLabel)\}/);
    }

    const crudDialog = readSource('src/components/finzen/ui/crud-dialog.tsx');
    expect(crudDialog).toContain('useFinZenStore((state) => state.locale)');
    expect(crudDialog).toContain('translations[locale]');

    const commandDialog = readSource('src/components/ui/command.tsx');
    expect(commandDialog).toContain('closeLabel?: string');
    expect(commandDialog).toContain('closeLabel={closeLabel}');
  });
});

describe('A3b — targets táctiles señalados', () => {
  it('Transacciones: búsqueda, filtros, fechas personalizadas y quitar filtros', () => {
    const controls = tsxControls('src/components/finzen/transactions-view.tsx');
    expect44pxTarget(
      oneControl(controls, 'Input', "placeholder={t['transactions.search']}")
    );
    expect44pxTarget(oneControl(controls, 'Button', 'onClick={clearFilters}'));

    for (const label of ['filterPeriod', 'filterType', 'filterCategory', 'filterAccount']) {
      expect44pxTarget(
        oneControl(controls, 'SelectTrigger', `t['transactions.${label}']`)
      );
    }

    const customDates = controls.filter(
      (control) => control.tag === 'Input' && control.text.includes('type="date"')
    );
    expect(customDates).toHaveLength(2);
    customDates.forEach((control) => expect44pxTarget(control));
  });

  it('Reportes: rango, exportaciones del menú y acciones de drill-down', () => {
    const controls = tsxControls('src/components/finzen/reports-view.tsx');
    expect44pxTarget(oneControl(controls, 'button', 'onClick={() => setRange(r)}'));

    const exportItems = controls.filter(
      (control) =>
        control.tag === 'DropdownMenuItem' && control.text.includes('exportRange(')
    );
    expect(exportItems).toHaveLength(2);
    exportItems.forEach((control) => expect44pxTarget(control));

    const drillDowns = controls.filter(
      (control) => control.tag === 'button' && control.text.includes('drillDownToTransactions({')
    );
    expect(drillDowns).toHaveLength(3);
    drillDowns.forEach((control) => expect44pxTarget(control));
  });

  it('Dashboard: mes (stepper), Today y Add', () => {
    const controls = tsxControls('src/components/finzen/dashboard-view.tsx');
    expect44pxTarget(oneControl(controls, 'button', 'shiftViewMonth(-1)'), true);
    expect44pxTarget(oneControl(controls, 'button', 'shiftViewMonth(1)'), true);
    expect44pxTarget(oneControl(controls, 'Button', "setSelectedMonth('')"));
    expect44pxTarget(oneControl(controls, 'Button', 'setAddSheetOpen(true)'));
  });

  it('MobileTopBar: buscar, idioma y tema tienen 44 px también de ancho', () => {
    const controls = tsxControls('src/components/finzen/bottom-tab-bar.tsx');
    expect44pxTarget(oneControl(controls, 'button', 'data-command-trigger'), true);
    expect44pxTarget(oneControl(controls, 'button', 'onClick={handleLanguageToggle}'), true);
    expect44pxTarget(oneControl(controls, 'button', "setTheme(theme === 'dark'"), true);
  });

  it('Ajustes: tema, idioma y moneda', () => {
    const controls = tsxControls('src/components/finzen/settings-view.tsx');
    expect44pxTarget(oneControl(controls, 'button', 'onClick={() => setTheme(mode)}'));
    expect44pxTarget(oneControl(controls, 'button', 'aria-pressed={locale === l}'));
    expect44pxTarget(oneControl(controls, 'CurrencySelect', 'id={baseCurrencySelectId}'));
  });
});

describe('A3b — acabado honesto', () => {
  it('Adjuntar recibo está realmente deshabilitado, sin acción ni hover disponible', () => {
    const source = readSource('src/components/finzen/add-transaction-sheet.tsx');
    const paperclip = source.indexOf('<Paperclip');
    const start = source.lastIndexOf('<button', paperclip);
    const end = source.indexOf('</button>', paperclip);
    expect(paperclip).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(paperclip);
    const receipt = source.slice(start, end);

    expect(receipt).toMatch(/\bdisabled\b/);
    expect(receipt).toContain('cursor-not-allowed');
    expect(receipt).toContain('opacity-60');
    expect(receipt).toContain("{t['common.soon']}");
    expect(receipt).not.toContain('onClick');
    expect(receipt).not.toContain('hover:');
  });

  it('el footer de Ajustes deriva la versión de package.json sin exponer el stack interno', () => {
    const source = readSource('src/components/finzen/settings-view.tsx');
    expect(source).toContain("import packageJson from '../../../package.json';");
    expect(source).toContain("{t['app.name']} v{packageJson.version}");
    expect(source).not.toContain('Turso + Auth');
    expect(source).not.toMatch(/v\d+\.\d+\.\d+/);
  });
});
