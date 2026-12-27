# Shikin — Catálogo de Skills (Habilidades de IA)

> **Qué es una skill:** una capacidad probada y documentada — la unidad que
> hoy se contrata vía API v1 / UI y mañana vía tools MCP (ver `SDD.md` §3).
> Este catálogo es la fuente de verdad de los contratos Entrada/Salida de
> cada skill; los nombres invocables los consume el Orquestador
> (`agents/orchestrator.md`).
>
> **Estados MCP:**
> - ✅ **lista** — ya es función de servidor reutilizable por un MCP server.
> - 🚀 **expuesta como tool MCP (tool: `<nombre>`)** — la skill está expuesta como **tool** del servidor MCP (`POST /api/mcp`, runtime Node). El nombre de la tool **es** el de la skill (sin alias) ⇒ la correspondencia es verificable por test (regla **R11**). Ver `docs/specs/mcp-server.md`.
> - 🔧 **extraer** — la lógica existe pero vive inline en handlers; mover a `src/lib/services/` (Fase 1).
> - 🔄 **migrar a servidor** — hoy solo funciona en el navegador.
> - 🌐 **requiere fuente externa** — necesita un proveedor externo con caché.
> - 🧪 **piloto interno** — capacidad del Incremento C (Telegram): sesión interna del dueño + webhook propio del bot; **no** es tool MCP y queda **fuera** de la biyección R11. Implementado y revisado el 20-dic-2026; la migración real y el bot con credenciales reales siguen pendientes del dueño.
> - ⏳ **diseñada (spec-first)** — la spec y la entrada del catálogo existen **antes** del código (orden de alta de la convención 13: spec → catálogo → código → tests). **No** es tool MCP (queda **fuera de la biyección R11**) y **no** exige fila en el orquestador (no es estado lista ni expuesta). Pasa a `✅ lista` o `🚀 expuesta` en el mismo cambio que implementa la capacidad — nunca antes (una capacidad que aún no existe no se declara disponible).
>
> **Catálogo vivo (Fase 2 — convención 13 de `SDD.md` §5):** este catálogo es la
> **fuente de verdad de los contratos Entrada/Salida** de cada skill, y es
> **verificable por tests** (§7, reglas R1–R10). Cada entrada declara además
> un campo **`Spec:`** que apunta a la spec de su feature en `docs/specs/` (o
> marca `*(pendiente)*` — la incompletitud es visible, nunca silenciosa). Un
> payload de wire vive en **un** sitio: aquí se resume, y la spec lo referencia.

## Formato de alta (SDD)

> **Fase 2:** el formato pasa de 7 a **9 campos** — se añaden **Errores** y
> **Spec**. El campo `Spec:` es **obligatorio**; las entradas heredadas
> migran al formato nuevo en el paso 7 de la Fase 2, **antes** de que la regla
> R1 (§7) se active (paso 9).

```markdown
### `<nombre_snake_case>`
- **Descripción:** qué hace.
- **Ubicación Backend:** ruta(s) de archivo (y función).
- **Entrada:** shape tipado.
- **Salida:** shape tipado.
- **Notas:** matices, límites conocidos o decisiones de diseño.
- **Errores:** códigos snake_case + status (o "ninguno — función pura").
- **Estado MCP:** lista | expuesta como tool MCP | extraer | migrar a servidor | requiere fuente externa.
- **Verificación:** cómo se prueba (test, E2E curl, manual).
- **Spec:** `docs/specs/<feature>.md` | *(pendiente)*
```

> Los **9 campos** son obligatorios y en este orden (regla R1 de §7, comprobada
> por `tests/skills-catalog.test.ts`). `Notas` es de contenido libre pero
> **obligatorio**: documenta el matiz que el resto del catálogo no cabe.

## 1. Consultas y Analítica

### `get_net_worth`
- **Descripción:** Calcula el patrimonio neto real del usuario.
- **Ubicación Backend:** `src/app/api/v1/net-worth/route.ts` + `getNetWorthForUser()` en `src/lib/services/analytics-service.ts` (sobre `computeNetWorth()`/`computeTotalAssets()`/`computeTotalLiabilities()`/`computeTotalEquity()` de `src/lib/finzen/finance.ts`).
- **Entrada:** `{ userId: string }`
- **Salida:** `{ currency: CurrencyCode, netWorth: number, assets: number, equity: number, liabilities: number }` con `netWorth = assets + equity − liabilities` (asset + investment + equity − liability, **convertido a la `baseCurrency` del usuario**).
- **Notas:** las funciones puras reciben `accounts[]` + `baseCurrency` (cada balance se convierte con `convertAmount`); el scoping por `userId` vive en `getNetWorthForUser()`. Cuentas `income`/`expense` = virtuales → se ignoran. **Fase 1 (29-nov-2026):** el legacy `GET /api/agent/summary` sigue **deprecado** (rate limit compartido, errores v1, `Sunset: Sun, 14 Feb 2027 00:00:00 GMT`) pero **sus cifras se corrigieron** (convierte a `baseCurrency` e incluye `equity`): su shape de éxito sigue **intacto** y ya anuncia `/api/v1/net-worth` como sucesor.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `get_net_worth`).
- **Verificación:** `src/lib/services/__tests__/analytics-service.db.test.ts` (BD temporal) · `src/lib/finzen/__tests__/finance.test.ts` (funciones puras) · `scripts/e2e-phase1-services.js`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/mcp-server.md`

### `get_financial_summary`
- **Descripción:** Retorna totales de ingresos, gastos, net y desglose por categorías para un mes.
- **Ubicación Backend:** `src/app/api/v1/summary/route.ts` + `getV1MonthlySummaryForUser()` en `src/lib/services/analytics-service.ts` (la función **no convierte** a `baseCurrency`; la del legacy, `getMonthlySummaryForUser()`, sí convierte).
- **Entrada:** `{ month: "YYYY-MM" }`
- **Salida:** `{ success, month, currency, expenses: { total, count, byCategory: [{ category, total, count }] }, income: { …misma forma que expenses… }, net }`
- **Notas:** `currency` es la más frecuente entre las transacciones del mes (estadística, NO conversión); `400 invalid_month` si el formato no es `YYYY-MM`. **Fase 1 (29-nov-2026): el contrato queda CONGELADO** — este endpoint **NO** convierte a `baseCurrency` (cambiarlo alteraría todos los números de un contrato público en producción ⇒ exigiría una v2). La cifra convertida vive en `/api/v1/net-worth`, `/api/v1/budget-progress` y `/api/v1/alerts`. **Ola 2 (spec-first 22-dic-2026, pendiente de implementación):** `GET /api/v1/summary` pasa a exigir permiso `read` ⇒ una key write-only recibirá `403 forbidden` (código ya existente en el contrato; el lock de 9 códigos no cambia). Spec: `docs/specs/auth-hardening.md`.
- **Errores:** `400 invalid_month` · `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `get_financial_summary`).
- **Verificación:** E2E curl fases 7.5–7.9 en producción ✓ · `src/lib/services/__tests__/analytics-service.db.test.ts`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/mcp-server.md`

### `list_transactions`
- **Descripción:** Lista transacciones del usuario con filtros opcionales.
- **Ubicación Backend:** `src/app/api/v1/expenses/route.ts` · `src/app/api/v1/incomes/route.ts` + `listTransactionsForUser()` en `src/lib/services/transactions-service.ts` (+ legacy `GET /api/agent/transactions`, **deprecada** en Fase 0; sus filtros legacy no existen en v1).
- **Entrada:** `{ limit?: number (def 50, máx 200), month?: "YYYY-MM" }` — el legacy añade `type`, `categoryId`, `fromDate`, `toDate`, `search`.
- **Salida:** `{ success, count, expenses|incomes: [{ id, amount, currency, category, description, date, account }] }`
- **Notas:** un solo servicio sirve a v1 y legacy ⇒ el contrato v1 queda congelado y el legacy conserva su shape histórico. El filtrado equivalente en la UI (`src/lib/finzen/transaction-filters.ts`) vive aparte (10-U4) y usa la **URL** como fuente de verdad. **Ola 2 (spec-first 22-dic-2026, pendiente de implementación):** `GET /api/v1/expenses` y `GET /api/v1/incomes` pasarán a exigir permiso `read` ⇒ una key write-only recibirá `403 forbidden` (código ya existente; el lock de 9 códigos no cambia). Spec: `docs/specs/auth-hardening.md`. **Ola 3 (spec-first 26-dic-2026, pendiente):** paginación real (cursor opaco + acumulación en el store) para historiales >1,000 movimientos — hoy `loadData` trunca en silencio a 1,000 filas; la paginación vive en la ruta **interna** + store (`docs/specs/pagination.md`), el contrato v1 **no se toca** (`limit ≤ 200` sin cursor — Q-OLA3-PAG-1). Además, la ruta interna devuelve la columna `fxRateUsd` (Ola 3 · Fase 0 — DTO derivado; el shape v1 no cambia: es una proyección curada).
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `list_transactions`).
- **Verificación:** E2E curl fases 7.5–7.9 ✓ · `src/lib/services/__tests__/transactions-service.db.test.ts` · `src/lib/finzen/__tests__/transaction-filters.test.ts` (el filtrado equivalente en la UI, 10-U4). · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/mcp-server.md`

### `budget_progress`
- **Descripción:** Progreso por categoría contra el presupuesto (gastado vs planificado) en un periodo.
- **Ubicación Backend:** `src/app/api/v1/budget-progress/route.ts` + `getBudgetProgressForUser()` en `src/lib/services/analytics-service.ts`.
- **Entrada:** `{ userId: string, month?: "YYYY-MM" }` — **sin** `month`: el periodo es el **propio del presupuesto** (`startDate`…`endDate`, `budgetPeriodRange`); **con** `month` válido: el mes natural; `month` inválido → `400 invalid_month`.
- **Salida:** `{ success, currency, period: { from, to, scope }, count, budgetProgress: [{ category, categoryEs, icon, planned, spent, remaining, pct, threshold }] }` — `spent` convertido a `baseCurrency`; `planned` se devuelve **tal cual** (contrato v1 congelado; `BudgetItem.currency` existe desde la Ola 3 pero **no** se proyecta al wire v1).
- **Notas:** `pct = planned > 0 ? (spent/planned)*100 : 0`; `remaining = planned − spent`; `category`/`categoryEs`/`icon` con los defaults del legacy (`'Unknown'` / `'Unknown'` / `'📦'`). En el wire v1, `planned` y `spent` siguen siendo magnitudes **heterogéneas** hasta una decisión de contrato aparte (límite documentado en la spec). **Ola 3 · F2 (implementada 26-dic-2026):** `BudgetItem.currency` da moneda propia al planificado (`SDD.md` §4.4). El wire v1 **no cambia** (`planned` se sigue devolviendo tal cual — contrato congelado). La conversión a magnitudes homogéneas vive **fuera** de v1: el servicio interno `getBudgetProgressForUser()` tiene opt-in `options.convertPlanned` (convierte `planned` de `item.currency` a `baseCurrency` con las tasas de la caché FX; default `false` ⇒ comportamiento byte-idéntico) y la UI interna convierte en cliente con las tasas vivas del store (`docs/specs/budgets.md` §6 regla 9 + `docs/specs/fx-rates.md`).
- **Errores:** `400 invalid_month` · `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `budget_progress`).
- **Verificación:** `src/lib/services/__tests__/analytics-service.db.test.ts` · `scripts/e2e-phase1-services.js` · paridad con la UI (`budgets-view.tsx` usa el mismo `budgetPeriodRange`). · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/budgets.md` · `docs/specs/mcp-server.md`

