# Spec — Transacciones recurrentes / suscripciones (Ola 3)

> Documentación canónica de las **transacciones recurrentes**: reglas
> (suscripción mensual, salario quincenal…) que materializan asientos
> reales de forma idempotente, con su motor perezoso (no hay cron en
> serverless) y su registro de ejecuciones.
> Índice: `SDD.md` §8.8 · Catálogo: `skills.md` §2 (`recurring_transactions`).

- **Estado:** `vigente` (implementada en la **Fase 6** de la Ola 3,
  30-dic-2026: módulo puro + servicio + rutas internas + motor perezoso +
  vista `recurring` + store + i18n). Los modelos están en
  `prisma/schema.prisma` desde la Fase 0.
- **Skills:** `recurring_transactions` (superficie **interna** — fuera de la
  biyección R11 del MCP, como el piloto Telegram; ver §9 y `skills.md`)
- **Rutas:** CRUD interno + motor en `src/app/api/recurring/` (`route.ts`
  GET/POST, `[id]/route.ts` PATCH/DELETE, `run-due/route.ts` POST) y servicio
  en `src/lib/services/recurring-service.ts` + motor puro en
  `src/lib/finzen/recurring.ts`. **Sin ruta v1** — la Ola 3 no toca el
  contrato público (Nota Ola 3 de `docs/specs/api-v1.md` §1).
- **Servicio:** executor compartido de
  `src/lib/services/transactions-service.ts` — las recurrencias escriben POR
  ÉL (doble entrada garantizada): `recordTransactionForUser` (expense/income,
  con `resolved` estricto) y `recordTransferForUser` (**aditivo**, Ola 3 · F6:
  el executor ya cubría solo expense/income; transfer necesita real↔real +
  stamp FX sin tocar el contrato v1).
- **Modelos:** `RecurringRule` + `RecurringRun` en `prisma/schema.prisma`
  (Fase 0 Ola 3 — implementados; SDD.md §4.4)
- **Migración:** `scripts/migrate-ola3.ts` (sección `recurring`) — **ejecutada
  contra Turso el 26-dic-2026** (3 tablas + 3 columnas creadas en producción).
- **Última actualización:** `2026-12-30`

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

### Motor (interno — implementado)

- **Sin cron** (serverless): el motor es **perezoso** y corre
  `runDueRecurringForUser(userId, now?)`. Disparadores reales:
  (a) `loadData` del store lanza `POST /api/recurring/run-due`
  **fire-and-forget** tras la carga (best-effort: un fallo nunca bloquea la
  carga; si `created > 0`, refresca transacciones + conteo en silencio y
  vuelve a leer la lista de reglas); (b) botón explícita «Procesar vencidos»
  de la vista (mismo endpoint, con feedback honesto).
- Proceso por regla `active` con `nextRunAt <= now`: calcula las fechas
  vencidas (`dueDates`, tope `DEFAULT_CATCH_UP_CAP = 24` por pasada), y por
  cada fecha **reclama** el run (`INSERT` con el unique
  `[ruleId, scheduledFor]`) **dentro de una transacción interactiva** de
  Prisma, materializa el asiento por el executor compartido (con `client: tx`
  + `resolved` estricto para expense/income) y marca el run `created`
  (+`transactionId`) o `skipped` (+`reason`) en la MISMA tx. Un conflicto de
  unique (`P2002`) aborta la tx ⇒ `duplicate` (idempotente). Al terminar,
  avanza `nextRunAt` a la ocurrencia siguiente y fija `lastRunAt`.
- **Excedente del tope NO se consume**: `nextRunAt` solo avanza hasta la
  última fecha procesada, así que la siguiente pasada retoma el resto
  (catch-up acotado — §6 regla 4). El resumen expone `capped` (reglas cuyo
  catch-up superó el tope).

## 3. Contrato de salida

### Regla — `GET` (array plano) · `POST` 201 · `PATCH` 200

La respuesta es la **fila plana** (`RecurringRuleDto` = `Jsonify` de la fila
Prisma). Las referencias viajan como **ids** (`categoryId` /
`fromAccountId` / `toAccountId`); la UI resuelve los nombres (categoría /
cuenta) desde el store, que ya carga las categorías y cuentas propias del
usuario — no se proyectan objetos anidados (evita lecturas cross-tenant y
mantiene el shape estable).

