# Spec — Presupuestos y partidas

> Documentación canónica de los **presupuestos**: el periodo que abarcan, sus
> partidas (categoría + monto planificado + umbral de alerta) y el cálculo del
> progreso (gastado vs. planificado).
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` §1 (`budget_progress`) y §2
> (`add_budget_item`, `update_budget_item`, `delete_budget_item`).

- **Estado:** `vigente`
- **Skills:** `budget_progress`, `add_budget_item`, `update_budget_item`, `delete_budget_item`
- **Rutas:** `src/app/api/budgets/route.ts`, `src/app/api/budgets/[budgetId]/route.ts` (PATCH — Ola 3 · F7), `src/app/api/budgets/[budgetId]/items/route.ts`, `src/app/api/budgets/[budgetId]/items/[itemId]/route.ts`, `src/app/api/v1/budget-progress/route.ts`
- **Servicio:** `src/lib/services/budgets-service.ts` (partidas + presupuesto), `src/lib/services/analytics-service.ts` (`getBudgetProgressForUser`), `src/lib/finzen/budget-period.ts` (periodo + presets)
- **Última actualización:** `2026-12-26` (Ola 3 · **Fase 2**: F2 moneda por partida + F7 presupuestos multi-mes — implementados; la Fase 0 trajo `BudgetItem.currency` al schema y `docs/specs/fx-rates.md` las tasas)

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
   que no cuadran (`AGENTS.md` §5). La Ola 3 · F7 expuso el periodo en la UI
   (diálogo con presets + edición vía `PATCH /api/budgets/:budgetId`).
2. **La moneda**: cada partida declara su moneda (`BudgetItem.currency`,
   Ola 3 · F2). El wire v1 **sigue devolviendo `planned` tal cual**
   (contrato congelado); la conversión a magnitudes homogéneas vive en la UI
   (cliente, tasas vivas del store) y en el opt-in `convertPlanned` del
   servicio interno — ver §6 regla 9.
3. **Las partidas se persisten de verdad**: antes de la Fase 1 el store
   *faktaba* la partida con un id temporal y se perdía al recargar. Hoy existe
   `POST /api/budgets/[budgetId]/items` con sus reglas en un servicio.

## 2. Contrato de entrada

### Modelo

| Modelo | Campos |
|---|---|
| `Budget` | `id, userId, name, period` (def `monthly`), `startDate, endDate, createdAt` |
| `BudgetItem` | `id, budgetId, categoryId, plannedAmount, currency` (def `USD` — **Ola 3 · F2 implementada**: el servicio la acepta, la valida con `isCurrencyCode` y la proyecta; ver §6 regla 9), `alertThresholdPct` (def 80), `createdAt` |

### Rutas internas (sesión NextAuth)

| Ruta | Entrada | Salida |
|---|---|---|
| `GET /api/budgets` | — | `200 [Budget con items y category]` (orden `createdAt desc`) |
| `POST /api/budgets` | `{ name?, period?, startDate?, endDate?, items? }` — items con `currency?` (**Ola 3 · F2**); periodo validado (**Ola 3 · F7**: ver abajo) | `200 Budget` (nombre por defecto según el idioma del usuario) |
| `PATCH /api/budgets/:budgetId` | `{ name?, startDate?, endDate? }` — **Ola 3 · F7** (edición del presupuesto: nombre + periodo) | `200 Budget` (con items y category) |
| `POST /api/budgets/:budgetId/items` | `{ categoryId, plannedAmount, alertThresholdPct?, currency? }` — `currency` (**Ola 3 · F2**): enum cerrado `USD\|DOP\|EUR\|USDT\|BTC`, def `USD`; inválida ⇒ `422 invalid_currency` | `201 BudgetItemPublic` (incluye `currency`) |
| `PATCH /api/budgets/:budgetId/items/:itemId` | `{ plannedAmount?, alertThresholdPct?, currency? }` — `currency` (**Ola 3 · F2**) | `200 BudgetItem` |
| `DELETE /api/budgets/:budgetId/items/:itemId` | — | `200 { success, deleted, undoReceipt }` |

- En `POST /api/budgets`, si **no hay** `startDate`/`endDate`, se usa el
  **mes natural** del mes actual (comportamiento de hoy, intacto). Si se
  indica **al menos uno** de los extremos, se exigen **ambos**, fechas reales
  (`YYYY-MM-DD` o ISO con hora) y `endDate >= startDate` ⇒ si no,
  `422 invalid_period` con **0 escrituras** (Ola 3 · F7). El nombre por
  defecto es `"<mes> <año>"` localizado (`es-DO` / `en-US` según
  `user.preferredLang`).
- En `PATCH /api/budgets/:budgetId`, el periodo se **resuelve contra la fila**
  (lo indicado manda; lo ausente se conserva) y se valida el rango final con
  la misma regla ⇒ `422 invalid_period`. Un patch **vacío** es un no-op
  (devuelve la fila sin escribir). Presupuesto ajeno ⇒ `404 not_found`.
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
  "currency": "USD", "alertThresholdPct": 80,
  "category": { "id": "…", "name": "…", "nameEs": "…", "nameEn": "…",
                "icon": "…", "color": "cat-1", "direction": "expense",
                "isSystem": false, "sortOrder": 3 } }
```

