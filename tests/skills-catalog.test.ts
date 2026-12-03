/**
 * Reglas R1, R3, R4, R5 y R10 del catálogo vivo (`skills.md` §7).
 *
 * - **R1** — toda entrada tiene los 9 campos obligatorios, **en ese orden**.
 * - **R3** — todo símbolo citado (`fn()`) en «Ubicación Backend» existe en el
 *   fichero citado.
 * - **R4** — bidireccional rutas v1 ↔ skills (las rutas v1 se **escanean del
 *   filesystem**, no de una lista hardcodeada: cada route file v1 está citado
 *   por ≥1 skill; toda skill que declara una ruta v1 la declara de verdad).
 * - **R5** — sincronía con el orquestador: toda skill `✅ lista` de §1–§3 tiene
 *   fila en `agents/orchestrator.md`, y toda skill citada ahí existe en el
 *   catálogo con el mismo estado MCP.
 * - **R10** — fidelidad skill ↔ código: en el subconjunto curado, los códigos
 *   de error de la skill = los `code:` reales del servicio.
 *
 * Un test que "siempre pasa" no verifica nada: por eso cada regla nombra la
 * skill y el campo concretos que fallan.
 */

import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REQUIRED_FIELDS,
  TRANSPORT_ERROR_CODES,
  collectV1RouteFiles,
  docExists,
  extractCitedFunctionSymbols,
  extractCitedSymbols,
  extractErrorCodes,
  extractServiceCodes,
  extractFunctionBody,
  fieldValue,
  parseSkillEntries,
  readDoc,
} from './lib/docs';

const SKILLS_MD = 'skills.md';
const ORCHESTRATOR_MD = 'agents/orchestrator.md';

const skillsMarkdown = readDoc(SKILLS_MD);
const orchestratorMarkdown = readDoc(ORCHESTRATOR_MD);
const entries = parseSkillEntries(skillsMarkdown);

const byName = new Map(entries.map((entry) => [entry.name, entry]));

/** Estado MCP normalizado de una entrada (emoji + texto → etiqueta). */
function mcpState(entryName: string): string | null {
  const entry = byName.get(entryName);
  const raw = entry ? fieldValue(entry, 'Estado MCP') : undefined;
  if (!raw) return null;
  if (raw.includes('✅ lista')) return 'lista';
  if (raw.includes('🔧 extraer')) return 'extraer';
  if (raw.includes('🔄 migrar a servidor')) return 'migrar';
  if (raw.includes('🌐 requiere fuente externa')) return 'externo';
  return raw.trim();
}