```json
{ "id": "…", "userId": "…", "name": "Netflix", "type": "expense",
  "amount": 14.99, "currency": "USD", "categoryId": "…",
  "fromAccountId": "…", "toAccountId": null, "description": null,
  "frequency": "monthly", "anchorDate": "2026-01-15", "endDate": null,
  "nextRunAt": "2026-01-15T12:00:00.000Z", "lastRunAt": null,
  "status": "active", "createdAt": "…", "updatedAt": "…" }
```

Convención de cuentas por tipo (la normaliza el servicio): `expense` ⇒
`fromAccountId` = cuenta real (`toAccountId` = `null`, el executor calcula
`x_<categoryId>`); `income` ⇒ `toAccountId` = cuenta real (`fromAccountId` =
`null`); `transfer` ⇒ ambas cuentas reales (diferentes).

### Ejecución del motor (run por vencimiento)

Cada vencimiento queda como una fila `RecurringRun`:

```json
{ "ruleId": "…", "scheduledFor": "2027-01-15T12:00:00.000Z",
  "status": "created", "transactionId": "…" }
```

o bien (referencia muerta al materializar):

```json
{ "ruleId": "…", "scheduledFor": "2027-01-15T12:00:00.000Z",
  "status": "skipped", "reason": "account_not_found" }
```

- `created`: se escribió UNA `Transaction` (executor compartido) y
  `RecurringRun.transactionId` la liga (1:1 por run).
- `skipped`: la regla sigue viva y el calendario avanza igual (un vencimiento
  imposible no bloquea los siguientes). `reason` snake_case (§4).

`POST /api/recurring/run-due` devuelve el **resumen de la pasada**:

```json
{ "success": true, "created": 3, "skipped": 0, "rulesProcessed": 1, "capped": 0 }
```

- `created` / `skipped`: asientos materializados / vencimientos imposibles en
  esta pasada.
- `rulesProcessed`: reglas `active` con `nextRunAt <= now` que se procesaron.
- `capped`: reglas cuyo catch-up superó el tope por pasada (el excedente se
  retoma en la siguiente — §6 regla 4). Nunca filas de cuenta ni descripciones
  ajenas al scope.

### Errores del CRUD (tabla completa en §4)

Shape interno de siempre: `{ success: false, error: "<snake_case>", message }`.
**Ruta interna** — no hay códigos v1 (la Ola 3 no toca el contrato público).

## 4. Errores

Códigos **implementados** (`RecurringErrorCode` en `recurring-service.ts`; la
ruta los traduce a status + `{ success: false, error, message }`):

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión (lo emite la ruta, no el servicio) |
| `not_found` | 404 | la regla no existe o no es del usuario (ownership primero — §6 regla 8) |
| `invalid_payload` | 422 | `name` ausente/vacío/>200, `status` fuera de `active\|paused`, o body no-objeto |
| `invalid_amount` | 422 | `amount` no finito o `<= 0` (un asiento recurrente de 0 no significa nada) |
| `invalid_currency` | 422 | `currency` fuera del enum `CurrencyCode` |
| `invalid_type` | 422 | `type` fuera de `income\|expense\|transfer` (`adjustment` NO es recurrencia) |
| `invalid_frequency` | 422 | frecuencia fuera del enum |
| `invalid_date` | 422 | `anchorDate`/`endDate` con formato inválido (calendario real) o `endDate < anchorDate` |
| `invalid_category` | 422 | categoría inexistente/ajena, o exigida (income/expense) y ausente |
| `account_not_found` | 422 | cuenta inexistente/ajena, o exigida por el `type` y ausente (transfer: dos cuentas reales distintas) |

- **Validación ANTES de escribir** (convención 15 / Incremento B): escalares +
  referencias se validan en `createRecurringForUser`/`updateRecurringForUser`
  **antes** de cualquier `create`/`update` ⇒ **0 escrituras** en los caminos de
  error (lockeado por test).
