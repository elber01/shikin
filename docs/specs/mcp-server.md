# Spec — `mcp-server`

> **Qué es una spec:** la documentación canónica de **una feature** — por qué
> existe, contratos de entrada/salida, errores, doble entrada, reglas de
> dominio, i18n/a11y y verificación.
>
> - Plantilla: `docs/specs/_template.md`
> - Índice de specs: `SDD.md` §8
> - Catálogo de capacidades: `skills.md`
> - Reglas: un payload de wire vive en **un** sitio; si esta spec y
>   `skills.md` necesitan el mismo shape, la spec lo **define** y `skills.md`
>   lo **resuelve y enlaza**.

- **Estado:** `vigente` (03-dic-2026)
- **Skills:** `list_accounts`, `list_categories`, `list_transactions`, `get_financial_summary`, `get_net_worth`, `budget_progress`, `alerts`, `record_expense`, `record_income`, `update_transaction`, `delete_transaction`, `create_account`, `update_account`, `delete_account`
- **Rutas:** `src/app/api/mcp/` (el `route.ts` de esa carpeta) — fuera de `/api/v1/**`
- **Servicio:** `src/lib/services/` (se reusa sin modificar) + `src/lib/mcp/` (módulos nuevos del servidor MCP) + `src/lib/auth/` (módulo nuevo de autenticación MCP)
- **Última actualización:** 2026-12-03

## 1. Objetivo

Shikin ya tiene **16 capacidades** de negocio implementadas como servicios
(`src/lib/services/`), documentadas en el catálogo vivo (`skills.md`) y
exponidas por la API REST v1. Un agente que habla MCP **no puede usar nada de
eso**: la API REST exige que el agente haga el trabajo de translations
manuales (llamar a `/api/v1/expenses`, interpretar `{ success: false, error }`,
recordar qué endpoint va con qué verbo).

Esta feature expone esas **16 capacidades como tools MCP** sobre la **misma
capa de servicios**, con la **misma `ApiKey` del usuario** y **sin tocar un
byte del contrato v1**. El objetivo no es "una API más": es que un cliente MCP
(Claude Code, Cursor, Inspector, n8n) pueda registrar un gasto, auditar el
patrimonio y corregir un registro con una llamada tipada, y que **el agente y
la app REST compartan exactamente las mismas reglas** (doble entrada, net
worth, ownership, vocabulario de errores) porque consumen el mismo código.

Tres decisiones que definen el diseño:

1. **El nombre de la tool = el nombre de la skill.** Sin traducción, sin
   alias: la biyección es verificable por test (regla **R11** de `skills.md`
   §7) y el `agents/orchestrator.md` (el *system prompt* del servidor) sigue
   hablando el mismo idioma que el catálogo.
2. **El payload de salida es el de v1, byte-idéntico.** El agente recibe
   exactamente lo que recibiría por REST ⇒ **un solo vocabulario** y una sola
   verdad por hecho. Solo hay **5 envelopes propios** (en §3), donde v1 no
   tiene equivalente.
3. **El servidor es *stateless*.** En Vercel (serverless) no hay afinidad de
   lambda ⇒ un servidor con sesiones exigiría un almacén compartido extra y
   aun así fallaría. El modo sin sesión es el único que funciona de verdad
   aquí, y está **probado empíricamente** antes de escribir esta spec.

## 2. Contrato de entrada

### 2.1 Ruta y métodos

```
POST /api/mcp
```

| Método | Respuesta | Motivo |
|---|---|---|
| `POST` | **200** con el resultado JSON-RPC | Único método con estado: es el que transporta los mensajes del protocolo |
| `GET` | **405** `method_not_allowed` | En modo *stateless* abriría un stream SSE *forever* que **pinnearía la lambda** hasta `maxDuration` (coste + vector de DoS) |
| `DELETE` | **405** `method_not_allowed` | No hay sesiones que cerrar |
| `OPTIONS` | **405** `method_not_allowed` | No hay CORS: el MCP no es un endpoint público de navegador |

La ruta vive **fuera** de `src/app/api/v1/**` ⇒ **no entra** en el lock de
contrato v1 (`src/lib/auth/__tests__/v1-contract.test.ts` escanea
`src/app/api/v1/**` + `src/lib/http/v1-errors.ts`) ni en el de las legacy.

