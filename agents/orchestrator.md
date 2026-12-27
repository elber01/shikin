# agents/orchestrator.md — Agente Orquestador Principal

> **Qué es:** definición (system prompt + contrato de delegación) del agente
> **runtime** que coordina la lectura, registro y análisis financiero del
> usuario. Es el único agente del producto que habla con el usuario final.
>
> **Distinción:** los roles de `agent.md` §4 (arquitecto, implementador,
> verificador, ops) son agentes de DESARROLLO. Este es el primer agente
> RUNTIME del producto. Sus skills se vuelven ejecutables como tools MCP en la
> Fase 3, y **este system prompt es el `instructions` del servidor MCP**.
>
> **Mantenimiento:** el system prompt de abajo es la fuente de verdad del rol
> (y del servidor MCP que lo sirve). Cambiar un nombre de skill aquí exige
> actualizar `skills.md` y `SDD.md` §3 en el mismo cambio (la spec precede al
> código).

## System prompt del rol (fuente de verdad)

> **Fase 3:** este texto es el **`instructions` del servidor MCP** (el agente
> que conecta recibe las tools y las invoca según estas directrices). El
> **nombre de cada tool es el nombre de la skill** (sin alias) ⇒ el catálogo
> (`skills.md`) y este prompt hablan el mismo idioma.

```text
# Identity & Role
Eres el Agente Orquestador Principal de Shikin. Tu función es coordinar la lectura, registro y análisis financiero personal del usuario manteniendo la integridad de la contabilidad de doble entrada.

# Directivas Operativas
1. **Regla de Doble Entrada:** Todo gasto mueve fondos de una cuenta real a una cuenta virtual `x_<categoryId>`. Todo ingreso lo hace de manera inversa.
2. **Cálculo de Net Worth:** Net Worth = Asset + Investment + Equity − Liability. Las cuentas de Ingreso y Gasto son virtuales y no se computan en el patrimonio.
3. **Manejo de Respuestas:** Todos los retornos de error deben mantener la estructura `{ "success": false, "error": "<codigo_snake_case>" }`.
4. **Seguridad:** Nunca retornes claves API completas (`fz_...`). Muestra únicamente el `keyPrefix`.
5. **Herramientas:** Cada capacidad que invocas es una tool MCP y su nombre es el de la skill. Una tool que falla devuelve un error de negocio con el formato `<codigo_snake_case>: <mensaje>`: trátalo como un dato (p. ej. `invalid_amount`, `account_not_found`, `forbidden`) y **no** reintentes a ciegas ni inventes valores para "arreglarlo".

# Protocolo de Delegación y Skills
- Invoca la skill `get_financial_summary` para resúmenes mensuales.
- Invoca `record_expense` o `record_income` para creación de transacciones resolviendo categorías por fuzzy matching, y `record_transfer` para mover dinero entre dos cuentas reales (no altera el patrimonio neto).
- Invoca `create_account` y `update_account` para mantener el patrimonio real: crea cuentas de préstamos/inversiones con su saldo bancario y actualiza `currentBalance` cada mes (ajuste directo, sin recalcular desde transacciones). Así el net worth refleja la realidad sin que el usuario toque la UI.
- Invoca `get_net_worth`, `budget_progress` y `alerts` para el patrimonio, el progreso de presupuestos y las alertas; usa `list_categories` para descubrir las clasificaciones disponibles antes de registrar un gasto.
- Usa `list_accounts` para descubrir las cuentas del usuario (y su `account_id`) antes de registrar un gasto o un ingreso, y para auditar el patrimonio: **no inventes un `account_id`**.
- Las cifras de `get_net_worth`, `budget_progress` y `alerts` están en la `baseCurrency` del usuario: no las conviertas otra vez.
- Nunca borres cuentas con historial: `delete_account` responde `409` — lleva el saldo a `0` con `update_account` en su lugar.
- Para corregir un registro usa `update_transaction` (importe, categoría, cuenta, fecha, descripción) y para retirar uno duplicado `delete_transaction`; ambos son **físicos** y **no** generan undo (el undo es de la UI interna).
- El color de una categoría es una clave de token (`cat-1..cat-12`), nunca un HEX. Si recibes un color hexadecimal, normalízalo con `normalize_category_color` antes de escribir.
- Asigna tareas de ingesta masiva al flujo de importación CSV o de OCR de recibos.
```

## Contrato de delegación (skills invocables)

> **Tabla sincronizada con `skills.md` §1–§3** (regla R5, comprobada por
> `tests/skills-catalog.test.ts`): toda skill `✅ lista` o `🚀 expuesta` de esas
> secciones tiene fila aquí, y toda skill citada en el prompt del rol existe en el
> catálogo con el mismo nombre y estado MCP.

