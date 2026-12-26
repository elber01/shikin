# Spec — FX en vivo con caché (Ola 3)

> Documentación canónica de las **tasas de cambio en vivo**: de dónde salen,
> cómo se cachean en BD (1 snapshot por fecha UTC), cómo se usa al escribir
> cada transacción (`Transaction.fxRateUsd`) y cómo se consume la conversión.
> Índice: `SDD.md` §8.8 · Catálogo: `skills.md` §3 (`get_fx_rates`,
> `convert_currency`).

- **Estado:** `borrador` (Ola 3 · Paso 0 spec-first — el schema y la
  migración están listos; el código llega en los pasos siguientes)
- **Skills:** `get_fx_rates`, `convert_currency`
- **Rutas:** lectura HTTP interna (propuesta, ola 3) en `src/app/api/`
  (directorio `fx-rates/`). **Sin ruta v1** — la Ola 3 no toca el contrato
  público (ver la Nota Ola 3 de `docs/specs/api-v1.md` §1).
- **Servicio:** conversión pura en `src/lib/finzen/currency.ts` (existe;
  `FX_RATES` queda como fallback estático) + `src/lib/services/`
  (`fx-service.ts` y `fx-providers.ts` — **propuestos**, aún no existen)
- **Modelos:** `FxRateSnapshot` + `Transaction.fxRateUsd` en
  `prisma/schema.prisma` (Fase 0 Ola 3 — implementados; SDD.md §4.4)
- **Migración:** `scripts/migrate-ola3.ts` (sección `fx`; preparada, NO
  ejecutada contra Turso — la autoriza el dueño con `--allow-production`)
- **Última actualización:** `2026-12-26`

## 1. Objetivo

Hoy la conversión de monedas usa **tasas estáticas** (`FX_RATES` en
`src/lib/finzen/currency.ts`): son una aproximación, no un precio de mercado
(deuda visible en `SDD.md` §7.2). Para un usuario con cuentas en DOP, USD,
EUR, USDT y BTC eso significa:

1. **Valuaciones corrientes torcidas**: el patrimonio neto y los resúmenes
   convierten balances con tasas que llevan el repo congeladas.
2. **Historial dishonesto**: si una tasa se mueve, los reportes de meses
   pasados se re-valúan con la tasa de HOY — el usuario ve cifras que no
   cuadran con lo que registró entonces.

La Ola 3 resuelve las dos cosas con un diseño de **una sola fuente de tasas**:

- **Snapshot diario en BD** (`FxRateSnapshot`, 1 fila por fecha UTC, unique
  en `date`): la caché vive en la base de datos, **nunca en memoria** — las
  lambdas serverless no comparten memoria, y un caché por lambda sería
  inútil (misma lección que el rate limit compartido de 11-A0).
- **Tasa guardada por transacción** (`Transaction.fxRateUsd`: unidades de su
  `currency` por 1 USD al escribir el asiento): los reportes históricos se
  valúan con la tasa que rigió entonces; solo las valuaciones corrientes
  (patrimonio, presupuestos) usan la tasa vigente.
- **Escritura que nunca fetchea**: registrar una transacción **jamás** hace
  una llamada de red a un proveedor FX — lee la caché en BD; si no hay, la
  fila queda con `fxRateUsd: null` (honestidad antes que precisión).

## 2. Contrato de entrada

### Lectura de tasas (ruta interna — propuesta, ola 3)

- Auth: sesión interna (`getServerSession`) — la ruta vive fuera de
  `/api/v1/**` ⇒ **el contrato v1 no se toca** (Nota Ola 3 de
  `docs/specs/api-v1.md`).
- Query: `date?` (`YYYY-MM-DD`, default = hoy UTC). Formato inválido ⇒
  `400 invalid_date`.
- Sin body. Rate limit: el de las rutas internas de sesión (no aplica el
  cubeto v1 `key:<sha256>`).

### Proveedores (configuración por server env — propuesto)

| Fuente | Monedas | Env propuesto |
|---|---|---|
| ER API (ExchangeRate) | fiat: DOP, EUR | `FX_ER_API_KEY` |
| CoinGecko | crypto: USDT, BTC | `FX_COINGECKO_API_KEY` (opcional — el endpoint público funciona con límite menor) |

- Los nombres y el orden de proveedores los fija la implementación; **ningún
  secret vive en el código** (AGENTS.md §5). Si un proveedor no está
  configurado, se omite y el snapshot se completa con lo disponible.
- Tasas de referencia: **unidades por 1 USD** (`USD: 1` fijo); los cruces
  DOP/EUR/USDT/BTC se derivan vía USD.

### Conversión (función pura existente + parámetro opcional)