### 2.2 Cabeceras

| Cabecera | Obligatoria | Valor | Si falta o no casa |
|---|---|---|---|
| `Authorization: Bearer fz_…` | alternativa | La `ApiKey` cruda del usuario | — |
| `X-API-Key: fz_…` | alternativa (preferida) | La `ApiKey` cruda del usuario | — |
| `Content-Type` | **sí** | `application/json` | **415** `unsupported_media_type` |
| `Accept` | **sí** | debe incluir `application/json` **y** `text/event-stream` | **406** `not_acceptable` |
| `MCP-Protocol-Version` | no | versión del protocolo | si viene, se valida contra la soportada por el SDK ⇒ **400** `invalid_request` (mensaje `Unsupported MCP-Protocol-Version: <valor>`) |
| `Mcp-Session-Id` | no | — | **se ignora**: el servidor nunca lo emite ni lo valida (*stateless*) |

Las dos cabeceras de credencial son equivalentes (misma ergonomía que v1);
los clientes MCP usan `Authorization: Bearer` por convención.

### 2.3 Cuerpo

Un **mensaje JSON-RPC 2.0** (o un *batch* acotado) con los métodos del
protocolo MCP: `initialize`, `notifications/initialized`, `tools/list`,
`tools/call`, `ping`. El cuerpo **no** es la API REST: no hay `POST /expenses`;
hay `tools/call` con `name` + `arguments`.

El **tamaño máximo del body** lo acota **el adaptador** (§2.3-bis): **4 MiB**
(el mismo valor por defecto del SDK) ⇒ superarlo es **413**
`payload_too_large`. El *batch* está acotado a **100** mensajes (el
`MAX_BATCH_SIZE` del SDK) ⇒ superarlo es **400** `invalid_request`
(mensaje `Batch contains N messages; the maximum is 100`).

### 2.3-bis Transporte HTTP (adaptador *one-shot* propio)

El transporte HTTP **no** es `WebStandardStreamableHTTPServerTransport` del
SDK, sino un adaptador *one-shot* propio (`src/lib/mcp/dispatch.ts`): cada
`POST` crea su **propio** `McpServer` del SDK, entrega **un** mensaje JSON-RPC
y recoge **una** respuesta.

**Por qué:** el transporte del SDK en modo *sessionable* exige estado
compartido entre lambdas (Vercel no da afinidad) y su `GET` de SSE abriría un
stream *forever* que **pinnearía la lambda**; el modo *stateless* se ajusta
mejor al objetivo de esta fase (coste + vector de DoS).

**Consecuencias declaradas:**

- (a) el **límite de body de 4 MiB** y el **`MAX_BATCH_SIZE` (100)** del SDK
  **no los aplica el SDK** (su transporte HTTP no es el que usamos), los
  aplica **nuestro adaptador** con los **mismos valores** (⇒ **413**
  `payload_too_large` y **400** `invalid_request` respectivamente);
- (b) la cabecera **`MCP-Protocol-Version` se valida** contra las versiones
  soportadas por el SDK (`SUPPORTED_PROTOCOL_VERSIONS`, importada del SDK: no
  se hardcodea la lista) ⇒ **400** `invalid_request` si no coincide; si la
  cabecera **falta**, se ignora (es opcional);
- (c) `initialize` y `notifications/initialized` viajan en **peticiones
  independientes**: no hay estado de inicialización entre peticiones (el SDK no
  exige `initialize` previo y `Mcp-Session-Id` nunca se emite).

El resto de la semántica del protocolo (JSON-RPC 2.0, `tools/list`,
`tools/call`, códigos de error, `Accept`, `202` en notificaciones,
`outputSchema` estricto) es **la del SDK** y está verificada con el cliente
oficial (`scripts/e2e-mcp.js`).

### 2.4 Autenticación y autorización

- La credencial es la **misma `ApiKey` de la API REST v1** (tabla `ApiKey`:
  hash SHA-256, `keyPrefix`, `permissions` CSV, `isActive`, `expiresAt`).
  **No existe credencial aparte para agentes.**
- El **`userId` sale siempre de la key**. El cuerpo de una tool **no acepta
  `userId`** ⇒ no hay superficie de IDOR por parámetro.
