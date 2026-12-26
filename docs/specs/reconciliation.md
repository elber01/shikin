# Spec — Saldos reconciliables (Ola 3)

> Documentación canónica de la **reconciliación de saldos**: el balance
> manual (`Account.currentBalance`) frente al balance **derivado del ledger**
> (`Account.openingBalance` + entradas − salidas), cómo se expone la
> diferencia y qué fuente es autoritativa para el patrimonio neto.
> Índice: `SDD.md` §8.8 · Catálogo: `skills.md` §1 (`get_net_worth`) y §2
> (`update_account`).

- **Estado:** `borrador` (Ola 3 · Paso 0 spec-first — la columna
  `Account.openingBalance` está en `prisma/schema.prisma` desde la Fase 0;
  el código y la UI llegan en los pasos siguientes)
- **Skills:** `get_net_worth`, `update_account`
- **Rutas:** sin rutas nuevas en la Fase 0. La proyección derivada y la
  edición de `openingBalance` amplían las rutas internas existentes
  (`src/app/api/accounts/route.ts` y `src/app/api/accounts/[id]/route.ts`) en
  un paso posterior. **Sin ruta v1** — la Ola 3 no toca el contrato público
  (Nota Ola 3 de `docs/specs/api-v1.md` §1).
- **Servicio:** `src/lib/services/accounts-service.ts` (existe) + cálculo
  ledger en `src/lib/finzen/finance.ts` (existe — se amplía de forma aditiva)
- **Modelos:** `Account.openingBalance` en `prisma/schema.prisma` (Fase 0 Ola
  3 — implementado; SDD.md §4.4)
- **Migración:** `scripts/migrate-ola3.ts` (sección `accounts`; preparada, NO
  ejecutada contra Turso — la autoriza el dueño con `--allow-production`)
- **Última actualización:** `2026-12-26`

## 1. Objetivo

Hoy el saldo de una cuenta (`currentBalance`) se **ajusta a mano**: el
orquestador (y la UI de cuentas) escribe el saldo directo cada mes —
«ajuste directo, sin recalcular desde transacciones» (directiva del
orquestador en `agents/orchestrator.md`). Eso tiene una debilidad estructural:

**nada detecta cuando el ledger y el saldo divergen.** Si el usuario
registra un gasto que olvida reflejar en el saldo (o viceversa), el
patrimonio neto miente en silencio y nadie se entera.

La Ola 3 hace el saldo **reconciliable** sin cambiar lo que manda:

1. `Account.openingBalance` (Fase 0, schema): el saldo de apertura del
   ledger — el punto de partida contable de la cuenta.
2. **Balance derivado del ledger** = `openingBalance` + Σ entradas − Σ
   salidas (por cuenta y por moneda), usando las transacciones existentes
   (doble entrada: ingresos → la cuenta; gastos y transferencias de salida ←
   la cuenta).
3. **Delta visible**: `delta = currentBalance − ledgerBalance`. La UI
   muestra la diferencia y ofrece alinear; **qué fuente es autoritativa para
   el patrimonio neto es decisión del dueño** (Q-OLA3-REC-1) — la spec no la
   toma: el net worth **sigue usando `currentBalance`** hasta que se
   decida (cambio silencioso de cifras de patrimonio = verboten).

## 2. Contrato de entrada

### Fase 0 (schema — implementado)

- `Account.openingBalance: Float @default(0)` — aditiva y con default: las
  filas existentes conservan `0` (la migración `accounts` hace el backfill
  explícito). Ningún contrato cambia.

### Pasos siguientes (propuestos — sin implementar)

- **Edición**: `PATCH /api/accounts/:id` (interna y v1 — **ojo**: la v1
  prohíbe cambiar `currency`/`accountType`; `openingBalance` sería un campo
  nuevo — **cambio de contrato v1 ⇒ decisión del dueño aparte**, ver
  Q-OLA3-REC-3) gana `openingBalance?` (finito; cualquier signo).
- **Lectura derivada**: las rutas internas de cuentas pueden añadir una
  proyección **aditiva** (p. ej. `ledgerBalance`/`delta` en el response del
  listado interno). La proyección v1 `GET /api/v1/accounts` **no se toca**
  (contrato congelado; sus claves son las de
  `docs/specs/api-v1.md` §3).
