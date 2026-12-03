/**
 * Utilidades de parsing documental para las reglas R1–R7 (Fase 2 · SDD formal).
 *
 * Este módulo NO es un test (no termina en `.test.ts`): solo ofrece los
 * parsers que comparten `tests/skills-catalog.test.ts`, `tests/doc-paths.test.ts`
 * y `tests/specs.test.ts`.
 *
 * Reglas del repo que respeta:
 * - Sin `as any` (AGENTS.md §5): todo con tipos explícitos.
 * - La BD de dev y Turso no se tocan: aquí solo se leen ficheros de texto.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

/** Raíz del repo (el runner de Vitest se ejecuta desde la raíz). */
export const REPO_ROOT = process.cwd();

/**
 * Raíces conocidas para R2: una ruta citada SOLO cuenta si empieza por una de
 * estas (así `SDD.md` o `package.json`, que no son rutas de código, no se
 * comprueban y `docs/specs/` a secas tampoco).
 */
export const KNOWN_ROOTS = [
  'src/',
  'prisma/',
  'scripts/',
  'db/',
  'tests/',
  'docs/',
  '.opencode/',
] as const;

/**
 * Extensiones que cuentan como "fichero" para R2. Los binarios (`db/*.db`) y
 * las carpetas quedan fuera: no son código y su presencia depende del entorno.
 */
export const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.md',
  '.json',
  '.prisma',
  '.sql',
  '.css',
  '.yml',
  '.yaml',
]);

/** Caracteres que delatan un glob o una plantilla (no un fichero real). */
const GLOB_OR_TEMPLATE = /[*<>{}…|]/;

/** Los 9 campos obligatorios de una entrada de skill, **en este orden** (R1). */
export const REQUIRED_FIELDS = [
  'Descripción',
  'Ubicación Backend',
  'Entrada',
  'Salida',
  'Notas',
  'Errores',
  'Estado MCP',
  'Verificación',
  'Spec',
] as const;

/** Lee un documento del repo (UTF-8). */
export function readDoc(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

/** ¿Existe el fichero en disco? */
export function docExists(relPath: string): boolean {
  return existsSync(resolve(REPO_ROOT, relPath));
}

/**
 * Escanea el **FILESYSTEM** y devuelve las rutas v1 (los `route.ts` bajo
 * `src/app/api/v1/**`) en formato relativo a `root` y con `/` como separador,
 * ordenadas.
 *
 * ▸ Es un escaneo **real** del disco, no una lista hardcodeada: si alguien crea
 *   un `route.ts` nuevo bajo `src/app/api/v1/`, la lista lo refleja (regla R4).
 * ▸ `root` es inyectable para poder escanear un árbol temporal **fuera del
 *   repo** (control negativo de R4) sin ensuciar el repositorio.
 */
export function collectV1RouteFiles(root: string = REPO_ROOT): string[] {
  const base = resolve(root, 'src', 'app', 'api', 'v1');
  const out: string[] = [];
  if (!existsSync(base)) return out;

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name !== 'route.ts') continue;
      out.push(relative(root, full).split('\\').join('/'));
    }
  };

  walk(base);
  return out.sort();
}

/**
 * Escanea el **FILESYSTEM** y devuelve las specs de `docs/specs/**` (ficheros
 * `.md`) en formato relativo a `root` y con `/` como separador, ordenadas.
 *
 * ▸ Es un escaneo **real** del disco, no una lista hardcodeada: si alguien
 *   crea una spec nueva, R2 la vigila sin tocar el test (la lección de la
 *   Fase 2: *el conjunto que un test vigila se deriva del código*).
 * ▸ `root` es inyectable para poder escanear un árbol temporal **fuera del
 *   repo** (control negativo de R2) sin ensuciar el repositorio.
 */
export function collectSpecFiles(root: string = REPO_ROOT): string[] {
  const base = resolve(root, 'docs', 'specs');
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((file) => file.endsWith('.md'))
    .map((file) => `docs/specs/${file}`)
    .sort();
}

/**
 * Normaliza un token citado y lo devuelve si es una ruta comprobable
 * (raíz conocida + extensión de código). `null` en caso contrario.
 *
 * - `src/lib/finzen/finance.ts:14` → `src/lib/finzen/finance.ts` (se ignora el
 *   sufijo de línea).
 * - Un patrón con doble asterisco (ruta comodín) → `null` (no es un fichero).
 * - `db/custom.db` → `null` (binario, fuera del conjunto de extensiones).
 */