- El **permiso se comprueba por tool**, no por ruta: las 8 de lectura exigen
  `read`; las 8 de escritura exigen `write`. Una key con `read` que llama a una
  tool de escritura ⇒ **403 `forbidden`**.
- La key **nunca** se loguea: solo el `keyPrefix` (8 caracteres + `…`). Ni el
  hash del cubeto, ni las cabeceras, ni el body.

### 2.5 Rate limit

| Aspecto | Valor |
|---|---|
| Scope del cubeto | **`mcp:<sha256(key)>`** — un cubeto **nuevo**, distinto del `key:<sha256>` de REST |
| Política | **60 peticiones / minuto**, ventana fija anclada al primer hit |
| Store | El **mismo** almacén compartido (Turso/libSQL, tabla `RateLimitBucket`) ⇒ el cubeto se comparte **entre lambdas** |
| Modo de fallo | **`strict` fijo**: si el almacén compartido no responde ⇒ **503 `rate_limit_unavailable`**, **nunca** degrada a memoria |
| API REST v1 | **Intacta**: sigue con su cubeto `key:<sha256>` y su degradación por variable de entorno |

> **Por qué `strict` y no degradado:** en serverless cada lambda tiene su
> memoria ⇒ un cubeto en memoria sería **inútil** (el agente multiplicaría su
> cuota por el número de lambdas que ataquen). Servir sin límite sería un
> fallo de seguridad; servir con un límite falso también. Se prefiere
> **fallar cerrado** con un 503 honesto.

El cubeto del MCP **no toca** el de REST: una misma key puede gastar sus 60
peticiones/min de REST **y** las 60 del MCP, y cada uno se cuenta aparte.

> **Qué cuenta el cubeto `mcp:` (desviación aditiva ya declarada, no un bug):**
> en el transporte **HTTP** el cubeto se consume **una vez por petición**
> (**1** hit por `POST`, **no** uno por tool ⇒ un *batch* con N tool calls
> consume **1** hit, pero **N** ejecuciones de tool); en el transporte
> **`stdio`** (desarrollo local, §2.6) no hay peticiones HTTP ⇒ el cubeto se
> consume **una vez por invocación de tool** (hook `beforeTool`).

### 2.6 Transporte `stdio` (desarrollo local)

Un script en `scripts/` (`mcp-*.js`) arranca el **mismo** servidor MCP por
`stdio`, para los clientes que solo hablan ese transporte. La credencial se
lee de la **entorno** (`SHIKIN_MCP_API_KEY`, o `FINZEN_API_KEY` como alias),
**nunca** de un argumento de línea de comandos (quedaría en el historial del
shell). El cubeto es el mismo (`mcp:<sha256>`) ⇒ el límite es el mismo.

## 3. Contrato de salida

### 3.1 Envoltura del transporte

Respuesta **200** con `Content-Type: application/json`:

```json
{ "jsonrpc": "2.0", "id": 1, "result": { … } }
```

Los errores de transporte (§4) usan el **mismo** envelope JSON-RPC con
`error` en vez de `result` (ver §4).

### 3.2 Las 16 tools

> **El `description` de cada tool es el texto *verbatim* del campo
> `Descripción:` de su skill** en `skills.md` ⇒ el catálogo es la fuente de
> verdad y la regla **R11** impide que se separen.

