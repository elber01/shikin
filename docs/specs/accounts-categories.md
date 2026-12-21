# Spec — Cuentas y categorías

> Documentación canónica del **CRUD de cuentas** (reales) y **categorías**
> (clasificación) de Shikin: qué campos existen, cuáles son inmutables, qué
> bloquea un borrado y cómo se normaliza el color.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` §1–§3.

- **Estado:** `vigente`
- **Skills:** `create_account`, `update_account`, `delete_account`, `list_accounts`, `list_categories`, `normalize_category_color`
- **Rutas:** `src/app/api/accounts/route.ts`, `src/app/api/accounts/[id]/route.ts`, `src/app/api/categories/route.ts`, `src/app/api/categories/[id]/route.ts`, `src/app/api/v1/accounts/route.ts`, `src/app/api/v1/accounts/[id]/route.ts`, `src/app/api/v1/categories/route.ts`, `src/app/api/agent/accounts/route.ts`, `src/app/api/agent/categories/route.ts`
- **Servicio:** `src/lib/services/accounts-service.ts`, `src/lib/services/categories-service.ts`, `src/lib/finzen/category-color.ts`
- **Última actualización:** `2026-12-14`

## 1. Objetivo

Cuentas y categorías son los dos ejes del modelo:

- La **cuenta** es donde vive el **dinero**: un banco, una tarjeta, un
  préstamo, una inversión. Tiene saldo y **cuenta en el patrimonio**.
- La **categoría** es **cómo se clasifica** el movimiento: alimentación,
  transporte, sueldo. No tiene saldo; identifica la partida virtual
  `x_<categoryId>` del asiento.

Este spec fija las reglas de ambos CRUD: qué se puede escribir, qué es
**inmutable**, qué **bloquea** un borrado (integridad referencial del
historial de doble entrada) y cómo se normaliza el **color** de una categoría
(tokens semánticos, nunca HEX).

## 2. Contrato de entrada

### Cuenta (`Account`)

| Campo | Tipo | Default | Notas |
|---|---|---|---|
| `name` | `string` | — | **obligatorio**, no vacío (se hace `trim`) |
| `accountType` | `'asset' \| 'liability'` | `'asset'` | en v1; el schema admite más (`equity`, `investment`, `income`, `expense`) |
| `subType` | `checking \| savings \| credit_card \| cash \| crypto_wallet \| investment \| loan` | `'checking'` | alias legacy `credit` → `credit_card`; `null` permitido |
| `currency` | `'DOP' \| 'USD'` | `'DOP'` (v1) / `'USD'` (ruta interna) | se normaliza a mayúsculas |
| `currentBalance` | `number` | `0` | finito; 0 y negativos son válidos (un pasivo positivo = deuda) |
| `institution` | `string \| null` | `null` | `trim`; vacío ⇒ `null` |
| `lastFour` | `string \| null` | `null` | 2–4 dígitos |

### Categoría (`Category`)

| Campo | Tipo | Default | Notas |
|---|---|---|---|
| `name` | `string` | — | **obligatorio** (`name_required`) |
| `nameEs` / `nameEn` | `string \| null` | `name` | |
| `icon` | `string \| null` | `'📦'` | |
| `color` | `string \| null` | `cat-12` | **clave de token** `cat-1..cat-12`, nunca HEX |
| `direction` | `income \| expense \| transfer` | `'expense'` | |
| `isSystem` | `boolean` | `false` | las de sistema tienen `userId: null` |
| `sortOrder` | `number` | `max + 1` | se calcula al crear |

### Rutas

**Internas (sesión NextAuth):**

| Ruta | Entrada | Salida |
|---|---|---|
| `GET /api/accounts` | — | `200 [Account]` (orden `createdAt asc`) |
| `POST /api/accounts` | `{ name, subType?, accountType?, currency?, currentBalance?, institution? }` | `200 Account` |
| `PATCH /api/accounts/:id` | campos editables | `200 Account` |
| `DELETE /api/accounts/:id` | — | `200 { success, deleted, undoReceipt }` |
| `GET /api/categories` | — | `200 [Category]` (propias **+ de sistema**, orden `sortOrder asc`) |
| `POST /api/categories` | `{ name, nameEs?, nameEn?, icon?, color?, direction? }` | `200 Category` |
| `PATCH /api/categories/:id` | campos editables | `200 Category` |
| `DELETE /api/categories/:id` | — | `200 { success, deleted, undoReceipt }` |

**v1 (API key):**

| Ruta | Entrada | Salida |
|---|---|---|
| `GET /api/v1/accounts` | `?type?`, `?currency?` | `200 { success, count, accounts[] }` (orden `accountType asc, createdAt asc`) |
| `POST /api/v1/accounts` | campos de cuenta | `201 { success, account }` |
| `PATCH /api/v1/accounts/:id` | `name?, currentBalance?, institution?, lastFour?, subType?` | `200 { success, account }` |
| `DELETE /api/v1/accounts/:id` | — | `200 { success, id, deleted: true }` |
| `GET /api/v1/categories` | — | `200 { success, count, categories[] }` (**solo las propias**) |

- v1: auth por API key, permiso `read` en los GET y `write` en las
  mutaciones, rate limit compartido `key:<sha256>` (60 req/min).
- En v1, `currency` y `accountType` son **inmutables**:
  `422 field_not_editable`.

## 3. Contrato de salida

### `AccountPublic` (la forma que devuelven los servicios)

```json
{ "id": "…", "name": "…", "accountType": "asset", "subType": "checking",
  "currency": "USD", "currentBalance": 1200, "institution": "…", "lastFour": "1234" }