### `alerts`
- **Descripción:** Alertas financieras derivadas del presupuesto, el gasto, el ahorro, el flujo de caja y las transacciones inusuales.
- **Ubicación Backend:** `src/app/api/v1/alerts/route.ts` + motor **puro** `src/lib/finzen/alerts.ts` (`computeAlerts()`) + `src/lib/services/alerts-service.ts` (`getAlertsForUser()`).
- **Entrada:** `{ userId: string, month?: "YYYY-MM" }` (mes de referencia; default = mes actual; inválido → `400 invalid_month`).
- **Salida:** `{ success, month, currency, count, alerts: [{ id, type, severity, titleEs, titleEn, messageEs, messageEn, data }] }` — `type ∈ budget_threshold|expense_spike|savings_suggestion|cash_flow_forecast|unusual_transaction`; `severity ∈ info|warning|critical`.
- **Notas:** **5 reglas, una sola implementación** (el cliente `src/hooks/use-alerts.ts` y el servidor consumen el mismo motor puro). El shape canónico `Alert` incluye `data` (datos estructurados de la regla); el hook del cliente también lo expone, pero ningún componente lo lee ⇒ **cambio visible en el Dashboard = 0**. La política de periodo del presupuesto es un **parámetro** (`budgetScope`): `reference_month` (comportamiento visible actual del cliente) o `budget_period` (`budgetPeriodRange`, usado por los sucesores v1). El legacy `GET /api/agent/summary` **proyecta** este resultado a su shape histórico `{ severity, message }` (2 tipos) **sin cambiarlo**.
- **Errores:** `400 invalid_month` · `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `alerts`).
- **Verificación:** `src/lib/finzen/__tests__/alerts.test.ts` (paridad exacta con el motor actual) · `src/lib/services/__tests__/alerts-service.db.test.ts` (paridad servidor ↔ motor) · `scripts/e2e-phase1-services.js`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/alerts.md` · `docs/specs/mcp-server.md`

### `list_categories`
- **Descripción:** Lista las clasificaciones del usuario para que el agente sepa qué categorías existen antes de registrar un gasto o un ingreso.
- **Ubicación Backend:** `src/app/api/v1/categories/route.ts` + `listCategoriesForUser()` en `src/lib/services/categories-service.ts`.
- **Entrada:** `{ userId: string }`
- **Salida:** `{ success, count, categories: [{ id, name, nameEs, nameEn, icon, color, direction, isSystem }] }`
- **Notas:** `color` es una **clave de token** `cat-N` (nunca HEX — `AGENTS.md` §5). Se listan **solo las categorías propias del usuario**: las de sistema (`userId: null`) no se listan porque `resolve_category` solo resuelve las propias.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `list_categories`).
- **Verificación:** `src/lib/services/__tests__/v1-endpoints.db.test.ts` · `scripts/e2e-phase1-services.js`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md` · `docs/specs/mcp-server.md`

### `list_accounts`
- **Descripción:** Lista las cuentas del usuario (reales y virtuales) para que el agente pueda elegir `account_id` antes de registrar un gasto o un ingreso, o auditar el patrimonio. **Sin esta skill un agente puede crear una cuenta pero no descubrirla.**
- **Ubicación Backend:** `src/app/api/v1/accounts/route.ts` + `listAccountsForUser()` en `src/lib/services/accounts-service.ts` (la query se extrajo del handler en la Fase 2 — extracción **preservadora**: mismo status, mismo payload, mismo orden `accountType ASC, createdAt ASC`).
- **Entrada:** `{ userId: string, type?: "asset"|"liability"|"income"|"expense", currency?: string }` (filtros opcionales por query param `?type=` / `?currency=`).
- **Salida:** `200 { success: true, count: number, accounts: [{ id, name, accountType, subType, currency, currentBalance, institution, lastFour }] }`
- **Notas:** los query params **no se validan** (un `type` desconocido no casa con ninguna cuenta → lista vacía, **sin** 422) y `currency` no se restringe a `DOP|USD` (el schema lo guarda como `String`) ⇒ límites conocidos, documentados en `docs/specs/api-v1.md` §6. **Ola 2 (spec-first 22-dic-2026, pendiente de implementación):** `GET /api/v1/accounts` pasará a exigir permiso `read` ⇒ una key write-only recibirá `403 forbidden` (código ya existente; el lock de 9 códigos no cambia). Spec: `docs/specs/auth-hardening.md`.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `list_accounts`).
- **Verificación:** `scripts/e2e-accounts-v1.js` (21/21 — incluye el listado y su cleanup). · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md` · `docs/specs/mcp-server.md`

## 2. Registro y Transacciones

### `record_expense`
- **Descripción:** Registra un nuevo gasto asociando cuenta real y categoría.
- **Ubicación Backend:** `src/app/api/v1/expenses/route.ts` + `recordExpenseForUser()` en `src/lib/services/transactions-service.ts`.
- **Entrada:** `{ amount: number, currency: "DOP"|"USD", category: string, account_id?: string, description?: string }`
- **Salida:** `201 { success, id, expense: { id, amount, currency, category, merchant, description, date, account: { id, name, currency }, account_source } }`
- **Notas:** la API acepta además `merchant`, `date` (ISO, def hoy) y alias `accountId`/`account` (nombre). Categoría por fuzzy matching (ver `resolve_category`); cuenta con prioridad `account_id` y **sin fallback silencioso** si la explícita no existe. Asiento double-entry: `fromAccountId` real → `toAccountId = x_<categoryId>`; `tags/importSource = 'api_v1'`.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `422 invalid_json` · `422 invalid_amount` · `422 invalid_date` · `422 account_not_found` · `422 no_account` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `record_expense`).
- **Verificación:** batería E2E curl fases 7.5–7.9 (12+10 tests en producción ✓) · `src/lib/services/__tests__/transactions-service.db.test.ts`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/double-entry.md` · `docs/specs/mcp-server.md`

### `record_income`
- **Descripción:** Registra un nuevo ingreso especificando la cuenta de destino.
- **Ubicación Backend:** `src/app/api/v1/incomes/route.ts` + `recordIncomeForUser()` en `src/lib/services/transactions-service.ts`.
- **Entrada:** igual que `record_expense`.
- **Salida:** `201 { success, id, income: { …misma forma que expense… } }`
- **Notas:** asiento espejo del gasto: `fromAccountId = x_<categoryId>` → `toAccountId` real; `direction: 'income'` en la autocreación de categoría.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `422 invalid_json` · `422 invalid_amount` · `422 invalid_date` · `422 account_not_found` · `422 no_account` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `record_income`).
- **Verificación:** E2E curl fase 7.9 en producción ✓ · `src/lib/services/__tests__/transactions-service.db.test.ts`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/double-entry.md` · `docs/specs/mcp-server.md`

### `record_transfer`
- **Descripción:** Registra una transferencia de dinero entre dos cuentas reales del usuario; no altera el patrimonio neto.
- **Ubicación Backend:** `recordTransferForUser()` en `src/lib/services/transactions-service.ts` + **tool MCP** (Vía 1 · Ola 3, `src/lib/mcp/tools.ts`). **Sin ruta REST v1** (la API pública no tiene endpoint de transferencias): es superficie MCP pura.
- **Entrada:** `{ amount: number, currency?: "DOP"|"USD", fromAccountId?: string, toAccountId?: string, description?: string, date?: string }` — `fromAccountId` y `toAccountId` son **semánticamente obligatorias** pero opcionales en forma: su ausencia (o una cuenta virtual `x_<cat>` o ajena) la resuelve el **servicio** con `account_not_found` descriptivo, no un error de validación genérico.
- **Salida:** `{ success, id, transfer: { id, amount, currency, category, merchant, description, date, account: { id, name, currency }, account_source } }` — **envelope propio MCP** (la clave es `transfer`; el shape es el del alta de gasto/ingreso, proyectando la cuenta **origen** como `account`; `category`/`merchant` vienen `null`).
- **Notas:** doble entrada **real ↔ real por construcción** (ambas cuentas son reales, nunca `x_<categoryId>`): una transferencia **no altera el net worth**. Ownership estricto (`userId` sale de la `ApiKey`, jamás del body); las cuentas se re-leen antes de escribir (0 escrituras si alguna falta/es ajena). Stamp de `fxRateUsd` (lee caché en BD, nunca fetchea). Procedencia `tags/importSource = 'api_v1'` (mismo default que `record_expense`/`record_income`). **Sin snapshot de undo** (igual que v1: el undo es una capacidad de la UI interna).
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` (key sin `write`) · `422 invalid_amount` · `422 invalid_date` · `422 account_not_found` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `record_transfer`).
- **Verificación:** `src/lib/services/__tests__/transactions-service.db.test.ts` (doble entrada real↔real, ownership, 0 escrituras en error) + `src/lib/mcp/__tests__/server.test.ts` (la tool valida su `structuredContent` contra el `outputSchema`) + `src/lib/mcp/__tests__/tools.test.ts` (biyección R11, permiso por tool).
- **Spec:** `docs/specs/mcp-server.md` · `docs/specs/double-entry.md`

### `update_transaction`
- **Descripción:** Edita parcialmente un gasto o un ingreso ya registrado (importe, categoría, cuenta, fecha, descripción) — por ejemplo, corregir el importe de un recibo mal leído o mover un gasto a otra cuenta.
- **Ubicación Backend:** `src/app/api/v1/expenses/[id]/route.ts` · `src/app/api/v1/incomes/[id]/route.ts` + `updateExpenseForUser()` / `updateIncomeForUser()` en `src/lib/services/transactions-service.ts`.
- **Entrada:** `{ id: string (viaja en la URL), amount?, currency?, category?, merchant?, description?, date?, account_id?, account? }` — todos opcionales; ausente = no tocar. `category` por fuzzy matching (autocreación si no existe); `account_id` > `account` (nombre), **sin** fallback silencioso si la cuenta explícita no existe.
- **Salida:** `200 { success: true, id, expense|income: { id, amount, currency, category, description, date, account } }` — el shape de edición **no** lleva `merchant` ni `account_source` (contrato v1 congelado).
- **Notas:** ownership estricto (`userId` de la sesión). Al cambiar la categoría se **reescribe el lado virtual** (`x_<categoryId>`) para preservar la doble entrada. La API v1 **no** genera snapshot de undo: el undo es una capacidad de la UI interna (`/api/undo`, con recibo HMAC) y no forma parte del contrato v1.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `404 not_found` · `422 invalid_json` · `422 invalid_amount` · `422 invalid_currency` · `422 invalid_date` · `422 account_not_found` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `update_transaction`).
- **Verificación:** `src/lib/services/__tests__/transactions-service.db.test.ts` (ownership → `not_found`, 0 escrituras). · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/double-entry.md` · `docs/specs/mcp-server.md`

