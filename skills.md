# Shikin — Catálogo de Skills (Habilidades de IA)

> **Qué es una skill:** una capacidad probada y documentada — la unidad que
> hoy se contrata vía API v1 / UI y mañana vía tools MCP (ver `SDD.md` §3).
> Este catálogo es la fuente de verdad de los contratos Entrada/Salida de
> cada skill; los nombres invocables los consume el Orquestador
> (`agents/orchestrator.md`).
>
> **Estados MCP:**
> - ✅ **lista** — ya es función de servidor reutilizable por un MCP server.
> - 🔧 **extraer** — la lógica existe pero vive inline en handlers; mover a `src/lib/services/` (Fase 1).
> - 🔄 **migrar a servidor** — hoy solo funciona en el navegador.
> - 🌐 **requiere fuente externa** — necesita un proveedor externo con caché.

## Formato de alta (SDD)

```markdown
### `<nombre_snake_case>`
- **Descripción:** qué hace.
- **Ubicación Backend:** ruta(s) de archivo (y función).
- **Entrada:** shape tipado.
- **Salida:** shape tipado.
- **Estado MCP:** lista | extraer | migrar a servidor | requiere fuente externa.
- **Verificación:** cómo se prueba (test, E2E curl, manual).
```

## 1. Consultas y Analítica

### `get_net_worth`
- **Descripción:** Calcula el patrimonio neto real del usuario.
- **Ubicación Backend:** `GET /api/v1/net-worth` + `getNetWorthForUser()` en `src/lib/services/analytics-service.ts` (sobre `computeNetWorth()`/`computeTotalAssets()`/`computeTotalLiabilities()`/`computeTotalEquity()` de `src/lib/finzen/finance.ts`).
- **Entrada:** `{ userId: string }`
- **Salida:** `{ currency: CurrencyCode, netWorth: number, assets: number, equity: number, liabilities: number }` con `netWorth = assets + equity − liabilities` (asset + investment + equity − liability, **convertido a la `baseCurrency` del usuario**).
- **Notas de implementación:** las funciones puras reciben `accounts[]` + `baseCurrency` (cada balance se convierte con `convertAmount`); el scoping por `userId` vive en `getNetWorthForUser()`. Cuentas `income`/`expense` = virtuales → se ignoran. **Fase 1 (29-nov-2026):** el legacy `GET /api/agent/summary` sigue **deprecado** (rate limit compartido, errores v1, `Sunset: Sun, 14 Feb 2027 00:00:00 GMT`) pero **sus cifras se corrigieron** (convierte a `baseCurrency` e incluye `equity`): su shape de éxito sigue **intacto** y ya anuncia `/api/v1/net-worth` como sucesor.
- **Estado MCP:** ✅ lista.
- **Verificación:** `src/lib/services/__tests__/analytics-service.db.test.ts` (BD temporal) · `src/lib/finzen/__tests__/finance.test.ts` (funciones puras) · `scripts/e2e-phase1-services.js`.

### `get_financial_summary`
- **Descripción:** Retorna totales de ingresos, gastos, net y desglose por categorías para un mes.
- **Ubicación Backend:** `GET /api/v1/summary` + `getV1MonthlySummaryForUser()` en `src/lib/services/analytics-service.ts` (la función **no convierte** a `baseCurrency`; la del legacy, `getMonthlySummaryForUser()`, sí convierte).
- **Entrada:** `{ month: "YYYY-MM" }`
- **Salida:** `{ success, month, currency, expenses: { total, count, byCategory: [{ category, total, count }] }, income: { …misma forma que expenses… }, net }`
- **Notas:** `currency` es la más frecuente entre las transacciones del mes (estadística, NO conversión); `400 invalid_month` si el formato no es `YYYY-MM`. **Fase 1 (29-nov-2026): el contrato queda CONGELADO** — este endpoint **NO** convierte a `baseCurrency` (cambiarlo alteraría todos los números de un contrato público en producción ⇒ exigiría una v2). La cifra convertida vive en `/api/v1/net-worth`, `/api/v1/budget-progress` y `/api/v1/alerts`.
- **Estado MCP:** ✅ lista.
- **Verificación:** E2E curl fases 7.5–7.9 en producción ✓ · `src/lib/services/__tests__/analytics-service.db.test.ts`.

