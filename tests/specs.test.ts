/**
 * Regla **R6** del catálogo vivo (`skills.md` §7):
 * - toda spec de `docs/specs/` tiene las **9 secciones** de la plantilla;
 * - toda spec referencia ≥1 skill existente;
 * - toda skill con campo `Spec:` apunta a una spec real (o marca
 *   `*(pendiente)*`).
 */

import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REPO_ROOT,
  docExists,
  extractCitedSkillNames,
  fieldValue,
  parseSkillEntries,
  readDoc,
} from './lib/docs';

const SPECS_DIR = 'docs/specs';
const TEMPLATE = `${SPECS_DIR}/_template.md`;

/** Las 9 secciones canónicas (mismos títulos que `docs/specs/_template.md`). */
const REQUIRED_SECTIONS = [
  '## 1. Objetivo',
  '## 2. Contrato de entrada',
  '## 3. Contrato de salida',
  '## 4. Errores',
  '## 5. Doble entrada y efecto en el patrimonio',
  '## 6. Reglas de dominio',
  '## 7. i18n y a11y',
  '## 8. Verificación',
  '## 9. Skills y specs relacionadas',
];

const specFiles = readdirSync(resolve(REPO_ROOT, SPECS_DIR))
  .filter((file) => file.endsWith('.md') && file !== '_template.md')
  .sort();

const skillNames = new Set(
  parseSkillEntries(readDoc('skills.md')).map((entry) => entry.name)
);

describe('R6 — las specs tienen las 9 secciones y citan skills reales', () => {
  it('hay specs que validar', () => {
    expect(specFiles.length).toBeGreaterThanOrEqual(9);
  });

  it('la plantilla declara las mismas 9 secciones', () => {
    const template = readDoc(TEMPLATE);
    const headings = template
      .split(/\r?\n/)
      .filter((line) => line.startsWith('## '))
      .map((line) => line.trim());
    expect(headings).toEqual(REQUIRED_SECTIONS);
  });

  it('cada spec tiene exactamente las 9 secciones, en orden', () => {
    const failures: string[] = [];
    for (const file of specFiles) {
      const markdown = readDoc(`${SPECS_DIR}/${file}`);
      const headings = markdown
        .split(/\r?\n/)
        .filter((line) => line.startsWith('## '))
        .map((line) => line.trim());
      const missing = REQUIRED_SECTIONS.filter((section) => !headings.includes(section));
      const extra = headings.filter((heading) => !REQUIRED_SECTIONS.includes(heading));
      if (missing.length > 0) {
        failures.push(`${file}: faltan las secciones ${missing.join(', ')}`);
        continue;
      }
      if (extra.length > 0) {
        failures.push(`${file}: hay secciones de más ${extra.join(', ')}`);
        continue;
      }
      if (headings.join('|') !== REQUIRED_SECTIONS.join('|')) {
        failures.push(`${file}: las secciones no están en el orden canónico`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('cada spec referencia al menos una skill existente', () => {
    const failures: string[] = [];
    for (const file of specFiles) {
      const markdown = readDoc(`${SPECS_DIR}/${file}`);
      const section9 = markdown.split('## 9. Skills y specs relacionadas')[1] ?? '';
      const cited = [...extractCitedSkillNames(section9)];
      const known = cited.filter((name) => skillNames.has(name));
      if (known.length === 0) {
        failures.push(`${file}: su §9 no referencia ninguna skill existente`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('toda skill con Spec: apunta a una spec real o marca *(pendiente)*', () => {
    const failures: string[] = [];
    for (const entry of parseSkillEntries(readDoc('skills.md'))) {
      const spec = fieldValue(entry, 'Spec') ?? '';
      const paths = [...spec.matchAll(/`(docs\/specs\/[^`]+)`/g)].map((m) => m[1]);
      if (paths.length === 0) {
        if (!spec.includes('*(pendiente)*')) {
          failures.push(`${entry.name}: el campo Spec: no apunta a ninguna spec`);
        }
        continue;
      }
      for (const path of paths) {
        if (!docExists(path)) failures.push(`${entry.name}: la spec ${path} no existe`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('el índice de SDD.md §8 lista todas las specs del directorio', () => {
    const sdd = readDoc('SDD.md');
    const missing = specFiles.filter((file) => !sdd.includes(`${SPECS_DIR}/${file}`));
    expect(missing).toEqual([]);
  });
});