### `delete_transaction`
- **Descripción:** Borra un gasto o un ingreso del usuario (borrado físico) — por ejemplo, una transacción duplicada por una importación.
- **Ubicación Backend:** `src/app/api/v1/expenses/[id]/route.ts` · `src/app/api/v1/incomes/[id]/route.ts` + `deleteApiTransactionForUser()` en `src/lib/services/transactions-service.ts`.
- **Entrada:** `{ userId: string, id: string (viaja en la URL), direction: "expense"|"income" }` — la dirección la fija la ruta.
- **Salida:** `200 { success: true, id, deleted: true }`
- **Notas:** borrado **físico**; **no** genera snapshot de undo (nota U3 — el undo es de la UI interna). No hay confirmación en dos pasos: la confirmación es del agente. El `type` de la fila debe coincidir con la ruta; si no, `not_found`.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `404 not_found` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `delete_transaction`).
- **Verificación:** `src/lib/services/__tests__/transactions-service.db.test.ts` (ownership → `not_found`, la fila sigue). · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/mcp-server.md`

### `create_account`
- **Descripción:** Crea una cuenta real (activo o pasivo) para que el agente mantenga el net worth sin intervención humana (préstamos, inversiones).
- **Ubicación Backend:** `src/app/api/v1/accounts/route.ts` + `createAccountForUser()` en `src/lib/services/accounts-service.ts`.
- **Entrada:** `{ name: string (req), accountType?: "asset"|"liability" (def "asset"), subType?: "checking"|"savings"|"credit_card"|"cash"|"crypto_wallet"|"investment"|"loan" (def "checking", alias `credit`→`credit_card`), currency?: "DOP"|"USD" (def "DOP"), currentBalance?: number (def 0, pasivo positivo = deuda), institution?: string, lastFour?: string (2–4 dígitos) }`
- **Salida:** `201 { success: true, account: { id, name, accountType, subType, currency, currentBalance, institution, lastFour } }`
- **Notas:** NO crea cuentas virtuales `income`/`expense` (esas nacen de las categorías); no hay dedup por nombre (el schema no es unique). Un pasivo con saldo **positivo** representa deuda.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `422 invalid_json` · `422 invalid_name` · `422 invalid_account_type` · `422 invalid_sub_type` · `422 invalid_currency` · `422 invalid_balance` · `422 invalid_last_four` · `422 invalid_institution` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `create_account`).
- **Verificación:** `scripts/e2e-accounts-v1.js` (dev y prod) · `src/lib/services/__tests__/services.db.test.ts`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md` · `docs/specs/mcp-server.md`

### `update_account`
- **Descripción:** Edita campos seguros de una cuenta. Caso de uso principal: actualizar el saldo real de un préstamo/inversión cada mes (viene del banco, no del flujo).
- **Ubicación Backend:** `src/app/api/v1/accounts/[id]/route.ts` + `updateAccountForUser()` en `src/lib/services/accounts-service.ts`.
- **Entrada:** `{ name?, currentBalance?, institution?, lastFour?, subType? }` — todos opcionales; ausente = no tocar. `currentBalance` acepta `0` (p. ej. préstamo saldado) y cualquier número finito. **Ola 3 · F3:** `openingBalance?` (finito, cualquier signo) existe SOLO en la superficie interna (`PATCH /api/accounts/[id]`, sesión) — **el PATCH v1 lo ignora** (contrato congelado; Q-OLA3-REC-3 de `docs/specs/reconciliation.md`).
- **Salida:** `200 { success: true, account: { …misma forma que create… } }`
- **Notas:** ajuste DIRECTO de saldo — jamás recalcula desde transacciones. `currency` y `accountType` son **inmutables** (`field_not_editable`): cambiarlos rompería la semántica del patrimonio; el camino soportado es borrar y recrear. Un patch **vacío** es idempotente (200 sin escritura). `openingBalance` (solo interno) fija el saldo de apertura del ledger; alinear el saldo con el derivado es una escritura explícita del dueño (spec `docs/specs/reconciliation.md`).
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `404 not_found` · `422 invalid_json` · `422 invalid_name` · `422 invalid_balance` · `422 invalid_amount` *(solo superficie interna: `openingBalance` no finito)* · `422 invalid_sub_type` · `422 invalid_last_four` · `422 invalid_institution` · `422 field_not_editable` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `update_account`).
- **Verificación:** `scripts/e2e-accounts-v1.js` · `src/lib/services/__tests__/services.db.test.ts`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md` · `docs/specs/mcp-server.md`

### `delete_account`
- **Descripción:** Borra una cuenta SOLO si no tiene historial; protege las transacciones.
- **Ubicación Backend:** `src/app/api/v1/accounts/[id]/route.ts` + `deleteAccountForUser()` en `src/lib/services/accounts-service.ts` (el mismo guard protege la ruta interna `/api/accounts/[id]/route.ts`).
- **Entrada:** `{ userId, id }` (el id viaja en la URL).
- **Salida:** `200 { success: true, id, deleted: true }` · si tiene transacciones → `409 { success: false, error: "account_has_transactions", transactionCount }` (sugerir al agente: PATCH del saldo a 0 en lugar de borrar).
- **Notas:** cierra la deuda SDD §7.7 (DELETE dejaba transacciones huérfanas). El borrado **físico** no genera recibo de undo desde la API v1 (el undo es de la UI interna).
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `404 not_found` · `409 account_has_transactions` · `429 rate_limited`.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `delete_account`).
- **Verificación:** `scripts/e2e-accounts-v1.js` (caso 409 incluido) · `src/lib/services/__tests__/services.db.test.ts`. · E2E MCP (`scripts/e2e-*.js` — 24 checks con API key real, cubeto `mcp:<sha256>` propio) · `src/lib/mcp/__tests__/server.test.ts` (transporte in-memory, `structuredContent` validado contra el `outputSchema`)
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md` · `docs/specs/mcp-server.md`

### `add_budget_item`
- **Descripción:** Añade una partida (categoría + monto planificado + umbral de alerta) a un presupuesto **existente**.
- **Ubicación Backend:** `src/app/api/budgets/[budgetId]/items/route.ts` + `addBudgetItemForUser()` en `src/lib/services/budgets-service.ts`.
- **Entrada:** `{ categoryId: string, plannedAmount: number, alertThresholdPct?: number (def 80, clamp 1..100), currency?: "USD"|"DOP"|"EUR"|"USDT"|"BTC" (def "USD" — enum cerrado, guard canónico `isCurrencyCode`) }`
- **Salida:** `201 { id, budgetId, categoryId, plannedAmount, currency, alertThresholdPct, category: {…} }`
- **Notas:** el presupuesto debe pertenecer al usuario y la categoría debe ser suya o de sistema (`isSystem`) → **no hay escritura cruzada entre usuarios**. **Incremento B (implementado 16-dic-2026):** «de sistema» es estricto — solo `userId: null` **Y** `isSystem: true` (una `isSystem: true` privada de otro usuario **no** autoriza); y `POST /api/budgets` valida su lote de items igual que aquí (`422 invalid_category`, lote sin escrituras) — `docs/specs/security-hardening.md`. Esta skill nació del bug cerrado en 10-U0: el store faktaba la partida con un id `temp_…` y nunca persistía, así que se perdía al recargar. Ruta **interna** (sesión NextAuth), no v1 pública. **Ola 3 · F2 (implementada 26-dic-2026):** la partida tiene moneda propia (`currency`, def `USD` — columna del schema desde la Fase 0, `SDD.md` §4.4); el servicio la valida con el guard canónico (`422 invalid_currency`, 0 escrituras) y la proyecta en el wire interno. El wire v1 **no** se toca (contrato congelado).
- **Errores:** `401 unauthorized` (sin sesión) · `404 not_found` (presupuesto inexistente o de otro usuario) · `422 invalid_category` (categoría inexistente o de otro usuario) · `422 invalid_amount` (no finito o < 0) · `422 invalid_currency` (moneda fuera del enum cerrado).
- **Estado MCP:** 🔧 extraer (servicio ya separado; falta exponerla como tool).
- **Verificación:** `src/lib/services/__tests__/budgets-service.db.test.ts` (moneda válida persistida; moneda inválida → `invalid_currency`, 0 escrituras) · manual en la UI (Presupuestos → añadir partida a un presupuesto existente → recargar → persiste).
- **Spec:** `docs/specs/budgets.md`

### `update_budget_item`
- **Descripción:** Edita el monto planificado y/o el umbral de alerta de una partida existente.
- **Ubicación Backend:** `src/app/api/budgets/[budgetId]/items/[itemId]/route.ts` + `updateBudgetItemForUser()` en `src/lib/services/budgets-service.ts`.
- **Entrada:** `{ plannedAmount?: number, alertThresholdPct?: number (1..100), currency?: "USD"|"DOP"|"EUR"|"USDT"|"BTC" }` — ausente = no tocar.
- **Salida:** `200 { …partida (incluye `currency`)… }`
- **Notas:** el presupuesto y la partida deben pertenecer al usuario (ownership primero); `plannedAmount` se valida (finito y ≥ 0) para **no escribir `NaN`**; el umbral se acota a 1..100. Ruta **interna** (sesión NextAuth). **Ola 3 · F2 (implementada 26-dic-2026):** edición de la moneda de la partida (`currency?` — enum cerrado con guard canónico; `docs/specs/budgets.md` §6 regla 9). El wire v1 no se toca.
- **Errores:** `401 unauthorized` (sin sesión) · `404 not_found` (presupuesto o partida inexistente o ajena) · `422 invalid_amount` (no finito o < 0) · `422 invalid_currency` (moneda fuera del enum cerrado).
- **Estado MCP:** 🔧 extraer (servicio ya separado: `updateBudgetItemForUser()`; falta exponerla como tool).
- **Verificación:** `src/lib/services/__tests__/budgets-service.db.test.ts` (ownership → `not_found`; `plannedAmount` inválido → `invalid_amount`, 0 escrituras; `currency` inválida → `invalid_currency`, 0 escrituras).
- **Spec:** `docs/specs/budgets.md`

### `delete_budget_item`
- **Descripción:** Elimina una partida de un presupuesto propio y devuelve el snapshot que permite restaurarla con su ID original.
- **Ubicación Backend:** `src/app/api/budgets/[budgetId]/items/[itemId]/route.ts` + `deleteBudgetItemForUser()` en `src/lib/services/budgets-service.ts`.
- **Entrada:** `{ userId, budgetId, itemId }` (los ids viajan en la URL).
- **Salida:** `200 { success: true, deleted: {…snapshot…}, undoReceipt: "…" }` — el snapshot incluye `currency` desde la Ola 3 · F2.
- **Notas:** la partida se borra; las transacciones de la categoría **no** se tocan (la categoría es un eje de clasificación, no un asiento). El DELETE **emite recibo HMAC de undo** (ver `docs/specs/undo.md`). Ruta **interna** (sesión NextAuth). **Ola 3 · F2:** `BudgetItemUndoSnapshot` ganó `currency` ⇒ el hash del recibo cambia de shape (los recibos de partida en vuelo desde un deploy anterior fallan — ventana de 10 s; documentado en `docs/specs/undo.md`).
- **Errores:** `401 unauthorized` (sin sesión) · `404 not_found` (presupuesto o partida inexistente o ajena).
- **Estado MCP:** 🔧 extraer (servicio ya separado: `deleteBudgetItemForUser()`; falta exponerla como tool).
- **Verificación:** `src/lib/services/__tests__/budgets-service.db.test.ts` (el snapshot incluye `currency`) · `src/lib/services/__tests__/undo-service.test.ts` (restore con `currency`; 0 escrituras en caminos de error) · manual en la UI + harness.
- **Spec:** `docs/specs/budgets.md` · `docs/specs/undo.md`