```

### `GET /api/v1/accounts` — 200

```json
{ "success": true, "count": 2,
  "accounts": [ { "id": "…", "name": "…", "accountType": "asset",
                  "subType": "checking", "currency": "USD",
                  "currentBalance": 1200, "institution": null,
                  "lastFour": null } ] }
```

### `GET /api/v1/categories` — 200

```json
{ "success": true, "count": 3,
  "categories": [ { "id": "…", "name": "Alimentación", "nameEs": "Alimentación",
                    "nameEn": "Food", "icon": "🍔", "color": "cat-1",
                    "direction": "expense", "isSystem": false } ] }
```

### Color de categoría (token)

- `Category.color` guarda una **clave** `cat-1..cat-12`.
- Para pintar: `categoryColorVar(cat)` → `var(--cat-N)` y
  `categoryColorSoft(cat)` → `color-mix(in oklab, var(--cat-N) 15%, transparent)`
  (`src/lib/finzen/category-color.ts`).
- Un HEX heredado se **acepta al leer** pero **nunca** se inyecta en `style` ni
  en props de gráficos.

### Errores de las rutas internas

Forma histórica `{ error, code }` (o `{ error }` en cuentas). Los códigos
viven en `src/lib/services/accounts-service.ts` y
`src/lib/services/categories-service.ts`.

## 4. Errores

### Cuentas

| Código | Status | Cuándo |
|---|---|---|
| `invalid_name` | 422 (v1) / 400 (interna) | `name` ausente, vacío o no string |
| `invalid_account_type` | 422 | `accountType` fuera de `asset \| liability` (v1) |
| `invalid_sub_type` | 422 | `subType` desconocido (no vacío, no `null`) |
| `invalid_currency` | 422 | `currency` fuera de `DOP \| USD` (v1) |
| `invalid_balance` | 422 | `currentBalance` no finito |
| `invalid_institution` | 422 | `institution` ni string ni `null` |
| `invalid_last_four` | 422 | `lastFour` no tiene 2–4 dígitos y no es `null` |
| `field_not_editable` | 422 | PATCH con `currency` o `accountType` |
| `not_found` | 404 | la cuenta no existe o no es del usuario |
| `account_has_transactions` | 409 | DELETE de una cuenta con historial (`transactionCount`) |

### Categorías

| Código | Status | Cuándo |
|---|---|---|
| `name_required` | 400 (interna) | `name` ausente o vacío |
| `not_found` | 404 | la categoría no existe o no es del usuario |
| `system_category_not_deletable` | 403 | DELETE de una categoría de sistema |
| `category_has_transactions` | 409 | DELETE con transacciones que la usan (`transactionCount`) |
| `category_in_budget` | 409 | DELETE con partidas de presupuesto que la usan (`transactionCount`) |

### Auth

`missing_api_key` / `invalid_api_key` (401), `forbidden` (403),
`rate_limited` (429), `invalid_json` (422) — solo en v1.

## 5. Doble entrada y efecto en el patrimonio

- Las **cuentas reales** son las que entran en el patrimonio:
  `netWorth = assets + equity − liabilities`, con
  `assets = asset + investment`, convertido a la `baseCurrency`
  (`src/lib/finzen/finance.ts`). Un pasivo se resta **en valor absoluto**.
- Una cuenta con `accountType` `income`/`expense` **no cuenta**: es virtual.
- `currentBalance` es un **ajuste directo** (el saldo que dice el banco): los
  servicios **nunca** lo recalculan desde las transacciones. Por eso un PATCH
  de saldo es la forma **correcta** de "retirar" una cuenta.
- Las **categorías** no tienen saldo y no mueven dinero: identifican la
  cuenta virtual `x_<categoryId>` del asiento. Cambiar la categoría de una
  transacción reescribe ese lado virtual (ver `docs/specs/double-entry.md`).
- **Integridad referencial**: borrar una cuenta con transacciones dejaría
  el historial de doble entrada huérfano ⇒ se bloquea con
  `409 account_has_transactions`. Borrar una categoría con transacciones o con
  partidas de presupuesto también se bloquea.

## 6. Reglas de dominio

1. **Ownership estricto**: solo el propietario lee o modifica sus filas. Una
   fila ajena es indistinguible de "no existe" (`not_found`).
2. **`accountType` y `currency` son INMUTABLES** después de crearse
   (`field_not_editable`): cambiarlos alteraría la semántica del patrimonio de
   todo el historial. El camino soportado es **borrar y recrear** (y borrar
   exige no tener historial ⇒ `PATCH currentBalance = 0` es la alternativa
   real).
3. **Un PATCH vacío es idempotente**: `updateAccountForUser` con un patch sin
   campos devuelve la cuenta actual (200, **sin escritura**).
4. **Solo se validan los campos presentes**: un campo ausente = "no tocar".
   `institution: null` y `lastFour: null` **sí** se aplican (reset explícito).
5. **El borrado de una cuenta con historial está bloqueado** y la alternativa
   se explica en el `message`: `PATCH currentBalance = 0`.
6. **El borrado emite recibo de undo**: los DELETE de cuenta y de categoría
   devuelven `{ deleted, undoReceipt }` (ver `docs/specs/undo.md`).
7. **El color es una clave de token, siempre**:
   - `undefined` (ausente en el body) ⇒ **conservar** el color actual
     (normalizado).
   - `null` o `''` ⇒ resetear al fallback `cat-12`.
   - cualquier otro valor ⇒ normalizar a `cat-N`: clave válida → se respeta;
     HEX → **vecino más cercano en OKLab** (sRGB→lineal→OKLab, ΔE euclídeo;
     empate → índice menor); basura → `cat-12`.
   La **regla** vive en el servicio (`categories-service.ts`); el adaptador
   solo traduce "ausente" a `undefined`.
8. **Las categorías de sistema** (`userId: null`, `isSystem: true`) son
   visibles en la UI interna (`includeSystem: true`) pero **no** editables ni
   borrables por las rutas internas; en v1 **no se listan** (la resolución de
   categoría solo busca las propias). **[IMPLEMENTADO — Incremento B]** la
   condición estricta `userId: null` **Y** `isSystem: true` pasa a aplicarse en
   **todas** las validaciones que aceptan categorías (una `isSystem: true`
   privada de otro usuario **no autoriza**) — `docs/specs/security-hardening.md`.
9. **`sortOrder`**: al crear, `max(sortOrder) + 1` del usuario.
10. **No hay dedup por nombre**: el schema no tiene `unique` sobre `name` ⇒
    dos cuentas (o categorías) pueden llamarse igual.
11. **No se crean cuentas virtuales**: `income`/`expense` y `x_<categoryId>`
    nunca son filas de `Account`.

### Límites conocidos (bugs latentes — NO se arreglan aquí)

| Límite | Dónde | Consecuencia |
|---|---|---|
| `GET /api/v1/accounts` no valida `type`/`currency` | `listAccountsForUser()` | un `type` desconocido no casa con ninguna cuenta → lista vacía (**sin** 422); `currency` no se restringe a `DOP`/`USD` |
| `accountType` acepta más valores en el schema que en v1 | `Account.accountType` es `String` | el schema admite `equity`/`investment`/`income`/`expense`; v1 solo expone `asset`/`liability` ⇒ una cuenta `equity` creada por otra vía **no** se puede crear por v1 |
| `POST /api/accounts` (interna) no valida `accountType`/`currency` | ruta interna | la ruta interna **no** usa el servicio en el alta (deuda heredada): acepta valores arbitrarios ⇒ el contrato de las rutas internas y el de v1 **no** son idénticos |

## 7. i18n y a11y

- El **nombre** de una categoría se muestra con `localizedCategoryName(cat,
  locale)` (`src/lib/finzen/localize.ts`) — prohibido reintroducir el ternario
  `cat.nameEs || cat.name`.
- Los **errores de las acciones** (crear/editar/borrar una cuenta o una
  categoría) se muestran como **toast** con el mensaje **traducido por código**
  (`AGENTS.md` §5): nunca el mensaje crudo del servidor.
- El color de una categoría se pinta **solo** con tokens (`var(--cat-N)`);
  prohibido `bg-white`/colores crudos (`AGENTS.md` §5).
- Los importes (saldos) usan `tabular-nums` + `formatMoney`.
- Toda string visible de los formularios de cuenta y categoría vive en
  `src/lib/finzen/i18n.ts` (es + en).
- Los botones de icono llevan `aria-label`; los estados de carga usan
  `Skeleton`; los estados vacíos muestran mensaje + acción clara.

## 8. Verificación

| Qué | Dónde |
|---|---|
| Servicios de cuentas: validaciones, inmutabilidad, guard de historial | `src/lib/services/__tests__/services.db.test.ts` |
| Servicios de categorías: ownership, color, integridad referencial | `src/lib/services/__tests__/services.db.test.ts` |
| Normalización del color (vecino OKLab, fallback) | `src/lib/finzen/__tests__/category-color.test.ts` |
| Contrato de las rutas v1 (`accounts`, `categories`) | `src/lib/services/__tests__/v1-endpoints.db.test.ts` |
| E2E de cuentas v1 (21/21 — CRUD, 409 con historial) | `scripts/e2e-accounts-v1.js` |
| E2E de servicios de la Fase 1 (categorías y cuentas legacy) | `scripts/e2e-phase1-services.js` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `create_account`, `update_account`, `delete_account`,
`list_accounts` (cuentas); `list_categories`, `normalize_category_color`
(categorías); `resolve_category` y `resolve_account` (los helpers de la API
v1 que las consumen).

**Specs relacionadas:**

- `docs/specs/api-v1.md` — los contratos v1 de cuentas y categorías.
- `docs/specs/services.md` — `accounts-service.ts` y `categories-service.ts`.
- `docs/specs/double-entry.md` — por qué `x_<categoryId>` no es una cuenta.
- `docs/specs/undo.md` — los recibos que emiten los DELETE.
- `docs/specs/budgets.md` — la integridad categoría ↔ partida de presupuesto.
- `docs/specs/client-data-model.md` — los DTOs de `Account` y `Category`.
- `docs/specs/security-hardening.md` — la categoría global estricta y las
  proyecciones scoped (Incremento B, aprobado).