- **Alinear** (propuesto): acción interna «usar el balance del ledger» ⇒
  escribe `currentBalance = ledgerBalance` por el servicio existente
  (`updateAccountForUser`) — una escritura normal, con su validación.

## 3. Contrato de salida

### Proyección reconciliada (propuesta — interna)

```json
{ "id": "…", "name": "Cuenta corriente", "currency": "DOP",
  "currentBalance": 1247.02,
  "openingBalance": 0,
  "ledgerBalance": 1180.5,
  "delta": 66.52 }
```

- `ledgerBalance` se calcula **en la moneda de la cuenta** (sin conversión —
  la reconciliación es por moneda; convertir mezclaría tasas en una
  comparación que debe ser exacta).
- `delta > 0` ⇒ el saldo manual va por delante del ledger; `delta < 0` ⇒ por
  detrás; `0` ⇒ reconciliada.

### Sin cambios en Fase 0

- `GET /api/v1/accounts` y `GET /api/v1/net-worth`: **byte-idénticos** a hoy
  (las columnas nuevas no se proyectan al wire v1 — los shapes v1 son
  proyecciones curadas).
- El DTO cliente (`AccountDto`) deriva `openingBalance` automáticamente
  (Fase 0 — `docs/specs/client-data-model.md`); la UI aún no lo pinta.

## 4. Errores

Sin códigos nuevos en la Fase 0. Los propuestos para los pasos siguientes
(rutas internas; la v1 solo con decisión de dueño):

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión (rutas internas) |
| `not_found` | 404 | la cuenta no existe o no es del usuario |
| `invalid_amount` | 422 | `openingBalance` no finito (mismo guard que `currentBalance`) |

## 5. Doble entrada y efecto en el patrimonio

- El balance derivado **se calcula a partir de los asientos existentes**
  (doble entrada real ↔ `x_<categoryId>`): una entrada suma a la cuenta de
  destino; un gasto resta de la cuenta de origen; una transferencia entre
  cuentas reales resta en el origen y suma en el destino (y **no altera el
  net worth** — invariantes de `docs/specs/double-entry.md`).
- Cuentas `income`/`expense` (virtuales) quedan **fuera** de la
  reconciliación (no son patrimonio — `computeNetWorth` ya las ignora).
- **Net worth**: hasta Q-OLA3-REC-1, sigue siendo
  `asset + investment + equity − liability` sobre `currentBalance` (manual).
  La reconciliación **informa**, no reemplaza en silencio: cambiar la fuente
  autoritativa es un cambio de contrato/cifras que exige decisión del dueño
  + actualización de `SDD.md` §2.
- Las cuentas `adjustment` (tipo de transacción ya existente) cuentan en el
  ledger como lo que son: ajustes manuales de saldo — son exactamente el
  material con el que el ledger y el manual pueden reconciliarse.

## 6. Reglas de dominio

1. **Derivación por moneda**: `ledgerBalance` se suma en la `currency` de la
   cuenta; jamás se convierten monedas dentro de la reconciliación.
2. **`openingBalance` es por cuenta** (no global): cada cuenta declara su
   punto de partida. Default `0` (filas previas a la Ola 3).
3. **El delta no es un error**: una divergencia es información (el usuario
   aún no alinea). La UI la muestra como estado reconciliable, nunca como
   alerta roja por defecto.
4. **Alinear es una escritura normal**: «usar el ledger» pasa por
   `updateAccountForUser` (validación + ownership + scoping de siempre).
5. **Transferencias**: no cuentan en el net worth pero **sí** mueven los
   saldos por cuenta (origin −, destination +) — la derivación las respeta.
6. **Sin datos falsos**: si una cuenta no tiene historial, `ledgerBalance`
   es `openingBalance` (no se inventa actividad); si `openingBalance` es 0 y
   el saldo manual no, el delta lo cuenta todo honestamente.

### Decisiones pendientes del dueño (visibles, no silenciosas)