### `recurring_transactions`
- **Descripción:** Administra reglas de transacciones recurrentes (suscripciones, salarios, arriendos) y materializa sus vencimientos como asientos reales de forma idempotente (motor perezoso, sin cron).
- **Ubicación Backend:** servicio `src/lib/services/recurring-service.ts` (`listRecurringForUser` / `createRecurringForUser` / `updateRecurringForUser` / `deleteRecurringForUser` / `runDueRecurringForUser`) + motor PURO `src/lib/finzen/recurring.ts` (`nextOccurrence` / `dueDates` / `hasMoreDueDates` / guards) + rutas internas `src/app/api/recurring/` (`route.ts` GET/POST, `[id]/route.ts` PATCH/DELETE, `run-due/route.ts` POST). Modelos `RecurringRule`/`RecurringRun` en `prisma/schema.prisma` (Fase 0 — SDD.md §4.4). Los asientos los escribe el executor compartido `src/lib/services/transactions-service.ts` (`recordTransactionForUser` expense/income + `recordTransferForUser` aditivo para transfer).
- **Entrada:** `POST /api/recurring` `{ name, type: "income"|"expense"|"transfer", amount (> 0), currency? (def "USD"), categoryId?, fromAccountId?, toAccountId?, description?, frequency: "weekly"|"biweekly"|"monthly"|"quarterly"|"yearly", anchorDate: "YYYY-MM-DD", endDate? }`. `PATCH /api/recurring/[id]` = campos anteriores opcionales + `status: "active"|"paused"` (ausente = no tocar; reanudar conserva `nextRunAt`; cambiar ancla/frecuencia lo recalcula "de hoy en adelante"). El motor (`POST /api/recurring/run-due`) no tiene entrada de usuario (se dispara solo en `loadData` + botón explícito).
- **Salida:** regla = fila plana `RecurringRuleDto` (las referencias viajan como ids; la UI resuelve nombres desde el store). `GET` = array plano. `run-due` = resumen `{ success, created, skipped, rulesProcessed, capped }`. Cada vencimiento queda como `RecurringRun` `created` (+`transactionId` del asiento del executor) o `skipped` (+`reason` saneado).
- **Notas:** **Implementada (Fase 6, 30-dic-2026).** Doble entrada por construcción (el executor manda: gasto real→`x_<cat>`, ingreso `x_<cat>`→real, transfer real↔real). Idempotencia por `@@unique([ruleId, scheduledFor])` con **reclamo atómico dentro de la tx** que materializa (patrón dedup Telegram; `P2002` ⇒ `duplicate`). Motor **perezoso** con catch-up acotado (`DEFAULT_CATCH_UP_CAP = 24`; el excedente se retoma, no se consume — `capped` en el resumen). Borrar una regla NO borra las transacciones ya materializadas (cascade solo de `runs`). Referencias validadas ANTES de escribir (0 escrituras en error). `fxRateUsd` lo stampea el executor (la escritura nunca fetchea). **Sin superficie v1/MCP** (Q-OLA3-REC-3).
- **Errores:** `401 unauthorized` (ruta) · `404 not_found` (regla ajena/inexistente) · `422 invalid_payload` (name/status/body) · `422 invalid_amount` · `422 invalid_currency` · `422 invalid_type` (`adjustment` no es recurrencia) · `422 invalid_frequency` · `422 invalid_date` (`endDate < anchorDate`) · `422 invalid_category` · `422 account_not_found`. Razones de run `skipped`: `account_not_found` / `category_not_found` / `internal_error` (tabla completa en spec §4).
- **Estado MCP:** ✅ interno — fuera de la biyección R11 (no es tool MCP; superficie interna como el piloto Telegram). La biyección R11 del MCP (hoy **16↔16** tras la Vía 1) queda intacta.
- **Verificación:** `src/lib/finzen/__tests__/recurring.test.ts` (motor puro: clamps de fin de mes, 29-feb, catch-up, guards) · `src/lib/services/__tests__/recurring-service.db.test.ts` (idempotencia, skipped con 0 escrituras, CRUD ownership + referencias, doble entrada, DELETE cascade) · `src/lib/services/__tests__/recurring-routes.db.test.ts` (rutas: 401/status/envelope) · migración Fase 0 ejecutada contra Turso (26-dic-2026) · `bun run verify`.
- **Spec:** `docs/specs/recurring.md`

## 3. Resolución y Helpers

### `resolve_category`
- **Descripción:** Mapea el texto ingresado por el usuario a una categoría existente (español e inglés) o la crea si no existe.
- **Ubicación Backend:** `resolveCategoryByName()` en `src/lib/finzen/v1-helpers.ts`.
- **Entrada:** `{ userId: string, category?: string, direction: "expense"|"income" }`
- **Salida:** `{ id: string | null, created: boolean, name: string | null }`
- **Notas:** 1) match exacto `name` → 2) exacto `nameEs` → 3) contains case-insensitive (`LIKE` crudo, compatible SQLite) → 4) autocreación user-scoped con el `direction` dado. `category` vacía es válida (→ `id: null`). **Color:** la autocreación deja `color = null` (el color no es parte del contrato v1) → la vista resuelve el token de fallback `cat-12` (ver `normalize_category_color`).
- **Errores:** ninguno — es una función de servicio que devuelve `id: null` cuando no hay categoría (el llamador decide).
- **Estado MCP:** ✅ lista.
- **Verificación:** cubierta por los E2E de `record_expense` / `record_income` (autocreación con categoría nueva ✓) · `src/lib/services/__tests__/transactions-service.db.test.ts`.
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md`

### `normalize_category_color`
- **Descripción:** Convierte cualquier valor de color de categoría (HEX heredado, clave `cat-N`, vacío o inválido) a una **clave de token** válida `cat-1..cat-12`, con fallback determinista.
- **Ubicación Backend:** `src/lib/finzen/category-color.ts` (`normalizeCategoryColor`, `isCategoryColorKey`, `categoryColorVar`, `categoryColorSoft`, `categoryColorCss`) + `src/lib/services/categories-service.ts` (`createCategoryForUser` / `updateCategoryForUser`, que normalizan al escribir).
- **Entrada:** `{ color?: string | null }`
- **Salida:** `{ key: "cat-1".."cat-12", css: "var(--cat-N)", soft: "color-mix(in oklab, var(--cat-N) 15%, transparent)" }`
- **Notas:** clave `cat-N` válida → se respeta · HEX (`#RGB`/`#RRGGBB`) → **vecino más cercano en OKLab** (sRGB→lineal→OKLab, ΔE euclídeo; empate → índice menor) · vacío/ilegible → `cat-12` (fallback). El render **nunca** emite un HEX crudo: el CSS se resuelve siempre a `var(--cat-N)`. `POST /api/restore` preserva el `color` tal cual (fidelidad de respaldo) → acepta HEX y claves sin transformar; el runtime los normaliza al pintar.
- **Errores:** ninguno — es una función pura y total (nunca crashea).
- **Estado MCP:** ✅ lista (función pura, sin dependencias de BD).
- **Verificación:** test unitario Vitest del mapeo (vecino OKLab) en `src/lib/finzen/__tests__/category-color.test.ts` (10-U4) + E2E: `POST /api/categories` con `color: "#059669"` persiste `cat-1`; con `color: "basura"` persiste `cat-12`.
- **Spec:** `docs/specs/accounts-categories.md`

### `resolve_account`
- **Descripción:** Resuelve una cuenta por ID (cuid) o por nombre (exacto → case-insensitive → contains).
- **Ubicación Backend:** `resolveAccount()` y `resolveAccountFromPayload()` en `src/lib/finzen/v1-helpers.ts`.
- **Entrada:** `{ userId: string, payload: { account_id? | accountId? | account? } }`
- **Salida:** `{ account: { id, name, currency, accountType, subType } | null, source: "account_id" | "account" | null }`
- **Notas:** la prioridad es `account_id` > `accountId` > `account` (nombre). Una cuenta explícita que **no existe** NO hace fallback silencioso: el llamador responde `account_not_found`.
- **Errores:** ninguno — devuelve `account: null`; el código de error lo decide el servicio que la invoca.
- **Estado MCP:** ✅ lista.
- **Verificación:** E2E fase 7.9 (`account_id` respetado + `account_source` en respuesta ✓) · `src/lib/services/__tests__/transactions-service.db.test.ts`.
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md`

### `get_default_account`
- **Descripción:** Cuenta por defecto para débito/crédito cuando el payload externo no especifica una.
- **Ubicación Backend:** `getDefaultExpenseAccount()` en `src/lib/finzen/v1-helpers.ts`.
- **Entrada:** `{ userId: string, preferredCurrency?: string (def "DOP") }`
- **Salida:** `{ id, name, currency, subType } | null` (null si el usuario no tiene cuentas).
- **Notas:** **Prioridad:** asset en la moneda preferida → asset cualquiera → cualquier cuenta. El hecho de que la cuenta por defecto se use se refleja en `account_source: "default"` de la respuesta v1.
- **Errores:** ninguno — devuelve `null` si el usuario no tiene ninguna cuenta (el servicio responde `account_not_found`).
- **Estado MCP:** ✅ lista.
- **Verificación:** E2E fases 7.5–7.9 ✓ · `src/lib/services/__tests__/transactions-service.db.test.ts`.
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/accounts-categories.md`

### `get_fx_rates`
- **Descripción:** Obtiene las tasas de cambio vigentes entre `USD|DOP|EUR|USDT|BTC` (unidades por 1 USD) desde la caché en BD, con renovación desde el proveedor externo solo si la caché del día no existe.
- **Ubicación Backend:** `src/lib/services/fx-service.ts` (servicio con caché en BD) + `src/lib/services/fx-providers.ts` (parsers + fetch con timeout) + `src/app/api/fx/rates/route.ts` (endpoint interno) + **tool MCP** `get_fx_rates` (Vía 1 · Ola 3, `src/lib/mcp/tools.ts`); la persistencia vive en `prisma/schema.prisma` (tabla `FxRateSnapshot`, Fase 0 — SDD.md §4.4).
- **Entrada:** tool MCP `{}` (sin parámetros; las tasas son globales y la identidad/permiso `read` salen de la `ApiKey`). La ruta interna de sesión usa `{ userId: string }` vía `getSessionUserId`.
- **Salida:** `{ rates: Record<CurrencyCode, number>, fetchedAt: string, source: "er_api"|"coingecko"|"static", stale: boolean }` — best-effort: un proveedor caído degrada `source`/`stale`, nunca responde 5xx.
- **Notas:** **Ola 3 · Fase 1 implementada** (26-dic-2026): caché **en BD, nunca en memoria** (serverless: las lambdas no la comparten); 1 snapshot por fecha UTC (TTL 12h); la **escritura de transacciones nunca fetchea** (lee caché o deja `Transaction.fxRateUsd` null); proveedores ER API (fiat) + CoinGecko (BTC) sin API key; lectura interna de sesión y ahora **tool MCP** (Vía 1 · Ola 3) — **sin superficie v1** (el MCP vive fuera de `/api/v1/**`, así que el contrato v1 no se toca; Nota Ola 3 de `docs/specs/api-v1.md`). Estado MCP `🚀 expuesta`: el servicio reutilizable con tasas en vivo ahora se invoca también como tool MCP.
- **Errores:** `401 unauthorized` (sin sesión). Sin `fx_unavailable` — la lectura es best-effort por diseño.
- **Estado MCP:** 🚀 expuesta como tool MCP (tool: `get_fx_rates`) — Vía 1 · Ola 3 (las tasas en vivo vía proveedores + caché en BD se implementaron en Ola 3 · Fase 1).
- **Verificación:** `src/lib/services/__tests__/fx-providers.test.ts` (parsers) + `fx-service.db.test.ts` (TTL, stale, fallback, fetch spy) + `transactions-service.db.test.ts` (stamp `fxRateUsd`, shape v1 intacto). `bun run verify` EXIT 0 (1243/1243 tests).
- **Spec:** `docs/specs/fx-rates.md`

