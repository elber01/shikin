# Spec — Motor de alertas (5 reglas)

> Documentación canónica del **motor puro de alertas**: las 5 reglas que
> traducen los datos del usuario en avisos accionables. Es una **única
> implementación** consumida por el cliente y por el servidor.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` §1 (`alerts`).

- **Estado:** `vigente`
- **Skills:** `alerts`, `shared_alerts_engine`
- **Rutas:** `src/app/api/v1/alerts/route.ts`, `src/app/api/agent/summary/route.ts` (proyección legacy), `src/hooks/use-alerts.ts` (cliente, sin ruta)
- **Servicio:** `src/lib/finzen/alerts.ts` (motor puro), `src/lib/services/alerts-service.ts` (carga de datos)
- **Última actualización:** `2026-12-02`

## 1. Objetivo

Shikin avisa al usuario de cinco situaciones que el panel no puede mostrar por
sí solo: que se está agotando el presupuesto, que una categoría se ha disparado
respecto a su media, que el ratio de ahorro es bajo, que el mes va JUSTO (o
negativo) según el ritmo de gasto, y que hay una transacción inusual en una
categoría.

Antes de la Fase 1 estas reglas vivían **dentro del hook del cliente**, así
que el servidor (la API v1 y la legacy) las recalculaba con otro código: los
números del agente y los del panel podían divergir. Hoy hay **un solo motor
puro** (`src/lib/finzen/alerts.ts`) y las tres superficies lo consumen.

Este spec fija las **5 reglas**, sus **umbrales**, el **orden de salida**, el
**shape canónico** (`Alert` + `AlertData`) y la **política de periodo** del
presupuesto, que es un **parámetro** del motor, no una segunda implementación.

## 2. Contrato de entrada

### Motor (`computeAlerts`)

```ts
interface AlertEngineInput {
  transactions: AlertEngineTransaction[]; // { id, type, amount, currency, categoryId, description, occurredOn }
  budget: AlertEngineBudget | null;       // { id, startDate?, endDate?, items[] }
  categories: AlertEngineCategory[];      // { id, name, nameEs }
  baseCurrency: CurrencyCode;
  referenceDate: Date;                    // mes de referencia de las reglas
  budgetScope?: 'reference_month' | 'budget_period'; // defecto: 'reference_month'
}
```

- `transactions` es la lista **completa** del usuario: la regla 5 compara el
  mes actual contra el promedio **histórico** de la categoría.
- `budget` es el **primer** presupuesto del usuario (`findFirst` sin `orderBy`),
  igual que el resto del repo.
- `categories` debe incluir las **de sistema** (`userId: null`): una partida
  puede apuntar a una categoría de sistema y excluirla cambiaría el título de
  la alerta.
- `budgetScope` declara la política de periodo del presupuesto:
  - `reference_month` → el mes natural de `referenceDate` (comportamiento
    visible actual del **cliente** y de la ruta **legacy**).
  - `budget_period` → el rango `startDate…endDate` del presupuesto
    (`budgetPeriodRange`), que usan los **sucesores v1**.

### Servicio (`getAlertsForUser`)

- Entrada: `{ userId: string, referenceDate?: Date, budgetScope?: AlertBudgetScope }`.
- Carga: `user.baseCurrency` (fallback `'USD'` si no es una moneda válida),
  el presupuesto con sus partidas, las categorías (propias + de sistema) y
  **todas** las transacciones del usuario.

### Ruta `GET /api/v1/alerts`

- Auth: `X-API-Key` / `Authorization: Bearer` (`authenticateV1Request`) ·
  permiso `read` · rate limit compartido `key:<sha256>` (60 req/min).
- Query: `month?` (`YYYY-MM`). Sin `month` → mes actual (el `month` es
  **opcional**). `month` inválido → `400 invalid_month`.
- La ruta usa **siempre** `budgetScope: 'budget_period'`.

## 3. Contrato de salida

### Shape canónico (`Alert`)

```ts
interface Alert {
  id: string;
  type: 'budget_threshold' | 'expense_spike' | 'savings_suggestion'
      | 'cash_flow_forecast' | 'unusual_transaction';
  severity: 'info' | 'warning' | 'critical';
  titleEs: string; titleEn: string;
  messageEs: string; messageEn: string;
  data: AlertData; // discriminado por `kind`
}
```

`AlertData` es una unión discriminada por `kind`
(`budget_threshold` · `expense_spike` · `savings_suggestion` ·
`cash_flow_forecast` · `unusual_transaction`), de modo que la **proyección
legacy no tiene que parsear textos**.

### Ruta `GET /api/v1/alerts` — 200

```json
{ "success": true, "month": "YYYY-MM", "currency": "USD", "count": 3,
  "alerts": [ { "id": "...", "type": "...", "severity": "...",
                "titleEs": "...", "titleEn": "...",
                "messageEs": "...", "messageEn": "...", "data": { … } } ] }