- **Q-OLA3-REC-1**: ¿qué fuente es autoritativa para el net worth —
  `currentBalance` (manual, hoy) o `ledgerBalance` (derivado)? La spec
  mantiene `currentBalance` hasta decisión explícita (cambiarlo altera
  cifras de `/api/v1/net-worth` ⇒ contrato).
- **Q-OLA3-REC-2**: ¿alinear automáticamente (el ledger manda) o solo
  avisar (el usuario decide)? La spec asume **avisar**.
- **Q-OLA3-REC-3**: ¿`openingBalance` editable vía v1 (`PATCH
  /api/v1/accounts/:id`)? Sería un campo nuevo en un contrato congelado ⇒
  solo con decisión explícita + spec actualizada.

### Límites conocidos (documentados, no se arreglan aquí)

| Límite | Consecuencia |
|---|---|
| `openingBalance` default 0 en filas previas | cuentas anteriores a la Ola 3 arrancan el ledger en 0 ⇒ su `ledgerBalance` subestima la realidad hasta que el dueño fije la apertura |
| Derivación O(n) por cuenta | con miles de transacciones la proyección se calcula una vez por carga (índice `[userId, occurredOn]`); no se cachea en Fase 0 |
| No hay historial de `currentBalance` | el delta es «ahora mismo»; no se puede saber cuándo divergió |

## 7. i18n y a11y

- Claves propuestas en `src/lib/finzen/i18n.ts` (es + en): `recon.title`,
  `recon.ledgerBalance`, `recon.delta`, `recon.reconciled`,
  `recon.useLedger`, `recon.useLedgerConfirm`, `recon.openingBalance`,
  `recon.openingHint`.
- **Dinero**: `formatMoney` + `tabular-nums` para `ledgerBalance` y `delta`;
  el delta lleva signo y color semántico (`var(--income)`/`var(--expense)`)
  — nunca colores crudos.
- **Accesibilidad**: «usar el balance del ledger» es un `<button>` real con
  `aria-label` i18n que incluye el dato real (cuenta + importe + delta); la
  confirmación es un diálogo localizado (no `confirm()` nativo); el estado
  «reconciliada» se anuncia con `role="status"` (no solo color).
- Estados de carga con `Skeleton`; sin datos decorativos: sin `openingBalance`
  real no se pinta un ledger inventado (AGENTS.md §5/§7).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Derivación del ledger (entradas/salidas/transfers/adjustment por moneda) | test unitario de la función pura en `src/lib/finzen/finance.ts` (pasos siguientes) |
| Derivación contra BD temporal (fixture con asientos conocidos) | test BD temporal (patrón `tests/global-setup.ts`) |
| `openingBalance` en el DTO + normalización (Fase 0) | `src/lib/finzen/__tests__/dto-normalize.test.ts` (ya ampliado en Fase 0) + `src/lib/services/__tests__/db-types.db.test.ts` (R9: clave `openingBalance`) |
| Migración Fase 0 (sección `accounts` + backfill) | `scripts/migrate-ola3.ts` — dry-run/apply/verify/rollback (ejecución Turso: dueño) |
| Contrato v1 intacto (`GET /api/v1/accounts` sin claves nuevas) | `src/lib/services/__tests__/v1-endpoints.db.test.ts` + lock de códigos (`src/lib/auth/__tests__/v1-contract.test.ts`) |
| Manual: cuenta con delta ⇒ aviso + alinear | en la UI (Cuentas — pasos siguientes) |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `get_net_worth` (la fuente autoritativa del
patrimonio — su shape **no cambia**), `update_account` (el servicio por el
que pasa «alinear» — aditivo), `list_accounts` (proyección v1 intacta).

**Specs relacionadas:**

- `docs/specs/double-entry.md` — las invariantes que el ledger respeta.
- `docs/specs/accounts-categories.md` — el CRUD de cuentas y sus guards.
- `docs/specs/api-v1.md` — Nota Ola 3: sin cambios en el wire v1.
- `docs/specs/fx-rates.md` — hermana: valuación multi-moneda (la
  reconciliación es por moneda; FX valúa el conjunto).
- `SDD.md` §4.4 (columnas Ola 3) y `docs/specs/client-data-model.md`
  (`AccountDto.openingBalance` derivado).