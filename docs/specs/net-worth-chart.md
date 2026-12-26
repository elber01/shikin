# Spec — Gráfica interactiva de patrimonio neto (Ola 3)

> Documentación canónica de la **gráfica de patrimonio neto**: la evolución
> mensual del net worth (activos, pasivos, equity) en una gráfica
> interactiva accesible, derivada del ledger y de las tasas vigentes — sin
> modelos nuevos y sin datos inventados.
> Índice: `SDD.md` §8.8 · Catálogo: `skills.md` §1 (`get_net_worth`).

- **Estado:** `borrador` (Ola 3 · Paso 0 spec-first — diseño completo; el
  código llega en los pasos siguientes)
- **Skills:** `get_net_worth`
- **Rutas:** sin rutas nuevas propuestas en la Fase 0. La serie se calcula
  **en el cliente** a partir de lo ya cargado (`loadData`); una proyección
  server-side sería un endpoint interno posterior (Q-OLA3-NWC-2). **Sin ruta
  v1** — la Ola 3 no toca el contrato público (Nota Ola 3 de
  `docs/specs/api-v1.md` §1).
- **Servicio:** `src/lib/finzen/finance.ts` (existe — `computeNetWorth` y
  compañía; la serie reutiliza esas funciones puras) +
  `src/lib/finzen/currency.ts` (tasas vigentes vía `convert_currency`/fx,
  ver `docs/specs/fx-rates.md`)
- **Dependencia:** `recharts` **ya instalada** (reportes la usa) — cero
  dependencias nuevas (política AGENTS.md).
- **Última actualización:** `2026-12-26`

## 1. Objetivo

El patrimonio neto vive hoy como **cifra única** (tarjeta +
`GET /api/v1/net-worth`): «cuánto vale hoy» sin «cómo llegó ahí». Para un
usuario multi-moneda con meses de historial, la pregunta natural es la
tendencia: ¿estoy ahorrando? ¿cuándo nació la deuda?

La Ola 3 añade una **gráfica interactiva de patrimonio neto** en la vista de
Dashboard/Reportes:

- **Serie mensual** de `netWorth = assets + equity − liabilities` (las
  mismas funciones puras de `src/lib/finzen/finance.ts` — una sola fuente de
  verdad contable) evaluada al **cierre de cada mes**.
- **Interactiva de verdad**: hover/foco con el detalle del mes (desglose
  asset/equity/liability), rango seleccionable (6m/1a/todo), y lectura
  accesible por teclado.
- **Honestidad ante todo** (AGENTS.md §5/§7): la serie se deriva del ledger
  real; sin historial suficiente no se pinta una línea inventada ni un
  sparkline decorativo; las valuaciones históricas usan tasas vigentes y lo
  dicen (límite declarado — §6).

## 2. Contrato de entrada

### Cliente (propuesto — sin endpoints nuevos en Fase 0)

- La serie se calcula en el cliente con los datos ya en el store
  (`transactions`, `accounts`, `categories` vía `loadData`) — cero peticiones
  extra en la ruta feliz.
- Parámetros de la vista (estado local de la componente, NO del store):
  - `range`: `6m` | `1a` | `all` (default `1a`).
  - `currency`: la `baseCurrency` del usuario (sin selector — convertir la
    serie a otra moneda sería una re-valuación engañosa del historial;
    Q-OLA3-NWC-1).

### Server-side (futuro — Q-OLA3-NWC-2)

- Si el historial crece lo suficiente para que el cálculo en cliente pese,
  nace un endpoint **interno** de serie (sesión) que reutiliza las mismas
  funciones puras — el contrato de la gráfica no cambia (misma serie).

## 3. Contrato de salida

### Serie (shape interno de la componente)

```json
{ "currency": "USD",
  "points": [
    { "month": "2026-07", "labelEs": "jul 2026", "labelEn": "Jul 2026",
      "netWorth": 12400.5, "assets": 15000, "equity": 2000, "liabilities": 4600 },
    { "month": "2026-08", "…": "…" }
  ],
  "derivedFrom": "ledger",
  "fxNote": "current-rates" }
```

- `netWorth = assets + equity − liabilities` por punto (misma fórmula que
  `computeNetWorth` — `src/lib/finzen/finance.ts`).