| # | Tool | Permiso | Entrada (`inputSchema`) | Salida (`outputSchema`) |
|---|---|---|---|---|
| 1 | `list_accounts` | `read` | `{ type?: string, currency?: string }` | `{ success, count, accounts[] }` — **idéntico** a v1 |
| 2 | `list_categories` | `read` | `{}` | `{ success, count, categories[] }` — **idéntico** a v1 |
| 3 | `list_transactions` | `read` | `{ direction?: 'expense'\|'income'\|'both', limit?: number, month?: string }` | **envelope propio** (ver §3.3) |
| 4 | `get_financial_summary` | `read` | `{ month: string }` (**obligatorio**) | `{ success, month, currency, expenses, income, net }` — **idéntico** a v1 |
| 5 | `get_net_worth` | `read` | `{}` | `{ success, currency, netWorth, assets, equity, liabilities }` — **idéntico** a v1 |
| 6 | `budget_progress` | `read` | `{ month?: string }` | `{ success, currency, period, count, budgetProgress[] }` — **idéntico** a v1 |
| 7 | `alerts` | `read` | `{ month?: string }` | `{ success, month, currency, count, alerts[] }` — **idéntico** a v1 |
| 8 | `record_expense` | `write` | `{ amount, currency?, category, merchant?, description?, date?, account_id? }` | `{ success, id, expense }` — **idéntico** a v1 |
| 9 | `record_income` | `write` | idem | `{ success, id, income }` — **idéntico** a v1 |
| 10 | `update_transaction` | `write` | `{ id, direction, amount?, currency?, category?, merchant?, description?, date?, account_id?, account? }` | **envelope propio** (ver §3.3) |
| 11 | `delete_transaction` | `write` | `{ id, direction }` | `{ success, id, deleted }` — **idéntico** a v1 (el propio es la **entrada**) |
| 12 | `create_account` | `write` | `{ name, accountType?, subType?, currency?, currentBalance?, institution?, lastFour? }` | `{ success, account }` — **idéntico** a v1 |
| 13 | `update_account` | `write` | `{ id, name?, currentBalance?, institution?, lastFour?, subType? }` | `{ success, account }` — **idéntico** a v1 |
| 14 | `delete_account` | `write` | `{ id }` | `{ success, id, deleted }` — **idéntico** a v1 |
| 15 | `record_transfer` | `write` | `{ amount, currency?, fromAccountId?, toAccountId?, description?, date? }` | **envelope propio** (§3.3.d) — `{ success, id, transfer }` |
| 16 | `get_fx_rates` | `read` | `{}` | **envelope propio** (§3.3.e) — `{ success, date, rates, fetchedAt, source, stale, cached }` |

Los **11 payloads marcados «idéntico a v1»** **no se reescriben aquí**: su
forma y sus reglas están en `docs/specs/api-v1.md` (y, para cuentas y
categorías, en `docs/specs/accounts-categories.md`). Esta spec **los
referencia**, no los duplica.

### 3.3 Los 5 envelopes propios

Cinco tools tienen una forma que **v1 no puede expressar**: las tres
originarias —porque v1 separa el gasto y el ingreso en **dos rutas** y fija la
dirección en la URL— y las dos de **Vía 1** (`record_transfer` no tiene ruta v1
de transferencia; `get_fx_rates` es una ruta **interna**, no v1).

**a) `list_transactions`** — una sola tool para ambos sentidos:

```json
{
  "success": true,
  "count": 3,
  "expenses": [ { "id": "…", "amount": 250, "currency": "DOP", "category": "Comida",
                  "description": "…", "date": "2026-12-01", "account": { … } } ],
  "incomes":  [ { "id": "…", "amount": 0,  "currency": "DOP", "category": "Salario",
                  "description": "…", "date": "2026-12-05", "account": { … } } ]
}
```

- `count` = `expenses.length + incomes.length`.
- Cada elemento tiene la forma de un item de v1 (`id`, `amount`, `currency`,
  `category`, `description`, `date`, `account`) — la forma de la lista de v1,
  **no** la del alta (que además lleva `merchant` y `account_source`).
- `direction` decide el conjunto: `expense` ⇒ solo `expenses`; `income` ⇒ solo
  `incomes`; `both` (por defecto) ⇒ ambos, y el array no pedido viene **vacío**
  (no `null`).
- `limit` se recorta al rango **1..200** (por defecto 50), el mismo recorte de
  v1. `month` es opcional (`YYYY-MM`).

**b) `update_transaction`** — una sola tool para editar gasto o ingreso:

```json
{ "success": true, "id": "cmr…", "transaction": { "id": "…", "amount": 500,
  "currency": "DOP", "category": "Comida", "description": "…",
  "date": "2026-12-01", "account": { "id": "…", "name": "…", "currency": "DOP" } } }
```

- La clave es **`transaction`**, no `expense`/`income`: la tool es única y la
  dirección viaja en la **entrada** (`direction: 'expense' | 'income'`).
- El shape del objeto es el de **edición** de v1 (`ApiTransactionUpdateShape`):
  **no** lleva `merchant` ni `account_source` (el contrato v1 de la edición
  está congelado así).
