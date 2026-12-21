# Spec — Presupuestos y partidas

> Documentación canónica de los **presupuestos**: el periodo que abarcan, sus
> partidas (categoría + monto planificado + umbral de alerta) y el cálculo del
> progreso (gastado vs. planificado).
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` §1 (`budget_progress`) y §2
> (`add_budget_item`, `update_budget_item`, `delete_budget_item`).

- **Estado:** `vigente`
- **Skills:** `budget_progress`, `add_budget_item`, `update_budget_item`, `delete_budget_item`
- **Rutas:** `src/app/api/budgets/route.ts`, `src/app/api/budgets/[budgetId]/items/route.ts`, `src/app/api/budgets/[budgetId]/items/[itemId]/route.ts`, `src/app/api/v1/budget-progress/route.ts`
- **Servicio:** `src/lib/services/budgets-service.ts` (partidas), `src/lib/services/analytics-service.ts` (`getBudgetProgressForUser`), `src/lib/finzen/budget-period.ts` (periodo)
- **Última actualización:** `2026-12-14`

## 1. Objetivo

Un presupuesto es la **intención** del usuario ("voy a gastar 8 000 en
alimentación este mes") y las partidas son su desglose por categoría. El
progreso compara la intención con la realidad (el gasto registrado en las
transacciones).

Tres cosas hacen que este spec exista:

1. **El periodo**: un presupuesto puede abarcar **varios meses**
   (`startDate`…`endDate`). El importe gastado que se muestra y el destino
   del drill-down deben usar **SIEMPRE el mismo rango**: si el número fuera
   de un solo mes y el destino de todo el presupuesto, el usuario vería cifras
   que no cuadran (`AGENTS.md` §5).
2. **La moneda**: `BudgetItem` **no tiene columna de moneda** ⇒ `planned` se
   devuelve tal cual y `spent` sí se convierte a la `baseCurrency` del
   usuario. Son magnitudes heterogéneas: es un **límite conocido** del modelo,
   documentado abajo.
3. **Las partidas se persisten de verdad**: antes de la Fase 1 el store
   *faktaba* la partida con un id temporal y se perdía al recargar. Hoy existe
   `POST /api/budgets/[budgetId]/items` con sus reglas en un servicio.

## 2. Contrato de entrada

### Modelo

| Modelo | Campos |
|---|---|
| `Budget` | `id, userId, name, period` (def `monthly`), `startDate, endDate, createdAt` |
| `BudgetItem` | `id, budgetId, categoryId, plannedAmount, alertThresholdPct` (def 80), `createdAt` |

### Rutas internas (sesión NextAuth)

| Ruta | Entrada | Salida |
|---|---|---|
| `GET /api/budgets` | — | `200 [Budget con items y category]` (orden `createdAt desc`) |
| `POST /api/budgets` | `{ name?, period?, startDate?, endDate?, items? }` | `200 Budget` (nombre por defecto según el idioma del usuario) |
| `POST /api/budgets/:budgetId/items` | `{ categoryId, plannedAmount, alertThresholdPct? }` | `201 BudgetItemPublic` |
| `PATCH /api/budgets/:budgetId/items/:itemId` | `{ plannedAmount?, alertThresholdPct? }` | `200 BudgetItem` |
| `DELETE /api/budgets/:budgetId/items/:itemId` | — | `200 { success, deleted, undoReceipt }` |

- En `POST /api/budgets`, si no hay `startDate`/`endDate`, se usa el **mes
  natural** del mes actual. El nombre por defecto es
  `"<mes> <año>"` localizado (`es-DO` / `en-US` según `user.preferredLang`).
- `alertThresholdPct` se **acota** a `1..100` (def 80) tanto en el alta como
  en la edición.

### Ruta v1 `GET /api/v1/budget-progress`

- Auth: `X-API-Key` / `Authorization: Bearer` · permiso `read` · rate limit
  compartido `key:<sha256>` (60 req/min).
- Query: `month?` (`YYYY-MM`).
  - **Sin** `month` → el periodo es el **propio del presupuesto**
    (`budgetPeriodRange`: `startDate`…`endDate`).
  - **Con** `month` válido → el mes natural de ese mes.
  - `month` inválido → `400 invalid_month`.

## 3. Contrato de salida

### `GET /api/v1/budget-progress` — 200

```json
{ "success": true,
  "currency": "USD",
  "period": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "scope": "month" | "budget_period" },
  "count": 3,
  "budgetProgress": [
    { "category": "Alimentación", "categoryEs": "Alimentación", "icon": "🍔",
      "planned": 8000, "spent": 5200, "remaining": 2800, "pct": 65, "threshold": 80 }
  ] }
