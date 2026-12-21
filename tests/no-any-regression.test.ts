/**
 * Regla **R7** del catálogo vivo (`skills.md` §7):
 * **presupuesto de `any`** — el nº de `: any` / `as any` / `<any>` en `src/**`
 * no supera el techo actual, y la capa API (`src/app/api/**`) está libre de
 * ellos.
 *
 * El lint no puede hacerlo (`no-explicit-any` está apagado y
 * `noImplicitAny: false`), así que el techo lo verifica un **test**: un `any`
 * nuevo rompe el build.
 *
 * ▸ El techo es el **recuento EXACTO** actual (5) y el de la capa API es 0:
 *   por eso `+1` `any` en `src/**` ⇒ **rojo**, y `+1` `any` en
 *   `src/app/api/**` ⇒ **rojo** (techo 0). Las aserciones de *lock* de más
 *   abajo impiden que el techo vuelva a desviarse del realidad (que es como
 *   la regla dejó de ser cierta en la Fase 2).
 * ▸ El escaneo es **recursivo sobre `src/`**: un `any` en un fichero **nuevo**
 *   de `src/**` también se cuenta (control negativo en la propia suite).
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './lib/docs';

/**
 * Techo global de `any` en `src/**` (AGENTS.md §5: "sin `as any`").
 *
 * Es el **recuento real** (5): `src/lib/db.ts` ×1,
 * `src/lib/finzen/v1-helpers.ts` ×3, `src/lib/finzen/ocr.ts` ×1.
 * (C2 bajó v1-helpers de ×4 a ×3: el matcher read-only `matchCategoryByName`
 * tipó el `$queryRaw` de categorías con un genérico en vez de `: any`.)
 * Bajar la deuda obliga a **bajar este número** en el mismo cambio.
 */
const ANY_CEILING = 5;

/**
 * Techo de `any` en la **capa API** (`src/app/api/**`). Se aprieta a medida
 * que se absorbe la deuda: el paso 10 de la Fase 2 eliminó los dos últimos
 * (`budgets/route.ts` y `v1/accounts/route.ts`) ⇒ **0**.
 */
const API_ANY_CEILING = 0;

const ANY_PATTERN = /: any\b|\bas any\b|<any>/g;

interface Hit {
  file: string;
  line: number;
  text: string;
}

/**
 * Recorre `dir` y coleta las apariciones de `any`.
 * @param dir  directorio a recorrer (típicamente `<root>/src`)
 * @param root raíz contra la que se relativizan las rutas (para el nombre)
 */
function scanAny(dir: string, root: string = REPO_ROOT, hits: Hit[] = []): Hit[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      scanAny(full, root, hits);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    const content = readFileSync(full, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const matches = lines[i].match(ANY_PATTERN);
      if (matches) {
        for (const text of matches) {
          hits.push({ file: relative(root, full).split('\\').join('/'), line: i + 1, text });
        }
      }
    }
  }
  return hits;
}

const hits = scanAny(resolve(REPO_ROOT, 'src'));
const apiHits = hits.filter((hit) => hit.file.startsWith('src/app/api/'));

describe('R7 — presupuesto de `any` en src/**', () => {
  it('no supera el techo global', () => {
    const detail = hits.map((hit) => `${hit.file}:${hit.line} (${hit.text})`).join('\n');
    expect(
      hits.length,
      `Hay ${hits.length} usos de \`any\` (techo ${ANY_CEILING}):\n${detail}`
    ).toBeLessThanOrEqual(ANY_CEILING);
  });

  it('no supera el techo de la capa API', () => {
    const detail = apiHits.map((hit) => `${hit.file}:${hit.line}`).join('\n');
    expect(
      apiHits.length,
      `Hay ${apiHits.length} usos de \`any\` en la capa API (techo ${API_ANY_CEILING}):\n${detail}`
    ).toBeLessThanOrEqual(API_ANY_CEILING);
  });

  it('no hay `as any` en la capa API', () => {
    const castHits = apiHits.filter((hit) => hit.text.includes('as any'));
    expect(castHits.map((hit) => `${hit.file}:${hit.line}`)).toEqual([]);
  });

  it('CONTROL NEGATIVO: el techo global es el recuento EXACTO (+1 `any` ⇒ rojo)', () => {
    // Si el techo se desvía del recuento real, `+1 any` pasaría en verde
    // (fue el defecto que el revisor encontró). Este lock lo impide.
    expect(hits.length).toBe(ANY_CEILING);
    expect(hits.length + 1).toBeGreaterThan(ANY_CEILING);
  });

  it('CONTROL NEGATIVO: la capa API está a 0 (+1 `any` ⇒ rojo)', () => {
    expect(apiHits.length).toBe(API_ANY_CEILING);
    expect(apiHits.length + 1).toBeGreaterThan(API_ANY_CEILING);
  });

  it('CONTROL NEGATIVO: el escaneo cuenta un `any` en un fichero NUEVO de src/**', () => {
    // El árbol temporal vive FUERA del repositorio: el repo no se ensucia.
    const parent = join(tmpdir(), 'opencode');
    mkdirSync(parent, { recursive: true });
    const tmpRoot = mkdtempSync(join(parent, 'shikin-r7-'));
    try {
      const dir = join(tmpRoot, 'src', 'lib', 'nuevo');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'modulo.ts'),
        'export const valor: any = 1;\nexport function otro(v: any): any { return v; }\n'
      );

      const scanned = scanAny(resolve(tmpRoot, 'src'), tmpRoot);
      expect(scanned).toHaveLength(3);
      expect(scanned.every((hit) => hit.file === 'src/lib/nuevo/modulo.ts')).toBe(true);

      // Con el techo real (5), 3 `any` de golpe ⇒ el global se pasa y el
      // test de la regla se pone en rojo.
      expect(scanned.length + hits.length).toBeGreaterThan(ANY_CEILING);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