- `convertAmount(amount, from, to, rates?)` en `src/lib/finzen/currency.ts`:
  el parámetro `rates?` (mapa de tasas por 1 USD) permite inyectar las tasas
  vivas; **ausente ⇒ fallback a `FX_RATES`** (comportamiento de hoy, intacto
  para los ~28 consumidores actuales — aditivo, no rompe llamadores).
- `formatMoney` **no cambia** (solo formatea; no convierte).

### Escritura de una transacción

- Sin cambios de contrato: el servicio (executor compartido de
  `src/lib/services/transactions-service.ts`) **lee** la tasa vigente de la
  caché en BD al escribir y guarda `fxRateUsd` en la fila. El cliente no la
  envía (una tasa la pone el servidor, nunca el payload).

## 3. Contrato de salida

### `GET` de tasas (ruta interna — propuesta) — 200

```json
{ "date": "2026-12-26",
  "rates": { "USD": 1, "DOP": 62.35, "EUR": 0.92, "USDT": 1.0, "BTC": 0.00092 },
  "source": "er_api" | "coingecko" | "static",
  "fetchedAt": "2026-12-26T00:00:00.000Z",
  "cached": true }
```

- `rates`: unidades de cada moneda **por 1 USD**. `source` indica la
  procedencia honesta del dato (`er_api`/`coingecko` = proveedor externo;
  `static` = fallback `FX_RATES` degradado). `cached: true` si la fila
  `FxRateSnapshot` ya existía (no se fetcheó).
- **Best-effort por diseño**: un fallo del proveedor **no** produce 5xx — se
  sirve el mejor dato disponible (snapshot del día → último snapshot →
  `static`) y `source` lo deja visible. Un 5xx por tasa FX sería un outage
  autoinfligido (misma política que el degradation del rate limit, pero sin
  modo `strict`: FX no es un cubeto de seguridad).
- Errores de ruta interna: body histórico `{ error, code }`.

### `Transaction.fxRateUsd` (campo de fila — schema Fase 0)

- `Float?` — unidades de `currency` por 1 USD al escribir el asiento.
- `null` en filas USD, filas previas a la Ola 3 y escrituras sin caché
  disponible. El DTO cliente lo deriva automáticamente
  (`docs/specs/client-data-model.md`).

### `convertAmount` con tasas vivas

- `number` — idéntico contrato de hoy; la única diferencia es el mapa de
  tasas inyectado (o el fallback estático si no se inyecta).

## 4. Errores

Códigos **propuestos** (el servicio aún no existe; no hay códigos v1 — la
Ola 3 no toca el contrato público):

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión (ruta interna) |
| `invalid_date` | 400 | `date` con formato distinto de `YYYY-MM-DD` o fecha inexistente |

- **No hay `fx_unavailable`**: la lectura es best-effort (ver §3) — un
  proveedor caído degrada `source` a `static`, nunca rompe la petición.
- La **escritura** de transacciones jamás falla por FX: sin tasa ⇒
  `fxRateUsd: null` (la fila se escribe igual).

## 5. Doble entrada y efecto en el patrimonio

- FX **no crea asientos**: `fxRateUsd` es **metadato de valuación** de un
  asiento existente; la doble entrada real ↔ `x_<categoryId>` no cambia.
- **Net worth** (`computeNetWorth` en `src/lib/finzen/finance.ts`): sigue
  convirtiendo balances a la `baseCurrency` del usuario. Con la Ola 3 usa las
  tasas **corrientes** (caché FX) en vez de `FX_RATES` — el resultado sigue
  siendo `asset + investment + equity − liability`.
- **Regla tasa-guardada-vs-actual** (invariante de la feature):
  - Reportes y resúmenes de periodos **pasados** se valúan con la tasa
    guardada (`fxRateUsd`) de cada transacción — el historial no se re-valúa.
  - Valuaciones **corrientes** (patrimonio neto, progreso de presupuesto,
    alertas) usan la tasa vigente de la caché.
  - Una fila con `fxRateUsd: null` en un reporte histórico se valúa con la
    tasa vigente y el reporte lo marca como aproximado (no se inventa una
    tasa histórica).

## 6. Reglas de dominio

1. **Un snapshot por fecha UTC** (`FxRateSnapshot.date` unique). Renovación:
   si no hay snapshot de hoy ⇒ fetch de proveedores ⇒ si todo falla ⇒ último
   snapshot disponible ⇒ si no hay ninguno ⇒ `static` (`FX_RATES`).
2. **La escritura nunca fetchea**: el camino de registro lee BD; sin dato ⇒
   `null`. Cero llamadas de red dentro de una escritura (latencia +
   disponibilidad).
3. **Caché en BD, no en memoria** (serverless: las lambdas no comparten
   memoria; `FxRateSnapshot` es la autoridad).