### `convert_currency`
- **Descripción:** Convierte montos entre `USD|DOP|EUR|USDT|BTC` y formatea dinero por locale.
- **Ubicación Backend:** `convertAmount()` y `formatMoney()` en `src/lib/finzen/currency.ts` (`FX_RATES` estáticas en el mismo fichero).
- **Entrada:** `{ amount: number, from: CurrencyCode, to: CurrencyCode }` (+ `locale` para `formatMoney`).
- **Salida:** `number` (convertido) · `string` (formateado).
- **Notas:** **Ola 3 (spec-first 26-dic-2026):** las tasas pasan a ser **en vivo** vía fx-service (caché `FxRateSnapshot` en BD; proveedores ER API / CoinGecko) y cada transacción guarda su `fxRateUsd` (tasa al momento del asiento — reportes históricos con tasa guardada, valuaciones corrientes con tasa vigente). `convertAmount` gana un parámetro **opcional** `rates?` (aditivo: sin él, fallback a `FX_RATES` — comportamiento de hoy byte-idéntico); `FX_RATES` queda como fallback offline. La moneda es un enum cerrado con guard canónico en `src/lib/finzen/domain.ts` (re-exportado por `currency.ts`). El Estado MCP pasa de `🌐` a `✅ lista` según el plan de la Ola 3 (la conversión pura ya es función de servidor reutilizable; las tasas en vivo llegan con la implementación — spec `docs/specs/fx-rates.md`).
- **Errores:** ninguno — función pura y total; una moneda no canónica se evita por el guard (`isCurrencyCode`).
- **Estado MCP:** ✅ lista (Ola 3: tasas en vivo vía fx-service + `fxRateUsd` por transacción; `FX_RATES` estáticas como fallback — la deuda `MEMORY.md` §5.2 se cierra al implementarse).
- **Verificación:** test unitario Vitest (función pura) en `src/lib/finzen/__tests__/currency.test.ts` (10-U4) · *(propuesto Ola 3)* conversión con tasas inyectadas vs fallback (spec `docs/specs/fx-rates.md` §8).
- **Spec:** `docs/specs/fx-rates.md` · `docs/specs/client-data-model.md`

## 4. Ingesta de Datos

### `parse_receipt`
- **Descripción:** Extrae merchant, fecha, total y moneda de la foto de un recibo mediante OCR local y propone una transacción.
- **Ubicación Backend:** `src/lib/finzen/ocr.ts` (`runOCR`, `parseReceiptText`, `scanReceipt`) + `src/components/finzen/ocr-flow.tsx`.
- **Entrada:** `File` (imagen del recibo) + `locale: "es"|"en"`.
- **Salida:** `{ merchant?, date?, total?, currency?, rawText, confidence }`.
- **Notas:** el OCR corre **en el navegador** (tesseract.js, `spa+eng`): no hay endpoint de servidor. La confianza baja obliga a revisión manual antes de crear la transacción.
- **Errores:** ninguno — el OCR no lanza: devuelve `rawText` y `confidence` y la UI decide.
- **Estado MCP:** 🔄 migrar a servidor (tesseract.js hoy en navegador, `spa+eng`).
- **Verificación:** manual en la UI (Importar → recibo → revisar los campos extraídos).
- **Spec:** *(pendiente)* — la spec de ingesta está declarada como pendiente en `SDD.md` §8.2.

### `import_csv`
- **Descripción:** Importa un CSV de banco como transacción (parsing + escritura idempotente por id).
- **Ubicación Backend:** `src/lib/finzen/csv.ts` (`parseCSVLine`) + `src/components/finzen/import-view.tsx` → `POST /api/restore` + `restoreForUser()` en `src/lib/services/restore-service.ts`.
- **Entrada:** `File` (CSV) → `{ transactions, accounts }` (el `POST /api/restore` fuerza el `userId` de la sesión y salta los ids existentes).
- **Salida:** `{ restoredAccounts, restoredTransactions }` (conteo de lo importado).
- **Notas:** el parsing ocurre **en el cliente** (`FileReader`); el servidor solo persiste. La importación preserva `id`, `tags` e `importSource` **verbatim** (los usa el undo de lote). **Incremento B (implementado 16-dic-2026):** el restore que la persiste omite las filas cross-tenant — `docs/specs/security-hardening.md`.
- **Errores:** `401 unauthorized` (sin sesión) · `400 invalid_payload` (el restore rechaza un payload inválido).
- **Estado MCP:** 🔄 migrar a servidor (parsing hoy con `FileReader` en cliente).
- **Verificación:** `src/lib/services/__tests__/restore-service.db.test.ts` · manual en la UI (Importar → CSV → confirmar).
- **Spec:** *(pendiente)* — la spec de ingesta está declarada como pendiente en `SDD.md` §8.2.

### `import_bank_statement`
- **Descripción:** Importa un estado de cuenta (CSV de banco u OFX/QFX) con autodetección de banco, mapeo de columnas y deduplicación.
- **Ubicación Backend:** `src/lib/finzen/ofx.ts` (`parseOfxStatement`) + `src/lib/finzen/bank-presets.ts` (presets BPD/Banreservas/BHD/APAP/genérico + `parseBankAmount`) + `src/components/finzen/bank-import-flow.tsx`.
- **Entrada:** estado de cuenta CSV u OFX/QFX (texto) → `{ transactions: [{ date, amount, description, type, fitid? }] }`.
- **Salida:** wizard con preview, dedup `date|amount|desc|account` y commit con `importSource: 'bank'`.
- **Notas:** el parsing y el preset de banco viven **en el cliente**; el commit usa `POST /api/restore`. El lote importado es **reversible** (undo de lote con recibo HMAC). **Incremento B (implementado 16-dic-2026):** el restore que lo persiste omite las filas cross-tenant — `docs/specs/security-hardening.md`.
- **Errores:** `401 unauthorized` (sin sesión) · `400 invalid_payload` (el restore rechaza un payload inválido).
- **Estado MCP:** 🔄 migrar a servidor (parsing hoy en cliente).
- **Verificación:** manual en la UI (Importar → estado de cuenta → preview → commit).
- **Spec:** *(pendiente)* — la spec de ingesta está declarada como pendiente en `SDD.md` §8.2.

### `backup_restore`
- **Descripción:** Restaura un respaldo completo (transacciones y cuentas) preservando los ids originales.
- **Ubicación Backend:** `src/app/api/restore/route.ts` + `restoreForUser()` en `src/lib/services/restore-service.ts`.
- **Entrada:** `{ transactions, accounts }` (el `userId` se fuerza al de la sesión; los ids existentes se saltan).
- **Salida:** `{ restoredAccounts, restoredTransactions }`.
- **Notas:** la restauración es **idempotente** (salta los ids existentes) y **preserva** `id`, `tags` e `importSource` verbatim: el color de una categoría se conserva tal cual (HEX incluido) ⇒ el runtime lo normaliza al pintar. **Incremento B (implementado 16-dic-2026):** una transacción del respaldo que referencie cuenta/categoría de **otro usuario** se **omite** (cross-tenant), conservando shape, conteo e idempotencia — `docs/specs/security-hardening.md`.
- **Errores:** `401 unauthorized` (sin sesión) · `400 invalid_payload` (payload mínimo incompleto).
- **Estado MCP:** 🔧 extraer (servicio ya separado; falta exponerla como tool).
- **Verificación:** `src/lib/services/__tests__/restore-service.db.test.ts` · E2E de la Fase 1 (importación masiva).
- **Spec:** *(pendiente)* — la spec de ingesta está declarada como pendiente en `SDD.md` §8.2.

### `create_category`
- **Descripción:** Crea una categoría propia del usuario para clasificar gastos e ingresos, normalizando el color a una clave de token (`cat-1..cat-12`).
- **Ubicación Backend:** `src/app/api/v1/categories/route.ts` (`POST`) + `createCategoryForUser()` en `src/lib/services/categories-service.ts`.
- **Entrada:** `{ name: string (requerido), nameEs?: string, nameEn?: string, icon?: string, color?: string (clave `cat-N` o HEX heredado, opcional), direction?: string (defecto `expense`, sin validación estricta) }` — el `userId` sale de la API key, nunca del body.
- **Salida:** `201 { success: true, category: { id, name, nameEs, nameEn, icon, color, direction, isSystem } }`.
- **Notas:** `color` acepta claves `cat-N` y HEX heredados; se normaliza a token vía `normalizeCategoryColor` (fallback `cat-12` si está vacío o es basura). `direction` por defecto `expense`, acepta cualquier string (sin código `invalid_direction`). `name` requerido: si falta → `422 name_required` con **0 escrituras en BD**. No se expone como tool MCP (fuera de superficie MCP por decisión de diseño).
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `422 invalid_json` · `422 name_required` · `429 rate_limited`.
- **Estado MCP:** ✅ lista.
- **Verificación:** `src/lib/services/__tests__/v1-endpoints.db.test.ts` (BD temporal) · manual con `curl POST /api/v1/categories`.
- **Spec:** `docs/specs/accounts-categories.md` · `docs/specs/api-v1.md`

### `telegram_link_connection`
- **Descripción:** Vincula el DM de Telegram del dueño con su cuenta Shikin mediante un código de un solo uso, y lo revoca desde Ajustes.
- **Ubicación Backend:** `src/lib/services/telegram-connection-service.ts` + rutas `src/app/api/telegram/{connection,link-code}/route.ts` + `src/components/finzen/telegram-manager.tsx` (+ `src/lib/telegram/security.ts` y `ui-state.ts`). Detalle y contratos: docs/specs/telegram-agent.md.
- **Entrada:** `{}` en GET/POST/DELETE — el `userId` sale de la sesión interna; el vínculo se completa con `/start <código>` desde el webhook.
- **Salida:** `GET` → `200 { success, connection: null | { externalIdSuffix, status, linkedAt, revokedAt, botConfigured, enabled } }` · `POST` → `201 { success, linkCode: { code, expiresAt, ttlSeconds: 600, botUsername, deepLink } }` — el código crudo se muestra **una sola vez** · `DELETE` → `200 { success, revoked: true }`.
- **Notas:** el código se guarda **solo como hash SHA-256**, TTL 10 min, **un solo uso**, revocable; el chatId debe estar además en la **allowlist** de servidor; máx. una conexión activa por usuario y un chatId vinculado a una conexión; revocar invalida códigos pendientes y cancela drafts pendientes; **sin metadata sensible** en respuestas ni logs (el identificador externo sale solo como sufijo enmascarado).
- **Errores:** `401 unauthorized` · `409 telegram_already_linked` · `404 connection_not_found` · in-band `invalid_link_code`, `link_code_expired`, `telegram_not_linked`.
- **Estado MCP:** 🧪 piloto interno — no MCP: sesión interna del dueño + webhook propio; fuera de la biyección R11.
- **Verificación:** `src/lib/services/__tests__/telegram-connection-{service,routes}.db.test.ts` + `src/lib/telegram/__tests__/{security,telegram-ui-state}.test.ts` + `src/lib/finzen/__tests__/telegram-manager-contract.test.ts`; criterios manuales 1 y 5 de `docs/specs/telegram-agent.md` §8 pendientes con bot de prueba.
- **Spec:** `docs/specs/telegram-agent.md`

### `telegram_transaction_draft`
- **Descripción:** Convierte un mensaje de texto de Telegram en un borrador de gasto/ingreso propuesto por el LLM y validado de forma determinista, sin escribir nada.
- **Ubicación Backend:** `src/lib/services/telegram-draft-service.ts` + `telegram-update-service.ts` + `telegram-webhook-service.ts`, contratos/clientes en `src/lib/telegram/{contracts,clients,draft-contract,security}.ts` y webhook en `src/app/api/telegram/webhook/route.ts`. Contratos y shapes: docs/specs/telegram-agent.md.
- **Entrada:** update de Telegram con `message.text` ≤ 500 caracteres de un chat allowlisted y vinculado; una operación por mensaje; monedas DOP/USD.
- **Salida:** preview in-band del bot con el `DraftProposal` validado — `{ direction, amount, currency, accountId, category existing|create, occurredOn, description }` — y botones Confirmar/Cancelar; persiste un `TelegramDraft` pendiente 15 min. **No crea Transaction ni Category.**
- **Notas:** runtime LLM **OpenAI-compatible por server env** — `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` — con `fetch` + `zod`, **cero dependencias nuevas**; máx. **3 rondas / 12 s**; solo tools read-only `list_accounts`, `list_categories` y `propose_transaction_draft` — tool desconocida o de escritura prohibida; el prompt se trata como **datos**; validación **determinista** — el texto del modelo nunca es confianza; **sin confidence inventada**; dedup por `update_id`; sin fotos/audio; sin transferencias, borrados, ediciones, cuentas ni consultas; sin WhatsApp.
- **Errores:** `413 payload_too_large` · `400 invalid_json` · `401 unauthorized` · `429 rate_limited` · `503 rate_limit_unavailable` · in-band `unsupported_content`, `text_too_long`, `multiple_operations`, `invalid_direction`, `invalid_amount`, `invalid_currency`, `account_not_found`, `category_not_found`, `invalid_date`, `invalid_description`, `llm_not_configured`, `llm_unavailable`, `llm_timeout`, `llm_invalid_tool`.
- **Estado MCP:** 🧪 piloto interno — no MCP: webhook propio del bot; fuera de la biyección R11.
- **Verificación:** `src/lib/telegram/__tests__/{contracts,clients,draft-contract}.test.ts`, `src/lib/services/__tests__/{telegram-update-service,telegram-draft-service,telegram-webhook-flow,telegram-webhook-route}.db.test.ts`; criterios manuales 2, 3, 4 y 6 de `docs/specs/telegram-agent.md` §8 pendientes con bot de prueba.
- **Spec:** `docs/specs/telegram-agent.md`