- **Ola 3 · F2 (implementada)**: la partida tiene `currency` (def `USD` —
  columna del schema desde la Fase 0). `BudgetItemPublic` la proyecta y el
  DTO cliente `BudgetItemDto.currency` la deriva (ver
  `docs/specs/client-data-model.md`). El wire v1 **no cambia**:
  `GET /api/v1/budget-progress` sigue devolviendo `planned` tal cual
  (contrato v1 congelado — la columna no se proyecta al wire v1).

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
| `invalid_currency` | 422 | **[IMPLEMENTADO — Ola 3 · F2]** `currency` de la partida fuera del enum cerrado `USD\|DOP\|EUR\|USDT\|BTC` (el schema la guarda como `String` con def `USD`; el guard canónico es `isCurrencyCode` de `src/lib/finzen/domain.ts`). También en el lote de `POST /api/budgets`: un item con moneda inválida aborta el lote (**0 escrituras**) |
| `invalid_period` | 422 | **[IMPLEMENTADO — Ola 3 · F7]** `startDate`/`endDate` con fecha inexistente, un solo extremo indicado, o `endDate < startDate` — en `POST /api/budgets` y en `PATCH /api/budgets/:budgetId` (rango resuelto contra la fila) |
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
9. **Moneda de la partida (Ola 3 · F2 — implementada)**:
   `BudgetItem.currency` (def `USD`) da moneda propia al planificado.
   - La moneda pasa el guard canónico (`isCurrencyCode` de
     `src/lib/finzen/domain.ts`) — inválida ⇒ `422 invalid_currency`, 0
     escrituras (misma disciplina que `invalid_category`; en el lote de
     `POST /api/budgets` aborta el lote completo antes de escribir).
   - El progreso (`spent` vs `planned`) es comparable **en la misma
     moneda**. Hoy la alineación vive **fuera** del wire v1:
     - el servicio interno `getBudgetProgressForUser()` tiene opt-in
       `options.convertPlanned` (convierte `planned` de `item.currency` a la
       `baseCurrency` con las tasas de la caché FX en BD —
       `getLatestCachedRates()`, lectura pura que nunca fetchea; sin dato
       ⇒ estáticos `FX_RATES`). **Default `false`** ⇒ comportamiento
       byte-idéntico de hoy (v1, legacy y MCP no se tocan).
     - la UI interna (`budgets-view.tsx`) convierte `planned` Y `spent` en
       el cliente con **las mismas tasas vivas** del store (`fxRates`,
       cargadas por `loadData` desde `GET /api/fx/rates`) ⇒ magnitudes
       homogéneas y `formatMoney` con el símbolo de la `baseCurrency`.
   - El contrato v1 `GET /api/v1/budget-progress` **no cambia** (`planned`
     sigue tal cual — congelado); una conversión en v1 exigiría una
     decisión de contrato aparte (documentada en `SDD.md` §2 antes de
     codificarse).
10. **Presupuestos multi-mes (Ola 3 · F7 — UI expuesta)**: el modelo **ya
    los soporta** — el periodo es `startDate`…`endDate` (puede abarcar varios
    meses) y `budgetPeriodRange` mide el gasto de todo el periodo (regla 6).
    La Ola 3 · F7 añadió:
    - **Validación del periodo** en `createBudgetForUser` (ambos extremos o
      ninguno; fechas reales; `endDate >= startDate`) ⇒ `422 invalid_period`.
    - **Edición** vía `PATCH /api/budgets/:budgetId` (nombre + periodo; el
      rango se resuelve contra la fila y se valida el resultado).
    - **UI**: el rango del presupuesto es visible (subtítulo del encabezado,
      derivado del MISMO `budgetPeriodRange` que usa el cálculo y el
      drill-down) y editable con un diálogo de presets (`thisMonth`,
      `nextMonth`, `quarter`, `semester` — `budgetPeriodPresetRange`, módulo
      puro — + fechas personalizadas).
    Queda como opción futura (decisión pendiente del dueño): objetivos por
    mes dentro del periodo.

