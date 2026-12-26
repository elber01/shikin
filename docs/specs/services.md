# Spec — Capa de servicios (`src/lib/services/`)

> Documentación canónica de la **capa de servicios**: la convención que
> separa la lógica de negocio de los route handlers.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md`.

- **Estado:** `vigente`
- **Skills:** transversal (todas las que tienen `Ubicación Backend` en `src/lib/services/`)
- **Rutas:** `src/app/api/` (todas)
- **Servicio:** `src/lib/services/transactions-service.ts`, `src/lib/services/accounts-service.ts`, `src/lib/services/analytics-service.ts`, `src/lib/services/alerts-service.ts`, `src/lib/services/budgets-service.ts`, `src/lib/services/categories-service.ts`, `src/lib/services/restore-service.ts`, `src/lib/services/undo-service.ts`
- **Última actualización:** `2026-12-14`

## 1. Objetivo

La Fase 0 del bloque de agentes dejó la lógica de negocio **inline en los
route handlers**. La Fase 1 la extrajo a `src/lib/services/`, y la Fase 2
(esta) la **derivó** de tipos y la documentó.

El objetivo de la capa es que la **misma función** sirva a:

- la API REST v1 (agentes externos),
- las rutas internas de sesión (la UI),
- y, en la Fase 3, las **tools MCP**.

Un handler decides **transporte** (auth, permiso, parseo, status, body), nunca
**reglas**.

**Tramo extraído y endurecido (Incremento B, implementado 16-dic-2026):**
algunas rutas internas de sesión siguen con lógica inline y sin pasar por un
servicio: `POST`/`PATCH /api/transactions`, `POST /api/budgets` y el
`GET`/`PATCH`/`DELETE /api/me`. El hardening (`docs/specs/security-hardening.md`)
las extrae a servicios y les aplica la regla de propiedad de referencias; su
éxito y status se preservan.

## 2. Contrato de entrada

### Dos familias

**(a) Servicios con BD** (`db` + scoping por `userId`):

- Reciben `userId` **explícito** (nunca lo deducen de la sesión: la sesión
  es del adaptador).
- El segundo parámetro es el **payload de la ruta** (`unknown` o una
  interfaz propia), no el `Request`.
- Salida: unión discriminada
  `{ ok: true, … } | { ok: false, code: <snake_case>, message, field? }`.

| Servicio | Funciones públicas |
|---|---|
| `src/lib/services/transactions-service.ts` | `recordExpenseForUser`, `recordIncomeForUser`, `updateExpenseForUser`, `updateIncomeForUser`, `deleteApiTransactionForUser`, `deleteTransactionForUser`, `listTransactionsForUser`, `recordRawTransactionForUser` |
| `src/lib/services/accounts-service.ts` | `createAccountForUser`, `updateAccountForUser`, `deleteAccountForUser`, `listAccountsForUser` |
| `src/lib/services/analytics-service.ts` | `getNetWorthForUser`, `getV1MonthlySummaryForUser`, `getMonthlySummaryForUser`, `getBudgetProgressForUser` |
| `src/lib/services/alerts-service.ts` | `getAlertsForUser` |
| `src/lib/services/budgets-service.ts` | `createBudgetForUser`, `updateBudgetForUser` (Ola 3 · F7), `addBudgetItemForUser`, `updateBudgetItemForUser`, `deleteBudgetItemForUser`, `listBudgetsForUser` |
| `src/lib/services/categories-service.ts` | `listCategoriesForUser`, `createCategoryForUser`, `updateCategoryForUser`, `deleteCategoryForUser` |
| `src/lib/services/restore-service.ts` | `restoreForUser` (importación masiva idempotente) |
| `src/lib/services/undo-service.ts` | restore idempotente + undo de lote importado |

**(b) Módulos puros** (cero React / Next / Prisma / BD):

- `src/lib/services/double-entry.ts` → `validateDoubleEntry`.
- `src/lib/finzen/alerts.ts` → `computeAlerts`, `toLegacyAlerts`.
- `src/lib/finzen/domain.ts` → `isCurrencyCode`, `isTransactionType` (guards
  canónicos).
- `src/lib/finzen/category-color.ts` → `normalizeCategoryColor` y familia.

### Reglas del adaptador (route handler)

1. `authenticateV1Request` (v1) o `getServerSession` (interno).
2. `hasPermission(user, 'write')` en las mutaciones v1.
3. `ensureDb()` — **infraestructura**: se queda en el handler, no en el
   servicio. **[IMPLEMENTADO — Incremento B]** toda ruta que toque Prisma
   la llama (hoy solo las v1 y las de auth la invocan; las internas que usan
   `db` directamente quedan fuera). El health check de la BD solo marca la
   instancia «inicializada» si la verificación **pasó**, y en producción
   `ensureDb` no autocrea usuario ni demo key.
4. Parseo del transporte (JSON, query params).
5. Llamada al servicio con el `userId` de la sesión.
6. Traducción `code` → status + body. En las rutas v1 de transacciones esa
   traducción vive **compartida** en `src/lib/http/v1-errors.ts`
   (`transactionErrorResponse`): una sola implementación, mismo status y mismo
   body (`{ success: false, error, message }`).

## 3. Contrato de salida

- **Éxito**: el handler traduce `{ ok: true, … }` al body público de la
  ruta. El shape de wire vive en **la spec de la feature**, no aquí.
- **Fallo**: `{ ok: false, code, message }` → el handler produce
  `{ success: false, error: code, message }` (API v1) o
  `{ error, code }` (rutas internas, forma histórica).
- El `code` es **siempre snake_case** y reutiliza el set del contrato v1
  (`src/lib/auth/__tests__/v1-contract.test.ts`): no se inventan códigos
  nuevos en las rutas v1 sin actualizar su spec **y** `SDD.md` §2.
- **Preservación**: extraer lógica a un servicio **no** puede cambiar un
  status, un payload ni un código de error. Toda corrección va documentada
  en `SDD.md` §2 **antes** de codificarse.

## 4. Errores

| Código | Familia | Origen |
|---|---|---|
| `invalid_amount` | transacciones | `amount` no numérico o `<= 0` |
| `invalid_currency` | transacciones | `currency` no `DOP`/`USD` (PATCH) |
| `invalid_date` | transacciones | `date` no parseable |
| `account_not_found` | transacciones | cuenta explícita inexistente o ajena |
| `no_account` | transacciones | sin cuenta de destino (rama inalcanzable: ver `docs/specs/api-v1.md` §6) |
| `not_found` | todas | no existe o no es del usuario |
| `invalid_transaction` | transacciones | doble entrada inválida o valores heredados no soportados |
| `invalid_payload` | transacciones (legacy) | payload mínimo incompleto |
| `internal_error` | transacciones (legacy) | fallo de escritura |
| `invalid_name`, `invalid_account_type`, `invalid_sub_type`, `invalid_currency`, `invalid_balance`, `invalid_institution`, `invalid_last_four`, `field_not_editable` | cuentas | validación de campos |
| `account_has_transactions` | cuentas | DELETE con historial |
| `name_required`, `system_category_not_deletable`, `category_has_transactions`, `category_in_budget` | categorías | validación y referencias |
| `invalid_category`, `invalid_amount` | presupuestos | validación de la partida |
| `unauthorized`, `invalid_undo_payload`, `invalid_account`, `invalid_category`, `invalid_budget_item`, `undo_batch_too_large`, `undo_conflict`, `undo_dependency_missing`, `undo_batch_conflict`, `undo_failed` | undo | ver `docs/specs/undo.md` |

## 5. Doble entrada y efecto en el patrimonio

- Los servicios de transacciones **construyen** el par real ↔ virtual por
  construcción (`src/lib/services/transactions-service.ts`): el lado virtual
  se deriva de la categoría resuelta.
- El guard de la convención (para el legacy, que manda cuentas explícitas)
  vive en `src/lib/services/double-entry.ts` — un módulo **puro**.
- Los servicios de cuentas y analítica **no** crean ni borran filas de
  `Account` virtuales: `x_<categoryId>` es una convención de string.
- El patrimonio lo calcula `src/lib/services/analytics-service.ts` sobre las
  funciones puras de `src/lib/finzen/finance.ts`.

## 6. Reglas de dominio

1. **Scoping por `userId`**: ningún servicio lee ni escribe datos de otro
   usuario. Ownership primero, luego validación.
2. **Idempotencia donde importa**: `updateAccountForUser` con un patch
   vacío devuelve la cuenta actual (200, sin escritura); `restoreForUser`
   salta los IDs existentes.
3. **0 escrituras en los caminos de error**: los servicios validan **antes**
   de escribir (verificado por los tests de la BD temporal).
4. **Los errores no filtran datos**: el `message` es técnico y en inglés; los
   logs del servidor son saneados (sin correos, descripciones, nombres de
   cuenta, keys ni snapshots).
5. **Los tipos del cliente se derivan**, no se escriben a mano:
   `src/types/db.ts` (ver `docs/specs/client-data-model.md`).
6. **`ensureDb()` no vive en el servicio**: es infraestructura de la ruta.
7. Un servicio **no** decide el status HTTP: devuelve `code` y deja que el
   adaptador lo traduzca.
8. **[IMPLEMENTADO — Incremento B] Propiedad de las referencias:**
   cualquier id referenciado por una escritura (`fromAccountId`/
   `toAccountId` real, `categoryId`) se valida contra el `userId` **antes** de
   escribir — la cuenta real debe ser del usuario; la categoría, propia o
   **global de sistema** (`userId: null` **Y** `isSystem: true`; una
   `isSystem: true` privada de otro usuario **no** autoriza). Cero escrituras
   en el camino de error; un lote inválido no deja escritura parcial.
   Detalle: `docs/specs/security-hardening.md`.
9. **[IMPLEMENTADO — Incremento B] Proyecciones con scope:** toda lectura
   de `Account`/`Category` usada para proyectar una respuesta lleva `userId`
   en el `where` (hoy `updateApiTransactionForUser` y `listTransactionsForUser`
   leen cuentas solo por `id`).

## 7. i18n y a11y

- Los servicios **no** contienen strings visibles de UI: los `message` son
  técnicos (los consume un agente o se traducen en el cliente por su
  `code`).
- Los **datos** que salen de los servicios (nombres de categoría, iconos,
  color) se renderizan con las reglas de `AGENTS.md` §5: nombre localizado
  con `localizedCategoryName()` (`src/lib/finzen/localize.ts`), color como
  token (`src/lib/finzen/category-color.ts`), importes con `formatMoney`
  (`src/lib/finzen/currency.ts`) y `tabular-nums`.
- Las alertas son la **excepción**: su shape canónico incluye `titleEs`,
  `titleEn`, `messageEs`, `messageEn` (datos bilingües por contrato visible).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Servicios de transacciones (ownership, validaciones, 0 escrituras) | `src/lib/services/__tests__/transactions-service.db.test.ts` |
| Servicios de cuentas y categorías | `src/lib/services/__tests__/services.db.test.ts` |
| Analítica (patrimonio, resumen, presupuesto) | `src/lib/services/__tests__/analytics-service.db.test.ts` |
| Alertas (paridad servidor ↔ motor) | `src/lib/services/__tests__/alerts-service.db.test.ts` |
| Presupuestos | `src/lib/services/__tests__/budgets-service.db.test.ts` |
| Importación masiva | `src/lib/services/__tests__/restore-service.db.test.ts` |
| Undo | `src/lib/services/__tests__/undo-service.test.ts` |
| Guard de doble entrada | `src/lib/services/__tests__/double-entry.test.ts` |
| Rate limit compartido | `src/lib/services/__tests__/rate-limit.test.ts`, `src/lib/services/__tests__/rate-limit-store.db.test.ts` |
| E2E de servicios | `scripts/e2e-phase1-services.js` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** transversal — todas las entradas de `skills.md` §1,
§2 y §3 que declaran `Ubicación Backend: src/lib/services/...`. En concreto:
`get_net_worth`, `get_financial_summary`, `list_transactions`,
`budget_progress`, `alerts`, `list_categories`, `list_accounts`,
`record_expense`, `record_income`, `update_transaction`, `delete_transaction`,
`create_account`, `update_account`, `delete_account`, `add_budget_item`,
`update_budget_item`, `delete_budget_item`, `backup_restore` y
`destructive_undo`.

**Specs relacionadas:**

- `docs/specs/api-v1.md` — los contratos que estos servicios implementan.
- `docs/specs/legacy-deprecation.md` — las rutas legacy que los comparten.
- `docs/specs/accounts-categories.md` — el CRUD de cuentas y categorías.
- `docs/specs/budgets.md` — presupuestos y partidas.
- `docs/specs/alerts.md` — el motor puro que `alerts-service` alimenta.
- `docs/specs/undo.md` — el servicio de undo.
- `docs/specs/client-data-model.md` — los tipos derivados.
- `docs/specs/security-hardening.md` — el hardening de referencias y de
  `ensureDb` que la capa debe aplicar (Incremento B, aprobado).