### `telegram_transaction_confirmation`
- **Descripción:** Confirma un borrador pendiente desde el callback del bot y crea exactamente una transacción de doble entrada vía el executor compartido de v1.
- **Ubicación Backend:** `src/lib/services/telegram-confirmation-service.ts` sobre el executor extendido de `src/lib/services/transactions-service.ts`; callback/orquestación en `src/app/api/telegram/webhook/route.ts` + `telegram-webhook-service.ts`. Contratos: docs/specs/telegram-agent.md.
- **Entrada:** callback `draft:<draftId>` con su `callbackId`; el `userId` sale de la conexión, **nunca** del payload.
- **Salida:** `TelegramDraft` en `confirmed` + la única `Transaction` con `tags: 'telegram'` e `importSource: 'telegram'` — mismo shape público del executor de v1; respuesta in-band del bot.
- **Notas:** confirmación **atómica en una transacción de Prisma** — reclamo condicional del draft, referencias resueltas con el client tx, creación de la única transacción real ↔ `x_<categoryId>`, marcado final de draft/update; **rollback completo si falla — cero escrituras en el camino de error**; dedup por `callbackId`; **concurrentes no duplican**; el preview nunca creó Transaction ni Category. El executor se extiende con options **aditivas** — `client`/`metadata`/`resolved` — con defaults **byte-idénticos** para v1 — `api_v1` — sin tocar v1/agent/mcp/auth.
- **Errores:** in-band `draft_not_found`, `draft_expired`, `draft_already_used`, `account_not_found`, `category_not_found`, `internal_error`.
- **Estado MCP:** 🧪 piloto interno — no MCP: las 16 tools del MCP quedan intactas y fuera de superficie.
- **Verificación:** `src/lib/services/__tests__/telegram-confirmation-service.db.test.ts` + `telegram-executor.db.test.ts` + flujo del webhook; criterios manuales 2 y 3 de `docs/specs/telegram-agent.md` §8 pendientes con bot de prueba.
- **Spec:** `docs/specs/telegram-agent.md`

## 5. Operación (`scripts/`, ESM + Bun)

### `gen_api_key`
- **Descripción:** Crea una API key contra Turso/prod (o local) e imprime la clave cruda **una sola vez** para usarla en `curl`.
- **Ubicación Backend:** `scripts/gen-turso-api-key.js` · `scripts/gen-readonly-key.js` · `scripts/gen-test-apikey.js`.
- **Entrada:** argumentos de línea de comandos (usuario, permisos, expiración).
- **Salida:** la clave cruda `fz_...` (una vez) + su `keyPrefix` (lo que se muestra después).
- **Notas:** en la BD solo se guarda el **hash SHA-256** de la key; la clave cruda **nunca** se loguea ni se persiste. Los scripts son **ESM** (nunca `require()`).
- **Errores:** ninguno — el script aborta con un mensaje en stderr si falta `DATABASE_URL` o el usuario.
- **Estado MCP:** 🔧 extraer (operación de consola; sin tool).
- **Verificación:** manual (crear una key y usarla en `curl /api/v1/net-worth`).
- **Spec:** *(pendiente)* — la spec de operaciones está declarada como pendiente en `SDD.md` §8.2.

### `migrate_sqlite_turso`
- **Descripción:** Migra los datos del SQLite local al Turso de producción.
- **Ubicación Backend:** `scripts/migrate-sqlite-to-turso.js`.
- **Entrada:** las variables de entorno de Turso (`DATABASE_URL`, `TURSO_AUTH_TOKEN`).
- **Salida:** la base de Turso poblada (tablas y filas migradas).
- **Notas:** operación **destructiva** sobre el destino: nunca se ejecuta "para probar" contra producción sin el flag explícito. El schema se aplica antes de migrar.
- **Errores:** ninguno — el script aborta con un mensaje en stderr si faltan credenciales.
- **Estado MCP:** 🔧 extraer (operación de consola; sin tool).
- **Verificación:** manual (ejecución controlada en el sandbox).
- **Spec:** *(pendiente)* — la spec de operaciones está declarada como pendiente en `SDD.md` §8.2.

### `reset_password`
- **Descripción:** Restablece la contraseña de un usuario (hash bcrypt nuevo).
- **Ubicación Backend:** `scripts/reset-password.js`.
- **Entrada:** argumentos de línea de comandos (email + nueva contraseña).
- **Salida:** la contraseña actualizada (confirmación por consola).
- **Notas:** el hash nuevo se genera con bcrypt en el servidor; la contraseña **en claro** solo existe en el argumento de línea de comandos (no se loguea ni se guarda).
- **Errores:** ninguno — el script aborta con un mensaje en stderr si el usuario no existe.
- **Estado MCP:** 🔧 extraer (operación de consola; sin tool).
- **Verificación:** manual (reset + login).
- **Spec:** *(pendiente)* — la spec de operaciones está declarada como pendiente en `SDD.md` §8.2.

### `check_db`
- **Descripción:** Inspecciona la base de datos (conteos, salud, esquema) sin modificarla.
- **Ubicación Backend:** `scripts/check-db.js` · `scripts/check-db-stats.js` · `scripts/check-db-2.js` · `scripts/check-db-3.js`.
- **Entrada:** variables de entorno de la BD (`DATABASE_URL`).
- **Salida:** un informe por consola (conteos por tabla, claves activas, buckets de rate limit).
- **Notas:** **solo lectura**: nunca escribe en la BD. En producción la URL real la construye el adapter libSQL (`src/lib/db.ts`), no el placeholder del schema.
- **Errores:** ninguno — el script aborta con un mensaje en stderr si no puede conectar.
- **Estado MCP:** 🔧 extraer (operación de consola; sin tool).
- **Verificación:** manual (salida por consola).
- **Spec:** *(pendiente)* — la spec de operaciones está declarada como pendiente en `SDD.md` §8.2.

### `cleanup_test_data`
- **Descripción:** Limpia los datos y las keys de prueba del entorno (sandbox).
- **Ubicación Backend:** `scripts/cleanup-test-data.js` · `scripts/cleanup-test-keys.js`.
- **Entrada:** argumentos de línea de comandos (usuario/keys objetivo).
- **Salida:** el entorno limpio (confirmación por consola).
- **Notas:** operación **destructiva**: solo sobre datos de prueba. Los scripts son **ESM**.
- **Errores:** ninguno — el script aborta con un mensaje en stderr si no puede conectar.
- **Estado MCP:** 🔧 extraer (operación de consola; sin tool).
- **Verificación:** manual (salida por consola).
- **Spec:** *(pendiente)* — la spec de operaciones está declarada como pendiente en `SDD.md` §8.2.

## 6. Desarrollo (recetas del repo)

### `add_view`
- **Descripción:** Añade una vista nueva al shell (ruta, icono, navegación móvil e i18n).
- **Ubicación Backend:** `src/components/finzen/app-shell.tsx` + `src/lib/finzen/views.ts` (`VIEW_KEYS`) + `src/components/finzen/view-registry.tsx` + `src/components/finzen/bottom-tab-bar.tsx`.
- **Entrada:** un `ViewKey` nuevo (union de `VIEW_KEYS`).
- **Salida:** la vista direccionable en `/?view=<viewKey>` y registrada en la navegación.
- **Notas:** receta de `AGENTS.md` §6: crear `src/components/finzen/<vista>-view.tsx` → **añadir la clave a `VIEW_KEYS`** → registrar el componente en `VIEWS` y el icono/etiqueta en `VIEW_REGISTRY` → `MOBILE_PRIMARY`/`MOBILE_SECONDARY`/`MOBILE_MORE` → claves en `src/lib/finzen/i18n.ts` (es+en). Los mapas son `Record<ViewKey, …>` → `tsc` **falla** si falta una vista (anti-drift).
- **Errores:** ninguno — falla el **type-check** si falta registrar la vista en un mapa.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + abrir `/?view=<key>` en el navegador.
- **Spec:** *(pendiente)* — la spec de navegación está declarada como pendiente en `SDD.md` §8.2.

### `view_deep_link`
- **Descripción:** Hace que cada vista sea direccionable por URL y que el back/forward del navegador funcione.
- **Ubicación Backend:** `src/lib/finzen/views.ts` (`VIEW_KEYS`, `parseViewKey`) + `src/components/finzen/view-route-sync.tsx` (`useSearchParams` **dentro de un `<Suspense>`**) + `src/hooks/use-view-navigation.ts` (`navigate()`).
- **Entrada:** un `ViewKey` (y filtros opcionales de transacciones).
- **Salida:** la URL `/?view=<viewKey>` y el store sincronizado (`activeView`).
- **Notas:** como `/` se **prerenderiza estáticamente**, `useSearchParams()` solo puede usarse dentro de un límite `<Suspense>` (error de build en caso contrario). La canonicalización de `view` **preserva el resto de query params** (filtros).
- **Errores:** ninguno — un `view` ausente o inválido cae a `dashboard` (parseo total).
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + abrir `/?view=<key>` en el navegador.
- **Spec:** *(pendiente)* — la spec de navegación está declarada como pendiente en `SDD.md` §8.2.

### `keyboard_shortcuts`
- **Descripción:** Atajos globales del shell (paleta de comandos, ayuda, salto de vista, nueva transacción).
- **Ubicación Backend:** `src/hooks/use-global-shortcuts.ts` + `src/components/finzen/command-palette.tsx` + `src/components/finzen/shortcuts-dialog.tsx` + `src/lib/finzen/shortcuts.ts`.
- **Entrada:** teclado (`⌘K`/`Ctrl+K`, `?`, `Alt+1..7`, `Alt+N`).
- **Salida:** la acción correspondiente (paleta, diálogo de ayuda, cambio de vista, alta).
- **Notas:** los atajos se ignoran con el foco en un campo editable o con un modal abierto (única excepción: `⌘K`/`Ctrl+K`). La tabla de atajos vive en **una** constante compartida por el handler y el diálogo. **Incremento A:** los overlays mantienen el foco/Radix y el cierre se localiza; labels y selectores accesibles siguen `docs/specs/design-system-i18n.md`.
- **Errores:** ninguno — conflicto de foco no produce error visible.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + recorrido manual por teclado + contratos estáticos de labels/overlay/targets de la spec A.
- **Spec:** `docs/specs/design-system-i18n.md`

