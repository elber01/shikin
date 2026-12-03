/**
 * Regla **R2** del catálogo vivo (`skills.md` §7):
 * todo **fichero** citado en `skills.md`, `SDD.md`, `AGENTS.md`,
 * `agents/orchestrator.md` y `docs/specs/**` **existe en disco**.
 *
 * Solo se comprueban rutas con **raíz conocida** (`src/`, `prisma/`,
 * `scripts/`, `db/`, `tests/`, `docs/`, `.opencode/`) y **extensión de
 * código**: los patrones con doble asterisco (rutas comodín), las plantillas
 * (`<vista>-view.tsx`), las carpetas (`src/lib/services/`) y los binarios
 * (`db/custom.db`) no son ficheros comprobables.
 *
 * Las specs **declaradas pendientes** en `SDD.md` §8.2 pueden no existir:
 * la incompletitud es visible, nunca silenciosa.
 *
 * ▸ **La lista de specs se DERIVA del filesystem** (no está hardcodeada):
 *   una spec nueva entra en la vigilancia sin tocar este test (la lección de
 *   la Fase 2: *el conjunto que un test vigila se deriva del código*).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectSpecFiles,
  docExists,
  extractCitedPaths,
  normalizeCitedPath,
  readDoc,
} from './lib/docs';

/** Documentos fijos (no son specs: se vigilan siempre). */
const FIXED_DOCS = ['skills.md', 'SDD.md', 'AGENTS.md', 'agents/orchestrator.md'];

/** Specs reales, **derivadas del filesystem**. */
const SPEC_FILES = collectSpecFiles();

/** Todos los documentos vigilados por R2. */
const DOCS = [...FIXED_DOCS, ...SPEC_FILES];

/** Rutas declaradas como pendientes en `SDD.md` §8.2 (pueden no existir). */
function pendingDeclaredPaths(): Set<string> {
  const sdd = readDoc('SDD.md');
  const start = sdd.indexOf('### 8.2');
  if (start === -1) return new Set();
  const rest = sdd.slice(start + 1);
  const next = rest.indexOf('\n### ', 1);
  const section = next === -1 ? rest : rest.slice(0, next);
  const pending = new Set<string>();
  for (const match of section.matchAll(/`([^`]+)`/g)) {
    const normalized = normalizeCitedPath(match[1]);
    if (normalized) pending.add(normalized);
  }
  return pending;
}

/**
 * La regla R2 en estado puro: qué rutas citadas **no existen** en disco.
 * (Se extrae para poder inyectar un documento en el control negativo.)
 */
function findMissingCitedPaths(
  documents: Array<{ path: string; markdown: string }>
): string[] {
  const pending = pendingDeclaredPaths();
  const failures: string[] = [];
  for (const doc of documents) {
    const cited = extractCitedPaths(doc.markdown, doc.path);
    for (const [path, origins] of cited) {
      if (pending.has(path)) continue;
      if (!docExists(path)) {
        const where = origins.map((o) => `${o.doc} ("${o.token}")`).join(', ');
        failures.push(`${path} no existe (citado en ${where})`);
      }
    }
  }
  return failures;
}

describe('R2 — todo fichero citado existe en disco', () => {
  it('la lista de documentos vigilados está completa', () => {
    expect(DOCS.length).toBeGreaterThanOrEqual(13);
    for (const doc of DOCS) {
      expect(docExists(doc), `documento ausente: ${doc}`).toBe(true);
    }
  });

  it('las specs vigiladas se DERIVAN del filesystem (no hay lista hardcodeada)', () => {
    expect(SPEC_FILES.length).toBeGreaterThanOrEqual(10);
    // Toda spec real del disco entra en la lista…
    for (const file of SPEC_FILES) {
      expect(DOCS).toContain(file);
      expect(file.startsWith('docs/specs/')).toBe(true);
      expect(docExists(file)).toBe(true);
    }
    // …y la lista no inventa specs.
    for (const doc of DOCS) {
      if (!doc.startsWith('docs/specs/')) continue;
      expect(SPEC_FILES).toContain(doc);
    }
  });

  it('ninguna ruta citada apunta a un fichero inexistente', () => {
    const documents = DOCS.map((path) => ({ path, markdown: readDoc(path) }));
    expect(findMissingCitedPaths(documents)).toEqual([]);
  });

  it('las specs pendientes de SDD.md §8.2 son las declaradas (y no hay más huecos)', () => {
    const pending = pendingDeclaredPaths();
    expect(pending.size).toBeGreaterThan(0);
    // Ninguna spec pendiente puede estar "oculta": todas viven en §8.2.
    const sdd = readDoc('SDD.md');
    for (const path of pending) {
      expect(sdd).toContain(path);
    }
  });

  it('CONTROL NEGATIVO: una spec creada FUERA del repo entra en la vigilancia', () => {
    // El árbol temporal vive FUERA del repositorio: el repo no se ensucia.
    const parent = join(tmpdir(), 'opencode');
    mkdirSync(parent, { recursive: true });
    const tmpRoot = mkdtempSync(join(parent, 'shikin-r2-'));
    try {
      const dir = join(tmpRoot, 'docs', 'specs');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'nueva.md'), '# Spec nueva\n');

      const scanned = collectSpecFiles(tmpRoot);
      expect(scanned).toEqual(['docs/specs/nueva.md']);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('CONTROL NEGATIVO: un documento que cita una spec inexistente ⇒ falla', () => {
    const fake = {
      path: 'docs/specs/falsa.md',
      markdown: 'Esta spec cita `docs/specs/no-existe.md` y `src/lib/no-existe.ts`.',
    };

    const failures = findMissingCitedPaths([fake]);
    expect(failures).toContain(
      'docs/specs/no-existe.md no existe (citado en docs/specs/falsa.md ("docs/specs/no-existe.md"))'
    );
    expect(failures).toContain(
      'src/lib/no-existe.ts no existe (citado en docs/specs/falsa.md ("src/lib/no-existe.ts"))'
    );

    // Y el conjunto real sigue limpio (el control no falsea la suite).
    expect(
      findMissingCitedPaths(DOCS.map((path) => ({ path, markdown: readDoc(path) })))
    ).toEqual([]);
  });
});