4. **Tasas por 1 USD** en toda la cadena (normalización única; los cruces se
   derivan, no se guardan).
5. **Procedencia visible**: toda tasa servida declara su `source`; la UI
   muestra el fallback `static` como degradado (nunca como precio de mercado).
6. **Sin secretos en código ni logs**: las keys de proveedor viven en env de
   servidor; los logs de FX solo llevan fecha, source y estado (jamás keys
   ni respuestas crudas del proveedor).
7. **Aditividad del contrato puro**: `convertAmount` gana un parámetro
   opcional; los consumidores actuales (sin `rates`) conservan el
   comportamiento byte-idéntico de hoy.

### Decisiones pendientes del dueño (visibles, no silenciosas)

- **Q-OLA3-FX-1**: ¿frecuencia de renovación aceptable? La spec asume **1
  snapshot/día UTC**; una ventana más fina multiply fetches y complejiza la
  idempotencia (unique por fecha).
- **Q-OLA3-FX-2**: ¿réplica histórica? Reconstruir tasas de fechas pasadas
  (para re-valuar historiales con tasa guardada cuando falte `fxRateUsd`)
  exigiría un proveedor con histórico de pago. La spec NO lo asume.

### Límites conocidos (documentados, no se arreglan aquí)

| Límite | Consecuencia |
|---|---|
| Snapshot **diario** | USDT/BTC se mueven intradía; una tasa diaria es una aproximación honesta, no un precio en tiempo real |
| `fxRateUsd: null` en filas previas a la Ola 3 | el historial anterior se valúa con tasa vigente y se marca aproximado |
| Fallback `static` | si no hay red ni snapshot, las tasas son las del repo (aproximación congelada) — visible vía `source` |

## 7. i18n y a11y

- Toda string visible vive en `src/lib/finzen/i18n.ts` (es + en), consumida
  con `translations[locale]`. Claves propuestas: `fx.title`,
  `fx.ratesPerUsd`, `fx.source`, `fx.sourceStatic`, `fx.stale`,
  `fx.approximate`, `fx.lastUpdated`.
- **Dinero y tasas**: montos con `formatMoney` + `tabular-nums`; las tasas
  (no son dinero) se formatean con precisión fija + `tabular-nums` — nunca
  un `toFixed` suelto sin clase.
- **Procedencia accesible**: el badge de `source` lleva `aria-label` i18n
  ("tasas de: ExchangeRate API" / "tasas estáticas — aproximación"); el
  fallback `static` se anuncia también como texto visible (no solo color).
- Estados de carga con `Skeleton`; sin datos decorativos: si no hay tasa, no
  se pinta una cifra inventada (AGENTS.md §5/§7).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Política de caché (hoy ⇒ fetch; hoy cached ⇒ no fetch; fallo ⇒ último ⇒ static) con `fetch` inyectado — **cero red real en tests** | test unitario del `fx-service.ts` propuesto (pasos siguientes) |
| Parseo de proveedores (ER API / CoinGecko) con payloads de ejemplo | test unitario de `fx-providers.ts` propuesto |
| `convertAmount` con tasas inyectadas vs fallback estático | ampliación de `src/lib/finzen/__tests__/currency.test.ts` |
| Upsert idempotente de `FxRateSnapshot` (unique por fecha) | test BD temporal (patrón `tests/global-setup.ts`) |
| `fxRateUsd` en el executor compartido (escritura lee caché, nunca fetchea) | ampliación de `src/lib/services/__tests__/transactions-service.db.test.ts` |
| Migración Fase 0 (sección `fx`) | `scripts/migrate-ola3.ts` — dry-run/apply/verify/rollback (ejecución Turso: dueño) |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `get_fx_rates` (lectura de tasas — nueva, ola 3),
`convert_currency` (conversión; su Estado MCP pasa a `✅ lista` con tasas en
vivo — ver `skills.md` §3), `get_net_worth` y `get_financial_summary`
(consumidores de la conversión — sus contratos v1 **no cambian**: las tasas
vivas mejoran la cifra, no su forma).

**Specs relacionadas:**

- `docs/specs/api-v1.md` — la Nota Ola 3: este trabajo **no toca** el
  contrato v1 (sin ruta v1 FX; shapes congelados).
- `docs/specs/client-data-model.md` — `TransactionDto.fxRateUsd` derivado +
  normalización (Fase 0 implementada).
- `docs/specs/reconciliation.md` — hermana: valuación de saldos con tasas.
- `docs/specs/budgets.md` — partidas multi-moneda (`BudgetItem.currency`).
- `SDD.md` §4.4 (modelos/columnas Ola 3) y §7.2 (deuda FX — se cierra al
  implementarse).