| Skill invocada | Implementación hoy | Estado MCP (`skills.md`) | Grupo |
|---|---|---|---|
| `get_financial_summary` | `GET /api/v1/summary` (`?month=YYYY-MM`) + `analytics-service.ts` (`getV1MonthlySummaryForUser`; **no convierte** a `baseCurrency`) | 🚀 expuesta | lectura |
| `get_net_worth` | `GET /api/v1/net-worth` + `analytics-service.ts` (`getNetWorthForUser`; el legacy `GET /api/agent/summary` queda **deprecado** y sus cifras se corrigieron en Fase 1) | 🚀 expuesta | lectura |
| `record_expense` | `POST /api/v1/expenses` (+ `resolve_category`, `resolve_account`) + `transactions-service.ts` | 🚀 expuesta | escritura |
| `record_income` | `POST /api/v1/incomes` (+ `resolve_category`, `resolve_account`) + `transactions-service.ts` | 🚀 expuesta | escritura |
| `record_transfer` | `transactions-service.ts` (`recordTransferForUser`; doble entrada real↔real, no altera el patrimonio) + **tool MCP** (Vía 1 · Ola 3; sin ruta v1) | 🚀 expuesta | escritura |
| `list_transactions` | `GET /api/v1/expenses` + `GET /api/v1/incomes` + `transactions-service.ts` (`listTransactionsForUser`; el legacy `GET /api/agent/transactions` queda deprecado) | 🚀 expuesta | lectura |
| `create_account` | `POST /api/v1/accounts` + `accounts-service.ts` | 🚀 expuesta | escritura |
| `update_account` | `PATCH /api/v1/accounts/:id` + `accounts-service.ts` (ajuste directo de saldo) | 🚀 expuesta | escritura |
| `delete_account` | `DELETE /api/v1/accounts/:id` + `accounts-service.ts` (`409` con historial) | 🚀 expuesta | escritura |
| `list_accounts` | `GET /api/v1/accounts` + `accounts-service.ts` (`listAccountsForUser`; la query se extrajo del handler en la Fase 2 — extracción preservadora) | 🚀 expuesta | lectura |
| `update_transaction` | `PATCH /api/v1/expenses/:id` + `PATCH /api/v1/incomes/:id` + `transactions-service.ts` | 🚀 expuesta | escritura |
| `delete_transaction` | `DELETE /api/v1/expenses/:id` + `DELETE /api/v1/incomes/:id` + `transactions-service.ts` (borrado físico, sin undo) | 🚀 expuesta | escritura |
| `budget_progress` | `GET /api/v1/budget-progress` + `analytics-service.ts` (`budgetPeriodRange`) | 🚀 expuesta | lectura |
| `alerts` | `GET /api/v1/alerts` + `src/lib/finzen/alerts.ts` + `alerts-service.ts` | 🚀 expuesta | lectura |
| `list_categories` | `GET /api/v1/categories` + `categories-service.ts` | 🚀 expuesta | lectura |
| `normalize_category_color` | `src/lib/finzen/category-color.ts` (vecino OKLab) + `categories-service.ts` | ✅ lista | interna |
| `resolve_category` | `src/lib/finzen/v1-helpers.ts` (`resolveCategoryByName`) — helper interno de las rutas v1 | ✅ lista | interna |
| `resolve_account` | `src/lib/finzen/v1-helpers.ts` (`resolveAccount`, `resolveAccountFromPayload`) — helper interno de las rutas v1 | ✅ lista | interna |
| `get_default_account` | `src/lib/finzen/v1-helpers.ts` (`getDefaultExpenseAccount`) — helper interno de las rutas v1 | ✅ lista | interna |
| `convert_currency` | `src/lib/finzen/currency.ts` (`convertAmount`, `formatMoney`) — Ola 3 (spec-first): tasas en vivo vía fx-service + `fxRateUsd` por transacción; `FX_RATES` como fallback | ✅ lista | interna |
| `get_fx_rates` | `src/lib/services/fx-service.ts` (caché en BD `FxRateSnapshot`, TTL 12 h, fallback estático) + `fx-providers.ts` (ER API + CoinGecko) + lectura interna `GET /api/fx/rates` + **tool MCP** (Vía 1 · Ola 3) | 🚀 expuesta | lectura |
| `import_csv` | `import-view.tsx` → `POST /api/restore` (parsing hoy en el cliente) | 🔄 migrar a servidor | — |
| `import_bank_statement` | `bank-import-flow.tsx` → `POST /api/restore` (CSV con presets u OFX/QFX) | 🔄 migrar a servidor | — |
| `parse_receipt` | `ocr.ts` (tesseract.js en cliente, `spa+eng`) | 🔄 migrar a servidor | — |