export function normalizeCitedPath(token: string): string | null {
  let path = token.trim().replace(/:\d+$/, '');
  path = path.replace(/\.+$/, '');
  if (!path) return null;
  if (GLOB_OR_TEMPLATE.test(path)) return null;
  if (!KNOWN_ROOTS.some((root) => path.startsWith(root))) return null;
  const ext = extname(path);
  if (!ext || !SOURCE_EXTENSIONS.has(ext)) return null;
  return path.split('\\').join('/');
}

/**
 * Extrae todas las rutas citadas de un documento (backticks, prosa y bloques
 * de código). Devuelve un mapa `ruta → [{ doc, token }]` para poder nombrar el
 * fichero culpable cuando la regla falla.
 */
export function extractCitedPaths(
  md: string,
  doc: string
): Map<string, { doc: string; token: string }[]> {
  const found = new Map<string, { doc: string; token: string }[]>();
  const roots = [...KNOWN_ROOTS].join('|').replace(/\./g, '\\.');
  const re = new RegExp(`(?<![\\w./-])((?:${roots})[A-Za-z0-9_./@\\[\\]-]+)`, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(md)) !== null) {
    const normalized = normalizeCitedPath(match[1]);
    if (!normalized) continue;
    const list = found.get(normalized) ?? [];
    list.push({ doc, token: match[1] });
    found.set(normalized, list);
  }
  return found;
}

/** Una entrada del catálogo (`### \`nombre\`` + sus 9 campos). */
export interface SkillEntry {
  /** Nombre snake_case de la skill. */
  name: string;
  /** Título de la sección `## N.` donde vive (o `null` si no está numerada). */
  section: string | null;
  /** Número de la sección `## N.` (1–6) o `null`. */
  sectionIndex: number | null;
  /** Campos en el orden en que aparecen. */
  fields: { label: string; value: string }[];
  /** Línea (1-based) donde empieza la entrada. */
  line: number;
}

/**
 * Parsea `skills.md` en entradas de skill.
 *
 * El bloque de la plantilla (`### \`<nombre_snake_case>\``) se excluye: no es
 * una capacidad, es el ejemplo del formato.
 */
export function parseSkillEntries(md: string): SkillEntry[] {
  const lines = md.split(/\r?\n/);
  const entries: SkillEntry[] = [];
  let section: string | null = null;
  let sectionIndex: number | null = null;
  let current: SkillEntry | null = null;
  let currentField: { label: string; value: string } | null = null;

  const flushField = (): void => {
    if (current && currentField) {
      current.fields.push({
        label: currentField.label,
        value: currentField.value.trim(),
      });
      currentField = null;
    }
  };

  const flushEntry = (): void => {
    flushField();
    if (current) entries.push(current);
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      flushEntry();
      const title = heading[1].trim();
      section = title;
      const numbered = /^(\d+)\.\s/.exec(title);
      sectionIndex = numbered ? Number.parseInt(numbered[1], 10) : null;
      continue;
    }
    const skillHeading = /^###\s+`([^`]+)`\s*$/.exec(line);
    if (skillHeading) {
      flushEntry();
      current = {
        name: skillHeading[1],
        section,
        sectionIndex,
        fields: [],
        line: i + 1,
      };
      continue;
    }
    if (!current) continue;
    const field = /^-\s+\*\*([^*]+):\*\*\s*(.*)$/.exec(line);
    if (field) {
      flushField();
      currentField = { label: field[1].trim(), value: field[2] };
      continue;
    }
    // Continuación de un campo multilínea (no debería ocurrir, pero se tolera).
    if (currentField && line.trim().length > 0) {
      currentField.value += ` ${line.trim()}`;
    }
  }
  flushEntry();
  return entries.filter((entry) => entry.name !== '<nombre_snake_case>');
}

/** Valor de un campo concreto de una entrada (o `undefined`). */
export function fieldValue(entry: SkillEntry, label: string): string | undefined {
  return entry.fields.find((f) => f.label === label)?.value;
}

