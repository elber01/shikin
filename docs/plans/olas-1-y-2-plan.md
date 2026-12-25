# Plan de implementación — Completación de Olas 1 y 2

> **Planificador → Coordinador/Implementador.** Fecha: 24-dic-2026.
> Spec fuente: `docs/plans/olas-1-y-2-completacion.md` (lista de tareas del
> dueño; movida de `docs/specs/` porque no es una spec de feature con las 9
> secciones — ver reporte del implementador) · Specs relacionadas:
> `docs/specs/public-site.md`, `docs/specs/onboarding-profile.md`,
> `docs/specs/auth-hardening.md`, `docs/specs/api-v1.md`, `SDD.md` §6.1.
> Estado del repo auditado: 24-dic-2026 (tras `73d2d9f`, landing + onboarding).

---

## 0. Resumen ejecutivo

Auditoría de las 16 tareas de la spec contra el código ACTUAL (no contra la
spec como texto): **6 de las 12 tareas de Ola 1 ya están completas o son
no-ops**, 1 está casi hecha, y quedan **10 tareas reales** (5 de Ola 1 +
T1.4 remanente + 4 de Ola 2). Hay **6 puertas de decisión del dueño** (§7)
y **contradicciones spec↔código** que el coordinador debe conocer (§8).

### 0.1 Ya completadas / no-ops (Fase 0 = verificar y documentar, NO reimplementar)