```

### Proyección legacy (`toLegacyAlerts`)

La ruta `/api/agent/summary` proyecta el resultado canónico a su shape
histórico, **sin cambiarlo**:

```json
{ "severity": "critical" | "warning", "message": "…" }
```

- Solo `budget_threshold` y `savings_suggestion` se proyectan.
- La severidad legacy nunca es `info`.
- Los mensajes legacy son **byte a byte** los que emitía la ruta antes de la
  Fase 1 (`"<categoryName>: budget exceeded (N%)"`,
  `"<categoryName>: approaching limit (N%)"`,
  `"Savings ratio is N.N% (below 10%)"`).

### Orden de salida

El motor emite siempre en este orden: **presupuesto → pico → ahorro →
pronóstico → transacción inusual**. Dentro de la regla 1, el orden es el de
las partidas del presupuesto.

## 4. Errores

| Código | Status | Cuándo |
|---|---|---|
| `invalid_month` | 400 | `month` con formato distinto de `YYYY-MM` **o** con un mes fuera de 1..12 (`parseMonthKey()` → `null`). En `/api/v1/alerts` el `month` es **opcional**: sin él ⇒ `200` con el mes actual (ruta v1) |
| `missing_api_key` | 401 | sin `X-API-Key` ni `Authorization` |
| `invalid_api_key` | 401 | key inexistente, inactiva o expirada |
| `forbidden` | 403 | la key no tiene permiso `read` |
| `rate_limited` | 429 | más de 60 req/min en la ventana de la key |

El motor puro **no falla**: es una función total (datos ausentes ⇒ regla no
disparada). El servicio tampoco devuelve errores de negocio: si la BD falla,
el error sale de la ruta.

## 5. Doble entrada y efecto en el patrimonio

- El motor **no escribe nada**: es una función pura de lectura. No toca el
  patrimonio.
- El gasto que consume es el de las transacciones de tipo `expense`, con la
  **categoría** como eje de clasificación (no como asiento): el motor no
  distingue la cuenta virtual `x_<categoryId>` porque no necesita el lado
  contable.
- La conversión a `baseCurrency` (`convertAmount`) se aplica a **todos** los
  importes del motor ⇒ las reglas 2, 3, 4 y 5 comparan magnitudes
  homogéneas.
- Un movimiento **entre cuentas reales** (`transfer`) no altera el patrimonio y
  tampoco dispara ninguna regla.

## 6. Reglas de dominio

Las 5 reglas, con sus umbrales exactos:

1. **`budget_threshold`** — por cada partida: `pct = spent / plannedAmount * 100`
   (`plannedAmount <= 0` ⇒ `pct = 0`).
   - `pct >= 100` → `severity: 'critical'`, id `budget_over_<itemId>`.
   - `pct >= alertThresholdPct` (y `< 100`) → `severity: 'warning'`, id
     `budget_warn_<itemId>`.
   - El gasto se mide en el mes de referencia (`reference_month`) o en el
     periodo del presupuesto (`budget_period`).
2. **`expense_spike`** — el gasto del mes de referencia de una categoría
   supera en **más del 50 %** su promedio de los **3 meses anteriores**.
   - Requiere **≥ 2 meses** de historia y un promedio **≥ 100** (en moneda
     base): si no, la regla no dispara (evita ruido con categorías pequeñas).
   - `severity: 'warning'`, id `spike_<categoryId>`.
3. **`savings_suggestion`** — con ingresos del mes **> 0**, si
   `savingsRatio = (income − expenses) / income * 100 < 10`.
   - `savingsRatio < 0` → `severity: 'critical'` ("gastos superan ingresos").
   - `0 <= savingsRatio < 10` → `severity: 'warning'`.
   - Sin ingresos del mes ⇒ la regla no dispara (`savingsRatio` = 0 pero no se
     muestra: no hay base real).
4. **`cash_flow_forecast`** — solo si hay gasto del mes (`monthExpenses > 0`) y
   el día de referencia es **> 5** (los primeros días no proyectan).
   - `projectedExpenses = (monthExpenses / día) × días del mes`;
     `projectedBalance = income − projectedExpenses`.
   - `projectedBalance < 0` → `severity: 'critical'` (id `forecast_negative`).
   - `0 < projectedBalance < income * 0.1` → `severity: 'info'`
     (id `forecast_tight`).
5. **`unusual_transaction`** — una transacción del mes de referencia es
   **> 3×** el promedio **histórico** (todo el historial) de su categoría.
   - Requiere un promedio **≥ 50** (moneda base) y la categoría debe tener al
     menos una transacción en el mes actual.
   - **Una sola alerta por categoría** (la primera que cumple).
   - `severity: 'info'`, id `unusual_<transactionId>`.

### Reglas transversales

1. **Una sola implementación**: cliente (`src/hooks/use-alerts.ts`) y servidor
   (`src/lib/services/alerts-service.ts`) llaman a `computeAlerts()`. Prohibido
   reimplementar una regla en otro fichero.
2. **Los ids, títulos y mensajes son CONTRATO VISIBLE**: cambiarlos exige
   actualizar `src/lib/finzen/__tests__/alerts.test.ts`.
3. **La política de periodo es un parámetro**, no dos motores.
4. **Sin datos falsos**: si no hay base de comparación (historia insuficiente,
   categoría pequeña, sin ingresos), la regla **no** se muestra. No hay
   placeholders ni deltas inventados.
5. **El motor es puro**: cero React, cero Next, cero Prisma, cero BD ⇒ se
   testea en Node sin navegador.

## 7. i18n y a11y

- Las alertas son la **excepción** al i18n por clave: su shape canónico
  incluye `titleEs`/`titleEn` y `messageEs`/`messageEn` porque son **datos
  bilingües de contrato visible** (el agente y el panel los reciben por
  wire). Los textos del motor están **en el motor** (`src/lib/finzen/alerts.ts`),
  no en `i18n.ts`: son parte del payload, no de la interfaz.
- La UI **no** inventa una traducción: elige `titleEs`/`titleEn` según el
  `locale` del store.
- Los importes que aparecen en los mensajes van redondeados con
  `toFixed(0)` (o `toFixed(1)` para el ratio) — son texto informativo, no
  dinero de la interfaz: el dinero de la UI usa `formatMoney` + `tabular-nums`.
- Las alertas se pintan en una región con `role="status"` cuando son
  informativas; el aviso de error de una acción **no** es una alerta (es un
  toast, ver `AGENTS.md` §5).
- La proyección legacy pierde los títulos bilingües: es intencional (shape
  histórico congelado).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Motor puro: las 5 reglas, umbrales, orden, ids y textos | `src/lib/finzen/__tests__/alerts.test.ts` (paridad exacta con el motor histórico) |
| Paridad servidor ↔ motor (mismos datos ⇒ mismas alertas) | `src/lib/services/__tests__/alerts-service.db.test.ts` (BD temporal) |
| Contrato de la ruta v1 (auth, permiso, `invalid_month`, shape) | `src/lib/services/__tests__/v1-endpoints.db.test.ts` |
| Shape legacy de 2 claves y proyección intacta | `src/lib/services/__tests__/legacy-contract.test.ts` |
| E2E de servicios de la Fase 1 (rutas `alerts` y legacy) | `scripts/e2e-phase1-services.js` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `alerts` (la capacidad pública),
`shared_alerts_engine` (la receta de cambio del motor),
`budget_progress` (comparte el periodo del presupuesto),
`get_financial_summary` (la legacy que proyecta las alertas).

**Specs relacionadas:**

- `docs/specs/api-v1.md` — el contrato de `GET /api/v1/alerts`.
- `docs/specs/legacy-deprecation.md` — la proyección a `{ severity, message }`.
- `docs/specs/services.md` — `alerts-service.ts` como adaptador de datos.
- `docs/specs/budgets.md` — el periodo del presupuesto que consume la regla 1.
- `docs/specs/double-entry.md` — por qué el motor no necesita el lado contable.