### `list_transactions`
- **Descripción:** Lista transacciones del usuario con filtros opcionales.
- **Ubicación Backend:** `src/lib/services/transactions-service.ts` (`listTransactionsForUser()`) ← `GET /api/v1/expenses` e `GET /api/v1/incomes` (+ legacy `GET /api/agent/transactions`, **deprecada** en Fase 0; sus filtros legacy no existen en v1).
- **Entrada:** `{ limit?: number (def 50, máx 200), month?: "YYYY-MM" }` — el legacy añade `type`, `categoryId`, `fromDate`, `toDate`, `search`.
- **Salida:** `{ success, count, expenses|incomes: [{ id, amount, currency, category, description, date, account }] }`
- **Estado MCP:** ✅ lista (v1 + legacy unificados en un solo servicio; el contrato v1 queda congelado).
- **Verificación:** E2E curl fases 7.5–7.9 ✓ · `src/lib/services/__tests__/transactions-service.db.test.ts` · el filtrado equivalente en la UI (`src/lib/finzen/transaction-filters.ts`) está cubierto por `src/lib/finzen/__tests__/transaction-filters.test.ts` (10-U4).

### `budget_progress`
- **Descripción:** Progreso por categoría contra el presupuesto (gastado vs planificado) en un periodo.
- **Ubicación Backend:** `GET /api/v1/budget-progress` + `getBudgetProgressForUser()` en `src/lib/services/analytics-service.ts`.
- **Entrada:** `{ userId: string, month?: "YYYY-MM" }` — **sin** `month`: el periodo es el **propio del presupuesto** (`startDate`…`endDate`, `budgetPeriodRange`); **con** `month` válido: el mes natural; `month` inválido → `400 invalid_month`.
- **Salida:** `{ success, currency, period: { from, to, scope }, count, budgetProgress: [{ category, categoryEs, icon, planned, spent, remaining, pct, threshold }] }` — `spent` convertido a `baseCurrency`; `planned` se devuelve **tal cual** (el modelo `BudgetItem` no tiene moneda).
- **Notas:** `pct = planned > 0 ? (spent/planned)*100 : 0`; `remaining = planned − spent`; `category`/`categoryEs`/`icon` con los defaults del legacy (`'Unknown'` / `'Unknown'` / `'📦'`).
- **Estado MCP:** ✅ lista.
- **Verificación:** `src/lib/services/__tests__/analytics-service.db.test.ts` · `scripts/e2e-phase1-services.js` · paridad con la UI (`budgets-view.tsx` usa el mismo `budgetPeriodRange`).

### `alerts`
- **Descripción:** Alertas financieras derivadas del presupuesto, el gasto, el ahorro, el flujo de caja y las transacciones inusuales.
- **Ubicación Backend:** `GET /api/v1/alerts` + motor **puro** `src/lib/finzen/alerts.ts` (`computeAlerts()`) + `src/lib/services/alerts-service.ts` (`getAlertsForUser()`).
- **Entrada:** `{ userId: string, month?: "YYYY-MM" }` (mes de referencia; default = mes actual; inválido → `400 invalid_month`).
- **Salida:** `{ success, month, currency, count, alerts: [{ id, type, severity, titleEs, titleEn, messageEs, messageEn, data }] }` — `type ∈ budget_threshold|expense_spike|savings_suggestion|cash_flow_forecast|unusual_transaction`; `severity ∈ info|warning|critical`.
- **Notas:** **5 reglas, una sola implementación** (el cliente `src/hooks/use-alerts.ts` y el servidor consumen el mismo motor puro). El shape canónico `Alert` incluye `data` (datos estructurados de la regla); el hook del cliente también lo expone, pero ningún componente lo lee ⇒ **cambio visible en el Dashboard = 0**. La política de periodo del presupuesto es un **parámetro** (`budgetScope`): `reference_month` (comportamiento visible actual del cliente) o `budget_period` (`budgetPeriodRange`, usado por los sucesores v1). El legacy `GET /api/agent/summary` **proyecta** este resultado a su shape histórico `{ severity, message }` (2 tipos) **sin cambiarlo**.
- **Estado MCP:** ✅ lista.
- **Verificación:** `src/lib/finzen/__tests__/alerts.test.ts` (paridad exacta con el motor actual) · `src/lib/services/__tests__/alerts-service.db.test.ts` (paridad servidor ↔ motor) · `scripts/e2e-phase1-services.js`.