describe('R1 — los 9 campos obligatorios de cada skill', () => {
  it('skills.md tiene entradas que analizar', () => {
    expect(entries.length).toBeGreaterThan(40);
  });

  it('toda entrada declara los 9 campos en el orden canónico', () => {
    const failures: string[] = [];
    for (const entry of entries) {
      const labels = entry.fields.map((f) => f.label);
      const missing = REQUIRED_FIELDS.filter((required) => !labels.includes(required));
      const duplicated = labels.filter(
        (label, index) => labels.indexOf(label) !== index
      );
      const expected = [...REQUIRED_FIELDS];
      const sameOrder =
        labels.length === expected.length &&
        labels.every((label, index) => label === expected[index]);

      if (missing.length > 0) {
        failures.push(
          `${entry.name}: falta el campo ${missing.join(', ')} (línea ${entry.line})`
        );
        continue;
      }
      if (duplicated.length > 0) {
        failures.push(
          `${entry.name}: campo duplicado ${[...new Set(duplicated)].join(', ')}`
        );
        continue;
      }
      if (!sameOrder) {
        failures.push(
          `${entry.name}: orden incorrecto → [${labels.join(', ')}] (línea ${entry.line})`
        );
      }
    }
    expect(failures).toEqual([]);
  });

  it('ningún campo obligatorio queda vacío', () => {
    const failures: string[] = [];
    for (const entry of entries) {
      for (const required of REQUIRED_FIELDS) {
        const value = fieldValue(entry, required);
        if (value === undefined || value.trim().length === 0) {
          failures.push(`${entry.name}: el campo ${required} está vacío`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('R3 — los símbolos citados existen en el fichero citado', () => {
  /** ¿El símbolo está declarado (o importado) en ese fichero? */
  function declaresSymbol(source: string, symbol: string): boolean {
    const declaration = new RegExp(
      `(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function|const|let|class|type|interface|enum)\\s+${symbol}\\b`
    );
    if (declaration.test(source)) return true;
    const imported = new RegExp(
      `(?:import|export)\\s+(?:type\\s+)?\\{[^}]*\\b${symbol}\\b[^}]*\\}`,
      's'
    );
    return imported.test(source);
  }

  it('cada símbolo de «Ubicación Backend» existe en uno de sus ficheros', () => {
    const failures: string[] = [];
    for (const entry of entries) {
      const location = fieldValue(entry, 'Ubicación Backend') ?? '';
      const symbols = [...extractCitedSymbols(location)];
      if (symbols.length === 0) continue;

      // Ficheros citados en la misma línea: backticks con una ruta real.
      const files = [...location.matchAll(/`([^`]+)`/g)]
        .map((m) => m[1].trim())
        .map((token) => token.replace(/:\d+$/, ''))
        .filter((token) => token.includes('.') && !/[*<>{}]/.test(token))
        .filter((token) => docExists(token));

      if (files.length === 0) {
        failures.push(`${entry.name}: cita símbolos pero ningún fichero comprobable`);
        continue;
      }
      const sources = files.map((file) => readDoc(file)).join('\n');
      const functions = extractCitedFunctionSymbols(location);
      for (const symbol of symbols) {
        if (functions.has(symbol)) {
          // Una función citada debe estar **declarada o importada**.
          if (!declaresSymbol(sources, symbol)) {
            failures.push(
              `${entry.name}: la función \`${symbol}()\` no está declarada en ${files.join(', ')}`
            );
          }
          continue;
        }
        // Una constante o un campo citado debe **aparecer** en el fichero.
        if (!new RegExp(`\\b${symbol}\\b`).test(sources)) {
          failures.push(
            `${entry.name}: el símbolo \`${symbol}\` no aparece en ${files.join(', ')}`
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('R4 — bidireccional rutas v1 ↔ skills', () => {
  /**
   * Rutas v1 **REALES**: se leen del FILESYSTEM (los `route.ts` bajo
   * `src/app/api/v1/**`), NO de una lista hardcodeada. Si alguien crea una
   * ruta v1 nueva, esta lista la refleja y la regla la marca como hueco de
   * capacidad.
   */
  const v1RouteFiles = collectV1RouteFiles();

  /**
   * Lógica **pura** de la aserción (a): qué rutas v1 no cita ninguna skill.
   * Se extrae para poder inyectar un conjunto de rutas en el control negativo.
   */
  function findUncitedV1Routes(routeFiles: string[]): string[] {
    const failures: string[] = [];
    for (const routeFile of routeFiles) {
      const cited = entries.some((entry) => {
        const location = fieldValue(entry, 'Ubicación Backend') ?? '';
        return location.includes(routeFile);
      });
      if (!cited) failures.push(`${routeFile}: ninguna skill la cita`);
    }
    return failures;
  }

  it('el escaneo del FS encuentra las rutas v1 reales del repo', () => {
    expect(v1RouteFiles.length).toBeGreaterThan(0);
    expect(v1RouteFiles).toContain('src/app/api/v1/summary/route.ts');
    for (const file of v1RouteFiles) {
      expect(file.startsWith('src/app/api/v1/')).toBe(true);
      expect(file.endsWith('/route.ts')).toBe(true);
      // La ruta existe de verdad en disco (no es una ruta inventada).
      expect(docExists(file)).toBe(true);
    }
  });

  it('toda route file de src/app/api/v1/** está citada por al menos una skill', () => {
    expect(findUncitedV1Routes(v1RouteFiles)).toEqual([]);
  });

  it('toda skill que declara una ruta v1 la declara de verdad', () => {
    const failures: string[] = [];
    for (const entry of entries) {
      const location = fieldValue(entry, 'Ubicación Backend') ?? '';
      for (const match of location.matchAll(/`(src\/app\/api\/v1\/[^`]+)`/g)) {
        const cited = match[1];
        if (cited.includes('*')) continue;
        if (!docExists(cited)) {
          failures.push(`${entry.name}: cita la ruta v1 inexistente ${cited}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('toda URL /api/v1/** citada por una skill corresponde a un route file real', () => {
    const failures: string[] = [];
    for (const entry of entries) {
      const location = fieldValue(entry, 'Ubicación Backend') ?? '';
      for (const match of location.matchAll(/\/api\/v1\/([a-z-]+)/g)) {
        const routeFile = `src/app/api/v1/${match[1]}/route.ts`;
        if (!docExists(routeFile)) {
          failures.push(`${entry.name}: la URL /api/v1/${match[1]} no existe`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('CONTROL NEGATIVO: una ruta v1 nueva SIN skill hace fallar la regla', () => {
    // Se inyecta en el conjunto escaneado una ruta v1 que ninguna skill cita
    // (como si alguien hubiera creado `src/app/api/v1/nuevo/route.ts` sin
    // darlo de alta en el catálogo). La MISMA aserción que pasa con las
    // rutas reales tiene que fallar aquí.
    const injected = 'src/app/api/v1/nuevo/route.ts';
    expect(findUncitedV1Routes([...v1RouteFiles, injected])).toContain(
      `${injected}: ninguna skill la cita`
    );
    // Y el conjunto real sigue limpio (el control nofalsea la suite).
    expect(findUncitedV1Routes(v1RouteFiles)).toEqual([]);
  });

  it('CONTROL NEGATIVO: el escaneo del FS detecta una ruta v1 creada FUERA del repo', () => {
    // El árbol temporal vive FUERA del repositorio: el repo no se ensucia.
    const parent = join(tmpdir(), 'opencode');
    mkdirSync(parent, { recursive: true });
    const tmpRoot = mkdtempSync(join(parent, 'shikin-r4-'));
    try {
      const dir = join(tmpRoot, 'src', 'app', 'api', 'v1', 'nuevo');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'route.ts'),
        'export async function GET() {\n  return Response.json({ success: true });\n}\n'
      );

      // (1) El escaneo REAL del disco encuentra el fichero nuevo.
      const scanned = collectV1RouteFiles(tmpRoot);
      expect(scanned).toEqual(['src/app/api/v1/nuevo/route.ts']);

      // (2) Y la regla R4 lo marca como hueco de capacidad.
      expect(findUncitedV1Routes(scanned)).toEqual([
        'src/app/api/v1/nuevo/route.ts: ninguna skill la cita',
      ]);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('R5 — sincronía con el orquestador', () => {
  const orchestratorRows = orchestratorMarkdown
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('| `'));

  it('toda skill ✅ lista de §1–§3 tiene fila en agents/orchestrator.md', () => {
    const failures: string[] = [];
    for (const entry of entries) {
      if (entry.sectionIndex === null || entry.sectionIndex < 1 || entry.sectionIndex > 3) {
        continue;
      }
      if (mcpState(entry.name) !== 'lista') continue;
      const hasRow = orchestratorRows.some((row) => row.includes(`\`${entry.name}\``));
      if (!hasRow) {
        failures.push(
          `${entry.name}: no tiene fila en la tabla de delegación del orquestador`
        );
      }
    }
    expect(failures).toEqual([]);
  });

  it('toda skill citada por el orquestador existe en skills.md con el mismo estado', () => {
    const failures: string[] = [];
    for (const row of orchestratorRows) {
      const nameMatch = /^\|\s*`([a-z0-9_]+)`/.exec(row.trim());
      if (!nameMatch) continue;
      const name = nameMatch[1];
      const entry = byName.get(name);
      if (!entry) {
        failures.push(`${name}: el orquestador la invoca pero no está en skills.md`);
        continue;
      }
      const rowState = row.includes('✅ lista')
        ? 'lista'
        : row.includes('🔧 extraer')
          ? 'extraer'
          : row.includes('🔄 migrar a servidor')
            ? 'migrar'
            : row.includes('🌐 requiere fuente externa')
              ? 'externo'
              : null;
      if (rowState !== mcpState(name)) {
        failures.push(
          `${name}: el orquestador dice "${rowState}" y skills.md dice "${mcpState(name)}"`
        );
      }
    }
    expect(failures).toEqual([]);
  });

  it('el catálogo y el orquestador no usan nombres de skill distintos', () => {
    const failures: string[] = [];
    for (const row of orchestratorRows) {
      const nameMatch = /^\|\s*`([a-z0-9_]+)`/.exec(row.trim());
      if (!nameMatch) continue;
      const name = nameMatch[1];
      if (!byName.has(name)) failures.push(`${name}: no existe en el catálogo`);
    }
    expect(failures).toEqual([]);
  });
});

describe('R10 — los códigos de error de la skill = los del servicio', () => {
  /**
   * Subconjunto curado (declarado explícitamente, como pide `skills.md` §7):
   * skills MCP-ready cuyo servicio tiene una función identificable. Para cada
   * una se declara el fichero y las funciones de las que se extraen los
   * `code:` reales.
   */
  const curated: { skill: string; file: string; functions: string[] }[] = [
    {
      skill: 'record_expense',
      file: 'src/lib/services/transactions-service.ts',
      functions: ['recordTransactionForUser'],
    },
    {
      skill: 'record_income',
      file: 'src/lib/services/transactions-service.ts',
      functions: ['recordTransactionForUser'],
    },
    {
      skill: 'update_transaction',
      file: 'src/lib/services/transactions-service.ts',
      functions: ['updateApiTransactionForUser'],
    },
    {
      skill: 'delete_transaction',
      file: 'src/lib/services/transactions-service.ts',
      functions: ['deleteApiTransactionForUser'],
    },
    {
      skill: 'create_account',
      file: 'src/lib/services/accounts-service.ts',
      functions: ['createAccountForUser'],
    },
    {
      skill: 'update_account',
      file: 'src/lib/services/accounts-service.ts',
      functions: ['updateAccountForUser', 'checkEditableFields'],
    },
    {
      skill: 'delete_account',
      file: 'src/lib/services/accounts-service.ts',
      functions: ['deleteAccountForUser'],
    },
    {
      skill: 'add_budget_item',
      file: 'src/lib/services/budgets-service.ts',
      functions: ['addBudgetItemForUser'],
    },
    {
      skill: 'update_budget_item',
      file: 'src/lib/services/budgets-service.ts',
      functions: ['updateBudgetItemForUser'],
    },
    {
      skill: 'delete_budget_item',
      file: 'src/lib/services/budgets-service.ts',
      functions: ['deleteBudgetItemForUser'],
    },
  ];

  it('el subconjunto curado sigue existiendo en el catálogo', () => {
    for (const item of curated) {
      expect(byName.has(item.skill), `skill ausente: ${item.skill}`).toBe(true);
    }
  });

  it('los códigos declarados coinciden con los reales del servicio', () => {
    const failures: string[] = [];
    for (const item of curated) {
      const entry = byName.get(item.skill);
      if (!entry) continue;
      const declared = [...extractErrorCodes(fieldValue(entry, 'Errores'))].filter(
        (code) => !TRANSPORT_ERROR_CODES.has(code)
      );
      const source = readDoc(item.file);
      const real = new Set<string>();
      for (const fn of item.functions) {
        for (const code of extractServiceCodes(extractFunctionBody(source, fn))) {
          real.add(code);
        }
      }
      const missing = declared.filter((code) => !real.has(code));
      const extra = [...real].filter((code) => !declared.includes(code));
      if (missing.length > 0) {
        failures.push(`${item.skill}: la skill promete ${missing.join(', ')} y el servicio no`);
      }
      if (extra.length > 0) {
        failures.push(`${item.skill}: el servicio devuelve ${extra.join(', ')} y la skill no lo lista`);
      }
    }
    expect(failures).toEqual([]);
  });
});