### `destructive_undo`
- **Descripción:** Permite deshacer un borrado (10 s) restaurando la fila con su id original, con prueba de propiedad por recibo HMAC.
- **Ubicación Backend:** `src/lib/services/undo-service.ts` + `src/app/api/undo/route.ts` + `src/hooks/use-undo.ts` + `src/lib/services/undo-receipt.ts` (`issueUndoReceipt`, `verifyUndoReceipt`).
- **Entrada:** `{ kind, snapshot, receipt }` (el `userId` sale de la sesión).
- **Salida:** `{ success: true, kind, outcome: "restored"|"already_restored", restoredId }` o `{ success: false, error, message }`.
- **Notas:** snapshot **solo en memoria** (nunca `localStorage`); un solo undo pendiente (no una pila); el recibo ata `userId` + `kind` + `id` + hash del snapshot y se valida **antes de escribir**; las importaciones masivas solo se revierten si ninguna fila cambió; **no** modifica `/api/v1/*`.
- **Errores:** `401 unauthorized` · `400 invalid_undo_payload` · `404 not_found` · `422 invalid_transaction` · `422 invalid_account` · `422 invalid_category` · `422 invalid_budget_item` · `422 undo_batch_too_large` · `409 undo_conflict` · `409 undo_dependency_missing` · `409 undo_batch_conflict` · `500 undo_failed`.
- **Estado MCP:** 🔧 extraer (capacidad de la UI interna; sin tool público).
- **Verificación:** `src/lib/services/__tests__/undo-service.test.ts` · `src/lib/services/__tests__/undo-receipt.test.ts` (0 escrituras en los caminos de error).
- **Spec:** `docs/specs/undo.md`

### `error_boundary`
- **Descripción:** Contiene los errores de render/lifecycle del shell con un fallback i18n y logging saneado.
- **Ubicación Backend:** `src/app/error.tsx` + `src/app/global-error.tsx` + `src/components/finzen/view-error-boundary.tsx` + `src/lib/finzen/error-report.ts`.
- **Entrada:** un error de render (excepción de React).
- **Salida:** la pantalla de fallback con reintento + vuelta al dashboard.
- **Notas:** los errores de **acciones** del usuario (borrar, guardar) se muestran como **toast**, nunca como pantalla completa: los boundaries solo contienen errores de render/lifecycle. El logging es saneado (tipo, digest y stack; nunca datos personales). **Incremento A:** un fallo de `loadData` no es un boundary de render: se representa con `hasLoaded/loadError`, reintento y conservación de datos previos (`docs/specs/design-system-i18n.md`).
- **Errores:** ninguno — el boundary **contiene** el error.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + provocar un error de render en modo desarrollo + transiciones de carga inicial/refresco definidas en la spec A.
- **Spec:** `docs/specs/design-system-i18n.md`

### `shared_rate_limit`
- **Descripción:** Limita las peticiones por API key con un contador **compartido** entre rutas y lambdas (Turso/libSQL), con fallback degradado en memoria.
- **Ubicación Backend:** `src/lib/services/rate-limit.ts` (contratos + `createRateLimiter` + store en memoria) + `src/lib/services/rate-limit-store.ts` (store compartido Turso) + `src/lib/auth/v1-api.ts`.
- **Entrada:** la API key (el cubeto es `key:<sha256>`, **nunca** la key cruda).
- **Salida:** la decisión de la petición (`allow` o `deny` con `retryAfterMs`).
- **Notas:** **nunca** un `Map` en memoria como autoridad (solo como *fallback* degradado). El **mismo scope** lo usan `/api/v1/*` y las legacy `/api/agent/*` ⇒ cambiar de ruta no esquiva el límite. Si el store compartido falla se sigue sirviendo con el contador en memoria y se registra un log saneado (`{ scope, reason, name }`, sin key ni hash); el modo `strict` (`FINZEN_RATE_LIMIT_FAIL_MODE=strict`) existe para la exposición MCP.
- **Errores:** `429 rate_limited` (en la ruta) — el límite no es un error del servicio sino una respuesta HTTP con `Retry-After` + `X-RateLimit-*`.
- **Estado MCP:** 🔧 extraer (infraestructura; sin tool).
- **Verificación:** `src/lib/services/__tests__/rate-limit.test.ts` · `src/lib/services/__tests__/rate-limit-store.db.test.ts` · burst 429 con `scripts/e2e-rate-limit-v1.js` (**requiere una API key FRESCA** por suite: el cubeto es por key con ventana fija anclada al primer hit).
- **Spec:** *(pendiente)* — la spec de rate limit está declarada como pendiente en `SDD.md` §8.2.

### `deprecate_endpoint`
- **Descripción:** Marca una ruta legacy como deprecada (headers `Deprecation`/`Sunset`/`Link` + errores normalizados) sin tocar su shape de éxito.
- **Ubicación Backend:** `src/lib/http/deprecation.ts` (`withLegacyDeprecation`, `legacyDeprecationHeaders`, `LEGACY_API_SUNSET`, `LEGACY_SUCCESSOR`).
- **Entrada:** la respuesta de la ruta legacy + la lista de sucesores v1.
- **Salida:** la misma respuesta **más** `Deprecation: true`, `Sunset: Sun, 14 Feb 2027 00:00:00 GMT` y `Link … rel="successor-version"`.
- **Notas:** los errores se normalizan al shape `{ success:false, error:<snake_case>, message }` **sin tocar el shape de éxito**; la fecha de `Sunset` es una constante compartida y el test de contrato verifica que coincide literalmente con `SDD.md` (anti-drift). **Incremento B (implementado 16-dic-2026):** el `POST /api/agent/transactions` responde `400 invalid_transaction` (código ya existente, headers intactos) también cuando la cuenta/categoría referida es inválida o de otro usuario — `docs/specs/security-hardening.md`.
- **Errores:** ninguno — es un envoltorio de respuesta.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `src/lib/http/__tests__/deprecation.test.ts` · `src/lib/services/__tests__/legacy-contract.test.ts`.
- **Spec:** `docs/specs/legacy-deprecation.md`

### `add_endpoint_interno`
- **Descripción:** Receta para añadir una ruta interna (con sesión de NextAuth) como adaptador delgado.
- **Ubicación Backend:** `src/app/api/transactions/route.ts` (patrón de ruta interna) + `src/lib/auth/session.ts` (`getSessionUserId()`) + `src/lib/auth/auth-options.ts` (`authOptions`).
- **Entrada:** el método HTTP y el body del transporte.
- **Salida:** la respuesta JSON de la ruta (200/201/4xx).
- **Notas:** receta de `AGENTS.md` §6: `getSessionUserId()` (sesión + `ensureDb`) + early return 401 sin `userId` → parseo del transporte → **servicio** con el `userId` de la sesión → status + body. La lógica de negocio **nunca** va en el handler.
- **Errores:** `401 unauthorized` (sin sesión) — los demás códigos los decide el servicio.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + test de la ruta en `src/lib/services/__tests__/`.
- **Spec:** `docs/specs/services.md`

### `add_endpoint_v1`
- **Descripción:** Receta para añadir una ruta pública v1 (con API key) como adaptador delgado.
- **Ubicación Backend:** `src/app/api/v1/**/route.ts` (patrón) + `src/lib/auth/v1-api.ts` (`authenticateV1Request`, `hasPermission`).
- **Entrada:** headers (`X-API-Key` / `Authorization: Bearer`), query params y body JSON.
- **Salida:** `{ success: true, … }` o `{ success: false, error: <snake_case>, message }`.
- **Notas:** los query params **inválidos se rechazan** con `400 <código_snake>` (`invalid_month` para `YYYY-MM`), nunca se ignoran en silencio; los errores usan **solo** códigos ya presentes en el set del contrato v1 (`invalid_month`, `not_found`, `forbidden`) para no romper el lock de `v1-contract.test.ts`; toda ruta v1 nueva **anuncia** su auth, su rate limit (cubeto `key:<sha256>` compartido) y su skill en este catálogo **antes** de codificarse.
- **Errores:** `401 missing_api_key` · `401 invalid_api_key` · `403 forbidden` · `429 rate_limited` — más los códigos de negocio que devuelva el servicio.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + `src/lib/auth/__tests__/v1-contract.test.ts` (lock del contrato).
- **Spec:** `docs/specs/api-v1.md` · `docs/specs/services.md`

### `service_layer`
- **Descripción:** Receta para decidir dónde vive la lógica de negocio (servicio con BD vs. módulo puro) y cómo se preserva el contrato al extraer.
- **Ubicación Backend:** `src/lib/services/` (servicios con BD) + `src/lib/finzen/` (módulos puros) + `docs/specs/services.md`.
- **Entrada:** una regla de negocio nueva o extraída de un handler.
- **Salida:** una función en `src/lib/services/<x>-service.ts` (con `userId` explícito y retorno `{ ok: true, … } | { ok: false, code, message }`) o un módulo **puro** (cero React/Next/Prisma).
- **Notas:** (1) si necesita BD → función en `src/lib/services/` con `userId` explícito y retorno discriminado; (2) si es una regla compartida cliente↔servidor → módulo **puro**; (3) el route handler queda como adaptador delgado (auth → permiso → parseo → servicio → status/body) y **no** contiene reglas; (4) toda extracción es **preservadora de comportamiento** salvo corrección documentada en `SDD.md` §2; (5) el `code` de error siempre snake_case y el body v1 siempre `{ success: false, error, message }`.
- **Errores:** ninguno — es una receta; el `code` de error del servicio sí es snake_case.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + test del servicio afectado (`src/lib/services/__tests__/`).
- **Spec:** `docs/specs/services.md`

### `shared_alerts_engine`
- **Descripción:** Receta para añadir o cambiar una regla de alerta sin duplicar la implementación.
- **Ubicación Backend:** `src/lib/finzen/alerts.ts` (motor puro) + `src/hooks/use-alerts.ts` (cliente) + `src/lib/services/alerts-service.ts` (servidor).
- **Entrada:** una regla nueva (o una modificación de una existente).
- **Salida:** el shape canónico `Alert` + `AlertData` actualizado y la proyección legacy (si aplica).
- **Notas:** (1) edita **solo** el motor; (2) actualiza el shape canónico `Alert` + `AlertData`; (3) si la regla debe aparecer en la legacy, añade su proyección a `toLegacyAlerts()` **sin** cambiar el shape `{ severity, message }`; (4) los ids/títulos/mensajes del cliente son **contrato visible**: no se cambian sin actualizar `src/lib/finzen/__tests__/alerts.test.ts`; (5) `budgetScope` declara la política de periodo (`reference_month` = comportamiento actual del cliente; `budget_period` = `budgetPeriodRange`, usado por los sucesores v1).
- **Errores:** ninguno — el motor es una función total (datos ausentes ⇒ regla no disparada).
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `src/lib/finzen/__tests__/alerts.test.ts` · `src/lib/services/__tests__/alerts-service.db.test.ts`.
- **Spec:** `docs/specs/alerts.md`