### Límites conocidos (bugs latentes — NO se arreglan aquí)

| Límite | Dónde | Consecuencia |
|---|---|---|
| **`POST /api/budgets` crea items sin validar** | ruta interna (handler inline) | los `items[].categoryId` se escriben tal cual (**sin** comprobar existencia ni propiedad). **Corregido en el Incremento B** (no en esta spec): validar todo el lote antes de escribir → `422 invalid_category` y 0 escrituras — `docs/specs/security-hardening.md` |
| **`isSystem: true` ajena pasa la validación de partida** | `addBudgetItemForUser()` | la comprobación es `OR: [{ userId }, { isSystem: true }]` ⇒ una categoría **privada de otro usuario** con `isSystem: true` se acepta. **Corregido en el Incremento B**: la global es solo `userId: null` **Y** `isSystem: true` — `docs/specs/security-hardening.md` |
| `planned` **sin moneda** en el wire v1 | `getBudgetProgressForUser()` | `BudgetItem.currency` existe desde la Ola 3 · F2, pero el contrato v1 está **congelado**: `planned` se sigue devolviendo tal cual y `spent` se convierte a `baseCurrency` ⇒ en v1 siguen siendo magnitudes heterogéneas hasta una decisión de contrato aparte. La conversión SÍ existe fuera de v1: opt-in `convertPlanned` del servicio + UI cliente con tasas vivas (regla 9) |
| ~~`plannedAmount` **sin moneda** en la UI~~ | ~~`BudgetsView`~~ | **CERRADO — Ola 3 · F2**: la UI convierte `planned` y `spent` a la `baseCurrency` con las mismas tasas vivas del store y muestra ambas con `formatMoney` + símbolo; cada partida declara su moneda (selector en el diálogo de partida) |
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
  Ola 3 · F2/F7 añaden: `budgets.currency`, `budgets.errorInvalidCurrency`,
  `budgets.period`, `budgets.editBudget`, `budgets.newBudget`,
  `budgets.budgetName`, `budgets.periodFrom`, `budgets.periodTo`,
  `budgets.presetThisMonth`, `budgets.presetNextMonth`,
  `budgets.presetQuarter`, `budgets.presetSemester`, `budgets.presetCustom`,
  `budgets.budgetUpdated`, `budgets.budgetCreated`,
  `budgets.errorInvalidPeriod`.
- **Dinero**: `tabular-nums` + `formatMoney` (`src/lib/finzen/currency.ts`).
  Desde la Ola 3 · F2 el `planned` se muestra **convertido a la
  `baseCurrency`** (mismas tasas vivas que `spent`) y con su símbolo — ya no
  se pinta un número plano sin moneda.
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
| Moneda por partida (F2): válida persistida, inválida ⇒ `invalid_currency` + 0 escrituras; periodo (F7): inválido ⇒ `invalid_period` + 0 escrituras; `updateBudgetForUser` | `src/lib/services/__tests__/budgets-service.db.test.ts` |
| Progreso de presupuesto (periodo del presupuesto vs. mes natural) + `convertPlanned` opt-in (F2) + rango multi-mes (F7) | `src/lib/services/__tests__/analytics-service.db.test.ts` |
| `budgetPeriodRange` + presets + `extractCalendarDate` (fichero puro) | `src/lib/finzen/__tests__/budget-period.test.ts` |
| Undo de partida con `currency` (restore + 0 escrituras en caminos de error + recibo del shape viejo falla) | `src/lib/services/__tests__/undo-service.test.ts` |
| Lector de tasas de solo lectura `getLatestCachedRates` (nunca fetchea, nunca lanza) | `src/lib/services/__tests__/fx-service.db.test.ts` |
| Contrato de la ruta v1 `budget-progress` | `src/lib/services/__tests__/v1-endpoints.db.test.ts` |
| E2E de servicios de la Fase 1 (ruta `budget-progress`) | `scripts/e2e-phase1-services.js` |
| Manual: añadir partida → recargar → persiste; editar periodo con presets | en la UI (Presupuestos) |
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
- `docs/specs/fx-rates.md` — la Ola 3: tasas en vivo que valúan `spent` y
  (en los pasos siguientes) la moneda por partida; `BudgetItem.currency` nace
  de ahí.
- `SDD.md` §4.4 — modelos/columnas aditivos de la Ola 3 (Fase 0).