### `list_categories`
- **Descripción:** Lista las clasificaciones del usuario para que el agente sepa qué categorías existen antes de registrar un gasto o un ingreso.
- **Ubicación Backend:** `GET /api/v1/categories` + `listCategoriesForUser()` en `src/lib/services/categories-service.ts`.
- **Entrada:** `{ userId: string }`
- **Salida:** `{ success, count, categories: [{ id, name, nameEs, nameEn, icon, color, direction, isSystem }] }`
- **Notas:** `color` es una **clave de token** `cat-N` (nunca HEX — `AGENTS.md` §5). Se listan **solo las categorías propias del usuario**: las de sistema (`userId: null`) no se listan porque `resolve_category` solo resuelve las propias.
- **Estado MCP:** ✅ lista.
- **Verificación:** `src/lib/services/__tests__/v1-endpoints.db.test.ts` · `scripts/e2e-phase1-services.js`.

## 2. Registro y Transacciones

### `record_expense`
- **Descripción:** Registra un nuevo gasto asociando cuenta real y categoría.
- **Ubicación Backend:** `POST /api/v1/expenses`.
- **Entrada:** `{ amount: number, currency: "DOP"|"USD", category: string, account_id?: string, description?: string }`
- **Salida:** `201 { success, id, expense: { id, amount, currency, category, merchant, description, date, account: { id, name, currency }, account_source } }`
- **Notas de implementación:** la API acepta además `merchant`, `date` (ISO, def hoy) y alias `accountId`/`account` (nombre). Categoría por fuzzy matching (ver `resolve_category`); cuenta con prioridad `account_id` y **sin fallback silencioso** si la explícita no existe. Asiento double-entry: `fromAccountId` real → `toAccountId = x_<categoryId>`; `tags/importSource = 'api_v1'`.
- **Errores:** `401 missing_api_key|invalid_api_key` · `403 forbidden` · `422 invalid_json|invalid_amount|invalid_date|account_not_found|no_account` · `429 rate_limited` — siempre `{ success: false, error: snake_case }`.
- **Estado MCP:** ✅ lista (`recordExpenseForUser()` en `src/lib/services/transactions-service.ts`).
- **Verificación:** batería E2E curl fases 7.5–7.9 (12+10 tests en producción ✓).

### `record_income`
- **Descripción:** Registra un nuevo ingreso especificando la cuenta de destino.
- **Ubicación Backend:** `POST /api/v1/incomes`.
- **Entrada:** igual que `record_expense`.
- **Salida:** `201 { success, id, income: { …misma forma que expense… } }`
- **Notas:** asiento espejo del gasto: `fromAccountId = x_<categoryId>` → `toAccountId` real; `direction: 'income'` en la autocreación de categoría.
- **Estado MCP:** ✅ lista (`recordIncomeForUser()` en `src/lib/services/transactions-service.ts`).
- **Verificación:** E2E curl fase 7.9 en producción ✓.

### Cuentas (CRUD v1 — 8.2)

`create_account`
- **Descripción:** Crea una cuenta real (activo o pasivo) para que el agente mantenga el net worth sin intervención humana (préstamos, inversiones).
- **Ubicación Backend:** `POST /api/v1/accounts` + `createAccountForUser()` en `src/lib/services/accounts-service.ts`.
- **Entrada:** `{ name: string (req), accountType?: "asset"|"liability" (def "asset"), subType?: "checking"|"savings"|"credit_card"|"cash"|"crypto_wallet"|"investment"|"loan" (def "checking", alias `credit`→`credit_card`), currency?: "DOP"|"USD" (def "DOP"), currentBalance?: number (def 0, pasivo positivo = deuda), institution?: string, lastFour?: string (2–4 dígitos) }`
- **Salida:** `201 { success: true, account: { id, name, accountType, subType, currency, currentBalance, institution, lastFour } }`
- **Errores:** `401 missing_api_key|invalid_api_key` · `403 forbidden` · `422 invalid_json|invalid_name|invalid_account_type|invalid_sub_type|invalid_currency|invalid_balance|invalid_last_four|invalid_institution` · `429 rate_limited`.
- **Notas:** NO crea cuentas virtuales `income`/`expense` (esas nacen de las categorías); no hay dedup por nombre (el schema no es unique).
- **Estado MCP:** ✅ lista (`createAccountForUser()` en `src/lib/services/accounts-service.ts`).
- **Verificación:** `scripts/e2e-accounts-v1.js` (dev y prod).