- `direction` **obligatoria**; un valor fuera del enum ⇒ `invalid_direction`
  (código **nuevo, solo MCP** — ver §4).

**c) `delete_transaction`** — la salida es la de v1 (`{ success, id, deleted }`),
pero la **entrada** lleva `direction: 'expense' | 'income'` (obligatoria), que
en v1 fijaba la ruta. El mismo criterio de `direction` que en (b): fuera del
enum ⇒ `invalid_direction`.

**d) `record_transfer`** (Vía 1 · Ola 3) — la salida usa la clave **`transfer`**
(no `expense`/`income`): no existe ruta v1 de transferencia ⇒ superficie MCP
pura. El shape del objeto es el del **alta** de gasto/ingreso
(`ApiTransactionShape`), proyectando la cuenta **origen** como `account`
(`category`/`merchant` vienen `null`). Doble entrada real ↔ real: **no altera
el net worth**. La entrada valida forma; las reglas (importe > 0, ambas cuentas
reales y propias) las aplica el servicio (`account_not_found` si falta una o es
virtual `x_<cat>`/ajena — 0 escrituras en el camino de error).

**e) `get_fx_rates`** (Vía 1 · Ola 3) — las tasas FX son una ruta **interna**
(`GET /api/fx/rates`, sesión), no v1 ⇒ envelope propio: `{ success, date, rates,
fetchedAt, source, stale, cached }`. `rates` es el mapa moneda → unidades por
1 USD (`USD|DOP|EUR|USDT|BTC`). `source`/`stale`/`cached` hacen visible la
procedencia honesta (best-effort: un proveedor caído degrada a `static`, nunca
lanza). Sin parámetros de entrada (las tasas son globales; el permiso `read` de
la key es la única puerta).

### 3.4 Reglas de forma (no negociables)

1. El `outputSchema` es **estricto**: cada objeto declara sus claves exactas y
   **no acepta claves extra**. El `structuredContent` que devuelve la tool
   debe casar **exactamente** ⇒ el tipo de TypeScript se deriva del schema
   (error de `tsc` si no) y un test llama a **las 16** validando el resultado.
2. Los **tipos de entrada validan forma, no reglas de negocio**: `amount` es
   un número (no "positivo"), `currency` es una cadena acotada, etc. Las
   **reglas** (importe > 0, cuenta existente, mes con formato) las aplica el
   **servicio**, que devuelve el **mismo código de error** que REST ⇒ MCP y
   REST comparten **un solo vocabulario** (§4).
3. El resultado de una tool trae **texto legible** además del
   `structuredContent`: el texto es la serialización legible del payload, y el
   `structuredContent` es el dato tipado.
4. El campo `data` de cada alerta se tipa **laxo** (mapa de cadenas a valores
   desconocidos) porque su forma depende de la regla que la dispara.

## 4. Errores

### 4.1 Nivel transporte (antes de procesar el mensaje)

Status HTTP + envelope JSON-RPC. `data.error` es siempre un código
**snake_case**:

```json
{ "jsonrpc": "2.0", "id": null,
  "error": { "code": -32001, "message": "Unauthorized",
             "data": { "error": "invalid_api_key" } } }
```

| Situación | HTTP | `error.code` | `data.error` | Cabeceras extra |
|---|---|---|---|---|
| Sin credencial | **401** | `-32001` | `missing_api_key` | `WWW-Authenticate: Bearer realm="shikin-mcp"` |
| Key inválida, expirada o desactivada | **401** | `-32001` | `invalid_api_key` | ídem |
| Sin permiso para la tool | **403** | `-32003` | `forbidden` | — |
| Límite de peticiones excedido | **429** | `-32000` | `rate_limited` | `Retry-After`, `X-RateLimit-Limit/Window/Remaining/Reset` |
| Almacén compartido caído (`strict`) | **503** | `-32000` | `rate_limit_unavailable` | `Retry-After: 5` |
| Método ≠ `POST` | **405** | `-32000` | `method_not_allowed` | `Allow: POST` |
| Body no JSON / JSON-RPC inválido | **400** | `-32700` / `-32600` | `invalid_json` / `invalid_request` | — |
| `Content-Type` ≠ `application/json` | **415** | `-32000` | `unsupported_media_type` | — |
| `Accept` sin `application/json` y `text/event-stream` | **406** | `-32000` | `not_acceptable` | — |
| Body > **4 MiB** (`content-length` declarado o tamaño real) | **413** | `-32000` | `payload_too_large` | — |
| `MCP-Protocol-Version` no soportada | **400** | `-32600` | `invalid_request` | — |
| *Batch* > **100** mensajes | **400** | `-32600` | `invalid_request` | — |

