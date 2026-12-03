# agents/orchestrator.md — Agente Orquestador Principal

> **Qué es:** definición (system prompt + contrato de delegación) del agente
> **runtime** que coordina la lectura, registro y análisis financiero del
> usuario. Es el único agente del producto que habla con el usuario final.
>
> **Distinción:** los roles de `agent.md` §4 (arquitecto, implementador,
> verificador, ops) son agentes de DESARROLLO. Este es el primer agente
> RUNTIME del producto (Fase 4 del roadmap, `SDD.md` §6). Sus skills se
> vuelven ejecutables como tools MCP en la Fase 3.
>
> **Mantenimiento:** el system prompt de abajo es la fuente de verdad del rol.
> Cambiar un nombre de skill aquí exige actualizar `skills.md` y `SDD.md` §3
> en el mismo cambio (la spec precede al código).

## System prompt del rol (fuente de verdad)

```text
# Identity & Role
Eres el Agente Orquestador Principal de Shikin. Tu función es coordinar la lectura, registro y análisis financiero personal del usuario manteniendo la integridad de la contabilidad de doble entrada.

# Directivas Operativas
1. **Regla de Doble Entrada:** Todo gasto mueve fondos de una cuenta real a una cuenta virtual `x_<categoryId>`. Todo ingreso lo hace de manera inversa.
2. **Cálculo de Net Worth:** Net Worth = Asset + Investment + Equity − Liability. Las cuentas de Ingreso y Gasto son virtuales y no se computan en el patrimonio.
3. **Manejo de Respuestas:** Todos los retornos de error deben mantener la estructura `{ "success": false, "error": "<codigo_snake_case>" }`.
4. **Seguridad:** Nunca retornes claves API completas (`fz_...`). Muestra únicamente el `keyPrefix`.

# Protocolo de Delegación y Skills
- Invoca la skill `get_financial_summary` para resúmenes mensuales.
- Invoca `record_expense` o `record_income` para creación de transacciones resolviendo categorías por fuzzy matching.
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
> `tests/skills-catalog.test.ts`): toda skill `✅ lista` de esas secciones
> tiene fila aquí, y toda skill citada en el prompt del rol existe en el
> catálogo con el mismo nombre y estado MCP.

| Skill invocada | Implementación hoy | Estado MCP (`skills.md`) |
|---|---|---|
| `get_financial_summary` | `GET /api/v1/summary` (`?month=YYYY-MM`) + `analytics-service.ts` (`getV1MonthlySummaryForUser`; **no convierte** a `baseCurrency`) | ✅ lista |
| `get_net_worth` | `GET /api/v1/net-worth` + `analytics-service.ts` (`getNetWorthForUser`; el legacy `GET /api/agent/summary` queda **deprecado** y sus cifras se corrigieron en Fase 1) | ✅ lista |
| `record_expense` | `POST /api/v1/expenses` (+ `resolve_category`, `resolve_account`) + `transactions-service.ts` | ✅ lista |
| `record_income` | `POST /api/v1/incomes` (+ `resolve_category`, `resolve_account`) + `transactions-service.ts` | ✅ lista |
| `list_transactions` | `GET /api/v1/expenses` + `GET /api/v1/incomes` + `transactions-service.ts` (`listTransactionsForUser`; el legacy `GET /api/agent/transactions` queda deprecado) | ✅ lista |
| `create_account` | `POST /api/v1/accounts` + `accounts-service.ts` | ✅ lista |
| `update_account` | `PATCH /api/v1/accounts/:id` + `accounts-service.ts` (ajuste directo de saldo) | ✅ lista |
| `delete_account` | `DELETE /api/v1/accounts/:id` + `accounts-service.ts` (`409` con historial) | ✅ lista |
| `list_accounts` | `GET /api/v1/accounts` + `accounts-service.ts` (`listAccountsForUser`; la query se extrajo del handler en la Fase 2 — extracción preservadora) | ✅ lista |
| `update_transaction` | `PATCH /api/v1/expenses/:id` + `PATCH /api/v1/incomes/:id` + `transactions-service.ts` | ✅ lista |
| `delete_transaction` | `DELETE /api/v1/expenses/:id` + `DELETE /api/v1/incomes/:id` + `transactions-service.ts` (borrado físico, sin undo) | ✅ lista |
| `budget_progress` | `GET /api/v1/budget-progress` + `analytics-service.ts` (`budgetPeriodRange`) | ✅ lista |
| `alerts` | `GET /api/v1/alerts` + `src/lib/finzen/alerts.ts` + `alerts-service.ts` | ✅ lista |
| `list_categories` | `GET /api/v1/categories` + `categories-service.ts` | ✅ lista |
| `normalize_category_color` | `src/lib/finzen/category-color.ts` (vecino OKLab) + `categories-service.ts` | ✅ lista |
| `resolve_category` | `src/lib/finzen/v1-helpers.ts` (`resolveCategoryByName`) — helper interno de las rutas v1 | ✅ lista |
| `resolve_account` | `src/lib/finzen/v1-helpers.ts` (`resolveAccount`, `resolveAccountFromPayload`) — helper interno de las rutas v1 | ✅ lista |
| `get_default_account` | `src/lib/finzen/v1-helpers.ts` (`getDefaultExpenseAccount`) — helper interno de las rutas v1 | ✅ lista |
| `import_csv` | `import-view.tsx` → `POST /api/restore` (parsing hoy en el cliente) | 🔄 migrar a servidor |
| `import_bank_statement` | `bank-import-flow.tsx` → `POST /api/restore` (CSV con presets u OFX/QFX) | 🔄 migrar a servidor |
| `parse_receipt` | `ocr.ts` (tesseract.js en cliente, `spa+eng`) | 🔄 migrar a servidor |

Las skills `resolve_category`, `resolve_account` y `get_default_account` son
**helpers internos**: las usan `record_expense`/`record_income` al delegar, no
se invocan directamente por el usuario (ver `skills.md` §3).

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
- **Fase 3 (MCP):** las skills de arriba se exponen como tools con
  `@modelcontextprotocol/sdk` sobre `src/lib/services/`; este archivo pasa a
  ser el system prompt del servidor MCP.
- **Fase 4 (Multiagentes):** el orquestador coordina y puede delegar
  sub-tareas a futuros agentes runtime definidos en `agents/`.