```

- `pct = planned > 0 ? (spent / planned) * 100 : 0`.
- `remaining = planned − spent`.
- `category` / `categoryEs` / `icon` conservan los **defaults históricos**:
  `'Unknown'` / `'Unknown'` / `'📦'` cuando la categoría no está.

### `POST /api/budgets/:budgetId/items` — 201

```json
{ "id": "…", "budgetId": "…", "categoryId": "…", "plannedAmount": 8000,
  "alertThresholdPct": 80,
  "category": { "id": "…", "name": "…", "nameEs": "…", "nameEn": "…",
                "icon": "…", "color": "cat-1", "direction": "expense",
                "isSystem": false, "sortOrder": 3 } }
```

### `DELETE /api/budgets/:budgetId/items/:itemId` — 200

```json
{ "success": true, "deleted": { …snapshot… }, "undoReceipt": "…" }
```

El DELETE **emite recibo de undo** (ver `docs/specs/undo.md`).

## 4. Errores

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión (rutas internas) |
| `not_found` | 404 | el presupuesto no existe **o no es del usuario**; o la partida no pertenece al presupuesto |
| `invalid_category` | 422 | la categoría no existe, no es del usuario y no es de sistema. **[IMPLEMENTADO — Incremento B]** también en `POST /api/budgets`: un lote con **cualquier** item cuya categoría sea inválida o ajena responde `422 invalid_category` y no escribe **nada** (ni presupuesto ni items) — `docs/specs/security-hardening.md` |
| `invalid_amount` | 422 | `plannedAmount` no es finito o es `< 0` |
| `invalid_month` | 400 | `month` con formato distinto de `YYYY-MM` (ruta v1) |
| `missing_api_key` / `invalid_api_key` | 401 | auth v1 |
| `forbidden` | 403 | la key v1 no tiene permiso `read` |
| `rate_limited` | 429 | más de 60 req/min en la ventana de la key |

- En las rutas internas el body de error es `{ error, code }` (forma histórica);
  en v1 es `{ success: false, error, message }`.
- Los caminos de error hacen **0 escrituras** (verificado por los tests de la
  BD temporal).

## 5. Doble entrada y efecto en el patrimonio

- Los presupuestos **no crean transacciones** ni mueven cuentas: el
  `plannedAmount` es una **intención**, no un asiento.
- El `spent` se calcula leyendo las transacciones de tipo `expense` del
  usuario en el periodo y **sumando por `categoryId`** (eje de clasificación),
  convertido a la `baseCurrency`.
- Un presupuesto **no altera el patrimonio**: solo lo mide. El patrimonio
  depende de los saldos de las cuentas reales (`asset + investment + equity −
  liability`).
- Borrar una partida **no toca** las transacciones de esa categoría: la
  categoría es un eje de clasificación, no el otro extremo del asiento.
- Borrar una **categoría** que está en un presupuesto sí se rechaza
  (`409 category_in_budget`): la partida apuntaría a una categoría inexistente.

## 6. Reglas de dominio

1. **Ownership primero**: el presupuesto debe pertenecer al usuario
   (`{ id: budgetId, userId }`); si no, `not_found` (una fila ajena es
   indistinguible de "no existe").
2. **La categoría de una partida** debe existir y ser **del usuario** o **de
   sistema** (`isSystem`) ⇒ no hay escritura cruzada entre usuarios.
3. **`plannedAmount`**: finito y `>= 0` (0 es válido: una partida sin gasto
   previsto). Nunca se escribe `NaN`.
4. **`alertThresholdPct`**: entero acotado a `1..100`, defecto `80`.
5. **El presupuesto elegido es el primero del usuario** (`findFirst` sin
   `orderBy`), igual que en el resto del repo. `GET /api/budgets` sí ordena
   por `createdAt desc`.
6. **El periodo es el del presupuesto** (`budgetPeriodRange`):
   - `startDate` y `endDate` válidos y coherentes (`endDate >= startDate`) ⇒
     rango **completo** (un presupuesto multi-mes muestra el gasto de todo su
     periodo, no solo el del primer mes).
   - `endDate` ausente, inválido o anterior a `startDate` ⇒ fallback al **mes
     natural** de `startDate`.
   - sin `startDate` válido ⇒ el **mes natural** de `now`.
7. **El drill-down usa el mismo periodo que el cálculo**: el destino del
   drill-down desde una partida es `?view=transactions&category=<id>&from=…&to=…`
   con el rango del periodo mostrado.
8. **Los agregados compuestos no son clicables**: el total del presupuesto y
   el ratio de ahorro no son destino de drill-down (`AGENTS.md` §5).

### Límites conocidos (bugs latentes — NO se arreglan aquí)

| Límite | Dónde | Consecuencia |
|---|---|---|
| **`POST /api/budgets` crea items sin validar** | ruta interna (handler inline) | los `items[].categoryId` se escriben tal cual (**sin** comprobar existencia ni propiedad). **Corregido en el Incremento B** (no en esta spec): validar todo el lote antes de escribir → `422 invalid_category` y 0 escrituras — `docs/specs/security-hardening.md` |
| **`isSystem: true` ajena pasa la validación de partida** | `addBudgetItemForUser()` | la comprobación es `OR: [{ userId }, { isSystem: true }]` ⇒ una categoría **privada de otro usuario** con `isSystem: true` se acepta. **Corregido en el Incremento B**: la global es solo `userId: null` **Y** `isSystem: true` — `docs/specs/security-hardening.md` |
| `planned` **sin moneda** | `getBudgetProgressForUser()` | `BudgetItem` no tiene columna de moneda ⇒ `planned` se devuelve tal cual y `spent` sí se convierte a `baseCurrency` ⇒ son magnitudes heterogéneas |
| `plannedAmount` **sin moneda** en la UI | `BudgetsView` | el número planificado se muestra sin símbolo de moneda mientras el gastado sí se convierte |
| Un solo presupuesto activo | `findFirst` sin `orderBy` | con varios presupuestos, la analítica siempre usa el primero; el modelo no tiene el flag "activo" |
| `period` no condiciona el cálculo | `getBudgetProgressForUser()` | `Budget.period` (`monthly`/`yearly`/…) se guarda pero el gasto se mide por el rango de fechas, no por el tipo de periodo |

## 7. i18n y a11y

- Toda string visible de la vista de presupuestos vive en
  `src/lib/finzen/i18n.ts` (es + en) y se consume con `translations[locale]`:
  `budgets.title`, `budgets.new`, `budgets.spent`, `budgets.left`,
  `budgets.overBudget`, `budgets.approaching`, `budgets.emptyTitle`,
  `budgets.emptyHint`, `budgets.invalidAmount`, `budgets.errorNotFound`,
  `budgets.errorInvalidCategory`, `budgets.errorInvalidAmount`,
  `budgets.deleteTitle`, `budgets.deleteBody`, `budgets.cancel`,
  `budgets.delete`, `budgets.add`, `budgets.saveChanges`,
  `budgets.alertAt`, `budgets.selectCategory`, `budgets.duplicate`, etc.
- **Dinero**: `tabular-nums` + `formatMoney` (`src/lib/finzen/currency.ts`).
  El `planned` sin moneda se muestra **sin símbolo** (no se inventa una moneda).
- **Colores**: solo tokens semánticos (`var(--income)`, `var(--expense)`,
  `bg-surface`, `text-muted-foreground`); el color de categoría se pinta con
  `categoryColorVar()` (`src/lib/finzen/category-color.ts`).
- **Accesibilidad**: el drill-down desde una partida es un
  `<button type="button">` real con `aria-label` i18n que incluye el dato
  real (categoría + importe + periodo); los estados de carga usan `Skeleton`;
  el estado vacío muestra mensaje + acción clara.
- **Acciones**: los errores de las acciones (crear/editar/borrar una partida)
  son **toast**, nunca una pantalla completa; el borrado ofrece el **undo** de
  10 s.

## 8. Verificación

| Qué | Dónde |
|---|---|
| Servicios de partidas: ownership, validaciones, 0 escrituras | `src/lib/services/__tests__/budgets-service.db.test.ts` |
| Progreso de presupuesto (periodo del presupuesto vs. mes natural) | `src/lib/services/__tests__/analytics-service.db.test.ts` |
| `budgetPeriodRange` (fichero puro) | `src/lib/finzen/__tests__/budget-period.test.ts` |
| Contrato de la ruta v1 `budget-progress` | `src/lib/services/__tests__/v1-endpoints.db.test.ts` |
| E2E de servicios de la Fase 1 (ruta `budget-progress`) | `scripts/e2e-phase1-services.js` |
| Manual: añadir partida → recargar → persiste | en la UI (Presupuestos) |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `budget_progress` (la lectura pública),
`add_budget_item`, `update_budget_item`, `delete_budget_item` (las mutaciones
internas), `alerts` (la regla 1 usa el mismo periodo).

**Specs relacionadas:**

- `docs/specs/api-v1.md` — el contrato de `GET /api/v1/budget-progress`.
- `docs/specs/services.md` — `budgets-service.ts` y `analytics-service.ts`.
- `docs/specs/alerts.md` — la regla de umbral de presupuesto.
- `docs/specs/undo.md` — el recibo que emite el DELETE de una partida.
- `docs/specs/accounts-categories.md` — la integridad al borrar categorías.
- `docs/specs/client-data-model.md` — los DTOs de `Budget` y `BudgetItem`.
- `docs/specs/security-hardening.md` — la validación del lote de
  `POST /api/budgets` y la categoría global estricta (Incremento B, aprobado).