/**
 * Identificadores citados **entre backticks** (`VIEW_KEYS`, `parseViewKey`,
 * `parseBankAmount`…). Se descartan los que no "parecen" código: minúsculas
 * sin mayúscula ni `_` (palabras en prosa) y los que llevan signs de ruta.
 */
export function extractBacktickIdentifiers(text: string): Set<string> {
  const identifiers = new Set<string>();
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const token = match[1].trim();
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(token)) continue;
    if (!/[A-Z_$]/.test(token)) continue;
    identifiers.add(token);
  }
  return identifiers;
}

/**
 * Símbolos citados en un texto con forma de **función** (`fn()`): es la
 * notación que usa la regla R3 («la skill dice `getNetWorthForUser()`; si se
 * renombra, el test falla»).
 */
export function extractCitedFunctionSymbols(text: string): Set<string> {
  const symbols = new Set<string>();
  const withParens = /([A-Za-z_$][A-Za-z0-9_$]*)\(\)/g;
  let match: RegExpExecArray | null;
  while ((match = withParens.exec(text)) !== null) {
    symbols.add(match[1]);
  }
  return symbols;
}

/**
 * Símbolos citados en un texto: identificadores entre backticks, formas
 * `fn()` y listas entre paréntesis que sean **solo** identificadores
 * (`(`a`, `b`)`).
 */
export function extractCitedSymbols(text: string): Set<string> {
  const symbols = new Set<string>(extractBacktickIdentifiers(text));

  for (const symbol of extractCitedFunctionSymbols(text)) {
    symbols.add(symbol);
  }

  const inParens = /\(([^()]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = inParens.exec(text)) !== null) {
    const group = match[1].replace(/`/g, '').trim();
    if (!/^[A-Za-z0-9_$,/\s]+$/.test(group)) continue;
    for (const part of group.split(/[,/]/)) {
      const token = part.trim();
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(token)) continue;
      if (!/[A-Z_$]/.test(token)) continue;
      symbols.add(token);
    }
  }
  return symbols;
}

/**
 * Nombres de skill citados en un texto (identificadores entre backticks en
 * `snake_case`).
 */
export function extractCitedSkillNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const token = match[1].trim();
    if (/^[a-z][a-z0-9_]*$/.test(token)) names.add(token);
  }
  return names;
}

/**
 * Códigos de error declarados en el campo «Errores» de una skill.
 * Formato esperado: `` `422 invalid_amount` `` → `invalid_amount`.
 */
export function extractErrorCodes(errorsField: string | undefined): Set<string> {
  const codes = new Set<string>();
  if (!errorsField) return codes;
  const spans = errorsField.match(/`([^`]+)`/g) ?? [];
  for (const span of spans) {
    const token = span.replace(/`/g, '').trim();
    const code = token.split(/\s+/).pop() ?? '';
    if (/^[a-z][a-z0-9_]*$/.test(code)) codes.add(code);
  }
  return codes;
}

/**
 * Códigos de error que produce el **transporte** (auth, permiso, rate limit,
 * parseo del body) y no la lógica de negocio: no se comparan con el servicio.
 */
export const TRANSPORT_ERROR_CODES = new Set([
  'missing_api_key',
  'invalid_api_key',
  'forbidden',
  'rate_limited',
  'unauthorized',
  'invalid_json',
  'invalid_payload',
]);

/**
 * Extrae el cuerpo de una función a partir de su declaración, hasta la
 * siguiente declaración de nivel superior. Sirve para leer los `code: '…'`
 * reales que puede devolver un servicio (regla R10).
 */
export function extractFunctionBody(source: string, functionName: string): string {
  const declaration = new RegExp(
    `^(?:export\\s+)?(?:async\\s+)?function\\s+${functionName}\\s*\\(`,
    'm'
  );
  const start = declaration.exec(source);
  if (!start || start.index === undefined) return '';
  const rest = source.slice(start.index + 1);
  const next = /^export\s|^(?:async\s+)?function\s|^const\s|^type\s|^interface\s/m.exec(
    rest
  );
  return next?.index === undefined ? rest : rest.slice(0, next.index);
}

/** Códigos `code: '…'` reales de un fragmento de código. */
export function extractServiceCodes(source: string): Set<string> {
  const codes = new Set<string>();
  const re = /code:\s*'([a-z][a-z0-9_]*)'/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    codes.add(match[1]);
  }
  return codes;
}
