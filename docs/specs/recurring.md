# Spec — Transacciones recurrentes / suscripciones (Ola 3)

> Documentación canónica de las **transacciones recurrentes**: reglas
> (suscripción mensual, salario quincenal…) que materializan asientos
> reales de forma idempotente, con su motor perezoso (no hay cron en
> serverless) y su registro de ejecuciones.
> Índice: `SDD.md` §8.8 · Catálogo: `skills.md` §2 (`recurring_transactions`).

- **Estado:** `borrador` (Ola 3 · Paso 0 spec-first — los modelos están en
  `prisma/schema.prisma` desde la Fase 0; el código llega en los pasos
  siguientes)
- **Skills:** `recurring_transactions`
- **Rutas:** CRUD interno + motor (propuestos, ola 3) en `src/app/api/`
  (directorio `recurring/`) y `src/lib/services/` (`recurring-service.ts` +
  motor puro en `src/lib/finzen/` (`recurring.ts`) — **propuestos**, aún no existen).
  **Sin ruta v1** — la Ola 3 no toca el contrato público (Nota Ola 3 de
  `docs/specs/api-v1.md` §1).
- **Servicio:** executor compartido de
  `src/lib/services/transactions-service.ts` (existe — las recurrencias
  escriben POR ÉL, doble entrada garantizada) + `src/lib/finzen/date-utils.ts`
  (existe — cálculo de vencimientos)
- **Modelos:** `RecurringRule` + `RecurringRun` en `prisma/schema.prisma`
  (Fase 0 Ola 3 — implementados; SDD.md §4.4)
- **Migración:** `scripts/migrate-ola3.ts` (sección `recurring`; preparada,
  NO ejecutada contra Turso — la autoriza el dueño con `--allow-production`)
- **Última actualización:** `2026-12-26`

## 1. Objetivo

Las suscripciones y los ingresos fijos se registran **a mano cada mes** (o se
olvidan): el usuario con una Netflix, un arriendo y un salario quincenal
repite el mismo asiento 12 veces al año. El historial queda roto y los
reportes mienten por ausencia.

La Ola 3 introduce **reglas recurrentes** que materializan los asientos
solos, con tres invariantes que el resto del repo ya exige:

1. **Doble entrada por construcción**: cada vencimiento materializado es
   exactamente UNA `Transaction` escrita por el **executor compartido**
   (`recordExpenseForUser` / `recordIncomeForUser` /
   `recordTransactionForUser` de `src/lib/services/transactions-service.ts`)
   — real ↔ `x_<categoryId>` para gasto/ingreso; real ↔ real para
   transferencias. Las recurrencias **no** escriben Prisma por su cuenta.
2. **Idempotencia total**: `@@unique([ruleId, scheduledFor])` en
   `RecurringRun` + reclamo condicional ⇒ un vencimiento se materializa como
   mucho una vez (reintentos, dobles cargas, dos lambdas concurrentes — el
   patrón de dedup del piloto Telegram, `docs/specs/telegram-agent.md` §6).
3. **Motor perezoso, sin cron**: Vercel no tiene cron gratuito confiable; el
   motor materializa los vencimientos **al cargar datos** (y bajo demanda
   explícita), con tope de catch-up por pasada (Q-OLA3-REC-1). Un usuario
   que vuelve después de 3 meses no recibe 90 asientos de golpe sin control.

## 2. Contrato de entrada

### CRUD interno (propuesto — sesión NextAuth)

| Operación | Entrada |
|---|---|
| `POST` de regla (en `src/app/api/recurring/`) | `{ name, type: "income"\|"expense"\|"transfer", amount (> 0), currency?, categoryId?, fromAccountId?, toAccountId?, description?, frequency: "weekly"\|"biweekly"\|"monthly"\|"quarterly"\|"yearly", anchorDate: "YYYY-MM-DD", endDate?: "YYYY-MM-DD" }` |
| `PATCH` de regla | campos anteriores opcionales + `status: "active"\|"paused"` (ausente = no tocar) |
| `DELETE` de regla | borra la regla; sus `RecurringRun` caen en cascade (historial de ejecuciones) — **las `Transaction` ya materializadas NO se tocan** (son asientos reales) |
| Listado | reglas del usuario (scope `userId`) + próximo vencimiento |

- **Referencias validadas ANTES de escribir** (convención 15 / Incremento B):
  cuenta real del usuario, categoría propia o global de sistema; un lote/path
  inválido ⇒ cero escrituras.
- `type=expense` exige `categoryId`; `type=income` exige `categoryId`
  (destino del asiento); `type=transfer` exige `fromAccountId` +
  `toAccountId` (ambas reales del usuario).
- `anchorDate` es el ancla del calendario: los vencimientos son
  `anchorDate + n·frequency` (meses sin ese día — 31 → 28/29 — se resuelven
  al último día del mes, como en `date-utils.ts`).

### Motor (interno — propuesto)

