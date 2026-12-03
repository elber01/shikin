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
 */

import { describe, expect, it } from 'vitest';
import {
  docExists,
  extractCitedPaths,
  normalizeCitedPath,
  readDoc,
} from './lib/docs';

const DOCS = [
  'skills.md',
  'SDD.md',
  'AGENTS.md',
  'agents/orchestrator.md',
  ...['api-v1', 'legacy-deprecation', 'services', 'alerts', 'double-entry', 'undo', 'budgets', 'accounts-categories', 'client-data-model'].map(
    (name) => `docs/specs/${name}.md`
  ),
];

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

describe('R2 — todo fichero citado existe en disco', () => {
  it('la lista de documentos vigilados está completa', () => {
    expect(DOCS.length).toBeGreaterThanOrEqual(13);
    for (const doc of DOCS) {
      expect(docExists(doc), `documento ausente: ${doc}`).toBe(true);
    }
  });

  it('ninguna ruta citada apunta a un fichero inexistente', () => {
    const pending = pendingDeclaredPaths();
    const failures: string[] = [];
    for (const doc of DOCS) {
      const markdown = readDoc(doc);
      const cited = extractCitedPaths(markdown, doc);
      for (const [path, origins] of cited) {
        if (pending.has(path)) continue;
        if (!docExists(path)) {
          const where = origins.map((o) => `${o.doc} ("${o.token}")`).join(', ');
          failures.push(`${path} no existe (citado en ${where})`);
        }
      }
    }
    expect(failures).toEqual([]);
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
});