`update_account`
- **Descripción:** Edita campos seguros de una cuenta. Caso de uso principal: actualizar el saldo real de un préstamo/inversión cada mes (viene del banco, no del flujo).
- **Ubicación Backend:** `PATCH /api/v1/accounts/:id` + `updateAccountForUser()` en `src/lib/services/accounts-service.ts`.
- **Entrada:** `{ name?, currentBalance?, institution?, lastFour?, subType? }` — todos opcionales; ausente = no tocar. `currentBalance` acepta `0` (p. ej. préstamo saldado) y cualquier número finito.
- **Salida:** `200 { success: true, account: { …misma forma que create… } }`
- **Errores:** `401|403` · `404 not_found` · `422 invalid_json|invalid_name|invalid_balance|invalid_sub_type|invalid_last_four|invalid_institution|field_not_editable` (`currency`/`accountType` bloqueados para no romper la semántica del net worth).
- **Notas:** ajuste DIRECTO de saldo — jamás recalcula desde transacciones.
- **Estado MCP:** ✅ lista (`updateAccountForUser()` en `src/lib/services/accounts-service.ts`).
- **Verificación:** `scripts/e2e-accounts-v1.js`.

`delete_account`
- **Descripción:** Borra una cuenta SOLO si no tiene historial; protege las transacciones.
- **Ubicación Backend:** `DELETE /api/v1/accounts/:id` + `deleteAccountForUser()` en `src/lib/services/accounts-service.ts` (el mismo guard protege la ruta interna `/api/accounts/:id`).
- **Entrada:** `{ userId, id }` (el id viaja en la URL).
- **Salida:** `200 { success: true, id, deleted: true }` · si tiene transacciones → `409 { success: false, error: "account_has_transactions", transactionCount }` (sugerir al agente: PATCH del saldo a 0 en lugar de borrar).
- **Notas:** cierra la deuda SDD §7.7 (DELETE dejaba transacciones huérfanas).
- **Estado MCP:** ✅ lista (`deleteAccountForUser()` en `src/lib/services/accounts-service.ts`).
- **Verificación:** `scripts/e2e-accounts-v1.js` (caso 409 incluido).

### Partidas de presupuesto (10-U0)

Rutas **internas** (sesión NextAuth), no v1 pública — el agente las consumirá
cuando se expongan como tools.

`add_budget_item`
- **Descripción:** Añade una partida (categoría + monto planificado + umbral de alerta) a un presupuesto **existente**.
- **Ubicación Backend:** `POST /api/budgets/[budgetId]/items` + `addBudgetItemForUser()` en `src/lib/services/budgets-service.ts`.
- **Entrada:** `{ categoryId: string, plannedAmount: number, alertThresholdPct?: number (def 80, clamp 1..100) }`
- **Salida:** `201 { id, budgetId, categoryId, plannedAmount, alertThresholdPct, category: {…} }`
- **Errores:** `401 unauthorized` (sin sesión) · `404 not_found` (presupuesto inexistente o de otro usuario) · `422 invalid_category` (categoría inexistente o de otro usuario) · `422 invalid_amount` (no finito o < 0).
- **Notas:** el presupuesto debe pertenecer al usuario y la categoría debe ser suya o de sistema (`isSystem`) → **no hay escritura cruzada entre usuarios**. Esta skill nació del bug cerrado en 10-U0: el store faktaba la partida con un id `temp_…` y nunca persistía, así que se perdía al recargar.
- **Estado MCP:** 🔧 extraer (servicio ya separado; falta exponerla como tool).
- **Verificación:** manual en la UI (Presupuestos → añadir partida a un presupuesto existente → recargar → persiste) + harness.