- Disparadores: (a) carga de datos del store (`loadData`), (b) acción
  explícita «procesar recurrentes». Ambos corren el mismo proceso:
  reclamar vencimientos `nextRunAt <= now` de reglas `active` (tope por
  pasada — Q-OLA3-REC-1), materializar cada uno y avanzar `nextRunAt`
  (o `status` si tocó `endDate`).

## 3. Contrato de salida

### Regla — 200/201

```json
{ "id": "…", "name": "Netflix", "type": "expense", "amount": 14.99,
  "currency": "USD", "categoryId": "…", "frequency": "monthly",
  "anchorDate": "2026-01-15", "endDate": null,
  "nextRunAt": "2027-01-15T12:00:00.000Z", "lastRunAt": "…",
  "status": "active",
  "category": { "…": "…" }, "fromAccount": { "…": "…" }, "toAccount": { "…": "…" } }
```

### Ejecución del motor (por vencimiento)

```json
{ "ruleId": "…", "scheduledFor": "2027-01-15",
  "status": "created", "transactionId": "…" }
```

o bien:

```json
{ "ruleId": "…", "scheduledFor": "2027-01-15",
  "status": "skipped", "reason": "account_not_found" }
```

- `created`: se escribió UNA `Transaction` (executor compartido) y
  `RecurringRun.transactionId` la liga (1:1 por run).
- `skipped`: la regla sigue viva y el calendario avanza igual (un vencimiento
  imposible no bloquea los siguientes). `reason` snake_case (§4).
- El motor devuelve el resumen de la pasada: `{ processed, created, skipped,
  nextDueAt }` — nunca filas de cuenta ni descripciones ajenas al scope.

### Errores del CRUD (tabla completa en §4)

Mismo shape interno de siempre (`{ error, code }` en errores internos).

## 4. Errores

Códigos **propuestos** (el servicio aún no existe; no hay códigos v1 — la
Ola 3 no toca el contrato público):

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión |
| `not_found` | 404 | la regla no existe o no es del usuario (ownership primero) |
| `invalid_amount` | 422 | `amount` no finito o `< 0`… estricto: `<= 0` (un asiento recurrente de 0 no significa nada) |
| `invalid_frequency` | 422 | frecuencia fuera del enum |
| `invalid_date` | 422 | `anchorDate`/`endDate` con formato inválido o `endDate < anchorDate` |
| `invalid_category` | 422 | categoría inexistente, ajena o no-aplicable al `type` (mismo guard que el resto del repo) |
| `account_not_found` | 422 | cuenta inexistente o ajena (mismo guard) |
| `invalid_type` | 422 | `type` fuera de `income\|expense\|transfer` |

- **Razones de `skipped`** (no son errores HTTP — son estado del run):
  `account_not_found`, `category_not_found`, `rule_paused`, `rule_ended`,
  `end_date_reached`. Un run `skipped` **nunca** escribe `Transaction` (0
  escrituras en el camino de error — convención de siempre).

## 5. Doble entrada y efecto en el patrimonio

- Cada run `created` es **exactamente un asiento** del executor compartido:
  - `expense`: cuenta real → `x_<categoryId>` (gasta patrimonio).
  - `income`: `x_<categoryId>` → cuenta real (aumenta patrimonio).
  - `transfer`: cuenta real → cuenta real (**no** altera el net worth).
- Las recurrencias **no** crean cuentas virtuales a mano ni tocan saldos
  directamente: el executor mantiene los balances como hoy.
- `endDate` alcanzado ⇒ la regla deja de materializar (no se borra: el
  historial de runs y sus asientos son datos reales).
- El patrimonio ve los asientos el día del vencimiento (no antes): una
  suscripción futura NO está en el net worth hasta que corre.

## 6. Reglas de dominio

1. **El executor manda**: ninguna ruta de recurrencias escribe `Transaction`
   por su cuenta — siempre el servicio compartido (doble entrada +
   validación + `fxRateUsd` cuando exista, todo de una).
2. **Idempotencia por `(ruleId, scheduledFor)`**: unique en BD + reclamo
   condicional (INSERT … si no existe, patrón Telegram) ⇒ concurrentes no
   duplican; reintentos son no-ops.
3. **Calendario anclado**: `weekly` = +7 días; `biweekly` = +14; `monthly` =
   mismo día del mes siguiente (clamp a fin de mes); `quarterly` = +3 meses
   (mismo clamp); `yearly` = +12 meses (29-feb → 28-feb). `anchorDate` nunca
   se mueve (es el ancla, no el último run).
4. **Catch-up acotado**: al reanudar una regla vieja, el motor materializa a
   lo sumo N vencimientos por pasada (Q-OLA3-REC-1 propone N=3) y deja el
   resto para la siguiente pasada/disparo — el usuario ve el historial
   llenarse de golpe controlado, no 90 asientos sorpresa.
5. **Skipped no bloquea**: un vencimiento imposible se registra `skipped` +
   `reason` y el calendario avanza (la suscripción de un mes sin cuenta
   válida no detiene las siguientes).