### `db_schema_change`
- **Descripción:** Receta para cambiar el schema de Prisma sin romper la frontera cliente↔servidor.
- **Ubicación Backend:** `prisma/schema.prisma` + `src/types/db.ts` (DTOs derivados) + `src/types/db.assert.ts` (aserciones de compilación).
- **Entrada:** el cambio de schema (columna nueva, eliminada o de otro tipo).
- **Salida:** el cliente regenerado + los DTOs derivados actualizados (automáticos) + las listas de claves de los tests al día.
- **Notas:** la frontera de tipos se **deriva** (`Prisma.XGetPayload` + `Jsonify`), no se mantiene a mano ⇒ el drift es imposible por construcción. Orden: schema → `bun run db:generate` → `bun run db:push` (o el script de migración con `--dry-run`) → `src/types/db.assert.ts` verifica el ajuste → tests (`T-DMMF`, `T-DTO-KEYS`).
- **Errores:** ninguno — el **type-check** falla (`TS2344`) si el schema y los DTO divergen, y el test T-DMMF falla si el cliente generado está desfasado.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run db:generate` + `bun run verify`.
- **Spec:** `docs/specs/client-data-model.md`

### `verify_quality`
- **Descripción:** Barrera de calidad obligatoria antes de cerrar cualquier tarea (lint + typecheck + test + build).
- **Ubicación Backend:** `package.json` (scripts `lint`, `typecheck`, `test`, `verify`, `build`) + `vitest.config.mts`.
- **Entrada:** el árbol de trabajo del repo.
- **Salida:** un `bun run verify` en verde (o el detalle exacto del fallo).
- **Notas:** `bun run verify` = **lint + typecheck + test + build**; `bun run test` itera rápido. Los tests **nunca** apuntan a `db/custom.db` ni a Turso: la BD de test es un SQLite temporal que se borra al terminar. No existe cierre con la barrera en rojo. **Dependencias (Incremento B):** `bun audit --production` es la verificación periódica y su matriz viva es `docs/dependency-audit-2026-12-14.md`; bump **selectivo** con `verify` en verde por paso (nunca big bang, nunca `bun audit fix` como política); los avisos no abordables quedan visibles en la matriz. **Incremento A:** además de `verify`, se comprueban transiciones de carga/preferencias, paridad i18n y contratos accesibles de `docs/specs/design-system-i18n.md`; las verificaciones manuales no ejecutadas se declaran pendientes.
- **Errores:** ninguno — el comando falla con el detalle del paso que rompió.
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** es el propio verificador de la receta.
- **Spec:** `docs/specs/design-system-i18n.md`

### `transaction_drilldown`
- **Descripción:** Receta para que todo drill-down (categoría, cuenta, periodo) vaya a `?view=transactions` con filtros en la URL.
- **Ubicación Backend:** `src/lib/finzen/transaction-filters.ts` (parse/serialize puros de los filtros) + `src/lib/finzen/view-href.ts` (`buildViewHref`) + `src/hooks/use-transaction-filters.ts` + `src/hooks/use-view-navigation.ts` (`navigate(view, { filters })`).
- **Entrada:** la acción de drill-down (categoría, cuenta, tipo, rango o texto).
- **Salida:** la URL `/?view=transactions&category=<id>&account=<id>&type=<income|expense|transfer|adjustment>&from=YYYY-MM-DD&to=YYYY-MM-DD&q=<texto>`.
- **Notas:** la **URL es la fuente de verdad**; los parámetros inválidos se descartan (patrón `parseViewKey`); nunca llamar `setActiveView` desde un componente; la affordance es siempre un `<button type="button">` con `aria-label` i18n que incluye el dato real. El destino de un presupuesto usa **el mismo periodo** que el cálculo del gasto mostrado.
- **Errores:** ninguno — un parámetro inválido se ignora (parseo total, sin toast).
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run verify` + abrir `/?view=transactions&category=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD`.
- **Spec:** *(pendiente)* — la spec de drill-down está declarada como pendiente en `SDD.md` §8.2.

### `unit_test`
- **Descripción:** Receta para escribir tests unitarios y de integración sobre una BD temporal.
- **Ubicación Backend:** `vitest.config.mts` (Node, `environment: 'node'`, alias `@/`, `globals: false`) + `tests/setup.ts` + `tests/global-setup.ts` + `src/**/__tests__/*.test.ts`.
- **Entrada:** el comportamiento a probar (unidades puras o servicios con BD).
- **Salida:** un test Vitest que pasa (y que **falla** cuando el comportamiento se rompe).
- **Notas:** importar `describe`/`it`/`expect` de `vitest` explícitamente; `vi.mock('@/lib/db')` para no tocar la BD de dev ni Turso (la BD real de test es un SQLite temporal, borrado al final); `NEXTAUTH_SECRET` de pruebas en `tests/setup.ts`; sin `as any`; sin `jsdom` mientras no haya tests de componentes. `tsconfig.json` no se toca ⇒ los tests entran en `tsc --noEmit` y en el type-check del `next build` (un test no puede mentir sobre los tipos).
- **Errores:** ninguno — un test que falla **es** el resultado (verificación en rojo = hay que arreglar).
- **Estado MCP:** 🔧 extraer (receta de desarrollo; sin tool).
- **Verificación:** `bun run test` (rápido) o `bun run verify` (barrera completa).
- **Spec:** `docs/specs/design-system-i18n.md`

## 7. Catálogo vivo: reglas verificables (R1–R11)

> **Por qué:** el criterio de salida de la Fase 2 es «toda capacidad nueva nace
> documentada en `skills.md` antes de codificarse». Una frase en un `.md` no
> es un criterio de salida: tiene que **comprobarse**. Cada regla de abajo
> tiene un test que **falla** cuando alguien se desincroniza.

| # | Regla | Test | Qué detecta |
|---|---|---|---|
| **R1** | Toda entrada de skill tiene los 9 campos obligatorios: **Descripción, Ubicación, Entrada, Salida, Notas, Errores, Estado MCP, Verificación, Spec** | `tests/skills-catalog.test.ts` | Una skill nueva sin contrato ⇒ el test nombra la skill y el campo que falta |
| **R2** | Todo **fichero** citado en `skills.md`, `SDD.md`, `AGENTS.md`, `agents/orchestrator.md` y `docs/specs/**` **existe en disco** (ruta con raíz conocida + extensión) | `tests/doc-paths.test.ts` | Hoy nadie comprueba que `v1-helpers.ts:128` siga existiendo ⇒ con el test, falla al instante |
| **R3** | Todo **símbolo** citado (`fn()`) en la «Ubicación Backend» de una skill **existe** en el fichero citado (una función: declarada o importada; una constante o campo: presente) | `tests/skills-catalog.test.ts` | La skill dice `getNetWorthForUser()`; si se renombra, el test falla (no el MCP en runtime) |
| **R4** | **Bidireccional rutas v1 ↔ skills:** las route files v1 se **escanean del filesystem** (`src/app/api/v1/**` → todo `route.ts`); cada una está citada en ≥1 skill, y toda skill con `Estado MCP: ✅ lista` que declare una ruta v1 la declara de verdad | `tests/skills-catalog.test.ts` | Una ruta v1 **nueva** sin skill = **hueco de capacidad** (hoy: `GET /api/v1/accounts`, `PATCH`/`DELETE` de `/api/v1/expenses|incomes` ⇒ cerradas en la Fase 2 con `list_accounts`, `update_transaction`, `delete_transaction`). El test lo demuestra con un **control negativo**: una ruta v1 inyectada (o creada en un árbol temporal fuera del repo) sin skill ⇒ la aserción falla |
| **R5** | Toda skill **invocable** del orquestador existe aquí con el mismo nombre y estado MCP; y toda skill `✅ lista` o `🚀 expuesta` de §1–§3 tiene fila en `agents/orchestrator.md` | `tests/skills-catalog.test.ts` | Un nombre renombrado en un sitio y no en el otro |
| **R6** | Toda spec de `docs/specs/` tiene las **9 secciones** de la plantilla y referencia ≥1 skill existente; y toda skill con `Spec:` apunta a una spec real (o marca `*(pendiente)*`) | `tests/specs.test.ts` | Una spec a medio escribir, o una spec que cita una skill inexistente |
| **R7** | **Presupuesto de `any`:** el nº de `: any` / `as any` / `<any>` en `src/**` **no supera el techo actual, que es el recuento EXACTO (6)**, y la **capa API (`src/app/api/**`) está en 0** | `tests/no-any-regression.test.ts` | `AGENTS.md` §5 («sin `as any`») deja de ser una frase: un `any` **nuevo** (en un fichero nuevo incluido) **de esas tres formas** rompe el build. El lint no puede hacerlo (`no-explicit-any` está apagado y `noImplicitAny: false`) ⇒ el techo lo verifica un **test**; el techo se mantiene **igual al recuento real** (lock), de modo que `+1 any` ⇒ **rojo** y `+1 any` en la capa API ⇒ **rojo**. **Límite declarado:** el patrón no cuenta `Record<string, any>` (única forma de evasión verificada) |
| **R8** | **DMMF ↔ schema:** los 9 modelos de `prisma/schema.prisma` coinciden con `Prisma.dmmf.datamodel.models` | `src/lib/services/__tests__/db-types.db.test.ts` | Alguien edita el schema y olvida `bun run db:generate` ⇒ el test falla diciendo qué ejecutar |
| **R9** | **Ruta ↔ DTO:** las claves JSON que devuelve cada ruta interna (`/api/transactions`, `/api/accounts`, `/api/categories`, `/api/budgets`) == `keyof` del DTO correspondiente | `src/lib/services/__tests__/db-types.db.test.ts` | La ruta deja de incluir `category` o añade un campo ⇒ el cliente y el DTO divergen (el drift que hoy no se ve) |
| **R10** | **Fidelidad skill ↔ código** (subconjunto curado: las skills MCP-ready): los **códigos de error** listados en la skill = los `code:` reales del servicio | `tests/skills-catalog.test.ts` | La skill promete `invalid_currency` y el servicio devuelve `invalid_moneda` |
| **R11** | **Biyección tool ↔ skill (Fase 3):** el conjunto de nombres de las tools del servidor MCP == el conjunto de skills marcadas `🚀 expuesta`; y el `description` de cada tool es **idéntico** (carácter a carácter) al texto del campo `Descripción:` de su skill; y toda tool de permiso `write` está en el grupo de escritura del orquestador | `tests/skills-catalog.test.ts` | El nombre de la tool se desvía del catálogo ⇒ el agente invoca una tool que la doc no describe; el `description` se desvía ⇒ el agente recibe una promesa que la doc no hace. **Se activa en el paso 1 de la Fase 3**, en el **mismo cambio** que el registro de tools ⇒ catálogo y código no pueden discrepar |

> **R10 es acotado a propósito:** generalizarlo a las ~46 skills exigiría parsear
> todas las fuentes y su coste de mantenimiento superaría el beneficio. El
> subconjunto curado se declara explícitamente en el test.

> **R11 entra con el código, no antes (spec primero):** la regla se documentó
> aquí en el *spec primero* de la Fase 3 (03-dic-2026), pero **su test llegó en
> el mismo cambio que el registro de tools**: antes de ese cambio **ninguna
> skill estaba marcada `🚀 expuesta`** — un estado que afirmara una tool
> inexistente sería una mentira, exactamente lo que esta fase existe para
> evitar. Hoy las **14** skills de §1–§3 están `🚀 expuesta` y las **4 helpers**
> (`resolve_category`, `resolve_account`, `get_default_account`,
> `normalize_category_color`) siguen `✅ lista` porque **no son tools**: las
> invocan por dentro `record_expense`/`record_income`.

## Regla de alta de skills

Ninguna capacidad nueva se expone (UI, API v1 ni MCP) sin: (1) entrada en
este catálogo con el formato de alta, (2) reflejo del contrato en `SDD.md` §3
si es público, (3) **spec de la feature en `docs/specs/`** (o `Spec: *(pendiente)*`
marcado como tal), y (4) verificación definida antes de implementar. El
`estado MCP` se actualiza al avanzar las fases del roadmap (`SDD.md` §6).
Renombrar una skill exige actualizar Orquestador + `SDD.md` §3 en el mismo
cambio.

**Orden de la alta (convención 13, Fase 2):** *spec* (`docs/specs/`) →
*catálogo* (`skills.md`) → *código* → *tests* (R1–R10). El catálogo describe
capacidades; la spec explica la feature; `SDD.md` §8 solo indexa. Un payload de
wire vive en **un** sitio: si la spec y esta entrada necesitan el mismo shape,
la spec lo referencia y aquí se resume.

**Alta de una ruta v1 nueva:** además de lo anterior, la ruta debe (a) usar
`authenticateV1Request`, (b) compartir el cubeto de rate limit `key:<sha256>`,
(c) devolver `{ success: false, error: <snake_case> }` en **todo** error, y
(d) tener su skill en este catálogo **antes** de codificarse.