### 4.2 Nivel tool (error de negocio)

El resultado de la tool lleva **`isError: true`**, el texto
**`<código_snake_case>: <mensaje del servicio>`** en **una línea**, y **sin**
`structuredContent` (el cliente valida el `structuredContent` aunque el
resultado sea de error ⇒ omitirlo evita que el cliente reviente).

Los códigos son **los del servicio, verbatim** (no se traducen ni se
reinventan): `invalid_amount`, `invalid_currency`, `invalid_date`,
`account_not_found`, `no_account`, `not_found`, `invalid_name`,
`invalid_account_type`, `invalid_sub_type`, `invalid_balance`,
`invalid_institution`, `invalid_last_four`, `field_not_editable`,
`account_has_transactions`, `invalid_month`.

**`invalid_direction`** es el **único código nuevo** de esta feature: existe
porque la tool `update_transaction`/`delete_transaction` recibe la dirección
en la entrada, cosa que v1 fijaba en la ruta. **No toca el lock de 9 códigos
v1** (ese lock escanea `src/app/api/v1/**`; el MCP vive fuera).

### 4.3 Excepción inesperada

El dispatcher de tools envuelve **todo** handler en `try/catch` y devuelve:

```
internal_error: The tool failed unexpectedly. No data was changed.
```

**Sin stack, sin SQL, sin ruta de fichero.** El error real se registra con el
reportero saneado (`src/lib/finzen/error-report.ts`, scope `mcp`), que solo
guarda tipo y stack sin la primera línea.

> **Por qué es obligatorio:** comprobado empíricamente con el SDK, una
> excepción lanzada dentro de un handler **se devuelve al agente tal cual**
> (`{"text":"SQLITE_ERROR: no such table: Secret"}`). Sin este `try/catch`, el
> MCP filtra el esquema de la base de datos a cualquier agente con una key.

### 4.4 Error de validación de entrada

Lo produce el SDK **antes** de nuestro handler: `isError: true` con el
mensaje de validación de la spec MCP (p. ej. `Invalid arguments for tool
record_expense: …`). Es legible y **no filtra datos del servidor** (solo
ecoa la entrada del propio agente). Aceptado tal cual.

### 4.5 Los 9 códigos v1 congelados, intactos

Los códigos v1 (`missing_api_key`, `invalid_api_key`, `forbidden`,
`not_found`, `invalid_amount`, `invalid_currency`, `invalid_date`,
`account_not_found`, `no_account`) **se reutilizan tal cual** ⇒ MCP y REST
hablan el mismo idioma **sin** tocar el lock de `src/lib/auth/__tests__/v1-contract.test.ts`
ni el de las 16 claves legacy.

## 5. Doble entrada y efecto en el patrimonio

Las tools que escriben **consumen los servicios que ya la garantizan** ⇒ no
hay una segunda implementación de la contabilidad.

| Tool | Efecto contable | Rule |
|---|---|---|
| `record_expense` | `fromAccountId` = cuenta **real** → `toAccountId` = `x_<categoryId>` | Gasto: mueve fondos de una cuenta real a la virtual de la categoría |
| `record_income` | `fromAccountId` = `x_<categoryId>` → `toAccountId` = cuenta **real** | Ingreso: espejo exacto del gasto |
| `update_transaction` | Al cambiar la categoría se **reescribe el lado virtual** (`x_<oldCategoryId>` → `x_<newCategoryId>`) | La fila conserva **siempre** el par real↔virtual |
| `delete_transaction` | Borra la fila (físico) | No queda asiento a medias; **no** genera undo |
| `create_account` | Crea una cuenta **real** (`asset`/`liability`) | **Nunca** fabrica cuentas virtuales `income`/`expense` (esas nacen de las categorías) |
| `update_account` | Ajuste **directo** de `currentBalance` | El saldo **no** se recalcula desde transacciones (viene del banco) |
| `delete_account` | Borra la cuenta (físico) **solo si no tiene transacciones** | Con historial ⇒ `account_has_transactions` y **la cuenta sigue** |