6. **Pausar ≠ borrar**: `status: paused` detiene la materialización y
   conserva `nextRunAt` (al reactivar, los vencimientos atrasados entran por
   el catch-up de la regla 4).
7. **Borrar regla ⇒ cascade de runs**, jamás de `Transaction` (los asientos
   ya son realidad contable; el undo de una transacción recurrente es el
   undo normal de una transacción, 10-U3).
8. **Scope estricto**: toda lectura/escritura lleva `userId` de la sesión;
   una regla ajena es `not_found` (indistinguible de inexistente).

### Decisiones pendientes del dueño (visibles, no silenciosas)

- **Q-OLA3-REC-1**: ¿tope de catch-up por pasada? La spec propone **3**.
- **Q-OLA3-REC-2**: ¿notificación al materializar (toast/in-app)? La spec no
  asume canal; el run queda visible en el historial de la regla.
- **Q-OLA3-REC-3**: ¿recurrencias vía v1/MCP? Sería superficie nueva ⇒
  alta completa (skill + spec + orquestador) en una ola posterior; la Fase 0
  las deja internas.

### Límites conocidos (documentados, no se arreglan aquí)

| Límite | Consecuencia |
|---|---|
| Motor perezoso | una regla solo corre cuando el usuario carga datos (o dispara); sin visitas, los asientos se materializan tarde (con catch-up acotado) |
| Sin importes variables | una suscripción de consumo (luz, internet variable) no se modela: el importe es fijo por regla (varias reglas cubren el caso) |
| Catch-up N=3 | tras meses de ausencia, el llenado del historial toma varias pasadas |

## 7. i18n y a11y

- Claves propuestas en `src/lib/finzen/i18n.ts` (es + en):
  `recurring.title`, `recurring.new`, `recurring.frequency`
  (`weekly`/`biweekly`/`monthly`/`quarterly`/`yearly` localizados),
  `recurring.anchorDate`, `recurring.endDate`, `recurring.nextRun`,
  `recurring.lastRun`, `recurring.paused`, `recurring.active`,
  `recurring.pause`, `recurring.resume`, `recurring.deleteTitle`,
  `recurring.deleteBody` (avisa: «las transacciones ya creadas NO se
  borran»), `recurring.skipped`, `recurring.emptyTitle`, `recurring.emptyHint`.
- **Dinero**: `formatMoney` + `tabular-nums`; el importe de la regla con su
  moneda.
- **Accesibilidad**: pausar/reactivar es un toggle con `aria-pressed` (no un
  checkbox disfrazado); borrar pide confirmación localizada (diálogo, no
  `confirm()`); las filas del historial de runs son texto real (no iconos
  solo-color: `created`/`skipped` llevan texto + color semántico).
- Estados de carga con `Skeleton`; estado vacío con mensaje + acción clara
  (crear la primera regla).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Cálculo de vencimientos por frecuencia (incl. clamps de fin de mes y 29-feb) | test unitario del motor puro propuesto (`recurring.ts` en `src/lib/finzen/`; patrón de `src/lib/finzen/__tests__/`) |
| Idempotencia: doble pasada / dos «lambdas» concurrentes ⇒ un solo run y una sola Transaction | test BD temporal (patrón `tests/global-setup.ts`; dedup a la manera de `docs/specs/telegram-agent.md` §8) |
| Skipped con 0 escrituras de Transaction (cuenta/categoría muertas) | test BD temporal (afirmación de 0 escrituras — regla de undo/services) |
| CRUD: ownership, validaciones de referencias (convención 15), 0 escrituras en caminos de error | test BD temporal del `recurring-service.ts` propuesto |
| Catch-up acotado (N por pasada) | test unitario del motor |
| Migración Fase 0 (sección `recurring`: 2 tablas + índices + unique) | `scripts/migrate-ola3.ts` — dry-run/apply/verify/rollback (ejecución Turso: dueño) |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `recurring_transactions` (la capacidad — alta de
catálogo hecha en la Fase 0, Estado MCP `⏳ diseñada (spec-first)`: fuera de
la biyección R11 hasta su implementación), `record_expense` /
`record_income` (el executor compartido que materializan),
`destructive_undo` (el undo de una transacción recurrente es el undo normal).

**Specs relacionadas:**

- `docs/specs/double-entry.md` — el guard real ↔ `x_<categoryId>` que el
  executor garantiza.
- `docs/specs/services.md` — la capa de servicios (regla 12).
- `docs/specs/telegram-agent.md` — el patrón de dedup/reclamo condicional
  que la idempotencia de runs imita.
- `docs/specs/api-v1.md` — Nota Ola 3: sin superficie v1 (Q-OLA3-REC-3).
- `SDD.md` §4.4 (modelos Ola 3) y `docs/specs/fx-rates.md` (hermana:
  `fxRateUsd` de los asientos materializados, cuando exista).