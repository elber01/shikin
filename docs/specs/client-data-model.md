# Spec — Frontera cliente↔servidor (tipos derivados)

> Documentación canónica de la **frontera de tipos** entre el servidor (Prisma)
> y el cliente (store Zustand + vistas): cómo se **derivan** los DTO, qué se
> estrecha, cómo se normaliza el JSON que llega de las rutas internas y cómo se
> detecta el drift.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` (transversal — toda capacidad
> que cruza la frontera).

- **Estado:** `vigente`
- **Skills:** transversal (store `loadData`, `addTransaction`, `updateTransaction`, `deleteTransaction`, `addAccount`, `addCategory`, `addBudgetItem`, … y el undo)
- **Rutas:** `src/app/api/transactions/route.ts`, `src/app/api/accounts/route.ts`, `src/app/api/categories/route.ts`, `src/app/api/budgets/route.ts`, `src/app/api/budgets/[budgetId]/items/route.ts` (lectura), `src/app/api/undo/route.ts`
- **Servicio:** `src/types/db.ts` (DTOs), `src/types/db.assert.ts` (aserciones de compilación), `src/lib/finzen/dto-normalize.ts` (normalización)
- **Última actualización:** `2026-12-26` (Ola 3 · Fase 0: columnas derivadas `fxRateUsd`/`openingBalance`/`currency` + estado paginado propuesto — ver `docs/specs/pagination.md`)

## 1. Objetivo

Hasta la Fase 2, los tipos del cliente (store + DTOs) estaban **escritos a
mano** y `loadData` **casteaba a ciegas** el JSON de las rutas internas con
`as any`. Eso hacía posible un **drift silencioso**: el schema cambiaba, el
DTO no, y el error aparecía en runtime (o nunca aparecía).

La Fase 2 sustituye "mantener los tipos a mano" por "**derivarlos**":

- `src/types/db.ts` deriva cada DTO del cliente **generado** de Prisma
  (`Prisma.XGetPayload` + `Jsonify`) ⇒ el drift es **imposible por
  construcción**.
- `src/types/db.assert.ts` contiene las **aserciones de compilación** que
  hacen fallar `tsc --noEmit` si el schema y los DTO divergen.
- `src/lib/finzen/dto-normalize.ts` normaliza el JSON de las rutas internas
  con los **guards canónicos** ⇒ nunca entra un `undefined` donde la UI espera
  una moneda, y nunca se castea a ciegas.

Este spec fija la frontera: qué se deriva, qué se estrecha, qué se descarta y
cómo se verifica.

## 2. Contrato de entrada

### El origen: `prisma/schema.prisma`

El schema es la **única** fuente de verdad de los datos — la lista canónica
de modelos vive ahí (no se reimplementa en este spec). Historia del
crecimiento: 9 originales (`User`, `Session`, `Account`, `Category`,
`Transaction`, `Budget`, `BudgetItem`, `ApiKey`, `RateLimitBucket`) + 4 del
piloto Telegram (C1) + `PasswordResetToken` (Ola 2) + **3 de la Ola 3 · Fase
0** (`FxRateSnapshot`, `RecurringRule`, `RecurringRun`). De los 3 nuevos,
**ninguno cruza la frontera cliente en la Fase 0** (son de servidor: tasas
cacheadas y reglas/motor de recurrencias); lo que sí toca la frontera son
las **columnas aditivas** de la Ola 3 (tabla siguiente).

### Los DTOs derivados (`src/types/db.ts`)

| DTO | Origen | Estrechamientos |
|---|---|---|
| `AccountDto` | `Prisma.AccountGetPayload<{}>` + `Jsonify` | `currency → CurrencyCode` |
| `CategoryDto` | `Prisma.CategoryGetPayload<{}>` + `Jsonify` | — |
| `TransactionDto` | `Prisma.TransactionGetPayload<{ include: { category: true } }>` + `Jsonify` | `type → TransactionType`, `currency → CurrencyCode`, `category?` **opcional**, `userId?` **opcional** |
| `BudgetItemDto` | `BudgetRow['items'][number]` + `Jsonify` | `currency → CurrencyCode` (**Ola 3 · F2**), `createdAt?` **opcional**, `category?` **opcional y nullable** |
| `BudgetDto` | `Prisma.BudgetGetPayload<{ include: { items: { include: { category: true } } } }>` + `Jsonify` | `items: BudgetItemDto[]` |

**Ola 3 · Fase 0 (columnas aditivas — derivación automática, 26-dic-2026):**
el schema ganó tres columnas que los DTOs **heredan sin tocar este fichero**
(son `Prisma.XGetPayload`):

| Columna (schema) | DTO que la deriva | Semántica de normalización |
|---|---|---|
| `Transaction.fxRateUsd` (`Float?`) | `TransactionDto.fxRateUsd: number \| null` | `null` si ausente/inválida (fila previa a la Ola 3 o USD) — no descarta la fila |
| `Account.openingBalance` (`Float @default(0)`) | `AccountDto.openingBalance: number` | ausente/inválida ⇒ `0` (default del schema) — no descarta la fila |
| `BudgetItem.currency` (`String @default("USD")`) | `BudgetItemDto.currency: CurrencyCode` (**estrechado — Ola 3 · F2**, misma política que `AccountDto`/`TransactionDto`) | inválida/ausente ⇒ `'USD'` (fallback canónico en `normalizeBudgetItem`; el servicio valida con `isCurrencyCode` antes de escribir) |

La normalización los cubre (`src/lib/finzen/dto-normalize.ts` — `optNumber`
nuevo para `fxRateUsd`); la fila optimista del store lleva `fxRateUsd: null`
(el cliente no conoce la tasa; la fila autoritativa del servidor la trae).
Verificación: `src/lib/finzen/__tests__/dto-normalize.test.ts` + las listas
de claves de `src/lib/services/__tests__/db-types.db.test.ts` (R8/R9).

Además, los **inputs** del cliente se derivan de los DTOs con `Pick`/`Partial`:
`TransactionInput`, `TransactionPatch`, `AccountInput`, `AccountPatch`,
`CategoryInput`, `CategoryPatch`, `BudgetItemPatch`.

### `Jsonify<T>`

Convierte el payload de Prisma en su forma JSON: `Date → string` ISO,
`bigint → number`, arrays y objetos **recursivamente**. Es lo que viaja por
HTTP (`NextResponse.json`).

### La normalización (`src/lib/finzen/dto-normalize.ts`)

Entrada: `unknown` (el JSON de la ruta interna). Salida:

```ts
interface NormalizeResult<T> { items: T[]; discarded: number; }
```

Funciones: `normalizeAccount(s)`, `normalizeCategory(s)`,
`normalizeTransaction(s)`, `normalizeBudgetItem`, `normalizeBudget(s)`.

Reglas:

1. Un campo obligatorio ausente o con tipo inesperado ⇒ la **fila se
   descarta**.
2. `currency` inválida ⇒ **fallback `'USD'`** (la fila **no** se descarta):
   nunca `undefined` ⇒ nunca `NaN` en `formatMoney`.
3. `type` inválida ⇒ la fila **se descarta**: una transacción cuyo tipo no se
   puede clasificar contaminaría los totales de ingresos/gastos; no se inventa
   un tipo.
4. `category` ausente ⇒ `undefined`; presente pero malformada ⇒ `null`.

### El consumidor: `loadData` (`src/store/finzen-store.ts`)

Hace `Promise.all` de `/api/accounts`, `/api/transactions`, `/api/categories`,
`/api/budgets` y `/api/me`; normaliza los cuatro primeros y **loguea solo el
número de filas descartadas** (nunca datos personales).

**Incremento A (implementado 18-dic-2026):** `loadData` conserva su
retorno booleano y añade `hasLoaded` + `loadError` al estado. Una colección
vacía tras éxito es válida; un fallo inicial muestra error + reintento, y un
fallo de refresco conserva los datos previos con aviso no destructivo. Contrato
completo: `docs/specs/design-system-i18n.md` §3.

## 3. Contrato de salida

### Los alias del store

Los nombres públicos del store se conservan (los importan ~28 ficheros), pero
ahora son **alias** de los DTOs:

```ts
export type Category = CategoryDto;
export type Account = AccountDto;
export type Transaction = TransactionDto;
export type BudgetItem = BudgetItemDto;
export type Budget = BudgetDto;
```

`TransactionType` se re-exporta desde `src/lib/finzen/domain.ts`.

### El estado del store

| Campo | Tipo |
|---|---|
| `transactions` | `Transaction[]` (= `TransactionDto[]`) |
| `accounts` | `Account[]` |
| `categories` | `Category[]` |
| `budget` | `Budget \| null` (el primero de `GET /api/budgets`) |
| `loading` | `boolean` (existente: petición de datos en curso) |
| `hasLoaded` | `boolean` (**A:** al menos una carga completa exitosa) |
| `loadError` | `'load_failed' \| null` (**A:** error de carga inicial o refresco, sin mensaje crudo) |

**Estado paginado (Ola 3 · spec-first — PROPUESTO, aún no implementado):**
`loadData` hoy pide `/api/transactions` con `limit` default 1,000 (tope duro:
historiales más grandes se truncan en silencio). `docs/specs/pagination.md`
propone cursor opaco + acumulación incremental (`loadMoreTransactions`) y un
envelope `{ items, nextCursor, hasMore }` en la ruta interna — un cambio
**interno** (la API v1 no se toca). Cuando se implemente, este spec añade el
estado del store (cursor pendiente, páginas acumuladas, dedup por `id`) y la
frontera pasa a documentarse con el envelope real.

### Los snapshots de undo

`src/lib/finzen/undo.ts` deriva los snapshots con `Pick<Dto, …>` sobre los
**mismos campos** que antes ⇒ el **hash del recibo HMAC no cambia** (mismos
nombres de campo ⇒ mismo `stableStringify` ⇒ misma firma).

### La aserción de compilación (`src/types/db.assert.ts`)

```ts
export type AssertAccountDto = Assert<Equals<keyof AccountDto, keyof AccountRow>>;
// + Category, Transaction, Budget, BudgetItem
```

`Equals` es **estricto** (no structural): distingue `any` de `unknown`.

**Qué cubre:** la **divergencia en el conjunto de claves**. Si el schema y el
DTO dejan de tener exactamente las mismas claves (una columna añadida o
eliminada), `tsc --noEmit` (y el type-check del `next build`) fallan con
`TS2344` **antes** de que nada llegue a runtime.

**Qué NO cubre (límite declarado, no implementado):** un cambio del **tipo de
valor** o de la **nullabilidad** de una clave que **sigue existiendo**. La
aserción compara `keyof`, no `Dto[K]` contra `Row[K]` ⇒ un `String` que pasa a
`Int`, o un campo que pasa a `String?`, **no** la activan. En ese caso el
tipo del DTO lo **hereda** del payload de Prisma (derivación ⇒ el cliente no
puede conservar un tipo escrito a mano), pero **ningún test falla** por ello:
la detección explícita del cliente generado desfasado la aporta el test R8
(T-DMMF), que compara el schema con `Prisma.dmmf.datamodel.models`.

## 4. Errores

| Situación | Comportamiento |
|---|---|
| Schema editado **sin** `bun run db:generate` | el test **T-DMMF** falla diciendo exactamente qué ejecutar (es el único caso residual: el cliente generado está desfasado) |
| Schema editado **con** el cliente regenerado | `tsc` falla en `src/types/db.assert.ts` (aserciones de compilación) **si el conjunto de claves cambió** (columna añadida/eliminada). Un cambio de **tipo o nullabilidad** no activa la aserción (ver §3) |
| `currency` inválida en la BD | la fila se **conserva** con `currency: 'USD'` (fallback canónico) |
| `type` inválida en la BD | la fila se **descarta** (no se inventa un tipo) |
| Otro campo malformado | la fila se **descarta** |
| Filas descartadas | `console.warn('[finzen] Filas descartadas por formato inválido:', <número>)` — **solo el número**, nunca datos personales |
| Fallo antes del primer éxito (**A**) | `hasLoaded: false`, `loadError: 'load_failed'`; UI de error + reintento, nunca empty state financiero |
| Fallo de refresco (**A**) | `hasLoaded: true`, `loadError: 'load_failed'`; datos previos intactos + aviso `role="alert"` |
| Fallo de `PATCH /api/me` (**A**) | el store conserva o restaura las preferencias previas; toast i18n, sin mensaje crudo |

No hay códigos de error HTTP: la frontera es interna (no es parte del contrato
v1, que tiene su propia forma de wire en `docs/specs/api-v1.md`).

## 5. Doble entrada y efecto en el patrimonio

- Los DTOs son **filas**, no asientos: la doble entrada vive en los **valores**
  (`fromAccountId` / `toAccountId` con la convención `x_<categoryId>`), no en
  el tipo.
- El DTO **no valida** la convención: es una frontera de **forma**, no de
  negocio. La regla vive en `src/lib/services/double-entry.ts` y en
  `src/lib/services/undo-service.ts` (ver `docs/specs/double-entry.md`).
- `currency` estrechado a `CurrencyCode` es lo que permite que
  `convertAmount` y `formatMoney` nunca reciban un valor inválido ⇒ el
  patrimonio y las conversiones son siempre calculables.
- El patrimonio lo calcula `src/lib/finzen/finance.ts` sobre
  `AccountDto[]`: `asset + investment + equity − liability`.

## 6. Reglas de dominio

1. **Los tipos del cliente se DERIVAN, no se escriben a mano**
   (`AGENTS.md` §4). Una interfaz nueva en el store que describa una fila de
   BD es un error de diseño.
2. **Solo se estrechan `currency` y `type`**: son los dos enums cerrados que
   el dominio conoce. `accountType`, `direction` y `subType` **no** se
   estrechan (el schema los guarda como `String`; estrecharlos obligaría a
   castear y reintroduciría `as`).
3. **La fuente canónica de los enums y sus guards** es
   `src/lib/finzen/domain.ts`; `src/lib/finzen/currency.ts` los re-exporta.
   **Prohibido** copiar `isCurrencyCode` / `isTransactionType` a otro fichero.
4. **Sin `as any`**: el presupuesto de `any` en `src/**` lo verifica el test
   de la regla **R7** (`tests/no-any-regression.test.ts`).
5. **El store conserva sus nombres públicos**: los tipos son alias de los
   DTOs, no tipos nuevos ⇒ los ~28 ficheros que importan desde
   `@/store/finzen-store` no cambian.
6. **`loadData` no castea a ciegas**: todo el JSON pasa por los normalizadores
   puros antes de entrar en el estado.
7. **Los logs de la frontera son saneados**: solo el **número** de filas
   descartadas; nunca un id, un nombre, un importe o una descripción.
8. **Los DTOs son de solo tipos**: `src/types/db.ts` solo hace
   `import type` ⇒ el cliente de Prisma **no** entra en el bundle del
   cliente.
9. **`tsconfig.json` no se toca**: los tests entran en `tsc --noEmit` y en el
   type-check del `next build` ⇒ un test no puede mentir sobre los tipos.
10. **Un cambio de schema exige** `bun run db:generate` y revisar las
    aserciones; el orden es *schema → generate → aserciones → tipos del
    cliente → tests*.
11. **El Incremento B no toca la frontera** (aprobado 14-dic-2026):
    `docs/specs/security-hardening.md` añade propiedad de referencias y
    atomicidad en el servidor **sin cambiar el schema, los DTOs derivados ni
    los normalizadores** — el hardening valida lo que entra, no la forma que
    sale. El root cause del límite de arriba (validar el `type` al escribir en
    las internas) **sigue pendiente de decisión aparte**: B no lo arregla.
12. **Incremento A (implementado 18-dic-2026):** `hasLoaded` distingue una
    respuesta vacía válida de un fallo; `loadError` nunca contiene texto del
    servidor. Las preferencias se persisten por `updatePreferences` y solo se
    confirma el cambio local tras éxito (o se revierte el optimismo). Detalle:
    `docs/specs/design-system-i18n.md`.

### Límites conocidos

| Límite | Dónde | Consecuencia |
|---|---|---|
| `Account.accountType` es `String` en el schema | `prisma/schema.prisma` | el DTO no puede estrecharlo ⇒ `AccountDto.accountType` es `string` y el dominio lo interpreta por valor |
| `BudgetItem.createdAt` opcional | `BudgetItemPublic` (la ruta interna de items no lo devuelve) | el DTO marca `createdAt?` ⇒ el cliente debe tolerar su ausencia |
| `TransactionDto.userId` opcional | la fila **optimista** que la UI inserta antes de la respuesta del servidor | la fila optimista no tiene `userId` hasta que el servidor responde |
| **Descarte silencioso de una transacción con `type` inválido** | `src/lib/finzen/dto-normalize.ts` (`normalizeTransaction`) + `src/store/finzen-store.ts` (`loadData`) | una fila con `type` fuera del dominio (`expense`\|`income`\|`transfer`\|`adjustment`) **no entra en el estado cliente**: se descarta y solo queda en el log saneado (`console.warn` con el **número** de filas descartadas, sin ids ni datos personales). **No hay ninguna señal en la UI**: ni toast, ni aviso, ni estado de error ⇒ el usuario ve la transacción como si no existiera, sin saber por qué. Las rutas que pueden **persistir** ese `type` inválido son las que **no lo validan al escribir**: `POST /api/transactions` y `PATCH /api/transactions/[id]` (internas, sesión) y `POST /api/restore` (interna, sesión, vía `restore-service.ts`). La API v1 no puede persistirlo: el `type` lo impone la propia ruta (`expense`/`income`). **El root cause (validar el `type` en la escritura) queda FUERA de alcance de la Fase 2**: corregirlo cambiaría el comportamiento de esas rutas internas y exige una decisión de contrato aparte |

## 7. i18n y a11y

- La frontera **no contiene strings**: los DTOs son datos.
- Los datos que salen de la frontera se renderizan con las reglas de
  `AGENTS.md` §5:
  - nombre de categoría con `localizedCategoryName(cat, locale)`
    (`src/lib/finzen/localize.ts`);
  - color de categoría con `categoryColorVar()` / `categoryColorSoft()`
    (`src/lib/finzen/category-color.ts`) — **nunca** un HEX en `style`;
  - dinero con `formatMoney` + `tabular-nums`;
  - estados de carga con `Skeleton`, estados vacíos con mensaje + acción.
- La normalización **descarta** filas inválidas en silencio para el usuario
  (solo un `console.warn` saneado con el número): no hay toast ni error
  visible por una fila corrupta, porque la acción del usuario no la
  provocando. **Aviso:** ese silencio es un **límite conocido** (§6): una
  transacción con `type` inválido desaparece del panel sin ninguna señal.

## 8. Verificación

| Qué | Dónde |
|---|---|
| **T-DMMF** (regla R8): schema ↔ cliente generado | `src/lib/services/__tests__/db-types.db.test.ts` |
| **T-DTO-KEYS** (regla R9): las claves de cada ruta interna == `keyof` del DTO | `src/lib/services/__tests__/db-types.db.test.ts` (con la lista hard-codeada **verificada por compilación**) |
| Aserciones de compilación (schema ↔ DTO) | `bun run typecheck` (`src/types/db.assert.ts`) |
| Normalizadores: fallback de moneda, descarte por tipo inválido, campos malformados | `src/lib/finzen/__tests__/dto-normalize.test.ts` |
| Guards canónicos del dominio | `src/lib/finzen/__tests__/domain.test.ts` |
| El hash del recibo HMAC no cambia al derivar los snapshots | `src/lib/services/__tests__/undo-receipt.test.ts` |
| Presupuesto de `any` (regla R7) | `tests/no-any-regression.test.ts` |
| **A:** éxito vacío, fallo inicial, refresco fallido y preferencias | helpers/mocks del store definidos en `docs/specs/design-system-i18n.md` §8 |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** transversal — toda skill que carga o devuelve filas
de BD: `list_transactions`, `list_accounts`, `list_categories`,
`budget_progress`, `add_budget_item`, `update_budget_item`,
`delete_budget_item`, `destructive_undo`.

**Specs relacionadas:**

- `docs/specs/services.md` — los servicios que producen estos DTOs.
- `docs/specs/api-v1.md` — el contrato de wire **externo** (distinto del
  interno: no reescriben los mismos shapes).
- `docs/specs/undo.md` — los snapshots derivados con `Pick<Dto, …>`.
- `docs/specs/double-entry.md` — la regla que el DTO no valida.
- `docs/specs/accounts-categories.md` — los DTOs de `Account` y `Category`.
- `docs/specs/budgets.md` — los DTOs de `Budget` y `BudgetItem`.