`update_budget_item`
- **Ubicación Backend:** `PATCH /api/budgets/[budgetId]/items/[itemId]` + `updateBudgetItemForUser()` en `src/lib/services/budgets-service.ts` (Fase 1).
- **Entrada:** `{ plannedAmount?: number, alertThresholdPct?: number (1..100) }` — ausente = no tocar.
- **Salida:** `200 { …partida… }` · `404 not_found` · `401 unauthorized`.
- **Estado MCP:** 🔧 extraer (servicio ya separado: `updateBudgetItemForUser()`; falta exponerla como tool).
- **Verificación:** `src/lib/services/__tests__/budgets-service.db.test.ts` (ownership → `not_found`; `plannedAmount` inválido → `invalid_amount`, 0 escrituras) + harness.

`delete_budget_item`
- **Ubicación Backend:** `DELETE /api/budgets/[budgetId]/items/[itemId]` + `deleteBudgetItemForUser()` en `src/lib/services/budgets-service.ts` (Fase 1).
- **Salida:** `200 { success: true }` · `404 not_found` · `401 unauthorized`.
- **Notas:** la partida se borra; las transacciones de la categoría **no** se tocan (la categoría es un eje de clasificación, no un asiento).
- **Estado MCP:** 🔧 extraer (servicio ya separado: `deleteBudgetItemForUser()`; falta exponerla como tool).
- **Verificación:** manual en la UI + harness.

## 3. Resolución y Helpers

### `resolve_category`
- **Descripción:** Mapea el texto ingresado por el usuario a una categoría existente (español e inglés) o la crea si no existe.
- **Ubicación Backend:** `resolveCategoryByName()` en `src/lib/finzen/v1-helpers.ts:34`.
- **Entrada:** `{ userId: string, category?: string, direction: "expense"|"income" }`
- **Salida:** `{ id: string | null, created: boolean, name: string | null }`
- **Estrategia:** 1) match exacto `name` → 2) exacto `nameEs` → 3) contains case-insensitive (`LIKE` crudo, compatible SQLite) → 4) autocreación user-scoped con el `direction` dado. `category` vacía es válida (→ `id: null`).
- **Color:** la autocreación deja `color = null` (el color no es parte del contrato v1) → la vista resuelve el token de fallback `cat-12`. Ver `normalize_category_color`.
- **Estado MCP:** ✅ lista.
- **Verificación:** cubierta por los E2E de `record_*` (autocreación con categoría nueva ✓).

### `normalize_category_color`
- **Descripción:** Convierte cualquier valor de color de categoría (HEX heredado, clave `cat-N`, vacío o inválido) a una **clave de token** válida `cat-1..cat-12`, con fallback determinista.
- **Ubicación Backend:** `src/lib/finzen/category-color.ts` (`normalizeCategoryColor`, `isCategoryColorKey`, `categoryColorVar`, `categoryColorSoft`, `categoryColorCss`) + `src/lib/services/categories-service.ts` (`createCategoryForUser` / `updateCategoryForUser`, que normalizan al escribir).
- **Entrada:** `{ color?: string | null }`
- **Salida:** `{ key: "cat-1".."cat-12", css: "var(--cat-N)", soft: "color-mix(in oklab, var(--cat-N) 15%, transparent)" }`
- **Estrategia:** clave `cat-N` válida → se respeta · HEX (`#RGB`/`#RRGGBB`) → **vecino más cercano en OKLab** (sRGB→lineal→OKLab, ΔE euclídeo; empate → índice menor) · vacío/ilegible → `cat-12` (fallback). El render **nunca** emite un HEX crudo: el CSS se resuelve siempre a `var(--cat-N)`.
- **Errores:** ninguno — es una función pura y total (nunca crashea).
- **Notas:** `POST /api/restore` preserva el `color` tal cual (fidelidad de respaldo) → acepta HEX y claves sin transformar; el runtime los normaliza al pintar.
- **Estado MCP:** ✅ lista (función pura, sin dependencias de BD).
- **Verificación:** test unitario Vitest del mapeo (vecino OKLab) en `src/lib/finzen/__tests__/category-color.test.ts` (10-U4) + E2E: `POST /api/categories` con `color: "#059669"` persiste `cat-1`; con `color: "basura"` persiste `cat-12`.