- **Net worth** = `asset + investment + equity − liability`. Las cuentas
  virtuales `income`/`expense` **no** cuentan como riqueza. `get_net_worth`
  devuelve las cifras **convertidas a la `baseCurrency`** del usuario.
- Los importes de `budget_progress` y `alerts` vienen **ya convertidos** a
  `baseCurrency`; `get_financial_summary` **no** convierte (limite congelado
  de v1, documentado en `docs/specs/api-v1.md`).
- Un `delete_account` que deja transacciones huérfanas es **imposible**: el
  guard vive en el servicio compartido por v1 y por el MCP.

## 6. Reglas de dominio

1. **Ownership estricto:** el `userId` sale de la key; los servicios filtran
   por `userId` ⇒ una fila de otro usuario responde `not_found` (no "existe
   pero no es tuya"). El body de una tool **no** acepta `userId`.
2. **Permiso por tool:** 8 de lectura (`read`) y 8 de escritura (`write`). La
   comprobación ocurre **antes** de ejecutar el handler ⇒ una tool de
   escritura con key de solo lectura **no** escribe nada.
3. **Sin paginación en dos listados:** `list_accounts` y `list_categories`
   devuelven **todo** lo del usuario (mismo límite que v1). `list_transactions`
   sí acota (`limit` 1..200).
4. **`get_financial_summary` exige `month`** (formato `YYYY-MM`); `alerts` y
   `budget_progress` lo aceptan **opcional** (sin `month` ⇒ mes actual / periodo
   propio del presupuesto). Un `month` mal formado ⇒ `invalid_month`, en las
   tres.
5. **Límites de v1 que el MCP hereda (no se "arreglan" aquí):** la coerción
   silenciosa de una `currency` inválida a `DOP` en el alta, el `no_account`
   inalcanzable y el `x_undefined` de una categoría que no resuelve. Son
   **deuda de contrato v1**: corregirlos exigiría una v2 (decisión de Edwin).
6. **Fuera de superficie, por diseño:**
   - **No** se expone `POST /api/restore` (preserva ids del cliente ⇒ un
     agente podría reclamar ids ajenos).
   - **No** se expone `POST /api/undo` (endpoint **interno** de sesión, con
     recibo HMAC de propiedad).
   - **No** se expone ninguna ruta legacy `/api/agent/*` (deprecadas).
   - **No** hay tools de ingesta (CSV/OFX/OCR: hoy en el navegador), ni de
     conversión de moneda (tasas estáticas), ni de operación de consola.
7. **Borrado físico:** `delete_transaction` y `delete_account` **no** generan
   snapshot de undo ⇒ la confirmación es del agente, no de la UI.
8. **Logging saneado:** solo tipo, scope y stack sin la primera línea. Nunca
   la key, su hash, las cabeceras, el body ni los mensajes de negocio con
   datos personales.

## 7. i18n y a11y

- **Sin superficie de UI:** el MCP no renderiza nada ⇒ no hay componentes, ni
  tokens semánticos, ni `aria-*` que mantener. La única superficie "visible"
  es el **texto que lee el agente**.
- **Textos en español, como el catálogo:** los `description` de las tools son
  el texto *verbatim* del campo `Descripción:` de `skills.md` (que ya está en
  español) ⇒ el agente recibe el mismo idioma que el catálogo y que el
  *system prompt* del orquestador.
- **Sin claves nuevas en `i18n.ts`:** esta feature **no** toca la interfaz;
  añadir claves para textos que nadie ve en la app sería ruido.
- **Los datos que ya son bilingües se conservan:** `alerts` devuelve
  `titleEs`/`titleEn` y `messageEs`/`messageEn` ⇒ el agente puede responder en
  el idioma del usuario sin que el servidor tenga que saberlo.
- **Accesibilidad del lado del cliente MCP:** cada tool expone su `description`
  y un `inputSchema` con tipos explícitos ⇒ el agente (y su cliente) puede
  pedir confirmación al usuario antes de una escritura. El MCP **no** decide
  por el usuario: `delete_transaction` y `delete_account` son **físicos**.

## 8. Verificación

### 8.1 Harness

```
.\node_modules\.bin\bun.cmd run verify
```

(`bun` no está en el PATH en el sandbox). Debe quedar **exit 0** al final de
**cada** paso de la fase: lint + typecheck + tests + build.

### 8.2 Tests automatizados

| Suite | Qué cubre |
|---|---|
| `src/lib/mcp/__tests__/` (suite de contratos y errores) | schemas, permisos (7/7), `mcpKeyScope` (nunca la key cruda), mapeo de errores, **sanitización** (una excepción ⇒ `internal_error` sin stack ni SQL) |
| `src/lib/mcp/__tests__/` (suite de integración) | transporte *in-memory*: `tools/list` = **16** nombres exactos + descripciones exactas + `inputSchema` **y** `outputSchema`; `tools/call` de **las 16**; el `structuredContent` **valida** contra el `outputSchema` |
| `tests/skills-catalog.test.ts` | **R11** (biyección tool↔skill + `description` idéntica) **+ control negativo** (una tool sin skill ⇒ falla) |

Las reglas existentes (R1–R10) **siguen verdes**, y en particular **R7**: los
ficheros nuevos **no** pueden añadir ni un `any` (techo global: el recuento
exacto actual; capa API: **0**).

### 8.3 E2E con API key real — `scripts/e2e-*.js`

24 comprobaciones: credencial ausente / inválida / desactivada / expirada ·
`initialize` + `tools/list` con las 16 · una tool de lectura real · una tool de
escritura real (con **doble entrada** verificada en la BD) · `forbidden` con
key de solo lectura · `account_has_transactions` (la cuenta **sigue**) ·
**ownership** entre dos usuarios · `invalid_amount` (código de negocio, no un
error de validación) · `invalid_month` · **body > 4 MiB ⇒ 413**
`payload_too_large` · **batch de 101 mensajes ⇒ 400** `invalid_request` ·
**`MCP-Protocol-Version` no soportada ⇒ 400** `invalid_request` ·
**burst de 61** ⇒ la 61.ª es **429** · el burst **no** toca el cubeto REST
(REST sigue **200**) · almacén caído ⇒ MCP **503** mientras REST **degrada a
200** · `GET`/`DELETE` ⇒ **405** · hash de `db/custom.db` **idéntico**
antes/después.

**Aislamiento obligatorio:** BD **temporal fuera del repo** (nunca
`db/custom.db`, nunca Turso) · **key fresca por suite** (el cubeto es por key
con ventana fija anclada al primer hit) · cliente MCP oficial del SDK.

### 8.4 Verificación del despliegue

Sin CLI de Vercel ⇒ **por comportamiento** contra el host de producción:
`POST /api/mcp` sin credencial ⇒ **401** + envelope JSON-RPC; con credencial
real ⇒ `initialize` ⇒ **16** tools; `tools/call` de `list_accounts` ⇒ datos
del usuario; **0** respuestas 5xx.

## 9. Skills y specs relacionadas

**Skills expuestas por esta feature (16, biyección 1:1 con sus tools):**
`list_accounts`, `list_categories`, `list_transactions`,
`get_financial_summary`, `get_net_worth`, `budget_progress`, `alerts`,
`get_fx_rates`, `record_expense`, `record_income`, `record_transfer`,
`update_transaction`, `delete_transaction`, `create_account`,
`update_account`, `delete_account`.

**Helpers `✅ lista` que NO son tools** (los invocan por dentro
`record_expense`/`record_income`): `resolve_category`, `resolve_account`,
`get_default_account`, `normalize_category_color`.

**Specs relacionadas:**

- `docs/specs/api-v1.md` — los **11 payloads reutilizados** y sus reglas.
- `docs/specs/services.md` — la capa de servicios que el MCP consume.
- `docs/specs/double-entry.md` — el asiento real↔virtual que preservan las
  tools de escritura.
- `docs/specs/accounts-categories.md` — el CRUD de cuentas y categorías.
- `docs/specs/alerts.md` — el motor de las 5 reglas que expone `alerts`.
- `docs/specs/budgets.md` — el origen de `budget_progress`.
- `docs/specs/undo.md` — por qué el MCP **no** expone el undo.
