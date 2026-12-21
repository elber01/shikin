# Spec — Doble entrada (real ↔ virtual)

> Documentación canónica de la **convención contable** de Shikin: qué es una
> cuenta real, qué es una cuenta virtual `x_<categoryId>`, cuándo se valida la
> convención y qué efecto tiene sobre el patrimonio.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` (transversal).

- **Estado:** `vigente`
- **Skills:** transversal (afecta a `record_expense`, `record_income`, `update_transaction`, `delete_transaction` y a la ruta legacy `POST /api/agent/transactions`)
- **Rutas:** `src/app/api/v1/expenses/route.ts`, `src/app/api/v1/incomes/route.ts`, `src/app/api/v1/expenses/[id]/route.ts`, `src/app/api/v1/incomes/[id]/route.ts`, `src/app/api/agent/transactions/route.ts`
- **Servicio:** `src/lib/services/double-entry.ts` (guard puro), `src/lib/services/transactions-service.ts` (constructor de asientos)
- **Última actualización:** `2026-12-14`

## 1. Objetivo

Shikin es una app de **doble entrada**: cada transacción mueve fondos entre dos
cuentas. Para que el patrimonio refleje la realidad sin recalcular saldos, el
modelo distingue dos mundos:

- **Cuentas REALES**: filas de la tabla `Account` (bancos, efectivo, tarjetas,
  préstamos, inversiones). Tienen saldo y **cuentan** en el patrimonio.
- **Cuentas VIRTUALES**: el identificador `x_<categoryId>`. **No son filas**
  de `Account`; son una convención de string que clasifica el asiento por su
  categoría. **No cuentan** en el patrimonio.

La regla que obliga a que un gasto vaya de una cuenta real a la cuenta virtual
de su categoría (y un ingreso al revés) vive en un **módulo puro**,
`src/lib/services/double-entry.ts`, para que ningún route handler tenga que
reimplementarla.

Este spec fija la convención, el alcance del guard y sus **límites**
deliberados (casos que el guard **no** valida y por qué).

## 2. Contrato de entrada

### Guard (`validateDoubleEntry`)

```ts
interface DoubleEntryInput {
  type: string;                    // 'expense' | 'income' | 'transfer' | 'adjustment' | …
  categoryId?: string | null;
  fromAccountId?: string | null;
  toAccountId?: string | null;
  resolvedToAccountId?: string | null; // destino YA resuelto por el handler
}
```

- `resolvedToAccountId` tiene prioridad sobre `toAccountId`: el handler
  resuelve la cuenta de destino (por id, por nombre o por defecto) y el guard
  juzga el **destino efectivo**.
- El guard **no** lee la BD: recibe lo que el handler ya resolvió.

### Rutas

- `POST /api/v1/expenses` · `POST /api/v1/incomes`: el cuerpo **no** lleva
  cuentas de asiento. El servicio las **construye** por construcción
  (categoría resuelta ⇒ lado virtual derivado), de modo que la convención se
  cumple siempre y el cliente no puede romperla.
- `POST /api/agent/transactions` (legacy): el cuerpo **sí** lleva las cuentas
  explícitas (`fromAccountId`, `toAccountId?`), porque el agente controla el
  asiento. Aquí el guard **sí** decide.

## 3. Contrato de salida

### Guard

```ts
type DoubleEntryViolation = { error: 'invalid_transaction'; message: string } | null;
```

- `null` ⇒ no hay violación (transacción válida, caso ambiguo o tipo sin
  doble entrada).
- Un objeto ⇒ violación; el `error` es el código snake_case del contrato
  legacy (`invalid_transaction`) y el `message` es técnico (en inglés) con la
  cuenta virtual esperada.

### Ruta legacy `POST /api/agent/transactions` — violación

```json
{ "success": false, "error": "invalid_transaction", "message": "…" }
```

con **status 400** y **0 escrituras** en la BD.

### Rutas v1

**No existe un error de doble entrada en v1**: los asientos se construyen en
el servicio ⇒ la convención no se puede violar desde la API pública.

## 4. Errores

| Código | Status | Cuándo |
|---|---|---|
| `invalid_transaction` | 400 | `POST /api/agent/transactions` con un par real ↔ virtual que no corresponde a la categoría (casos inequívocos) |

El guard **no** produce ningún otro código. Los errores de la ruta v1
(`invalid_amount`, `invalid_date`, `account_not_found`, …) están en
`docs/specs/api-v1.md`.

## 5. Doble entrada y efecto en el patrimonio

### La convención

| Tipo | Asiento | Categoría (`categoryId`) |
|---|---|---|
| `expense` | cuenta REAL → `x_<categoryId>` | obligatoria para que el lado virtual sea derivable |
| `income` | `x_<categoryId>` → cuenta REAL | idem |
| `transfer` | real → real | sin efecto en el patrimonio |
| `adjustment` | real → real | sin efecto en el patrimonio |

### Efecto en el patrimonio

- El patrimonio = `asset + investment + equity − liability`
  (`src/lib/finzen/finance.ts`), **convertido a la `baseCurrency`**.
- Las cuentas `income`/`expense` **no** cuentan: son virtuales. Los
  identificadores `x_<categoryId>` tampoco existen como filas de `Account`, así
  que nunca entran en el cálculo.
- Un gasto **reduce** el saldo de la cuenta real de la que sale ⇒ reduce el
  patrimonio. Un ingreso lo **aumenta**.
- Una transferencia entre cuentas reales **no** altera el patrimonio (el saldo
  sale de una y entra en otra).
- `currentBalance` es un **ajuste directo** (el saldo que dice el banco): los
  servicios **nunca** lo recalculan desde las transacciones.

### Invariante de unicidad del asiento

`Transaction.fromAccountId` y `Transaction.toAccountId` son `String` (no
claves foráneas): por eso la convención `x_<categoryId>` puede apuntar a una
categoría y a la vez ser "inexistente" como cuenta.

## 6. Reglas de dominio

1. **La convención se aplica POR CONSTRUCCIÓN** en
   `src/lib/services/transactions-service.ts`: el lado virtual se deriva de la
   categoría resuelta (`x_${cat.id}`), no de un campo del body. Un PATCH que
   cambia la categoría **reescribe** el lado virtual.
2. **El guard puro** (`src/lib/services/double-entry.ts`) existe para el
   único caso en que el cliente controla el asiento: la ruta legacy.
3. **Alcance del guard (casos inequívocos)**:
   - `expense` + categoría + destino resuelto ≠ `x_<categoryId>` ⇒ violación.
   - `income` + categoría + `fromAccountId` ≠ `x_<categoryId>` ⇒ violación.
4. **Casos que el guard NO valida (decisión explícita)**:
   - `income` **sin categoría** ⇒ caso ambiguo: se comporta como antes (no se
     bloquea).
   - `transfer` / `adjustment` (o cualquier otro tipo) ⇒ sin validación.
5. **Datos ausentes**: si la cuenta relevante no está (destino sin resolver o
   `fromAccountId` ausente), el guard **no puede probar** una violación ⇒
   devuelve `null`. La presencia de esos campos la valida el handler
   (`invalid_payload`), no el guard: así el guard nunca bloquea una petición
   por un dato que no puede comprobar.
6. **`x_undefined`**: una transacción sin categoría usa el identificador
   virtual `x_undefined` (no hay categoría que inventar). Es un **límite
   conocido** del contrato v1, documentado en `docs/specs/api-v1.md` §6.
7. **Nunca se fabrica una fila de cuenta virtual**: `x_<categoryId>` es una
   convención de string; ni el undo ni la importación crean filas de `Account`
   con esos ids.
8. **El undo respeta la convención**: al restaurar una transacción de gasto o
   ingreso, el servicio comprueba que el lado virtual sea exactamente
   `x_<categoryId>` de la categoría del snapshot ⇒ si no, `invalid_transaction`
   con **0 escrituras**.
9. **[IMPLEMENTADO — Incremento B] La propiedad de referencias es ORTONORMAL
   al guard**: el hardening (`docs/specs/security-hardening.md`) añade la
   validación de **propiedad** (cuenta real del `userId`; categoría propia o
   global `userId: null` **Y** `isSystem: true`) en las rutas internas y en el
   legacy **sin tocar el guard puro ni sus 2 casos inequívocos**. B no añade
   casos de doble entrada: valida a quién pertenece lo referenciado, no la
   forma del asiento. El `400 invalid_transaction` del legacy pasa a
   dispararse también por referencia ajena/inexistente (código ya existente,
   headers intactos).

## 7. i18n y a11y

- El guard no contiene strings de interfaz: su `message` es técnico y en
  inglés (lo consume un agente o se traduce en el cliente por su `code`).
- La UI **no** muestra cuentas virtuales como cuentas: la vista de
  transacciones muestra la cuenta **real** (la que no empieza por `x_`).
- Los importes de la UI usan `formatMoney` + `tabular-nums`; el color de
  ingreso/gasto usa `var(--income)` / `var(--expense)`.
- El drill-down desde una categoría o una cuenta es un `<button type="button">`
  real con `aria-label` i18n que incluye el dato real (categoría/cuenta +
  importe + periodo). Las cuentas virtuales no son un destino de drill-down.

## 8. Verificación

| Qué | Dónde |
|---|---|
| Guard puro: cada caso (expense/income/ambiguo/transfer/datos ausentes) | `src/lib/services/__tests__/double-entry.test.ts` |
| Construcción del asiento en v1 (gasto e ingreso) y PATCH que cambia la categoría | `src/lib/services/__tests__/transactions-service.db.test.ts` |
| Legacy: `invalid_transaction` + **0 escrituras** | `src/lib/services/__tests__/legacy-contract.test.ts` |
| Efecto en el patrimonio (exclusión de virtuales, transfers netos a cero) | `src/lib/finzen/__tests__/finance.test.ts` |
| E2E de servicios de la Fase 1 (asientos y `account_source`) | `scripts/e2e-phase1-services.js` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** transversal — `record_expense`, `record_income`,
`update_transaction`, `delete_transaction` (v1) y el `POST` legacy de
`src/app/api/agent/transactions`.

**Specs relacionadas:**

- `docs/specs/api-v1.md` — los asientos que construyen los servicios v1.
- `docs/specs/legacy-deprecation.md` — la ruta legacy que aplica el guard.
- `docs/specs/services.md` — dónde vive el guard y cómo lo usa el adaptador.
- `docs/specs/undo.md` — la comprobación de la convención al restaurar.
- `docs/specs/accounts-categories.md` — cuentas reales y categorías.
- `docs/specs/security-hardening.md` — la propiedad de las referencias que B
  valida (ortogonal al guard).