- Cuentas `income`/`expense` (virtuales) excluidas (no son patrimonio).
- `points` termina en el mes actual (parcial) — marcado como parcial en la
  UI (no se disfraza de cierre).
- **Balance por mes**: `ledgerBalance` de la cuenta al cierre del mes =
  `openingBalance` + asientos hasta la fecha (ver
  `docs/specs/reconciliation.md`); mientras Q-OLA3-REC-1 no decida, la serie
  usa la misma fuente que el net worth de hoy (`currentBalance` actual
  reexpandido históricamente por los asientos — límite declarado en §6).

### Sin cambios en v1/MCP

- `GET /api/v1/net-worth` y la tool `get_net_worth`: **byte-idénticos**
  (cifra única; la serie es una vista, no un contrato nuevo).

## 4. Errores

Sin códigos de error nuevos: la gráfica consume datos del store (ya
normalizados — `docs/specs/client-data-model.md`) y funciones puras.

| Situación | Comportamiento |
|---|---|
| Sin transacciones/cuentas | estado vacío honesto: «sin historial todavía» + acción (registrar el primer movimiento) — nunca una gráfica vacía pintada |
| Menos de 2 puntos | se pinta el punto disponible como tarjeta de tendencia, no como línea (una línea con un punto sería mentir) |
| Fallo de carga de datos | el boundary de datos ya existe (Incremento A): error + reintento; la gráfica no se pinta sobre datos rotos |

## 5. Doble entrada y efecto en el patrimonio

- La gráfica **no crea asientos**: es una proyección del ledger existente
  (doble entrada real ↔ `x_<categoryId>` intacta).
- Reutiliza `computeNetWorth`/`computeTotalAssets`/`computeTotalLiabilities`/
  `computeTotalEquity` de `src/lib/finzen/finance.ts` — la fórmula
  `asset + investment + equity − liability` y la exclusión de cuentas
  `income`/`expense` son las mismas de siempre (una sola verdad contable).
- **FX**: cada punto se valúa con las tasas **vigentes** (o `FX_RATES` si la
  caché FX no existe aún) — el historial NO se re-valúa con tasas históricas
  (eso exige réplica histórica — Q-OLA3-FX-2 de `docs/specs/fx-rates.md`,
  fuera de alcance). `fxNote: "current-rates"` lo declara en el shape y la
  UI lo muestra como nota (honestidad).
- Las transferencias entre cuentas reales no alteran el net worth (ambas
  piernas son reales) — la serie las respeta automáticamente porque hereda
  las funciones puras.

## 6. Reglas de dominio

1. **Una sola fuente contable**: la serie usa las funciones de
   `src/lib/finzen/finance.ts`; prohibido reimplementar la fórmula en la
   componente (drift de cifras = el bug que 10-U0 cerró en Reportes).
2. **Cierre de mes = snapshot evaluado con los asientos hasta el último día
   del mes** (UTC, misma convención que `occurredOn`). El mes actual es
   parcial y se marca como tal.
3. **Tasas vigentes en todo el historial**, declarado (`fxNote`); una fila
   multi-moneda se valúa con `convertAmount` + tasa vigente (o fallback
   estático) — nunca se promete precisión histórica inexistente.
4. **Sin datos decorativos falsos**: nada de sparklines inventados, ni
   deltas «+0%», ni proyecciones fantasma (`computeDelta` devuelve
   `undefined` sin base — se respeta).
5. **Interactividad con resultado real**: hover/foco muestra el desglose del
   mes (dato real); el rango seleccionable cambia la serie (efecto real).
   Los puntos NO son botones dentro de otra acción; si el drill-down a
   transacciones del mes llegara, es un botón real con `aria-label` i18n
   (convención 10-U4) — pero la línea de net worth es un **agregado
   compuesto**: su punto no es destino de drill-down por defecto.
6. **Gráfica = `role="img"` + `aria-label` i18n** con resumen honesto
   (tendencia + valor final + rango) — la accesibilidad por teclado pasa por
   la tabla alternativa (ver §7), no por el SVG.
7. **Rendimiento**: la serie se memoiza sobre `(transactions, accounts,
   baseCurrency, range)`; con React Compiler, si las deps derivan de
   `new Date()` (mes actual), se aplica el disable puntual documentado en
   AGENTS.md §5 (solo esa regla, solo esa línea).

