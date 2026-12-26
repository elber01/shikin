# Spec — API pública v1

> Documentación canónica de la API pública v1 (`/api/v1/*`). Es la **fuente
> del shape de wire** de estas rutas: `skills.md` las resume y las enlaza,
> `SDD.md` §2 las referencia. Ninguno de los dos reescribe los payloads.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` §1–§2.

- **Estado:** `vigente`
- **Skills:** `record_expense`, `record_income`, `update_transaction`, `delete_transaction`, `list_transactions`, `get_financial_summary`, `get_net_worth`, `budget_progress`, `alerts`, `list_categories`, `create_account`, `update_account`, `delete_account`, `list_accounts`
- **Rutas:** `src/app/api/v1/expenses/route.ts`, `src/app/api/v1/expenses/[id]/route.ts`, `src/app/api/v1/incomes/route.ts`, `src/app/api/v1/incomes/[id]/route.ts`, `src/app/api/v1/summary/route.ts`, `src/app/api/v1/accounts/route.ts`, `src/app/api/v1/accounts/[id]/route.ts`, `src/app/api/v1/net-worth/route.ts`, `src/app/api/v1/budget-progress/route.ts`, `src/app/api/v1/alerts/route.ts`, `src/app/api/v1/categories/route.ts`
- **Servicio:** `src/lib/services/transactions-service.ts`, `src/lib/services/accounts-service.ts`, `src/lib/services/analytics-service.ts`, `src/lib/services/alerts-service.ts`, `src/lib/services/categories-service.ts`
- **Última actualización:** `2026-12-26` (Nota Ola 3 en §1: la Ola 3 no toca el contrato v1 — spec-first)

## 1. Objetivo

La API v1 es la superficie pública de Shikin para **agentes de IA**
(Claude, GPT, n8n, curl): registrar gastos e ingresos, consultar y corregir
transacciones, mantener cuentas reales para que el patrimonio refleje la
realidad (préstamos e inversiones), y leer analítica (resumen, patrimonio,
presupuestos, alertas, categorías).

Vive bajo `/api/v1/*`, se autentica con **API key** del usuario (no con
sesión), y su contrato está **CONGELADO**: la migración a la capa de
servicios (Fase 1) y la derivación de tipos (Fase 2) fueron **preservadoras**
(mismos status, mismos payloads, mismos códigos de error).

Cada ruta es un **adaptador delgado**: auth → permiso → parseo del
transporte → servicio → status + body. Las reglas viven en
`src/lib/services/` (convención 12 de `SDD.md` §5).

**Nota B (implementada y revisada 16-dic-2026):** el Incremento B
(`docs/specs/security-hardening.md`) **no cambia ni un byte** de este
contrato. Sus dos toques internos son invisibles al wire: (a) las lecturas de
cuentas que **proyectan** las respuestas de los servicios pasan a estar scoped
por `userId` (para datos sanos el resultado es idéntico); (b) la corrección de
referencias cross-tenant vive en las rutas internas, en el restore y en el
**legacy** (`400 invalid_transaction` — ver
`docs/specs/legacy-deprecation.md`), no aquí. Los límites conocidos de §6
siguen intactos y **fuera de alcance de B**.

**Nota Ola 3 (spec-first 26-dic-2026 — Paso 0 de documentación):** la Ola 3
(`SDD.md` §6.1: FX en vivo, saldos reconciliables, paginación real,
recurrentes, gráfica de patrimonio, presupuestos multi-moneda) **no toca este
contrato**:

- **Sin rutas v1 nuevas** (las tasas FX y las recurrencias nacerían como
  rutas internas de sesión; sus specs: `docs/specs/fx-rates.md`,
  `docs/specs/recurring.md`).
- **Los shapes de salida no cambian**: `GET /api/v1/expenses|incomes`
  conservan `limit` (def 50, máx 200) **sin cursor** — un cursor v1 sería
  cambio de contrato congelado ⇒ decisión del dueño aparte
  (Q-OLA3-PAG-1 de `docs/specs/pagination.md`).
- **Las columnas aditivas del schema** (`Transaction.fxRateUsd`,
  `Account.openingBalance`, `BudgetItem.currency` — Fase 0,
  `SDD.md` §4.4) **no se proyectan al wire v1**: los shapes v1 son
  proyecciones curadas de los servicios, no filas crudas ⇒ ni se filtran ni
  cambian (`GET /api/v1/budget-progress` sigue devolviendo `planned` tal
  cual — `docs/specs/budgets.md` §3).
- **El lock de 9 códigos (§4.2) no cambia**: la Ola 3 no añade códigos v1.

Cualquier ampliación v1 futura (cursor en listados, `openingBalance` editable
en `PATCH /api/v1/accounts/:id`, tasas FX públicas) exige decisión explícita
del dueño + actualización de este spec y de `SDD.md` §2 **antes** de
codificarse.

## 2. Contrato de entrada

### Autenticación (todas las rutas)

- Header `X-API-Key: fz_...` **o** `Authorization: Bearer fz_...`
  (`src/lib/auth/v1-api.ts` → `authenticateV1Request`).
- Permisos: `read` para los GET, `read,write` para las mutaciones. Una key
  sin `write` en una mutación → `403 forbidden`; una key sin `read` en un
  GET → `403 forbidden`. El check de permiso (`hasPermission`) lo aplican
  **todas** las rutas v1: las mutaciones exigen `write` y las 4 lecturas
  históricas (`GET /api/v1/summary`, `GET /api/v1/accounts`,
  `GET /api/v1/expenses`, `GET /api/v1/incomes`) exigen `read` desde la
  **Ola 2 (implementada 23-dic-2026)** — antes esas 4 no lo aplicaban
  (límite de §6 **cerrado**; el lock de 9 códigos no cambió: `forbidden`
  ya existía en el contrato). Cambio declarado en `SDD.md` §2 (Nota Ola 2);
  spec: `docs/specs/auth-hardening.md`.
- La key se valida por **hash SHA-256** (`src/lib/auth/api-key.ts`); la key
  cruda nunca se loguea ni se guarda.
- **Rate limit compartido**: 60 req/min por key (cubeto `key:<sha256>`,
  ventana fija anclada al primer hit). El **mismo cubeto** lo usan las rutas
  legacy `/api/agent/*` ⇒ cambiar de ruta no esquiva el límite.

### Parámetros y bodies

| Ruta | Query | Body |
|---|---|---|
| `POST /api/v1/expenses` · `POST /api/v1/incomes` | — | `amount` (req, > 0), `currency` (`DOP`\|`USD`, def `DOP`), `category` (texto libre), `merchant?`, `description?`, `date?` (ISO, def hoy), `account_id?` \| `accountId?` \| `account?` (prioridad `account_id` > `accountId` > `account` > default) |
| `GET /api/v1/expenses` · `GET /api/v1/incomes` | `limit?` (def 50, máx 200), `month?` (`YYYY-MM`) | — |
| `PATCH /api/v1/expenses/:id` · `PATCH /api/v1/incomes/:id` | — | todos opcionales: `amount?`, `currency?`, `category?`, `merchant?`, `description?`, `date?`, `account_id?`/`account?` |
| `DELETE /api/v1/expenses/:id` · `DELETE /api/v1/incomes/:id` | — | — (el id viaja en la URL) |
| `GET /api/v1/summary` | `month` (**obligatorio**, `YYYY-MM`) | — |
| `GET /api/v1/accounts` | `type?`, `currency?` | — |
| `POST /api/v1/accounts` | — | `name` (req), `accountType?` (`asset`\|`liability`, def `asset`), `subType?` (def `checking`; alias `credit`→`credit_card`), `currency?` (`DOP`\|`USD`, def `DOP`), `currentBalance?` (def 0), `institution?`, `lastFour?` (2–4 dígitos) |
| `PATCH /api/v1/accounts/:id` | — | `name?`, `currentBalance?`, `institution?`, `lastFour?`, `subType?` — **NO** `currency` ni `accountType` |
| `DELETE /api/v1/accounts/:id` | — | — |
| `GET /api/v1/net-worth` | — | — |
| `GET /api/v1/budget-progress` | `month?` (`YYYY-MM`) | — |
| `GET /api/v1/alerts` | `month?` (`YYYY-MM`) | — |
| `GET /api/v1/categories` | — | — |

- Los **query params inválidos se rechazan** con `400 invalid_month` en las
  rutas que **exigen** el mes canónico: `GET /api/v1/summary` (`month`
  **obligatorio**), `GET /api/v1/alerts` y `GET /api/v1/budget-progress`
  (`month` **opcional**: sin él ⇒ 200 con el mes actual / el periodo del
  presupuesto). **Excepción congelada:** `GET /api/v1/expenses` y
  `GET /api/v1/incomes` **no validan** `month`: un `month` malformado se
  ignora en silencio y el listado sale **sin filtro de mes** (ver §6).
- El body debe ser JSON válido: si no, `422 invalid_json`.

## 3. Contrato de salida

**Errores (SIEMPRE este shape):**

```json
{ "success": false, "error": "<snake_case>", "message": "..." }
```

**Éxito (200 por defecto, 201 en los POST de creación):**

| Ruta | Body de éxito |
|---|---|
| `POST /api/v1/expenses` | `201 { success, id, expense: { id, amount, currency, category, merchant, description, date, account, account_source } }` |
| `POST /api/v1/incomes` | `201 { success, id, income: { …misma forma que expense… } }` |
| `PATCH /api/v1/expenses/:id` | `200 { success, id, expense: { id, amount, currency, category, description, date, account } }` (**sin** `merchant` ni `account_source`) |
| `PATCH /api/v1/incomes/:id` | `200 { success, id, income: { …misma forma… } }` |
| `DELETE /api/v1/expenses/:id` · `DELETE /api/v1/incomes/:id` | `200 { success, id, deleted: true }` |
| `GET /api/v1/expenses` | `200 { success, count, expenses: [{ id, amount, currency, category, description, date, account }] }` |
| `GET /api/v1/incomes` | `200 { success, count, incomes: [{ …misma forma… }] }` |
| `GET /api/v1/summary` | `200 { success, month, currency, expenses: { total, count, byCategory }, income: { total, count, byCategory }, net }` |
| `GET /api/v1/accounts` | `200 { success, count, accounts: [{ id, name, accountType, subType, currency, currentBalance, institution, lastFour }] }` |
| `POST /api/v1/accounts` | `201 { success, account: { id, name, accountType, subType, currency, currentBalance, institution, lastFour } }` |
| `PATCH /api/v1/accounts/:id` | `200 { success, account: { …misma forma… } }` |
| `DELETE /api/v1/accounts/:id` | `200 { success, id, deleted: true }` |
| `GET /api/v1/net-worth` | `200 { success, currency, netWorth, assets, equity, liabilities }` |
| `GET /api/v1/budget-progress` | `200 { success, currency, period: { from, to, scope }, count, budgetProgress: [{ category, categoryEs, icon, planned, spent, remaining, pct, threshold }] }` |
| `GET /api/v1/alerts` | `200 { success, month, currency, count, alerts: [{ id, type, severity, titleEs, titleEn, messageEs, messageEn, data }] }` |
| `GET /api/v1/categories` | `200 { success, count, categories: [{ id, name, nameEs, nameEn, icon, color, direction, isSystem }] }` |

Los shapes canónicos de los servicios (`ApiTransactionShape`,
`ApiTransactionUpdateShape`, `AccountPublic`, `ApiTransactionListItem`) están
en `src/lib/services/transactions-service.ts` y
`src/lib/services/accounts-service.ts`: son la **fuente del shape**, esta
spec lo documenta.

## 4. Errores

Todos los errores usan el shape v1 `{ success: false, error: "<snake_case>",
message: "…" }`. Este §4 es la **realidad completa** de los códigos que la API
v1 puede emitir, **verificados contra el código** (no de memoria).

### 4.1 Tabla completa (código · status · cuándo · dónde)

| Código | Status | Cuándo | Endpoint(s) |
|---|---|---|---|
| `missing_api_key` | 401 | sin `X-API-Key` ni `Authorization: Bearer` | todas las v1 |
| `invalid_api_key` | 401 | key inexistente, inactiva o expirada | todas las v1 |
| `forbidden` | 403 | la key no tiene el permiso requerido (`write` en mutaciones, `read` en lecturas) | **todas**: `GET summary` · `GET accounts` · `GET expenses` · `GET incomes` · `GET categories` · `GET alerts` · `GET budget-progress` · `GET net-worth` · `POST expenses` · `POST incomes` · `POST accounts` · `PATCH|DELETE accounts/:id` · `PATCH|DELETE expenses/:id` · `PATCH|DELETE incomes/:id` |
| `rate_limited` | 429 | más de 60 req/min en la ventana de la key (`Retry-After` + `X-RateLimit-*`) | todas las v1 (mismo cubeto que las legacy) |
| `rate_limit_unavailable` | 503 | solo con `FINZEN_RATE_LIMIT_FAIL_MODE=strict` y el almacén compartido caído | todas las v1 |
| `invalid_month` | 400 | `month` con formato distinto de `YYYY-MM` | `GET summary` (**obligatorio**: además, `month` **ausente** ⇒ 400) · `GET alerts` y `GET budget-progress` (**opcional**: sin `month` ⇒ 200) |
| `invalid_json` | 422 | body no parseable | `POST`/`PATCH` de `expenses`, `incomes`, `accounts` |
| `invalid_amount` | 422 | `amount` no numérico o `<= 0` | `POST expenses` · `POST incomes` · `PATCH expenses/:id` · `PATCH incomes/:id` |
| `invalid_currency` | 422 | `currency` no es `DOP`/`USD` | `PATCH expenses/:id` · `PATCH incomes/:id` (servicio de transacciones) · `POST accounts` (servicio de cuentas) |
| `invalid_date` | 422 | `date` no parseable | `POST expenses` · `POST incomes` · `PATCH expenses/:id` · `PATCH incomes/:id` |
| `account_not_found` | 422 | la cuenta explícita no existe o no es del usuario | `POST expenses` · `POST incomes` · `PATCH expenses/:id` · `PATCH incomes/:id` |
| `no_account` | 422 | el usuario no tiene cuenta de destino | `POST expenses` · `POST incomes` — rama **inalcanzable** hoy (ver §6) |
| `not_found` | 404 | la transacción/cuenta no existe, no es del usuario, o su `type` no coincide con la ruta | `PATCH expenses/:id` · `DELETE expenses/:id` · `PATCH incomes/:id` · `DELETE incomes/:id` · `PATCH accounts/:id` · `DELETE accounts/:id` |
| `invalid_name` | 422 | `name` ausente o vacío | `POST accounts` · `PATCH accounts/:id` |
| `invalid_account_type` | 422 | `accountType` no es `asset`/`liability` | `POST accounts` |
| `invalid_sub_type` | 422 | `subType` no es uno de los `SUB_TYPES` válidos | `POST accounts` · `PATCH accounts/:id` |
| `invalid_balance` | 422 | `currentBalance` no es un número finito | `POST accounts` · `PATCH accounts/:id` |
| `invalid_institution` | 422 | `institution` no es string ni `null` | `POST accounts` · `PATCH accounts/:id` |
| `invalid_last_four` | 422 | `lastFour` no es `null` ni 2–4 dígitos | `POST accounts` · `PATCH accounts/:id` |
| `field_not_editable` | 422 | `PATCH` con `currency` o `accountType` (son inmutables) | `PATCH accounts/:id` |
| `account_has_transactions` | 409 | DELETE de una cuenta con historial (`transactionCount` en el body) | `DELETE accounts/:id` |

### 4.2 El lock de 9 códigos (lo que verifica el test)

`src/lib/auth/__tests__/v1-contract.test.ts` congela **exactamente 9 códigos**
públicos, extraídos por escaneo estático de las 11 rutas v1 + el traductor
compartido `src/lib/http/v1-errors.ts` y de las uniones `Api*ErrorCode` de los
servicios:

`account_not_found` · `forbidden` · `invalid_amount` · `invalid_currency` ·
`invalid_date` · `invalid_json` · `invalid_month` · `no_account` · `not_found`

Qué **NO** cubre ese lock (y por qué sigue siendo correcto):

- `missing_api_key` e `invalid_api_key`: los emite `authenticateV1Request`
  (`src/lib/auth/v1-api.ts`), fuera del alcance del escaneo de rutas.
- `rate_limited` y `rate_limit_unavailable`: los emite el mismo
  `authenticateV1Request` (cubiertos por su propio suite).
- Los códigos de cuentas (`invalid_name`, `invalid_account_type`,
  `invalid_sub_type`, `invalid_balance`, `invalid_institution`,
  `invalid_last_four`, `field_not_editable`, `account_has_transactions`): su
  unión se llama `AccountErrorCode`, **no** `Api*ErrorCode`, así que el
  escaneo del lock no la recoge. Los verifica el contrato de cuentas
  (`src/lib/services/__tests__/services.db.test.ts` + E2E).

### 4.3 Nota sobre `invalid_month` y `month` ausente

- `GET /api/v1/summary`: `month` es **obligatorio**; si falta **o** no
  cumple `^\d{4}-\d{2}$` ⇒ `400 invalid_month`.
- `GET /api/v1/alerts` y `GET /api/v1/budget-progress`: `month` es
  **opcional**; sin él ⇒ `200` (mes actual / periodo propio del presupuesto).
  Si viene con formato distinto de `YYYY-MM` **o** con un mes fuera de 1..12
  (`parseMonthKey()` devuelve `null`) ⇒ `400 invalid_month`.
- **Asimetría congelada:** `summary` valida el mes con una **regex**
  (`^\d{4}-\d{2}$`) y `alerts`/`budget-progress` con `parseMonthKey()`, que
  además **rechaza los meses fuera de 1..12**. Por eso `month=2026-13` ⇒
  `400 invalid_month` en `alerts`/`budget-progress` pero **se acepta** en
  `summary`: allí el mes se desborda al calendario (`2026-13` ⇒ el intervalo
  de enero de 2027) y la respuesta es un `200` con el `month` devuelto tal
  cual.

## 5. Doble entrada y efecto en el patrimonio

- **Gasto** (`POST /api/v1/expenses`): `fromAccountId` = cuenta REAL →
  `toAccountId` = `x_<categoryId>` (cuenta virtual de la categoría).
- **Ingreso** (`POST /api/v1/incomes`): espejo — `fromAccountId` =
  `x_<categoryId>` → `toAccountId` = cuenta REAL.
- La convención se aplica **por construcción** en
  `src/lib/services/transactions-service.ts` (la cuenta virtual se deriva de
  la categoría resuelta); si se cambia la categoría en un PATCH, el lado
  virtual se reescribe.
- Las cuentas virtuales `x_<categoryId>` **nunca** son filas de `Account`:
  es una convención de string. `income`/`expense` **no** cuentan en el
  patrimonio.
- El patrimonio (`GET /api/v1/net-worth`) =
  `asset + investment + equity − liability`, **convertido a la
  `baseCurrency`** del usuario.
- Los movimientos entre cuentas REALES (transferencias) **no** alteran el net
  worth.
- `currentBalance` de una cuenta es un **ajuste directo** (el saldo que dice
  el banco): el servicio **nunca** lo recalcula desde las transacciones.

## 6. Reglas de dominio

1. **Ownership estricto**: todas las lecturas y escrituras se limitan al
   `userId` de la key. Una fila de otro usuario es indistinguible de "no
   existe" (`not_found`).
2. **Resolución de categoría** (`src/lib/finzen/v1-helpers.ts`): fuzzy match
   sobre `name`/`nameEs` y **autocreación** user-scoped si no existe. La
   autocreación deja `color = null` (el color **no** es parte del contrato
   v1) → la vista resuelve el token de fallback `cat-12`.
   **Categoría vacía/ausente (T1.1, ola 1 — Q1-A):** un payload sin
   `category` (o con texto blank) resuelve/crea una **categoría fallback por
   usuario** (`name: 'Uncategorized'`, `nameEs: 'Sin categoría'`,
   `isSystem: false`, idempotente por usuario) y el lado virtual del asiento
   es `x_<idReal>` de esa categoría — **nunca** `x_undefined` (bug histórico
   corregido; las filas históricas NO se remedian: `scripts/audit-x-undefined.ts`
   solo las cuenta). El 201/200 y el shape del payload **no cambian**
   (`category` sigue siendo `string | null`; ahora proyecta el nombre de la
   fallback en vez de `null`); no hay códigos de error nuevos (el lock de 9
   intacto). En un PATCH, `category: ''`/ausente-tras-trim aplica la misma
   fallback y reescribe el lado virtual a `x_<idReal>`.
3. **Resolución de cuenta**: prioridad `account_id` > `accountId` >
   `account` (nombre) > cuenta por defecto. Una cuenta **explícita** que no
   existe → `422 account_not_found` (**sin** fallback silencioso).
4. **Categoría explícita en PATCH** → autocreación con la misma política.
5. **Cuentas**: `currency` y `accountType` son **inmutables** después de
   crearse (`422 field_not_editable`): cambiarlas rompería la semántica del
   patrimonio. El camino soportado es borrar y recrear.
6. **DELETE de una cuenta con historial** → `409 account_has_transactions`
   con `transactionCount`: el historial de doble entrada no puede quedar
   huérfano. La alternativa es `PATCH currentBalance = 0`.
7. **Sin snapshot de undo en v1**: un DELETE por API es **físico** y no
   genera recibo de undo (el undo es una capacidad de la UI interna).

### Límites conocidos (bugs latentes del contrato v1 — NO se arreglan aquí)

Estos bugs son **deuda documentada**; corregirlos rompería el contrato
público en producción y exigiría una v2:

| Límite | Dónde | Consecuencia |
|---|---|---|
| `no_account` **inalcanzable** | `src/lib/services/transactions-service.ts` (`recordTransactionForUser`) | la rama `if (!acc && usedDefault)` nunca se cumple: el `if (!acc)` anterior ya devuelve `account_not_found` |
| Coerción `currency → DOP` | `parseCurrency()` (mismo fichero) | una `currency` inválida en un POST **no** es error: se guarda como `DOP` |
| `x_undefined` | `recordTransactionForUser` / `updateApiTransactionForUser` | una transacción sin categoría usa el id virtual `x_undefined` (no hay categoría que inventar) |
| `/api/v1/summary` **no** convierte a `baseCurrency` | `getV1MonthlySummaryForUser()` | `currency` es la moneda **más frecuente** del mes (estadística, no conversión). Las cifras convertidas viven en `/api/v1/net-worth`, `/api/v1/budget-progress` y `/api/v1/alerts` |
| `planned` sin moneda | `getBudgetProgressForUser()` | `BudgetItem` no tiene columna de moneda: `planned` se devuelve tal cual y `spent` sí se convierte a `baseCurrency` ⇒ son magnitudes heterogéneas |
| `GET /api/v1/accounts` no valida `type`/`currency` | `listAccountsForUser()` | un `type` desconocido no casa con ninguna cuenta → lista vacía (**sin** 422); `currency` no se restringe a `DOP`/`USD` |
| `GET /api/v1/expenses`·`/incomes` **ignora** un `month` malformado | `listTransactionsForUser()` (`transactions-service.ts:672`) | el `month` se normaliza a `null` si no cumple `^\d{4}-\d{2}$` ⇒ el listado sale **sin filtro de mes** (no es `400 invalid_month`) |
| `GET /api/v1/summary` acepta meses inexistentes | `getV1MonthlySummaryForUser()` (`analytics-service.ts:230-232`) | `month` solo se valida con la regex `^\d{4}-\d{2}$`: `2026-13` se acepta y la fecha se desborda al calendario (⇒ enero de 2027). `alerts`/`budget-progress` sí lo rechazan (`parseMonthKey()`) |

> **Cerrado en la Ola 2 (implementado 23-dic-2026):** el límite «4 GET sin
> check de permiso» ya **no existe**: `GET summary`, `GET accounts`,
> `GET expenses` y `GET incomes` exigen `read` (`403 forbidden` para keys
> write-only). El lock de 9 códigos no cambió. Spec:
> `docs/specs/auth-hardening.md` §2.

## 7. i18n y a11y

- La API v1 **no** tiene i18n: sus mensajes son técnicos y en inglés, y sus
  payloads no contienen texto de interfaz (salvo `titleEs`/`titleEn` y
  `messageEs`/`messageEn` de las alertas, que son **datos bilingües**, no
  strings de UI).
- Los **datos** de la API no llevan tokens de color: `Category.color` es una
  **clave** `cat-1..cat-12`, nunca un HEX.
- La UI que consume estos datos (vistas internas) cumple las reglas de
  `AGENTS.md` §5: strings en `src/lib/finzen/i18n.ts` (es+en), importes con
  `tabular-nums` + `formatMoney`, `aria-label` en botones de icono,
  `role="status"`/`role="alert"` para el feedback dinámico.
- Los agentes que consumen la API son programs, no lectores de pantalla:
  la accesibilidad aplica a la **UI interna**, no al wire format.

## 8. Verificación

| Qué | Dónde |
|---|---|
| Contrato de errores (set de códigos, shape, escaneo estático de rutas) | `src/lib/auth/__tests__/v1-contract.test.ts` |
| Sucesores v1 de la Fase 1 (`net-worth`, `budget-progress`, `alerts`, `categories`) contra BD temporal | `src/lib/services/__tests__/v1-endpoints.db.test.ts` |
| Servicios de transacciones (ownership, 0 escrituras en error) | `src/lib/services/__tests__/transactions-service.db.test.ts` |
| Servicios de cuentas (inmutabilidad, guard de historial) | `src/lib/services/__tests__/services.db.test.ts` |
| E2E de cuentas v1 (21/21) | `scripts/e2e-accounts-v1.js` |
| E2E de servicios de la Fase 1 (20/20) | `scripts/e2e-phase1-services.js` |
| E2E del rate limit compartido v1 + legacy (9/9) | `scripts/e2e-rate-limit-v1.js` |
| Barrera de calidad | `bun run verify` (lint + typecheck + test + build) |

## 9. Skills y specs relacionadas

**Skills que cubren esta feature** (todas con `Spec: docs/specs/api-v1.md`):
`record_expense`, `record_income`, `update_transaction`, `delete_transaction`,
`list_transactions`, `get_financial_summary`, `get_net_worth`,
`budget_progress`, `alerts`, `list_categories`, `create_account`,
`update_account`, `delete_account`, `list_accounts`.

**Specs relacionadas:**

- `docs/specs/legacy-deprecation.md` — las rutas legacy `/api/agent/*` y su
  deprecación (son el predecesor de estas).
- `docs/specs/services.md` — la capa de servicios que implementa estas rutas.
- `docs/specs/accounts-categories.md` — el CRUD de cuentas y categorías.
- `docs/specs/double-entry.md` — la convención real ↔ virtual.
- `docs/specs/alerts.md` — el motor de las 5 reglas de alerta.
- `docs/specs/budgets.md` — presupuestos y partidas.
- `docs/specs/client-data-model.md` — los tipos derivados que consume la UI.