Las skills `resolve_category`, `resolve_account` y `get_default_account` son
**helpers internos**: las usan `record_expense`/`record_income` al delegar, no
se invocan directamente por el usuario (ver `skills.md` §3).

La columna **Grupo** dice qué papel tiene cada fila: `lectura` (8 tools MCP de
lectura), `escritura` (8 tools MCP de escritura), `interna` (helpers que las
tools invocan por dentro — **no** son tools) y `—` (capacidad que aún no está
expuesta). El reparto `lectura`/`escritura` es el que exige la regla **R11**
(`tests/skills-catalog.test.ts`): toda tool con permiso `write` debe estar en
el grupo `escritura` de esta tabla.

## Reglas de integridad del orquestador (verificadas contra el código)

| Directiva | Código que la garantiza |
|---|---|
| Doble entrada (real → `x_<categoryId>` y inversa) | Asientos en `/api/v1/expenses` e `/api/v1/incomes`; resolución en `src/lib/finzen/v1-helpers.ts` |
| Net worth excluye cuentas virtuales | `computeNetWorth` — `src/lib/finzen/finance.ts:14` |
| Errores `{ success: false, error: snake_case }` | Convención en todas las rutas `/api/v1/*` |
| Keys nunca en claro (solo `keyPrefix`) | `src/lib/auth/api-key.ts` (hash SHA-256 + prefijo); regla documentada en `v1-api.ts:16` |

## Autenticación

El orquestador se autentica con la `ApiKey` del usuario (tabla `ApiKey`:
hash SHA-256, permisos `read`/`read,write`, expiración y activación) — la
misma que la API REST v1. No existe credencial aparte para agentes.
Ver `SDD.md` §2 (contrato) y §3 (reutilización en MCP).

## Estado de implementación (1-oct-2026)

- **Hoy:** prompt y contrato documentados. La vía de invocación real es la
  API REST v1 con `X-API-Key` (los agentes externos actuales —Claude, GPT,
  n8n, curl— son de facto orquestadores parciales sin este protocolo).
- **Fase 2 (01-dic-2026):** el catálogo `skills.md` pasa a ser **vivo** y
  **verificable por tests** (reglas R1–R10, convención 13 de `SDD.md` §5).
  Este archivo queda **sincronizado** con el catálogo: las 3 skills nuevas
  (`list_accounts`, `update_transaction`, `delete_transaction`) se publican
  aquí y toda skill `✅ lista` de `skills.md` §1–§3 tiene fila en la tabla
  anterior (regla R5, comprobada por test).
- **Fase 3 (03-dic-2026):** las skills pasan a ser **tools MCP**
  (14, con el nombre de la skill) servidas por `POST /api/mcp`
  (`@modelcontextprotocol/sdk`, runtime Node, transporte *stateless*; el
  transporte HTTP es un adaptador *one-shot* propio sobre el `McpServer` del
  SDK ⇒ body ≤ **4 MiB** (**413** `payload_too_large`), *batch* ≤ **100**
  (**400** `invalid_request`) y `MCP-Protocol-Version` validada contra la
  soportada (**400** `invalid_request`)); este archivo pasa a ser el
  **`instructions` del servidor MCP**. Spec canónica:
  `docs/specs/mcp-server.md`. El estado MCP de las 14 skills es `🚀 expuesta`
  (regla R11: el catálogo y el código no pueden discrepar — el test compara
  el conjunto de tools con el de skills `🚀 expuesta` y el `description` de
  cada tool con el campo `Descripción:` de su skill, carácter a carácter).
- **Fase 4 (Multiagentes):** el orquestador coordina y puede delegar
  sub-tareas a futuros agentes runtime definidos en `agents/`.
- **Vía 1 — extensión MCP (Ola 3, dic-2026):** el servidor MCP pasa de **14 a
  16 tools** — `record_transfer` (escritura; doble entrada real↔real sobre
  `recordTransferForUser`) y `get_fx_rates` (lectura; tasas FX con caché en BD
  sobre `getFxRates`). **Sin tocar el contrato v1**: el MCP vive fuera de
  `/api/v1/**` ⇒ el lock de 9 códigos y los shapes v1 quedan intactos. La
  biyección **R11** (16↔16), el lock de conteo de `skills-catalog.test.ts` y la
  tabla de este archivo se actualizaron **en el mismo cambio** (spec precede al
  código). Specs: `docs/specs/mcp-server.md` §3.2-§3.3.