- **Razones de `skipped`** (no son errores HTTP — son estado del run
  `RecurringRun.reason`, snake_case saneado sin ids ni datos de la fila):
  - `account_not_found` / `category_not_found`: la referencia estaba muerta o
    ajena al materializar (pre-validación por regla o `ResolvedReferenceMissingError`
    del executor). Un run `skipped` **nunca** escribe `Transaction` (0
    escrituras — lockeado por test).
  - `internal_error`: fallback defensivo ante un fallo inesperado del executor
    (código ya usado en el repo; el `reason` nunca filtra la causa cruda).
  - Los estados `rule_paused` / `rule_ended` / `end_date_reached` de la
    propuesta **no se materializan como runs**: se resuelven estructuralmente
    (una regla `paused` no se consulta; `endDate` alcanzado ⇒ `dueDates` ya no
    devuelve fechas). La regla queda viva pero inerte (§6 regla 4 / §5).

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
2. **Idempotencia por `(ruleId, scheduledFor)`**: unique en BD + **reclamo
   atómico dentro de la transacción interactiva** que materializa el asiento
   (patrón dedup del piloto Telegram). Un conflicto (`P2002`) aborta la tx
   ⇒ `duplicate` (no-op); reintentos, dobles cargas y dos lambdas
   concurrentes no duplican un vencimiento. Como el reclamo vive en la tx, un
   fallo catastrófico hace rollback completo (el reclamo se descarta ⇒ la
   fecha NO se consume ⇒ reintento en la siguiente pasada).
3. **Calendario anclado**: `weekly` = +7 días; `biweekly` = +14; `monthly` =
   mismo día del mes siguiente (clamp a fin de mes); `quarterly` = +3 meses
   (mismo clamp); `yearly` = +12 meses (29-feb → 28-feb). `anchorDate` nunca
   se mueve (es el ancla, no el último run). Editar `anchorDate`/`frequency`
   **sí** recalcula `nextRunAt` a la primera ocurrencia de hoy en adelante
   (editar no rellena historial); reanudar (`paused`→`active`) lo conserva.
4. **Catch-up acotado**: el motor materializa a lo sumo
   `DEFAULT_CATCH_UP_CAP = 24` vencimientos por regla y pasada, y deja el
   resto para la siguiente pasada/disparo (el excedente NO se consume:
   `nextRunAt` no lo salta). El resumen expone `capped`. *Q-OLA3-REC-1: la
   Fase 6 implementa N=24 (valor del plan); la propuesta original era N=3 —
   el tope es un parámetro (`dueDates(rule, now, cap)`), ajustable por el
   dueño sin tocar el motor.*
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

### Decisiones del dueño (estado en la Fase 6)

- **Q-OLA3-REC-1** (tope de catch-up por pasada): **implementado con N=24**
  (`DEFAULT_CATCH_UP_CAP`); la propuesta original era N=3. Es un parámetro
  (`dueDates(rule, now, cap)`), ajustable sin tocar el motor. *Pendiente de
  confirmación del dueño si prefiere 3.*
- **Q-OLA3-REC-2** (notificación al materializar): la Fase 6 **no** asume un
  canal push. El disparo automático (`loadData`) es silencioso; la acción
  explícita «Procesar vencidos» da feedback honesto (toast con `created`, o
  «no hay vencimientos»). El run queda visible en el historial de la regla.
- **Q-OLA3-REC-3** (recurrencias vía v1/MCP): **fuera de superficie** — la
  Fase 6 las deja internas (skill `recurring_transactions` con Estado MCP
  fuera de la biyección R11, como el piloto Telegram). Sería alta completa
  (skill + spec + orquestador) en una ola posterior.

### Límites conocidos (documentados, no se arreglan aquí)

| Límite | Consecuencia |
|---|---|
| Motor perezoso | una regla solo corre cuando el usuario carga datos (o dispara); sin visitas, los asientos se materializan tarde (con catch-up acotado) |
| Sin importes variables | una suscripción de consumo (luz, internet variable) no se modela: el importe es fijo por regla (varias reglas cubren el caso) |
| Catch-up N=24 | tras meses de ausencia, el llenado del historial toma varias pasadas (el excedente se retoma, no se pierde) |
| Ventana de claw-back | un crash entre el reclamo del run y el commit de la tx es imposible (van en la MISMA tx); un crash **antes** de la tx deja la fecha sin consumir ⇒ reintento limpio |

## 7. i18n y a11y