| Tarea | Estado verificado (evidencia) |
|---|---|
| T1.7 prefijos `finzen-*` en CSS | **No-op.** Cero clases CSS con prefijo `finzen-` (grep 24-dic: solo imports `@/store/finzen-store` y comentarios). El identifier interno `finzen` se conserva por decisión del dueño (MEMORY §1, deuda #12: rename solo si se pide, cero valor visible). |
| T1.8 "Turso + Auth" footer | **Hecho.** El footer de Ajustes deriva la versión de `package.json`; el contrato `src/lib/finzen/__tests__/overlay-contract.test.ts:201-207` ya afirma `not.toContain('Turso + Auth')`. |
| T1.9 borrar `/api/route.ts` | **Hecho/no-op.** `src/app/api/route.ts` no existe (`Test-Path` = False). |
| T1.10 cabeceras de seguridad | **Hecho.** `next.config.ts` ya define HSTS (preload), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` y CSP mínima (`frame-ancestors 'none'; base-uri 'self'; object-src 'none'`) aplicadas a `/(.*)`. CSP estricta con nonces queda fuera (rompería scripts inline de Next sin middleware de nonces; hardening para ola futura). |
| T1.11 `manifest.ts` (PWA) | **Hecho.** `src/app/manifest.ts` existe (nombre, short_name, display standalone, theme/background, iconos 192 + 512 maskable). Assets presentes: `public/brand/shikin-icon-192.png`, `public/brand/shikin-logo.png`; `src/app/icon.png` + `apple-icon.png` existen. Solo falta verificación manual de instalación. |
| T1.12 GitHub Actions | **Hecho.** `.github/workflows/ci.yml` corre `bun install --frozen-lockfile` + `db:generate` + `bun run verify` en push/PR a `main` (con `NEXTAUTH_SECRET` de placeholder para el build). Mejora menor opcional: pin de `bun-version` (hoy `latest`). |

### 0.2 Casi hecha

- **T1.4 (BOM + sanitización export CSV):** `src/lib/finzen/export.ts` ya tiene
  BOM (`downloadTextFile` prepende `﻿` para `text/csv`) + RFC 4180
  (comillas duplicadas) + mitigación de formula injection (`=+-@\t\r` →
  apóstrofo). `export.test.ts` existe. **Remanente:** sanitizar caracteres de
  control internos (saltos de línea/tabuladores dentro de celdas) y tests.

### 0.3 Trabajo real (10 tareas)

T1.5 (fechas), T1.4 (remanente), T1.6 (DOP quirúrgico), T1.3 (FITID + schema),
T1.1 (`x_undefined`), T1.2 (moneda importación), T2.2 (perfil/contraseña),
T2.4 (legales), T2.1 (Sentry), T2.3 (demo — gateada por Q3/Q6).

### 0.4 Puertas de decisión del dueño

Q1 (T1.1: ¿categoría fallback vs `422`?), Q2 (T1.2: ¿fallback de moneda?),
Q3 (T2.3/Q6: ¿opción demo A o B?), Q4 (T2.1: ¿Sentry solo, o +PostHog?),
Q5 (T2.4: ¿i18n legales es+en? + canal de soporte real), Q6 (T1.6: ¿mantener
defaults v1 congelados?). Detalle con recomendaciones en §7.

---

## 1. Reglas globales (obligatorias para el Implementador)

1. **Spec precede al código.** T1.3 (schema) ⇒ actualizar `SDD.md` §4 (modelo
   de datos) **antes** de codear. Si Q1 eligiera la opción `422` ⇒ actualizar
   `SDD.md` §2 + `docs/specs/api-v1.md` + el lock de `v1-contract.test.ts` en
   el mismo cambio (cambio de contrato v1).
2. **Lógica de negocio** en `src/lib/services/` o módulos puros
   `src/lib/finzen/`; los route handlers son adaptadores delgados
   (convención 12). `ensureDb()` se queda en el handler.
3. **Barrera:** `bun run verify` (lint + typecheck + test + build) tras cada
   tarea y al cierre de cada fase. Prohibido cerrar en rojo.
4. **Tests:** Vitest sobre Node, `src/**/__tests__/*.test.ts`; BD = SQLite
   temporal (DDL de `tests/global-setup.ts`) o `vi.mock('@/lib/db')` con fake
   que **registra escrituras** (afirmaciones "0 escrituras" en caminos de
   error). Nunca `db/custom.db` ni Turso. Tests con **control negativo**
   (mutar el fix ⇒ el test debe fallar).
5. **Contratos congelados intactos** salvo decisión del dueño (Q1/Q6):
   payloads/status/9 códigos de v1 (`v1-contract.test.ts`), 16 claves legacy
   (`legacy-contract.test.ts`), default `DOP`+coerción silenciosa en
   expenses/incomes/accounts v1 (deuda 33a/D8), `summary` v1 sin conversión.
6. **i18n:** toda string visible en `src/lib/finzen/i18n.ts` (es + en); la
   paridad la garantiza `tsc` (`TranslationKey = keyof typeof es`).
7. Sin `as any`, sin colores crudos, **sin dependencias nuevas sin
   aprobación** (única excepción prevista: `@sentry/nextjs` en T2.1, gateada
   por Q4).
8. **Migraciones:** scripts aditivos `scripts/migrate-*.ts`
   (dry-run/apply/verify/rollback + `--allow-production` + backup), patrón
   `migrate-telegram-agent.ts`. **Nunca ejecutar contra Turso sin
   autorización del dueño.**
9. **Dispatch secuencial:** T1.1, T1.2 y T1.3 comparten
   `transactions-service.ts` / `bank-import-flow.tsx` — **no paralelizar**;
   una tarea cada vez con `bun run verify` entre medias.
10. No eliminar el bloque `nextjs-agent-rules` de `AGENTS.md` (lo regenera
    `next dev`; si se toca AGENTS.md, commitear el bloque junto al resto).
11. Tipos del cliente derivados de Prisma (`src/types/db.ts`): tras añadir
    `fitid`, `TransactionInput`/`TransactionRow` lo incluyen automáticamente
    tras `bun run db:generate` — **no** escribir tipos a mano.

---

## 2. Fases y orden de implementación

| Fase | Tareas | Por qué en este orden |
|---|---|---|
| **0 — Auditoría y docs** (coordinador) | Verificar las 6 completadas, marcar checkboxes de `SDD.md` §6.1 con evidencia, registrar contradicciones (§8), resolver Q1–Q6 | No reimplementar lo ya hecho; desbloquear las decisiones antes de codear lo gateado |
| **1 — Quick wins puros** | T1.5 → T1.4 → T1.6 | Cero riesgo de schema/contrato; módulos puros con tests baratos; generan momentum y red de tests |
| **2 — Modelo de datos** | T1.3 (FITID) | Única tarea de schema; añade `fitid` al `TransactionDto` ⇒ el guard de deriva `db-types.db.test.ts` se actualiza **una vez** y el resto trabaja sobre el DTO ya actualizado |
| **3 — Escritura e importación** | T1.1 → T1.2 | T1.1 es contract-sensitive (gate Q1) y toca el servicio de transacciones; T1.2 toca los mismos flujos de importación que T1.3 (evitar solapamientos yaciendo después) |
| **4 — Ola 2** | T2.2 → T2.4 → T2.1 → T2.3 | T2.2/T2.4 son UI/contenido independientes; T2.1 necesita spike de compatibilidad; T2.3 es la más grande y está gateada por Q3 — al final |
| **5 — Cierre** | Harness completo, E2E manual, `MEMORY.md` + `worklog.md` + `SDD.md` §6.1 | La memoria se escribe **después** de cerrar el git (lección Fase 2) |

## 3. Tareas detalladas

Cada tarea: **Estado actual** (verificado en código) · **Cambios** ·
**Tests** · **Criterios de aceptación** · **Esfuerzo** · **Riesgos**.

---

### Fase 1 — Quick wins puros

#### T1.5 — Fechas robustas en `date-utils.ts` · Esfuerzo: bajo-medio

**Estado actual:** `parseLocalDate` (línea 9) maneja `YYYY-MM-DD`,
`DD/MM/YYYY`/`MM/DD/YYYY` (desambigua día/mes; default DD/MM para LatAm) y
fallback `new Date()`. **Debilidad real:** no valida rangos — `2026-02-30`
hace rollover silencioso a marzo; no hay `DD-MM-YYYY`, `YYYY/MM/DD` ni años
de 2 dígitos. Consumidores: `import-view.tsx:99` y `bank-import-flow.tsx:141`,
que ya cuentan filas inválidas como `skipped` (`import.invalid` /
`import.bankInvalid`) — un parseo más estricto se traduce en skips honestos
sin cambios de UI. Test existente: `src/lib/finzen/__tests__/date-utils.test.ts`.

**Cambios (solo `src/lib/finzen/date-utils.ts`):**
1. Rama ISO: validar `month` 1–12, `day` 1..`lastDay(year, month)`, `year`
   1900–2999; inválido ⇒ **no** rollover (continuar al fallback, que devuelva
   `Date(NaN)` si nada casa).
2. Rama slash: misma validación de rangos.
3. Nuevos formatos: `DD-MM-YYYY`, `YYYY/MM/DD`, `DD/MM/YY` y `MM/DD/YY`
   (año 2 dígitos ⇒ `20YY`), con la misma desambiguación DD/MM por defecto.
4. Fallback `new Date(dateStr)` sin cambios (compatibilidad).

**Tests (extender `date-utils.test.ts`):** paridad byte-idéntica de
comportamiento para las entradas válidas de hoy; nuevos formatos
(`23-09-2026`, `2026/09/23`, `23/09/26`); rechazo de `2026-02-30`,
`2026-13-01`, `32/01/2026`, `00/00/0000`; control negativo (revertir el fix
⇒ fallan los casos nuevos).

**Aceptación:** harness verde; matriz de fechas cubierta; 0 cambios de UI;
las filas que antes hacían rollover ahora se cuentan como `skipped` en los
imports (comportamiento honesto, copy ya existente).

**Riesgos:** filas Previously-aceptadas-basura ahora skipped — es el fix; el
copy de skips ya existe. Mitigación: tests de paridad para lo válido.

---

#### T1.4 — Sanitización de caracteres de control en export CSV · Esfuerzo: bajo

**Estado actual:** `export.ts` ya tiene BOM en la capa de descarga
(`downloadTextFile` prepende `﻿` si `mimeType` es `text/csv` y no hay BOM),
`csvCell` duplica comillas (RFC 4180) y prefija `=+-@\t\r` con apóstrofo
(formula injection). `export.test.ts` existe. El CSV **no** lleva
`id`/`tags`/`importSource` (esos viven solo en el JSON de respaldo) ⇒ la
sanitización **no** afecta la fidelidad de `POST /api/restore`.

**Cambios (`src/lib/finzen/export.ts` + test):**
1. `csvCell`: reemplazar caracteres de control internos
   (`[\x00-\x1F\x7F]`, incluidos `\r`/`\n` dentro de celdas) por espacios
   **antes** de entrecomillar; conservar prefijo anti-injection y comillas
   duplicadas.
2. Extraer helper puro `prependCsvBom(content: string): string` (testeable sin
   DOM); `downloadTextFile` lo consume — comportamiento idéntico.
3. `export.test.ts`: celda con salto de línea/tab ⇒ espacio; helper BOM; los
   tests existentes siguen verdes (byte-identidad en CSV sin caracteres de
   control).

**Aceptación:** harness verde; los nuevos tests fallan contra el código viejo
(control negativo); export/restore sin regresión (JSON intacto).

**Riesgos:** mínimo. Bytes que cambian solo en celdas con caracteres de
control; el restore usa JSON (no se toca).

---

#### T1.6 — Moneda por defecto: auditoría quirúrgica · Esfuerzo: bajo-medio · Gate: Q6

**Estado actual (grep auditado 24-dic-2026):** las ocurrencias de `DOP` en
código de producción se dividen en **superficies congeladas v1** (no tocar) y
**superficies no congeladas** (corregir):

| Occurrencia | Clasificación | Acción |
|---|---|---|
| `transactions-service.ts:473-477` `parseCurrency` (DOP\|USD, coerción silenciosa) | v1 congelado (deuda 33a/D8) | **No tocar** — documentar |
| `accounts-service.ts:313-314` default DOP al crear cuenta | v1 congelado | **No tocar** — documentar |
| `analytics-service.ts:279` currency del summary = más frecuente, fallback DOP | v1 congelado (deuda 33b: summary no convierte) | **No tocar** — documentar |
| Docs de `v1/{accounts,expenses,incomes}/route.ts` ("default DOP") | v1 congelado | **No tocar** |
| `db.ts:222` seed `baseCurrency: 'DOP'` | solo dev | **No tocar** |
| `v1-helpers.ts:142` default param `preferredCurrency = 'DOP'` | dead-ish (el llamador pasa `cur`) | Opcional: alinear; no urgente |
| `restore-service.ts:137` `t.currency \|\| 'DOP'` | **No congelado** | **Corregir** ⇒ `baseCurrency` del usuario |
| `onboarding-wizard.tsx:48` `useState('DOP')` inicial | **No congelado** | **Corregir** ⇒ inicializar desde `baseCurrency` del store si existe |
| `ocr.ts:39` detección de moneda (regex EUR posiblemente corrupta: la consola muestra `/\b?,?\b/`) | **No congelado** | **Verificar bytes del fichero** (con el reader UTF-8, no consola); si está corrupto ⇒ arreglar a `/\b€\b|\bEUR\b/i`; auditar el fallback cuando no se detecta moneda (debe delegar en `baseCurrency` en el call-site, nunca hardcodear) |

**Cambios:** los 3 "Corregir" de la tabla + tabla de auditoría completa
(ocurrencia ⇒ clasificación ⇒ acción) como comentario de cabecera en los
servicios tocados o en `SDD.md` §5 (nota de cierre T1.6).

**Tests:** `restore-service.db.test.ts` — transacción sin `currency` ⇒ se
restaura con `baseCurrency` del usuario; caminos de error siguen con 0
escrituras. Wizard: test puro del inicializador si se extrae helper; si no,
verificación manual.

**Aceptación:** tabla de auditoría completa y commiteada; harness verde;
locks v1/legacy intactos (`git diff --exit-code` sobre `src/app/api/v1/**`
salvo lo justificado); ninguna superficie congelada modificada.

**Riesgos:** tocar v1 congelado rompería agentes reales de Edwin —
mitigación: lista "no tocar" explícita + locks como red + gate Q6.

---

### Fase 2 — Modelo de datos

#### T1.3 — Dedup por FITID en OFX (schema + migración) · Esfuerzo: medio-alto

**Estado actual:** `ofx.ts` **ya parsea** FITID (`OfxTransaction.fitid`,
líneas 7/42-44). Lo que falta: persistirlo y deduplicar. `Transaction` no
tiene columna `fitid`; `bank-import-flow.tsx` commitea sin fitid; el guard de
deriva `src/lib/services/__tests__/db-types.db.test.ts` tiene
`TRANSACTION_KEYS` **exacto** con aserción de compilación
(`Equals<…, keyof TransactionDto>`) ⇒ añadir la columna **rompe el build a
propósito** hasta actualizar la lista (es el diseño anti-drift).

**Pasos ordenados:**
1. **Spec primero:** `SDD.md` §4 (columna aditiva `Transaction.fitid`) + nota
   en `docs/plans/olas-1-y-2-completacion.md` (estado de la tarea).
2. `prisma/schema.prisma`: en `model Transaction` añadir `fitid String?` y
   `@@unique([userId, fitid])` (SQLite/libSQL permiten NULOS múltiples en
   unique ⇒ filas sin FITID no chocan). `bun run db:generate`.
3. Sincronizar `db/schema.sql` con `prisma migrate diff` (debe quedar ≡;
   verificación previa documentada en Fase 0/11-A0).
4. `scripts/migrate-ofx-fitid.ts` (patrón `migrate-telegram-agent.ts`):
   `ALTER TABLE Transaction ADD COLUMN fitid TEXT` +
   `CREATE UNIQUE INDEX Transaction_userId_fitid_idx ON Transaction(userId, fitid)`;
   dry-run por defecto, `--apply`, `--verify`, `--rollback`, backup, gate
   `--allow-production`. **No ejecutar contra Turso** (queda pendiente del
   dueño, como la migración de Telegram).
5. `transactions-service.ts`: `InternalTransactionCreatePayload` +
   `fitid?: string | null`; en `createInternalTransactionForUser`, si `fitid`
   presente ⇒ `findFirst({ where: { userId, fitid } })`; si existe ⇒
   `{ ok: false, code: 'duplicate_transaction', message }` (nuevo código
   interno — la API interna **no** es v1, no toca el lock). Añadir
   `duplicate_transaction` a `InternalTransactionErrorCode`.
6. `src/app/api/transactions/route.ts`: mapear `duplicate_transaction` ⇒
   **409** (hoy: `not_found`⇒404, resto⇒400).
7. Store: `TransactionInput` se deriva de Prisma (`@/types/db`) ⇒ `fitid`
   llega solo tras `db:generate`; verificar que `addTransaction` lo propaga
   (payload verbatim).
8. `bank-import-flow.tsx` (commit OFX): por fila con `fitid` ⇒ pre-check
   contra las transacciones ya cargadas del store (skip rápido + contador) y
   incluir `fitid` en `addTransaction`; si el servidor responde 409
   `duplicate_transaction` (`ApiError.code`) ⇒ contar como `skipped` (la UI de
   skip ya existe: `import.bankInvalid`).
9. `db-types.db.test.ts`: añadir `'fitid'` a `TRANSACTION_KEYS` (aserción de
   compilación + R9 runtime).
10. **Undo:** `TransactionUndoSnapshot` es un `Pick` explícito que **no**
    incluye `fitid` ⇒ una transacción restaurada por undo pierde su fitid
    (re-importar el mismo OFX la duplicaría). **Decisión: no ampliar el
    snapshot** (evita mutar el input del recibo HMAC efímero); documentar como
    límite conocido en la spec.
11. `ofx.ts` no cambia (ya parsea FITID).

**Tests:**
- Migración: dry-run sobre SQLite temporal (columna + índice creados,
  idempotente, rollback revierte).
- `transactions-service.db.test.ts` (o nuevo fichero): create con fitid ⇒
  persiste; mismo fitid mismo usuario ⇒ `duplicate_transaction` + **0
  escrituras** extra (fake que registra); fitid `null` en varias filas ⇒ OK;
  fitid de otro usuario **no** bloquea (unique es por usuario).
- `db-types.db.test.ts` verde con la lista actualizada.
- Flujo de importación: sin jsdom ⇒ test estático/contrato del conteo de
  skips si es factible; si no, E2E manual (importar el mismo OFX dos veces ⇒
  segunda vez 0 nuevas + contador de skips).

**Aceptación:** harness verde; re-importar el mismo OFX no duplica y el
contador lo muestra; `v1-contract`/`legacy-contract`/R11 intactos;
`db/schema.sql` ≡ schema; migración **no ejecutada** en Turso (pendiente del
dueño con backup).

**Riesgos:** (a) migración — aditiva y reversible; nunca tocar prod sin
autorización. (b) FITID colisionando entre bancos distintos (raro; el unique
es por usuario) — si occurs, alternativa: quitar el unique y dejar dedup a
nivel de aplicación (decisión del dueño solo si ocurre). (c) `db/custom.db`
local está desactualizada (deuda 35c) — los tests usan SQLite temporal, nunca
la local.

---

### Fase 3 — Escritura e importación

#### T1.1 — Corregir `x_undefined` en transacciones · Esfuerzo: medio · Gate: Q1

**Estado actual (raíz del bug verificada):** `resolveCategoryByName`
(`v1-helpers.ts:101-109`) devuelve `{ id: null }` cuando el texto de
categoría viene **vacío/ausente** (comportamiento documentado: "allowed —
categoryId=null"). En `recordExpenseForUser` (`transactions-service.ts:782`)
y en el path de update v1 (líneas 921-922) eso se materializa como
`'x_undefined'` en el lado virtual del asiento. `undo-service.ts:294` ya
rechaza snapshots con `x_undefined`. El path **interno** valida referencias
(`validateTransactionReferencesForUser`) y el cliente construye el virtual
desde una categoría real — el bug es **específico de la escritura v1**.

**Tensión con deuda D8/33a:** "bugs latentes del v1 conservados a propósito…
no tocar sin una versión de contrato nueva". La spec del dueño (esta ola)
manda a corregirlo ⇒ **gana la spec**, pero el plan respeta el contrato v1
congelado salvo que Q1 decida otra cosa.

**Opción recomendada (Q1-A, fallback category — no cambia el contrato):**
cuando la categoría del payload viene vacía/ausente, resolver/crear una
**categoría fallback por usuario** (`name: 'Uncategorized'`,
`nameEs: 'Sin categoría'`, `isSystem: false`, `direction` del payload) **dentro
del mismo client tx**, y usar `x_<idReal>` como lado virtual. Efectos: el
asiento cumple doble entrada por construcción; el 201 y el shape del payload
son idénticos; **no hay código de error nuevo** (lock de 9 códigos intacto);
la UI ya muestra el bucket "Sin categoría" (ahora con categoría real,
renombrable/borrable con el guard `category_has_transactions`).

**Alternativa (Q1-B, `422 invalid_category`):** exige spec-first
(`SDD.md` §2 + `api-v1.md`) + actualizar el lock de `v1-contract.test.ts` en
el mismo cambio, y rompería a los agentes que hoy postean sin categoría
(actualmente succeeds-with-garbage ⇒ ahora error). **No recomendada** para
esta ola.

**Cambios (Q1-A):**
1. Helper `resolveFallbackCategoryForUser(userId, client)` en
   `v1-helpers.ts` (o `transactions-service.ts`): búsqueda exacta por
   `name`/`nameEs` in {'Sin categoría','Uncategorized'} ⇒ si no, crear con
   ambos nombres. Idempotente (segunda llamada reutiliza).
2. `recordExpenseForUser`/`recordIncomeForUser`: antes de construir el lado
   virtual (línea 782), `cat.id ?? fallback.id` — **nunca** `x_undefined`.
3. Path de update (916-923): `payload.category === ''`/ausente-tras-trim ⇒
   misma categoría fallback (no reescribir el lado virtual a `x_undefined`).
4. Script opcional `scripts/audit-x-undefined.ts` (solo lectura, gate
   `--allow-production`, salida solo conteos): filas históricas con
   `x_undefined` en prod. **Remediación = fase aparte con aprobación del
   dueño** (patrón `audit-cross-tenant-references.ts` /
   `migrate-category-colors.ts`).

**Tests (`transactions-service.db.test.ts`, SQLite temporal):**
- Expense v1 **sin** categoría ⇒ 201 + `categoryId` no null + lados
  `x_<catId>` reales (afirmación explícita: **ningún** campo contiene
  `x_undefined`).
- Segunda llamada sin categoría ⇒ **reutiliza** la misma categoría fallback
  (idempotencia; no crea duplicadas).
- PATCH con `category: ''` ⇒ lado virtual reescrito a la fallback.
- Caminos de error existentes: 0 escrituras (fake que registra).
- Control negativo: revertir el fix ⇒ los tests de `x_undefined` fallan.

**Aceptación:** harness verde; lock v1/legacy verdes; ningún write nuevo
produce `x_undefined` (test lo afirma); respuesta 201 byte-compatible con la
de hoy; filas históricas auditadas (conteo) sin remediar.

**Riesgos:** (a) carrera de concurrencia creando dos fallbacks a la vez —
misma carrera ya existe en la autocreación v1; aceptable y documentada. (b)
agentes que confiaban en el "éxito" sin categoría — hoy siguen obteniendo 201
(con categoría real en vez de garbage). (c) si Edwin elige Q1-B ⇒ spec-first
obligatorio antes de codear.

---

#### T1.2 — Moneda en importación CSV · Esfuerzo: medio · Gate: Q2

**Estado actual (premisa de la spec desactualizada):** la importación **no**
fuerza DOP hoy. `import-view.tsx:84` y `bank-import-flow.tsx:196,200` usan
**moneda de la cuenta destino ?? `baseCurrency`** (decisión documentada 8.3:
"Moneda de las transacciones = la de la cuenta destino"). El flujo OFX ya
avisa si la moneda del statement difiere (`bank.currencyMismatch`,
`bank-import-flow.tsx:354`) pero **no cambia la moneda usada**. Los presets
de banco (`bank-presets.ts`, `CANONICAL_FIELDS = date|description|debit|credit|amount|type`)
**no mapean columna de moneda**. La spec pide: detectar la moneda del archivo
si está presente; si no, `baseCurrency`.

**Decisión Q2 (recomendada):** mantener el fallback en **moneda de la cuenta
destino** (decisión 8.3, documentada; los estados de cuenta son por cuenta) y
añadir **detección de moneda del archivo** como fuente primaria + aviso de
divergencia extendido a CSV. La alternativa literal de la spec
(fallback `baseCurrency`) es un cambio de comportamiento menor pero rompe la
decisión 8.3 — el dueño elige.

**Cambios:**
1. `bank-presets.ts`: añadir `currency` a `CANONICAL_FIELDS` + aliases por
   preset (`moneda`, `currency`, `tipo de moneda`, `tipo moneda`);
   `autoMapColumns` la recoge si existe en el header.
2. Módulo puro nuevo `src/lib/finzen/import-currency.ts`:
   `resolveRowCurrency(rawValue: string | undefined, fallback: CurrencyCode): CurrencyCode`
   — valida con `isCurrencyCode` (guard canónico de `domain.ts`, **prohibido**
   copiar el guard); vacío/inválido ⇒ fallback; **nunca convierte**.
3. `bank-import-flow.tsx`: columna `currency` opcional en el mapeo; en el
   commit, moneda por fila = `resolveRowCurrency(row[mapping.currency],
   cuentaDestino ?? baseCurrency)`; chip de moneda en el preview; aviso de
   divergencia (archivo ≠ cuenta) reutilizando/extending
   `bank.currencyMismatch` también para CSV.
4. `import-view.tsx`: misma columna opcional en su mapeo (líneas 66-71) +
   `resolveRowCurrency`.
5. i18n: claves es+en para la columna/aviso nuevos (prefijo `import.*` /
   `bank.*` existentes).

**NO hacer:** conversión silenciosa entre monedas (FX viva = ola 3); cambiar
la decisión 8.3 sin Q2; tocar `/api/restore` (la spec lo lista erróneamente —
restore es JSON, no importación CSV; ver §8).

**Tests:** unit de `resolveRowCurrency` (válida DOP/USD/EUR/USDT/BTC,
inválida, vacía, con espacios/acentos); fixtures de `autoMapColumns` con
columna de moneda (extender los 33 fixtures existentes); los flujos son
client components (sin jsdom) ⇒ E2E manual: CSV con columna currency=USD
importado en cuenta DOP ⇒ filas en USD + aviso visible.

**Aceptación:** harness verde; amounts importados conservan la moneda del
archivo cuando está; aviso de divergencia visible; restore/undo/contratos
intactos.

**Riesgos:** moneda equivocada = integridad de datos — mitigación: guard
canónico + nunca convertir + aviso visible + tests. Presets sin columna de
moneda (la mayoría de bancos DO) ⇒ fallback de cuenta (documentado).
---

### Fase 4 — Ola 2 (usuarios reales)

#### T2.2 — Editar perfil / cambiar contraseña en Ajustes · Esfuerzo: medio

**Estado actual:** Ajustes ya tiene sección **Perfil** (líneas 152-162:
nombre/email/baseCurrency solo-lectura vía `InfoRow`) y sección **Seguridad**
(190-196: filas + `ComingSoon` de 2FA). El endpoint
`POST /api/auth/change-password` **ya existe** (Ola 2 Paso 3):
`changePasswordForUser` en `password-service.ts`, validación
`changePasswordSchema` (`currentPassword` + `newPassword` mín. 8), rate limit
`password-change:<sha256(userId)>` 5/10min, códigos `invalid_credentials`
(401), `invalid_password` (400), `rate_limited` (429), `unauthorized` (401),
`invalid_json` (400), `internal_error` (500). Tests de API ya existen
(`change-password.test.ts`). `PATCH /api/me` valida `name` (`invalid_name`).

**Nota de spec:** T2.2 de la ola pide "editar nombre, **email** y contraseña",
pero la spec aprobada `onboarding-profile.md` §2/§6.4 fija **email
solo-lectura** (sin ruta de cambio de email en la Ola 2). **Gana la spec
aprobada**: email solo-lectura con nota;i18n. El cambio de email sería fase
propia (verificación de email + OAuth).

**Cambios:**
1. `src/components/finzen/settings-view.tsx` — sección **Perfil**:
   - Nombre: `InfoRow` → input controlado + botón "Guardar" (`h-11 min-h-11`)
     ⇒ `PATCH /api/me { name }`; éxito ⇒ toast + `useSession().update()`
     (para que sidebar/top-bar refreshen el nombre sin re-login); fallo ⇒
     toast con causa traducida (`invalid_name` etc.), input conserva el valor.
   - Email: `InfoRow` + nota i18n "El email de la cuenta no se puede cambiar
     desde la app" (límite declarado).
2. `settings-view.tsx` — sección **Seguridad**: formulario **Cambiar
   contraseña** (actual, nueva, confirmar; nueva mín. 8; toggle visibilidad
   reusando el patrón del auth-form con `aria-pressed` + `aria-label` i18n):
   submit ⇒ `POST /api/auth/change-password`; éxito ⇒ toast + limpiar campos;
   errores mapeados **código→i18n** (patrón `REGISTER_ERROR_I18N`):
   `unauthorized`, `invalid_credentials`, `invalid_password`, `invalid_json`,
   `rate_limited` (si hay `Retry-After`, mostrarlo), `internal_error`;
   `role="alert"` en el error.
3. `src/lib/finzen/i18n.ts`: claves `settings.profile.*` y
   `settings.security.changePassword.*` (es + en; paridad por `tsc`).
4. a11y: labels `htmlFor`/`id`, targets ≥44px, foco gestionado.

**Tests:** la API ya está cubierta (`change-password.test.ts`); la UI no tiene
jsdom ⇒ verificación manual en dev + paridad i18n (compila) + opcional test
estático de contrato (el form existe y llama al endpoint correcto, patrón
`overlay-contract.test.ts`).

**Aceptación:** harness verde; flujo manual completo (contraseña actual
incorrecta ⇒ error traducido inline; correcta ⇒ 200 + toast + campos
limpios); nombre persiste y sidebar se refresca; email solo-lectura con nota.

**Riesgos:** nombre stale en sesión — mitigado con `session.update()`. Rate
limit 5/10min — el form debe mostrar el 429 traducido (no un error genérico).

---

#### T2.4 — Contenido legal `/privacy`, `/terms`, `/support` · Esfuerzo: medio (mayormente contenido/revisión del dueño) · Gate: Q5

**Estado actual:** las 3 páginas **existen** con contenido real en español
(5.7–7.3 KB, SSG, metadata por ruta). `/privacy` menciona Turso ✓. `/support`
publica `soporte@shikin.app` — **verificar con el dueño que ese buzón existe**
( el auth-form usa otro `mailto`; publicarlo es decisión del dueño,
`public-site.md` §2). Contenido **hardcodeado en español, sin i18n**. No
existen `robots.ts`/`sitemap.ts` (gap adyacente de `public-site.md` §2 —
**fuera de las 16 tareas**, no entra en esta ola).

**Cambios (gate Q5):**
1. **Revisión de exactitud** contra el stack real: Turso (libSQL), Vercel,
   Resend (email transaccional), Google OAuth (opcional), API keys solo
   hasheadas (SHA-256), rate limits, borrado de cuenta (`DELETE /api/me`),
   **sin pasarela de pago** (los términos no deben prometer facturación;
   política "sin placeholders" de `public-site.md` §6.1).
2. **i18n (Q5, recomendado es+en):** mover el texto a claves `legal.*` en
   `i18n.ts` + conmutador de idioma mínimo en las 3 páginas (componente
   cliente que lee el locale del store; render inicial es por defecto ⇒ se
   conserva el SSG). Alternativa aceptable si el dueño prioriza velocidad:
   **es-only + límite documentado** (el checkbox de consentimiento enlaza a
   estas páginas; usuarios en需英文 necesitan texto en inglés para un
   consentimiento real).
3. **Canal de soporte:** el dueño confirma/unifica el email real y se publica
   uno solo en `/support` (y se alinea con el auth-form si aplica).
4. **Test de contrato estático** (patrón `v1-contract.test.ts`): enlaces
   internos resueltos (`/privacy`, `/terms`, `/support` existen), sin
   `lorem`/placeholders/CTAs mock, paridad es/en de las claves `legal.*`.
5. **Gate del dueño:** la redacción final la aporta/revisa Edwin
   (`public-site.md` §6.2) — sin esa revisión la tarea no se cierra.

**Aceptación:** harness verde; contenido exacto y revisado por el dueño;
enlaces del consentimiento de registro funcionales; i18n según Q5.

**Riesgos:** contenido legal inexacto = riesgo real de producto — gate de
revisión del dueño innegociable.

---

#### T2.1 — Observabilidad: Sentry (PostHog diferido) · Esfuerzo: medio · Gate: Q4

**Estado actual:** cero dependencias de observabilidad. `error-report.ts` es
el seam de console-only (deuda #27: solo `{ scope, name, digest?, stack? }`,
**nunca** emails/descripciones/nombres de cuenta/API keys/headers/snapshots).

**Pasos:**
1. **Spike de compatibilidad (primero):** verificar `@sentry/nextjs` contra
   Next 16.5 + `output: 'standalone'`. Si el SDK no soporta Next 16 ⇒ plan B
   documentado: `@sentry/node` solo servidor (route handlers + errores de
   servidor) + límite declarado (sin captura de errores de render de cliente);
   **no improvisar** wrappers propios del SDK.
2. `bun add @sentry/nextjs` (**pin exacto**, aprobación Q4; guardarraíl de
   lockfile: 0 deps de runtime eliminadas/cambiadas, patrón 10-U4).
3. `src/lib/observability/sentry.ts`: init **solo si** hay DSN
   (`SENTRY_DSN` servidor / `NEXT_PUBLIC_SENTRY_DSN` cliente) ⇒ sin DSN =
   **no-op total** (CI y dev sin cambios); `sendDefaultPii: false`;
   `beforeSend` scrubber que elimina emails, queries de URL y patrones de
   datos personales del event.
4. Cableado: `error-report.ts` ⇒ además del console, envía el payload
   saneado a Sentry; `src/app/error.tsx` +
   `src/components/finzen/view-error-boundary.tsx` ⇒ `Sentry.captureException`;
   `src/app/global-error.tsx` ⇒ captura (autocontenido).
5. Docs: `README.md` (variables `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`) +
   nota para Vercel (el dueño crea el proyecto/DSN — pendiente del dueño).
6. **Tests:** unit del scrubber (elimina PII, conserva
   scope/name/digest/stack); no-op sin DSN (no lanza, cero red); harness verde
   **sin** env vars.
7. **PostHog: diferido** (Q4). Analytics exige decisión de producto **y**
   implicaciones de privacidad que deben reflejarse en `/privacy` (T2.4) —
   no meterlo a la carrera.

**Aceptación:** harness verde sin DSN; con DSN de prueba, un error de prueba
aparece en Sentry **sin PII**; 0 5xx nuevos; deps pin exactas.

**Riesgos:** (a) SDK×Next 16 — spike primero. (b) Fuga de PII a terceros —
scrubber + `sendDefaultPii: false` + tests (regla de logging de AGENTS.md
§5). (c) Bundle — el SDK entra solo en servidor/bundle de cliente mínimo;
verificar en build.

---

#### T2.3 — Demo en vivo sin login · Esfuerzo: alto · Gate: Q3 (= Q6 de `public-site.md`)

**Estado actual:** sin CTA de demo en la landing (consistente con la política
de espera: `public-site.md` §6.3 — "hasta la decisión del dueño, el CTA demo
no se publica"). `ensureDb` ya **no** autocrea usuario demo en prod. La
decisión Q6 (A: demo cliente con fixtures · B: usuario demo de servidor) es
del dueño; **ninguna opción se implementa hasta que quede registrada**.

**Recomendación: Opción A** (fixtures en código + store en modo demo con
escrituras bloqueadas): cero coste de servidor, cero estado compartido, cero
riesgo de contaminación entre visitantes; a cambio, datos de mentira
**declarados como tales** y fixtures en el bundle (pequeños).

**Si se aprueba A, cambios:**
1. `src/lib/finzen/demo-fixtures.ts` (puro): 2–3 cuentas (DOP + USD), ~8
   categorías, ~20 transacciones en 3 meses, 1–2 presupuestos. **Invariante:
   doble entrada consistente** (cada gasto/ingreso real ↔ `x_<catId>`),
   `CurrencyCode` válidos, fechas válidas, importes coherentes.
2. Store (`src/store/finzen-store.ts`): flag `demoMode`; en demo, `loadData`
   carga fixtures (**cero fetch**); los mutadores (`addTransaction`,
   `updateTransaction`, `deleteTransaction`, cuentas, presupuestos,
   preferencias) ⇒ **no-op + toast "La demo es de solo lectura"** (i18n);
   guard defensivo en `apiFetch` (lanza en demoMode — la demo nunca toca la
   red).
3. `src/app/demo/page.tsx`: shell de la app en modo demo + banner persistente
   "Modo demo — datos de ejemplo; regístrate para guardar tus datos"
   (`role="status"`) + CTA "Crear cuenta" → `/login` (registro).
4. Landing (`src/components/landing/landing-page.tsx`): CTA "Ver demo" →
   `/demo` **solo tras aprobación** (hoy no existe — coherente con la espera).
5. i18n es/en (`demo.*`); a11y del banner; tokens semánticos; dark mode.
6. **Tests:** validez de fixtures (doble entrada + guards + fechas — test
   puro); guard de demo (mutadores ⇒ 0 escrituras con fake que registra +
   0 llamadas fetch); paridad i18n. Manual: `/demo` read-only en todas las
   vistas, dark/light, 360px, teclado.

**NO hacer:** usuario demo de servidor (opción B) sin nueva decisión del
dueño (estado compartido entre visitantes, credenciales en el cliente,
purga periódica). La demo **nunca** emite asientos fuera de fixtures.

**Aceptación:** harness verde; `/demo` no toca la BD real (test + manual);
toda escritura bloqueada con feedback claro; banner visible; CTA de landing
solo si Q3 aprobada.

**Riesgos:** contaminación de datos reales (guards + tests + nunca fetch en
demo); fixtures en el bundle (pequeños, declarados); estado efímero por
diseño (documentar: recargar reinicia la demo).

---

## 4. Estrategia de verificación (global)

| Qué | Cómo |
|---|---|
| Barrera por tarea y fase | `bun run verify` (lint + typecheck + test + build) — obligatoria, nunca en rojo al cerrar |
| Tests unitarios | Módulos puros: `date-utils`, `export`, `import-currency`, `demo-fixtures`, scrubber Sentry, guards de demo — con **control negativo** (mutar el fix ⇒ el test falla) |
| Tests de BD | SQLite temporal (DDL de `tests/global-setup.ts`) + `vi.mock('@/lib/db')` con fake que registra escrituras ⇒ afirmaciones "0 escrituras" en caminos de error. **Nunca** `db/custom.db` ni Turso |
| Migración T1.3 | dry-run sobre SQLite temporal; script con rollback; **no** ejecutar en Turso sin autorización del dueño |
| Contratos | `v1-contract.test.ts` (9 códigos), `legacy-contract.test.ts` (16 claves), `db-types.db.test.ts` R9 (actualizar con `fitid`), R11 skills (sin tools nuevas ⇒ `skills.md` **sin cambios**) |
| E2E manual (dev) | Importar el mismo OFX dos veces ⇒ dedup + contador; `curl` v1 expense sin categoría ⇒ 201 y **ninguna** fila `x_undefined` en BD temporal; cambio de contraseña en Ajustes; `/demo` read-only; `curl -I` ⇒ cabeceras de seguridad; instalación PWA |
| Manual | Dark/light, 360px/tablet, teclado/foco, es/en en toda UI nueva (Ajustes, demo, legales) |
| Cierre | `MEMORY.md` (§Estado actual / §Deuda) + entrada en `worklog.md` + checkboxes de `SDD.md` §6.1 con fecha/evidencia. **La memoria se escribe después de cerrar el git** (lección Fase 2) |

---

## 5. Riesgos globales y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Romper contrato v1 congelado (T1.1/T1.6) | Opción fallback sin códigos nuevos; locks de test como red; lista "no tocar"; gates Q1/Q6; diff `git diff --exit-code` sobre `src/app/api/v1/**` al cierre |
| Migración de schema (T1.3) | Aditiva + reversible; script dry-run/backup/rollback; SQLite temporal en tests; Turso solo con autorización del dueño; `db/schema.sql` sincronizado |
| Fechas más estrictas (T1.5) | Skips contados con copy ya existente; tests de paridad para entradas válidas |
| Moneda equivocada en importación (T1.2) | Guard canónico `isCurrencyCode`; nunca convertir; aviso de divergencia visible; tests unit + E2E manual |
| Fuga de PII a Sentry (T2.1) | `sendDefaultPii: false` + scrubber `beforeSend` + tests; regla de logging de AGENTS.md §5 |
| Demo contamina datos reales (T2.3) | Guard en `apiFetch` + mutadores no-op + tests "0 escrituras/0 fetch"; nunca opción B sin decisión |
| SDK Sentry × Next 16 | Spike de compatibilidad antes de integrar; plan B documentado |
| Conflicts entre tareas | Dispatch **secuencial** (T1.1/T1.2/T1.3 comparten ficheros); `bun run verify` entre tareas |
| CI con `bun-version: latest` | Recomendación menor (Fase 0): pin a la versión probada (p. ej. `1.4.x`) |
| Contenido legal inexacto | Gate de revisión del dueño innegociable (Q5) |
| `.env` perdido en sandbox | Rutina de README; secretos reales en Vercel; nunca commitear |

---

## 6. Estimación de esfuerzo (resumen)

| Tarea | Esfuerzo | Gate |
|---|---|---|
| Fase 0 — auditoría + docs + decisiones | bajo | — |
| T1.5 fechas | bajo-medio | — |
| T1.4 sanitización CSV | bajo | — |
| T1.6 DOP quirúrgico | bajo-medio | Q6 |
| T1.3 FITID (schema) | medio-alto | — (migración prod: dueño) |
| T1.1 `x_undefined` | medio | Q1 |
| T1.2 moneda importación | medio | Q2 |
| T2.2 perfil/contraseña | medio | — |
| T2.4 legales | medio | Q5 (+ revisión dueño) |
| T2.1 Sentry | medio | Q4 |
| T2.3 demo | alto | Q3 |

Total trabajo real estimado: **~2–3 semanas-agente** (excluye esperas de
decisión del dueño y la ejecución de migraciones en prod, que son del dueño).

---

## 7. Preguntas abiertas para el dueño (con recomendación)

1. **Q1 (T1.1) — ¿Cómo corregir `x_undefined` en v1?**
   **(A) Recomendada: categoría fallback por usuario** ("Sin categoría" /
   "Uncategorized") cuando el payload v1 no trae categoría — el 201 y el
   shape quedan byte-idénticos, el lock de 9 códigos no se toca, y el asiento
   cumple doble entrada. (B) `422 invalid_category` — exige cambiar el
   contrato v1 (spec-first + lock) y rompería a los agentes que postean sin
   categoría.
2. **Q2 (T1.2) — ¿Fallback de moneda cuando el archivo no trae columna de
   moneda?** **(A) Recomendada: moneda de la cuenta destino** (decisión 8.3
   documentada; los estados de cuenta son por cuenta) + detección de moneda
   del archivo como fuente primaria + aviso de divergencia. (B) Literal de la
   spec: `baseCurrency` del usuario.
3. **Q3 (T2.3) — ¿Opción de demo (Q6 de `public-site.md`)?**
   **(A) Recomendada: demo en cliente** con fixtures y escrituras bloqueadas
   (cero servidor, cero contaminación). (B) Usuario demo de servidor (estado
   compartido, purga, credenciales) — no recomendada.
4. **Q4 (T2.1) — ¿Sentry solo, o Sentry + PostHog?** **Recomendada: Sentry
   solo ahora**; PostHog es decisión de producto + privacidad (debe reflejarse
   en `/privacy`) — fase aparte.
5. **Q5 (T2.4) — ¿Legales es+en o es-only, y cuál es el canal de soporte
   real?** **Recomendada: es+en** vía claves `legal.*` (el consentimiento
   enlaza a esas páginas; la app es bilingüe). El dueño debe confirmar el
   buzón real (`soporte@shikin.app` vs el mailto del auth-form) y **revisar la
   redacción final**.
6. **Q6 (T1.6) — ¿Mantener los defaults DOP del contrato v1 congelado?**
   **Recomendada: sí, mantenerlos** (expenses/incomes/accounts v1 aceptan
   solo DOP|USD con default DOP; summary sin conversión) — son contrato
   congelado (deuda D8/33); cambiarlos es una v2 de contrato. La tarea se
   limita a las superficies **no** congeladas (restore, wizard, OCR).

---

## 8. Contradicciones spec↔código y referencias desactualizadas (para el coordinador)

1. **Referencias de fichero de la spec desactualizadas:** `csv-parser.ts` →
   real `src/lib/finzen/csv.ts`; `ofx-parser.ts` → real `src/lib/finzen/ofx.ts`;
   `csv-export.ts` → real `src/lib/finzen/export.ts`; footer → real
   `src/components/finzen/settings-view.tsx` (no existe `footer.tsx`);
   `src/app/api/restore/route.ts` **no** es importación CSV (es restore JSON
   con recibo/ownership) — la importación CSV vive en
   `import-view.tsx` + `bank-import-flow.tsx`.
2. **Premisa de T1.2 desactualizada:** la importación CSV **no** fuerza DOP;
   ya usa moneda de la cuenta destino ?? `baseCurrency` (decisión 8.3,
   documentada en MEMORY/worklog). El trabajo real es detección de moneda del
   archivo + aviso (ver Q2).
3. **T2.2 vs `onboarding-profile.md`:** la spec de la ola pide editar email;
   la spec aprobada de onboarding/perfil (§2/§6.4) fija email **solo-lectura**
   sin ruta de cambio en la Ola 2. Gana la spec aprobada.
4. **T1.1/T1.6 vs contrato v1 congelado (deuda D8/33a):** los bugs latentes
   se conservaron a propósito en Fase 1. La ola manda corregirlos ⇒ gana la
   spec del dueño, pero el plan propone correcciones que **no** cambian el
   contrato (Q1-A, Q6-A) y señala que la alternativa sí exigiría spec-first.
5. **T1.7–T1.12 ya completadas** (evidencia en §0.1): la spec debe marcarse
   como hechos; no reimplementar. El rename total de internals `finzen` es
   deuda #12 ("solo si se pide") — **fuera de alcance**.
6. **Gaps adyacentes fuera de las 16 tareas** (no entran, listar para el
   roadmap): `robots.ts`/`sitemap.ts` (`public-site.md` §2), CSP estricta con
   nonces, remediación de filas históricas `x_undefined`, PostHog, cambio de
   email, `sessionVersion` (Q-OLA2-5), CI con `bun-version` pineada.

---

## 9. Orden de dispatch sugerido al coordinador

1. **Fase 0** (coordinador): verificar §0.1, actualizar `SDD.md` §6.1,
   presentar Q1–Q6 al dueño, registrar §8 en la spec.
2. **Fase 1:** T1.5 → T1.4 → T1.6 (Q6 recomendada por defecto si el dueño no
   responde: no tocar lo congelado).
3. **Fase 2:** T1.3 (spec §4 primero; migración queda pendiente del dueño).
4. **Fase 3:** T1.1 (Q1) → T1.2 (Q2).
5. **Fase 4:** T2.2 → T2.4 (Q5 + revisión dueño) → T2.1 (Q4, spike primero) →
   T2.3 (Q3; si no se aprueba, dejar el CTA sin publicar y cerrar el resto).
6. **Fase 5:** harness final, E2E manual, revisor, `MEMORY.md` + `worklog.md`
   + checkboxes §6.1. **Commit/push solo con petición explícita del dueño.**