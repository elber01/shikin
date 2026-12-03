/**
 * Aserciones de COMPILACIÓN de la frontera cliente↔servidor (Fase 2).
 *
 * Estas NO son un test: las ejecuta `tsc --noEmit` (y el type-check del
 * `next build`).
 *
 * ▸ **QUÉ CUBREN — un DTO ESCRITO A MANO que diverge del CONJUNTO DE CLAVES
 *   de la fila.** `Assert<Equals<keyof Dto, keyof Row>>` exige que el DTO y
 *   la fila de Prisma tengan **exactamente** las mismas claves; si alguien
 *   reescribe un DTO a mano y se le olvida una columna (o se inventa una), el
 *   COMPILADOR falla (TS2344) antes de que nada llegue a runtime.
 *
 * ▸ **LÍMITE DECLARADO (no implementado): mientras los DTOs se DERIVEN**
 *   (`Omit<Jsonify<Row>,…> & {…}` conserva el conjunto de claves), esta
 *   aserción es **tautológica**: `keyof Dto ≡ keyof Row` ⇒ **no puede
 *   dispararse** por una columna añadida o eliminada en el schema.
 *   - La garantía de sistema "columna añadida/eliminada ⇒ el build falla" la
 *     aportan otros dos guards, **no** este fichero:
 *       1) la **lista de claves** del schema comparada en
 *          `src/lib/services/__tests__/db-types.db.test.ts` (compile-time), y
 *       2) el test **R9** (runtime: claves de la ruta interna == `keyof` del
 *          DTO) y el **R8** (schema ↔ cliente generado).
 *   - Un cambio del **tipo de valor** o de la **nullabilidad** de una clave
 *     que **sigue existiendo** tampoco rompe esta aserción: `Equals` compara
 *     `keyof`, no `Dto[K]` contra `Row[K]`. En ese caso el **tipo del DTO lo
 *     hereda** del payload de Prisma, así que el cliente no puede conservar un
 *     tipo escrito a mano — pero **ningún test falla** por ello.
 *   - El cliente generado desfasado (schema editado sin `bun run db:generate`)
 *     lo detecta el test **R8** (T-DMMF), que compara el schema con
 *     `Prisma.dmmf.datamodel.models`.
 *
 * ▸ Los tipos exportados se pueden importar para referenciarlos en los
 *   mensajes de error, pero su único propósito es **romper el build** cuando
 *   la aserción es `false`.
 *
 * Verificación: `bun run typecheck` (Fase 2) + test R8 (`db-types.db.test.ts`)
 * para el caso residual "schema editado sin `bun run db:generate`".
 */

import type {
  AccountDto,
  AccountRow,
  BudgetDto,
  BudgetItemDto,
  BudgetItemRow,
  BudgetRow,
  CategoryDto,
  CategoryRow,
  TransactionDto,
  TransactionRow,
} from './db';

/** Igualdad estricta de tipos (no Structural: distingue `any` de `unknown`). */
export type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/** Falla el type-check si `T` no es `true`. */
export type Assert<T extends true> = T;

// ── Cuentas ──────────────────────────────────────────────────────────────────
export type AssertAccountDto = Assert<Equals<keyof AccountDto, keyof AccountRow>>;

// ── Categorías ───────────────────────────────────────────────────────────────
export type AssertCategoryDto = Assert<Equals<keyof CategoryDto, keyof CategoryRow>>;

// ── Transacciones ────────────────────────────────────────────────────────────
export type AssertTransactionDto = Assert<
  Equals<keyof TransactionDto, keyof TransactionRow>
>;

// ── Presupuestos ──────────────────────────────────────────────────────────────
export type AssertBudgetDto = Assert<Equals<keyof BudgetDto, keyof BudgetRow>>;
export type AssertBudgetItemDto = Assert<
  Equals<keyof BudgetItemDto, keyof BudgetItemRow>
>;