- Claves en `src/lib/finzen/i18n.ts` (es + en, paridad verificada por
  `i18n-parity.test.ts`): `nav.recurring` + namespace `recurring.*`
  (`title`, `hint`, `new`, `add`, `edit`, `saveChanges`, `delete`,
  `deleteTitle`, `deleteBody` —avisa: «las transacciones ya creadas NO se
  borran»—, `cancel`, `name`, `type` (+`typeIncome`/`typeExpense`/
  `typeTransfer`), `amount`, `currency`, `category`, `account`,
  `fromAccount`/`toAccount`, `frequency` (+`freqWeekly`/`freqBiweekly`/
  `freqMonthly`/`freqQuarterly`/`freqYearly` localizados), `anchorDate`,
  `anchorHint`, `endDate`, `description`, `status`, `active`, `paused`,
  `pause`, `resume`, `pauseAria`/`resumeAria` (con `{name}`), `nextRun`,
  `lastRun`, `emptyTitle`, `emptyHint`, `created`/`updated`/`deleted`,
  `pausedMsg`/`resumedMsg`, `operationFailed`/`deleteFailed`, mapeo de
  códigos `error*`, `processDue`/`processing`/`processed` (con `{created}`)/
  `processedNone`/`processFailed`/`cappedNote`).
- **Dinero**: `formatMoney` + `tabular-nums`; el importe de la regla con su
  moneda y color semántico (`var(--income)`/`var(--expense)`/neutro).
- **Accesibilidad**: pausar/reactivar es un toggle con `aria-pressed`
  (prop `ariaPressed` de `IconButton`; no un checkbox disfrazado); borrar pide
  confirmación localizada (`ConfirmDelete` / `AlertDialog`, no `confirm()`);
  el estado `active`/`paused` es texto + color semántico (no solo-color);
  targets ≥ 44 px (`h-11 min-h-11`); `aria-label` i18n con el dato real en
  cada botón de icono.
- Estados de carga: el shell (`app-shell.tsx`) gatea con su loader hasta
  `hasLoaded` (patrón de las vistas hermanas); estado vacío con `EmptyState`
  + acción clara (crear la primera regla).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Cálculo de vencimientos por frecuencia (clamps de fin de mes, 29-feb, semanal/quincenal/trimestral/anual), guards, catch-up acotado, `nextOccurrence`/`dueDates`/`hasMoreDueDates` | `src/lib/finzen/__tests__/recurring.test.ts` (29 tests, motor PURO) |
| Idempotencia: doble pasada ⇒ un solo run/Transaction; run ya reclamado por otra pasada ⇒ `duplicate`, 0 Transaction | `src/lib/services/__tests__/recurring-service.db.test.ts` (BD temporal) |
| Skipped con 0 escrituras de Transaction (cuenta/categoría muertas) + el calendario avanza | `recurring-service.db.test.ts` (afirmación de 0 escrituras) |
| CRUD: ownership cross-tenant (`not_found`), validaciones de referencias/escalares (convención 15), 0 escrituras en caminos de error; doble entrada expense/income/transfer; catch-up acotado; pausar conserva `nextRunAt`; DELETE cascade de runs (no de Transaction) | `recurring-service.db.test.ts` (25 tests, BD temporal) |
| Rutas internas: 401 sin sesión, 201/200/404/422, envelope de `run-due` | `src/lib/services/__tests__/recurring-routes.db.test.ts` (8 tests) |
| Migración Fase 0 (sección `recurring`: 2 tablas + índices + unique) | `scripts/migrate-ola3.ts` — **ejecutada contra Turso (26-dic-2026)** |
| Paridad i18n es/en (claves `recurring.*` + `nav.recurring`) | `i18n-parity.test.ts` |
| Barrera de calidad | `bun run verify` (lint + typecheck + test + build) |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `recurring_transactions` (la capacidad — **estado
`✅ interno`**: superficie interna, fuera de la biyección R11 del MCP como el
piloto Telegram; Q-OLA3-REC-3), `record_expense` / `record_income` (el
executor compartido que materializan; `recordTransferForUser` es el aditivo
de la Fase 6 para transfer), `destructive_undo` (el undo de una transacción
recurrente es el undo normal de una transacción).

**Specs relacionadas:**

- `docs/specs/double-entry.md` — el guard real ↔ `x_<categoryId>` que el
  executor garantiza.
- `docs/specs/services.md` — la capa de servicios (regla 12).
- `docs/specs/telegram-agent.md` — el patrón de dedup/reclamo condicional
  que la idempotencia de runs imita.
- `docs/specs/api-v1.md` — Nota Ola 3: sin superficie v1 (Q-OLA3-REC-3).
- `SDD.md` §4.4 (modelos Ola 3) y `docs/specs/fx-rates.md` (hermana:
  `fxRateUsd` de los asientos materializados, cuando exista).