### `resolve_account`
- **Descripción:** Resuelve una cuenta por ID (cuid) o por nombre (exacto → case-insensitive → contains).
- **Ubicación Backend:** `resolveAccount()` y `resolveAccountFromPayload()` en `src/lib/finzen/v1-helpers.ts:128`/`:181`.
- **Entrada:** `{ userId: string, payload: { account_id? | accountId? | account? } }`
- **Salida:** `{ account: { id, name, currency, accountType, subType } | null, source: "account_id" | "account" | null }`
- **Estado MCP:** ✅ lista.
- **Verificación:** E2E fase 7.9 (`account_id` respetado + `account_source` en respuesta ✓).

### `get_default_account`
- **Descripción:** Cuenta por defecto para débito/crédito cuando el payload externo no especifica una.
- **Ubicación Backend:** `getDefaultExpenseAccount()` en `src/lib/finzen/v1-helpers.ts:91`.
- **Entrada:** `{ userId: string, preferredCurrency?: string (def "DOP") }`
- **Salida:** `{ id, name, currency, subType } | null` (null si el usuario no tiene cuentas).
- **Prioridad:** asset en la moneda preferida → asset cualquiera → cualquier cuenta.
- **Estado MCP:** ✅ lista.
- **Verificación:** E2E fases 7.5–7.9 ✓.

### `convert_currency`
- **Descripción:** Convierte montos entre `USD|DOP|EUR|USDT|BTC` y formatea dinero por locale.
- **Ubicación Backend:** `convertAmount()` y `formatMoney()` en `src/lib/finzen/currency.ts:26`/`:36` (`FX_RATES` estáticas en `:18`).
- **Entrada:** `{ amount: number, from: CurrencyCode, to: CurrencyCode }` (+ `locale` para `formatMoney`).
- **Salida:** `number` (convertido) · `string` (formateado).
- **Estado MCP:** 🌐 requiere fuente externa (tasas estáticas hoy — deuda `MEMORY.md` §5.2).
- **Verificación:** test unitario Vitest (función pura) en `src/lib/finzen/__tests__/currency.test.ts` (10-U4).

## 4. Ingesta de Datos

| Skill | Ubicación | Entrada → Salida | Estado MCP |
|---|---|---|---|
| `parse_receipt` | `src/lib/finzen/ocr.ts` (`runOCR:25`, `parseReceiptText:30`, `scanReceipt:43`) + `ocr-flow.tsx` | `File` (imagen) → `{ merchant?, date?, total?, currency?, rawText, confidence }` | 🔄 migrar a servidor (tesseract.js hoy en navegador, `spa+eng`) |
| `import_csv` | `src/components/finzen/import-view.tsx` (`parseCSVLine:19`) → `POST /api/restore` | CSV de banco → bulk idempotente `{ restoredAccounts, restoredTransactions }` | 🔄 migrar a servidor (parsing hoy con `FileReader` en cliente) |
| `import_bank_statement` | `src/lib/finzen/ofx.ts` (`parseOfxStatement`) + `src/lib/finzen/bank-presets.ts` (presets BPD/Banreservas/BHD/APAP/genérico + `parseBankAmount`) + `bank-import-flow.tsx` | Estado de cuenta CSV u OFX/QFX → `{ transactions: [{ date, amount, description, type, fitid? }] }` → wizard con preview, dedup `date\|amount\|desc\|account` y commit con `importSource: 'bank'` | 🔄 migrar a servidor (parsing hoy en cliente) |
| `backup_restore` | `POST /api/restore` + `restoreForUser()` en `src/lib/services/restore-service.ts` (Fase 1) | `{ transactions, accounts }` → salta IDs existentes, preserva IDs, fuerza `userId` de sesión | 🔧 extraer (servicio ya separado; falta exponerla como tool) |

## 5. Operación (`scripts/`, ESM + Bun)

| Skill | Ubicación | Uso |
|---|---|---|
| `gen_api_key` | `scripts/gen-turso-api-key.js` · `gen-readonly-key.js` · `gen-test-apikey.js` | Crear keys contra Turso/prod e imprimir la clave cruda para curl |
| `migrate_sqlite_turso` | `scripts/migrate-sqlite-to-turso.js` | Migración de datos sandbox → Turso |
| `reset_password` | `scripts/reset-password.js` | Reset de contraseña de un usuario |
| `check_db` | `scripts/check-db*.js` · `check-db-stats.js` | Inspección de BD (conteos, salud) |
| `cleanup_test_data` | `scripts/cleanup-test-data.js` · `cleanup-test-keys.js` | Limpiar keys/datos de test |