### Decisiones pendientes del dueño (visibles, no silenciosas)

- **Q-OLA3-NWC-1**: ¿selector de moneda en la gráfica? La spec lo deja fuera
  (re-valuar el historial con tasas ajenas a las de registro engaña).
- **Q-OLA3-NWC-2**: ¿endpoint interno de serie cuando el historial pese?
  (default: cliente puro).

### Límites conocidos (documentados, no se arreglan aquí)

| Límite | Consecuencia |
|---|---|
| Tasas vigentes en historial multi-moneda | la tendencia de una cuenta EUR/USD mezcla movimiento real + movimiento de tasa (nota visible en la UI) |
| `currentBalance` manual vs ledger | mientras Q-OLA3-REC-1 no decida, el punto actual refleja el saldo manual (la gráfica no es reconciliación) |
| Mes actual parcial | el último punto crece con el mes (marcado «parcial») |
| Sin histórico de tasas (`fxRateUsd` null en filas viejas) | no hay re-valuación histórica posible hasta que la Ola 3 escriba tasas guardadas |

## 7. i18n y a11y

- Claves propuestas en `src/lib/finzen/i18n.ts` (es + en):
  `chart.netWorthTitle`, `chart.range6m`, `chart.range1y`, `chart.rangeAll`,
  `chart.partialMonth`, `chart.currentRatesNote`, `chart.emptyTitle`,
  `chart.emptyHint`, `chart.ariaSummary` (plantilla con tendencia + valor +
  rango), `chart.tableCaption` (tabla alternativa), `chart.month`,
  `chart.netWorth`, `chart.assets`, `chart.liabilities`, `chart.equity`.
- **Accesibilidad (la gráfica NO es la única vía)**:
  - Contenedor `role="img"` + `aria-label` i18n generado con datos reales
    (convención 10-U4 de AGENTS.md).
  - **Tabla alternativa** visible/conmutable (mismo dato, texto real) — el
    SVG no es operable por teclado; la tabla sí.
  - Hover/foco con desglose del mes; el detalle se anuncia con `aria-live`
    prudente (no spam por píxel).
- **Dinero**: `formatMoney` + `tabular-nums` en tooltips, tabla y eje; los
  ejes con abreviatura de moneda (`$12.4k` localizado) pero el tooltip/tabla
  siempre con el monto completo.
- Colores: solo tokens semánticos (`var(--income)`, `var(--expense)`,
  `bg-surface`, `text-muted-foreground`); la línea de net worth usa el token
  de acento del design system — nunca colores crudos (romperían dark mode).
- Estados de carga con `Skeleton`; `prefers-reduced-motion` respetado (las
  animaciones de recharts se desactivan).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Serie mensual sobre fixtures conocidos (cierre de mes, mes parcial, exclusión income/expense, transfers neutras) | test unitario de la función pura de serie (patrón `src/lib/finzen/__tests__/finance.test.ts`) |
| Paridad con `computeNetWorth` (el último punto == la cifra de hoy) | test unitario (misma fixture, ambas rutas) |
| FX: valuación con tasas vigentes + fallback estático | test unitario con `rates` inyectadas (`docs/specs/fx-rates.md`) |
| `aria-label`/tabla alternativa con datos reales | revisión manual + checklist a11y (lector pantalla — pendiente del dueño como en Incremento A) |
| Manual: rango 6m/1a/all, dark mode, reduced motion | en la UI (Dashboard/Reportes) |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `get_net_worth` (la cifra única — su contrato no
cambia; la gráfica es una proyección de vista), `convert_currency` (las
tasas que valúan cada punto).

**Specs relacionadas:**

- `docs/specs/fx-rates.md` — hermana: tasas vigentes vs guardadas (la serie
  usa vigentes, declarado).
- `docs/specs/reconciliation.md` — hermana: de dónde sale el balance por mes
  (ledger vs manual — Q-OLA3-REC-1).
- `docs/specs/client-data-model.md` — los datos del store de donde nace la
  serie.
- `docs/specs/api-v1.md` — Nota Ola 3: sin cambios v1/MCP.
- `SDD.md` §6.1 (Ola 3 — «Gráfica interactiva de patrimonio neto») y la
  convención 10-U4 (drill-down y honestidad de gráficos) en §5.