## 6. Desarrollo (recetas del repo)

| Skill | Receta |
|---|---|
| `add_view` | `AGENTS.md` §6: crear `src/components/finzen/<vista>-view.tsx` → **añadir la clave a `VIEW_KEYS` (`src/lib/finzen/views.ts`)** → registrar el componente en `VIEWS` (`app-shell.tsx`) y el icono/etiqueta en `VIEW_REGISTRY` (`view-registry.tsx`) → `MOBILE_PRIMARY`/`MOBILE_SECONDARY`/`MOBILE_MORE` → claves en `i18n.ts` (es+en). Los mapas son `Record<ViewKey, …>` → `tsc` **falla** si falta una vista (anti-drift). |
| `view_deep_link` | `src/lib/finzen/views.ts` (`VIEW_KEYS`, `parseViewKey`) + `src/components/finzen/view-route-sync.tsx` (`useSearchParams` **dentro de un `<Suspense>`**) + `src/hooks/use-view-navigation.ts` (`navigate()`): toda vista es direccionable por `/?view=<key>`; el back/forward funciona porque cada cambio de vista hace `router.push`; la canonicalización de `view` **preserva el resto de query params** (filtros). Verificación: `bun run verify` + abrir `/?view=<key>` en el navegador. |
| `keyboard_shortcuts` | `src/hooks/use-global-shortcuts.ts` + `src/components/finzen/command-palette.tsx` + `src/components/finzen/shortcuts-dialog.tsx`: atajos globales `⌘K`/`Ctrl+K` (paleta), `?` (ayuda), `Alt+1..7` (vista N), `Alt+N` (nueva transacción). Reglas: nunca disparar atajos con el foco en un campo editable ni con un modal abierto; la tabla de atajos se define en **una** constante compartida por el handler y el diálogo de ayuda. Verificación: `bun run verify` + recorrido manual por teclado. |
| `destructive_undo` | `src/lib/services/undo-service.ts` + `src/app/api/undo/route.ts` + `src/hooks/use-undo.ts`: snapshot en memoria durante 10 s; restore con ID original; **recibo HMAC firmado en el DELETE y validado antes de escribir** (prueba de propiedad: el snapshot viene del cliente); precondición `updatedAt` para lotes importados; no modifica `/api/v1/*`. |
| `error_boundary` | `src/app/error.tsx` + `src/app/global-error.tsx` + `src/components/finzen/view-error-boundary.tsx`: fallback i18n, retry + dashboard, logging saneado; los errores de acciones siguen mostrándose como toast. |
| `shared_rate_limit` | `src/lib/services/rate-limit.ts` (contratos + `createRateLimiter` + store en memoria) + `src/lib/services/rate-limit-store.ts` (store compartido Turso). Todo endpoint autenticado por API key debe llamar a `authenticateV1Request` (v1) o usar el mismo *scope* `key:<sha256>`; **nunca** crear un `Map` en memoria como autoridad (solo como *fallback* degradado). Verificación: `bun run verify` + test de burst 429 (`scripts/e2e-rate-limit-v1.js`). **El burst necesita una API key FRESCA**: el cubeto es por key con ventana fija anclada al primer hit ⇒ si la key ya se usó (p. ej. en otra suite de la misma corrida), el burst de 60 falla antes (36/60) **sin regresión**. Encadena las suites con una key distinta por suite. |
| `deprecate_endpoint` | `src/lib/http/deprecation.ts`: `withLegacyDeprecation(res, successor)` añade `Deprecation: true` + `Sunset` + `Link … rel="successor-version"`; los errores se normalizan al shape `{ success:false, error:<snake_case>, message }` **sin tocar el shape de éxito**; la fecha de `Sunset` es una constante compartida y el test de contrato verifica que coincide literalmente con `SDD.md` (anti-drift). |
| `add_endpoint_interno` | `getServerSession(authOptions)` + early return 401 sin `session.user.id` |
| `add_endpoint_v1` | `authenticateV1Request` (`src/lib/auth/v1-api.ts`) + errores `{ success: false, error: snake_case }`. Los query params **inválidos se rechazan** con `400 <código_snake>` (`invalid_month` para `YYYY-MM`), nunca se ignoran en silencio; los errores usan **solo** códigos ya presentes en el set del contrato v1 (`invalid_month`, `not_found`, `forbidden`) para no romper el lock de `v1-contract.test.ts`; todo endpoint v1 nuevo **anuncia** su auth, su rate limit (cubeto `key:<sha256>` compartido) y su skill en `skills.md` antes de codificarse. |
| `service_layer` | Al añadir lógica de negocio a `src/app/api/**`: (1) si necesita BD → función en `src/lib/services/` con `userId` explícito y retorno `{ ok: true, … } | { ok: false, code: <snake_case>, message }`; (2) si es una regla compartida cliente↔servidor → módulo **puro** (cero React/Next/Prisma) en `src/lib/finzen/`; (3) el route handler queda como adaptador delgado (auth → permiso → parseo → servicio → status/body) y **no** contiene reglas; (4) toda extracción es **preservadora de comportamiento** salvo corrección documentada en `SDD.md` §2; (5) el `code` de error siempre snake_case y el body v1 siempre `{ success: false, error, message }`. |
| `shared_alerts_engine` | `src/lib/finzen/alerts.ts` es el **único** motor de las 5 reglas (cliente `src/hooks/use-alerts.ts`, servidor `src/lib/services/alerts-service.ts`). Al añadir o cambiar una regla: (1) edita **solo** el motor; (2) actualiza el shape canónico `Alert` + `AlertData`; (3) si la regla debe aparecer en la legacy, añade su proyección a `toLegacyAlerts()` **sin** cambiar el shape `{ severity, message }`; (4) los ids/títulos/mensajes del cliente son **contrato visible**: no se cambian sin actualizar `alerts.test.ts`; (5) `budgetScope` declara la política de periodo (`reference_month` = comportamiento actual del cliente; `budget_period` = `budgetPeriodRange`, usado por los sucesores v1). |
| `db_schema_change` | Editar `schema.prisma` → `bun run db:generate` → `bun run db:push` → sincronizar interfaces del store (frontera de tipos) |
| `verify_quality` | `bun run verify` — **lint + typecheck + test + build** (barrera mínima obligatoria); `bun run test` para iterar rápido |
| `transaction_drilldown` | `src/lib/finzen/transaction-filters.ts` (parse/serialize puros de los filtros) + `src/lib/finzen/view-href.ts` (`buildViewHref`) + `src/hooks/use-transaction-filters.ts` + `src/hooks/use-view-navigation.ts` (`navigate(view, { filters })`): todo drill-down va a `?view=transactions` con filtros en la URL (`category`, `account`, `type`, `from`, `to`, `q`); la **URL es la fuente de verdad**; los parámetros inválidos se descartan (patrón `parseViewKey`); nunca llamar `setActiveView` desde un componente; la affordance es siempre un `<button type="button">` con `aria-label` i18n. Verificación: `bun run verify` + abrir `/?view=transactions&category=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD`. |
| `unit_test` | `vitest.config.mts` (Node, `environment: 'node'`, alias `@/`, `globals: false`) + tests en `src/**/__tests__/*.test.ts` + `tests/setup.ts`: importar `describe`/`it`/`expect` de `vitest` explícitamente; `vi.mock('@/lib/db')` para no tocar la BD de dev ni Turso (la BD real de test es un SQLite temporal, borrado al final); `NEXTAUTH_SECRET` de pruebas en `tests/setup.ts`; sin `as any`; sin `jsdom` mientras no haya tests de componentes. Comando: `bun run test` (incluido en `bun run verify`). |

## Regla de alta de skills

Ninguna capacidad nueva se expone (UI, API v1 ni MCP) sin: (1) entrada en
este catálogo con el formato de alta, (2) reflejo del contrato en `SDD.md` §3
si es público, y (3) verificación definida antes de implementar. El
`estado MCP` se actualiza al avanzar las fases del roadmap (`SDD.md` §6).
Renombrar una skill exige actualizar Orquestador + `SDD.md` §3 en el mismo
cambio.
