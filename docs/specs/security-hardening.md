# Spec — Hardening de seguridad y dependencias (Incremento B)

> Documentación canónica del **Incremento B**: el hardening cross-tenant, el
> ciclo de vida de la conexión de BD (`ensureDb`), la atomicidad de
> `DELETE /api/me` y la actualización selectiva de dependencias.
> Aprobado por Edwin el **14-dic-2026** dentro de la secuencia **B→A→C**
> (B = hardening · A = UI/UX · C = agente Telegram). **La spec precedió al código**;
> el cierre registra qué comportamiento ya está implementado.
> Índice: `SDD.md` §8 · Evidencia de dependencias:
> `docs/dependency-audit-2026-12-14.md`.

- **Estado:** `vigente` (implementado, verificado y revisado el 16-dic-2026)
- **Skills:** transversal — `backup_restore`, `import_csv`, `import_bank_statement`, `add_budget_item`, `update_budget_item`, `delete_budget_item`, `destructive_undo`, `deprecate_endpoint`, `verify_quality`
- **Rutas:** `src/app/api/transactions/route.ts`, `src/app/api/transactions/[id]/route.ts`, `src/app/api/budgets/route.ts`, `src/app/api/me/route.ts`, `src/app/api/restore/route.ts`, `src/app/api/agent/transactions/route.ts`
- **Servicio:** `src/lib/db.ts` (infra), `src/lib/services/transactions-service.ts`, `src/lib/services/budgets-service.ts`, `src/lib/services/restore-service.ts`, `src/lib/services/analytics-service.ts`, `src/lib/services/alerts-service.ts`, `src/lib/services/user-service.ts` y `src/lib/services/reference-ownership{,-core}.ts`
- **Última actualización:** `2026-12-16` (cierre B; revisor APRUEBA; 531 tests / 42 ficheros)

## 1. Objetivo

La auditoría de seguridad del 13/14-dic-2026 (revisada y aprobada por Edwin)
halló cuatro familias de riesgo que no caben en ninguna spec de feature
existente:

1. **Referencias cross-tenant**: varias rutas internas, el POST legacy y la
   importación aceptan o proyectan identificadores (`fromAccountId`,
   `toAccountId`, `categoryId`) que apuntan a filas de **otro usuario**. El
   modelo no tiene claves foráneas (decisión de diseño que habilita
   `x_<categoryId>`), así que la integridad referencial es **responsabilidad
   de la capa de servicios**.
2. **Ciclo de vida de la BD**: `ensureDb()` solo protege las rutas v1 y las de
   auth; las rutas internas que usan Prisma directamente quedan fuera (sin el
   fail-fast de producción ni el init). El health check de Turso marca la
   instancia como inicializada **incluso cuando la verificación falla**, y el
   tramo file-SQLite autocrea un usuario y una «demo key».
3. **`DELETE /api/me` no atómico**: borra en secuencia sin transacción; un
   fallo a mitad deja el usuario a medias.
4. **Dependencias**: 72 avisos de `bun audit --production` (6 critical),
   con `next` y `next-auth` directos — evidencia completa en
   `docs/dependency-audit-2026-12-14.md`.

El incremento B cierra las cuatro familias **sin tocar** el contrato v1, el
MCP ni el schema: los shapes de éxito y los status se preservan, y las
correcciones de error son **aditivas**. Fuera de alcance de B (y de esta
spec): `prisma/schema.prisma`, `src/app/api/v1/**` y `src/lib/mcp/**`, salvo
evidencia estrictamente necesaria que deba escalarse antes.

## 2. Contrato de entrada

**No hay rutas, campos ni query params nuevos.** Las rutas afectadas ya
existen y su entrada no cambia (el hardening valida **lo que ya entra**, no
añade superficie):

| Área | Ruta (existente) | Cambio aprobado sobre la entrada |
|---|---|---|
| A1 Referencias | `POST /api/transactions` · `PATCH /api/transactions/[id]` (internas, sesión) | las cuentas reales referenciadas (`fromAccountId`/`toAccountId`) y la `categoryId` pasan a validarse: propias, o **globales de sistema** en el caso de categoría (`userId: null` **Y** `isSystem: true`) — implementado en B |
| A1 Referencias | `POST /api/agent/transactions` (legacy) | `recordRawTransactionForUser` valida además que las cuentas reales del asiento y la categoría referida sean del `userId` de la key o globales de sistema — implementado en B |
| A1 Referencias | `POST /api/restore` (interna) | el servicio marca como **cross-tenant** una transacción del lote que referencie cuenta o categoría ajena y la **omite** — implementado en B |
| A1 Referencias | `POST /api/budgets` (interna) | cada `items[].categoryId` pasa a validarse como en `addBudgetItemForUser` — implementado en B |
| A2 BD | todas las rutas internas que tocan Prisma (`accounts`, `budgets`, `categories`, `transactions`, `me`, `api-keys`, `restore`, `undo`) | pasan a llamar `ensureDb()` como las v1 (infraestructura del adaptador) — implementado en B |
| A3 Atomicidad | `DELETE /api/me` (interna) | sin body; sin cambio de entrada — la lógica se extrae a un servicio |

El `userId` sigue saliendo **siempre** de la sesión (`getServerSession`) o de
la key (`authenticateV1Request`), nunca del cuerpo. La API v1 y las tools MCP
**no** cambian su entrada (y sus lecturas ya están scoped por `userId`; solo
las proyecciones de cuentas dentro de los servicios pasan a estarlo — §3).

## 3. Contrato de salida

**Los shapes de éxito y los status se preservan en todas las rutas.** Las
correcciones son solo sobre caminos de error y sobre **qué filas** acepta una
escritura. La API v1 y el MCP quedan **congelados** (ni un byte): sus shapes
de wire viven en `docs/specs/api-v1.md` y `docs/specs/mcp-server.md`.

Comportamientos implementados y verificados en B:

| Área | Comportamiento aprobado |
|---|---|
| A1 · internas | éxito y status intactos; el body de error conserva su forma histórica y cualquier clave `code` añadida es **aditiva**. Excepción explícita: `POST /api/budgets` responde `422 { error: "invalid_category", message }`, como sus rutas de partidas |
| A1 · internas | **cero escrituras en error**: si una referencia es inválida o ajena, no se escribe nada (ni parcialmente) — la fila que el usuario edita se queda como estaba |
| A1 · `POST /api/budgets` | categoría inválida/ajena en **cualquier** item del lote → `422 invalid_category` y el lote **completo sin escrituras** (el presupuesto no se crea a medias) |
| A1 · legacy POST | referencia inválida o **ajena** → `400 invalid_transaction` (el código ya existe en el contrato legacy) con los **3 headers de deprecación intactos** en la respuesta |
| A1 · restore | una transacción cross-tenant se **omite** (no se restaura); la respuesta `{ restoredAccounts, restoredTransactions }` e idempotencia quedan intactas (el conteo refleja lo efectivamente restaurado) |
| A1 · proyecciones | las lecturas de cuentas que proyectan la respuesta (`updateApiTransactionForUser`, `listTransactionsForUser`) pasan a estar **scoped por `userId`**: si una transacción referenciara una cuenta ajena, la proyección devuelve `account: null` en vez de filtrar nombre/moneda de otra persona |
| A1 · proyecciones de categorías históricas | una categoría inexistente, ajena o no global nunca aporta nombre, traducción, icono ni color a la respuesta. `listBudgetsForUser` y `getBudgetProgressForUser` **excluyen** la partida histórica no disponible; las partidas propias o globales estrictas se conservan con su shape. En las recientes del resumen legacy, `category`/`categoryEs` son `null`; en el resumen v1, la transacción conserva sus totales y se agrega bajo el fallback contractual **`Sin categoría`**. Las categorías usadas por alertas siguen la misma regla propia/global estricta |
| A2 · `ensureDb` | mismas garantías que en v1: fail-fast en producción sin `libsql://` (P0-1) + init idempotente, ahora también en las rutas internas |
| A2 · health check | la marca `inicializada` solo se escribe si la verificación de salud **pasó**; en fallo se reintenta en la siguiente invocación y se registra log saneado |
| A2 · autocreación | en producción `ensureDb` **no** crea usuario ni «demo key» (la autocreación se retira **sin revocar** las keys existentes: ninguna fila de `ApiKey` se toca) |
| A3 · `DELETE /api/me` | `200 { success: true }` **solo tras el commit** de la transacción de borrado; cualquier fallo → `500` con **cero cambios** (rollback total, mismo orden de dependencias que hoy: transacciones → partidas → presupuestos → cuentas → categorías → keys → sesiones → usuario) |
| A4 · dependencias | ninguna respuesta cambia por los bumps; los criterios están en `docs/dependency-audit-2026-12-14.md` §5 |

## 4. Errores

**No se crean códigos nuevos** — el set del contrato v1 ya cubre los casos
(regla de reuso, convención 12). Todos los códigos afectados ya existen:

| Código | Status | Cuándo (aprobado en B) | Ruta |
|---|---|---|---|
| `unauthorized` | 401 | sin sesión (sin cambio) | internas |
| `not_found` | 404 | la fila editada no existe o no es del usuario (sin cambio) | internas |
| `invalid_category` | 422 | categoría inexistente, ajena o no global en `POST /api/budgets` (**nuevo** en esta ruta; ya existe en partidas) | interna de presupuestos |
| `invalid_transaction` | 400 | referencia a cuenta/categoría inválida o **ajena** en el POST legacy (**disparador nuevo** del mismo código; ya existe por doble entrada) | legacy `POST /api/agent/transactions` |
| `internal_error` | 500 | fallo de escritura, incluida la transacción abortada de `DELETE /api/me` (mismo código que hoy) | internas |

En las rutas internas se conserva la forma histórica del error y `code`, cuando
se añade, es aditivo; `POST /api/budgets` usa `{ error: "invalid_category", message }`.
En legacy y v1, `{ success: false, error, message }` — inalterado.
La tabla canónica de códigos v1 vive en `docs/specs/api-v1.md` §4; esta spec
no redefine nada.

## 5. Doble entrada y efecto en el patrimonio

- **El guard puro no cambia**: `validateDoubleEntry`
  (`src/lib/services/double-entry.ts`) sigue aplicando sus **2 casos
  inequívocos** al POST legacy y nada más. B no añade casos al guard.
- **Las validaciones nuevas son de propiedad, no de forma**: verificar que una
  cuenta referenciada sea del usuario o que una categoría sea propia/global
  **no** altera el asiento real ↔ `x_<categoryId>`. Un PATCH interno que solo
  renombra una cuenta propia sigue funcionando igual.
- **La convención `x_<categoryId>` es el límite de la validación**: los
  identificadores virtuales **no** se validan contra la tabla `Account`
  (no existen como filas); se valida la **categoría** que los deriva. Ni el
  undo ni la restauración fabrican filas de cuenta virtual (regla ya vigente
  en `docs/specs/double-entry.md` §6).
- **Efecto en el patrimonio: nulo por diseño.** B no recalcula saldos ni
  toca `currentBalance`; al impedir referencias cross-tenant, evita además
  que un asiento de un usuario apunte a una cuenta real de otro (que hoy
  distorsionaría el net worth del dueño de la cuenta si la fila se creara).
- **Proyecciones scoped**: con las lecturas de cuentas filtradas por
  `userId`, el net worth y los shapes de v1/MCP se calculan sobre datos del
  propio usuario — el número no cambia para datos sanos.

## 6. Reglas de dominio

Se distingue explícitamente **[ANTES DE B]** (estado verificado en HEAD
`d991bb7`) de **[IMPLEMENTADO — B]** (comportamiento introducido y verificado
en este incremento).

### A1 — Propiedad de las referencias (cross-tenant)

**[ANTES DE B] — hallazgos verificados:**

1. `POST /api/transactions` (interna) valida ownership **solo** de
   `fromAccountId` (y solo si no es virtual); `toAccountId` real y
   `categoryId` no se validan.
2. `PATCH /api/transactions/[id]` (interna) acepta `fromAccountId`,
   `toAccountId` y `categoryId` del body **sin ninguna** validación de
   propiedad (solo comprueba que la fila editada sea del usuario).
3. `recordRawTransactionForUser` (legacy POST) no verifica que las cuentas
   reales del asiento ni la `categoryId` referida pertenezcan al `userId` de
   la key (o sean globales de sistema).
4. `restoreForUser` comprueba idempotencia con `findUnique` **sin `userId`**
   y crea transacciones cuyas referencias pueden apuntar a filas de otro
   usuario (sin FK no hay guard en la BD).
5. `POST /api/budgets` crea items anidados con `categoryId` **sin validar**
   existencia ni propiedad (ninguna).
6. `addBudgetItemForUser` valida la categoría con
   `OR: [{ userId }, { isSystem: true }]` — una categoría **privada de otro
   usuario** con `isSystem: true` pasaría.
7. Las proyecciones de respuesta en `updateApiTransactionForUser` y
   `listTransactionsForUser` leen cuentas con `where: { id }` **sin
   `userId`** ⇒ pueden proyectar nombre/moneda de una cuenta ajena si la
   transacción la referencia.

**[IMPLEMENTADO — B]:**

1. **Regla de categoría global**: solo es utilizable por todos la fila con
   `userId: null` **Y** `isSystem: true`. `isSystem: true` con `userId` de
   otra persona **no autoriza** (espejo exacto de la regla de undo de
   `docs/specs/undo.md`).
2. **Ownership de referencias antes de escribir**: en todas las rutas del
   hallazgo, una referencia real (cuenta) debe ser del usuario y una
   categoría, propia o global. Sin escritura parcial: **0 escrituras** en
   todo camino de error.
3. **Lote de `POST /api/budgets` todo-o-nada**: se validan **todos** los
   items antes del `create` (o dentro de la misma transacción); un item
   inválido aborta el lote completo.
4. **Restore cross-tenant se omite**: la transacción del lote que referencie
   cuenta/categoría ajena no se restaura; el conteo de la respuesta refleja
   lo restaurado; la idempotencia por id se mantiene (y pasa a evaluarse
   junto con la propiedad de las filas ya existentes).
5. **Proyecciones con scope**: toda lectura de `Account` usada para proyectar
   una respuesta lleva `userId` en el `where`.
6. La validación de **referencias** no sustituye a la validación de **forma**:
   los límites conocidos del contrato v1 (`docs/specs/api-v1.md` §6) quedan
   intactos (incluido el `type` sin validar al escribir en las internas, que
   sigue **pendiente de decisión aparte** — ver A5).
7. **IDs de cuenta vacíos no son ausencia**: al validar referencias solo se
   omiten `null`/`undefined` y las cuentas virtuales `x_<categoryId>`. Un
   `fromAccountId`/`toAccountId` igual a `''` se consulta como cuenta real,
   falla ownership y se rechaza antes de escribir. Esto cierra PATCH interno y
   restore; POST interno conserva su rechazo `invalid_payload`, y el POST
   legacy no puede persistir una cuenta vacía (su `fromAccountId` vacío se
   rechaza y el destino vacío sigue la resolución histórica, nunca se escribe
   como `''`).
8. **PATCH interno y filas históricas**: editar únicamente campos **no
   referenciales** (por ejemplo `description`, `amount` o `tags`) puede
   actualizar una fila propia aunque herede referencias hoy inválidas; no se
   revalidan referencias que no cambiaron. Si cambia al menos una referencia,
   se valida el **estado final completo** (`fromAccountId`, `toAccountId` y
   `categoryId`) antes del `update`; cualquier rechazo deja la fila intacta.
9. **Categorías históricas en lecturas**: el predicado canónico es propia del
   usuario o global estricta (`userId: null` **Y** `isSystem: true`). En
   `listBudgetsForUser` y `getBudgetProgressForUser` se elige **exclusión** de
   la partida no disponible —no `category: null` ni un fallback con metadatos
   ajenos— para preservar los DTO y evitar presupuestos ficticios. En las
   recientes legacy se usa `null`; en `getV1MonthlySummaryForUser` se conserva
   el agregado financiero bajo `Sin categoría`. Datos sanos propios/globales no
   cambian. Las alertas no reciben nombres de categorías no disponibles.

### A2 — Ciclo de vida de la BD (`ensureDb`)

**[ANTES DE B]:**

1. `ensureDb()` solo se invoca en las 11 rutas v1, `auth/register`,
   `auth-options` (authorize) y `api-key.ts`. Las rutas internas que usan
   `db` directamente (`accounts`, `budgets`, `categories`, `transactions`,
   `me`, `api-keys`, `restore`, `undo`) no pasan por el fail-fast de
   producción (P0-1) ni por el init.
2. El health check de Turso captura el fallo, lo loguea y marca
   `__finzenDbInitialized = true` igualmente ⇒ una lambda con la BD caída
   queda «inicializada» hasta el reciclado.
3. El tramo file-SQLite de `ensureSchemaIfVercel` autocrea el usuario seed y
   una «Production demo key» si faltan (hoy solo corre fuera de la rama
   libsql; con `FINZEN_ALLOW_EPHEMERAL_DB` también en producción efímera).

**[IMPLEMENTADO — B]:**

1. Toda ruta que toque Prisma llama `ensureDb()` (infraestructura del
   adaptador, nunca del servicio — convención 12 vigente).
2. El health check **solo** marca inicializada cuando la verificación pasó;
   en fallo deja el flag limpio (reintento en la siguiente invocación) y
   registra log saneado (sin URL con token, sin mensajes crudos de SQL).
3. En producción se retira la autocreación de usuario y de demo key; **no se
   revoca ninguna key existente** (las filas de `ApiKey` no se tocan). En dev
   el seed local conserva su comportamiento.
4. `FINZEN_ALLOW_EPHEMERAL_DB` sigue siendo solo para demos desechables
   (sin cambio).

### A3 — `DELETE /api/me` atómico

**[ANTES DE B]:** secuencia de `deleteMany`/`delete` sin transacción; un fallo
a mitad deja el usuario sin algunos datos y con la cuenta viva (respuesta
`500`).

**[IMPLEMENTADO — B]:**

1. La lógica se extrae a un **servicio** en `src/lib/services/` (el handler
   queda como adaptador delgado, convención 12); el nombre del fichero se
   fija en la implementación.
2. El borrado corre en **una transacción de Prisma** (`$transaction`) con el
   mismo orden de dependencias que hoy (transacciones → partidas →
   presupuestos → cuentas → categorías → API keys → sesiones → usuario).
3. `200 { success: true }` **solo tras el commit**; cualquier fallo ⇒ `500`
   (código existente) y **cero cambios**. El shape de respuesta no cambia.

### A4 — Dependencias (actualización selectiva)

**[IMPLEMENTADO — B]** (la evidencia ya existe:
`docs/dependency-audit-2026-12-14.md`):

1. Bumps **selectivos**, nunca big bang: primero `next` → 16.5.x (con
   `eslint-config-next` de la misma línea) y `next-auth` → 4.24.15; luego
   `sharp` (requiere cambio de rango a `^0.35.5`) y `zod`; después los
   transitivos con `bun update` dentro del lockfile (`cross-spawn`, `nanoid`,
   `postcss`, `source-map-js`, `lodash`, `ws`, `defu`,
   `baseline-browser-mapping`, y `prisma` dentro de `^6` para `effect`).
2. Prohibido `bun audit fix` como política: cada bump pasa por
   `bun run verify` en verde antes del siguiente.
3. `deepmerge-ts` y el ReDoS de `effect` **no entran en B** (pin exacto de
   `@prisma/config`; exige major de prisma o upstream) — decisión posterior
   documentada en la matriz.
4. Ningún bump justifica cambios en `src/app/api/v1/**` ni `src/lib/mcp/**`:
   si un paquete exigiera eso, se escala antes de codear.

### A5 — Límites conocidos que B NO toca

1. El lock de códigos v1 (`docs/specs/api-v1.md` §4.2) y todos los shapes
   congelados.
2. `no_account` inalcanzable, coerción `currency → DOP`, `x_undefined`,
   `summary` sin conversión a `baseCurrency`, y el `type` sin validar al
   escribir en las internas (root cause del descarte silencioso de
   `docs/specs/client-data-model.md` §6) — **siguen pendientes de decisión
   aparte**; B no los arregla en silencio.
3. El schema de Prisma (ninguna migración en B).

## 7. i18n y a11y

- **No hay strings nuevas de UI.** Los errores de las acciones del usuario se
  muestran como **toast traducido por `code`** (regla vigente de `AGENTS.md`
  §5): `invalid_category` ya tiene su clave en
  `src/lib/finzen/i18n.ts` (`budgets.errorInvalidCategory`) y los errores de
  transacciones ya se traducen por código.
- Si la implementación de B necesitara un texto nuevo (p. ej. el fallo
  atómico de la cuenta), va a `i18n.ts` en **es + en** antes de codearse.
- El recibo y el undo no cambian: `DELETE /api/me` no emite snapshot de undo
  (es un borrado destructivo de la danger zone, igual que hoy).
- Los logs nuevos (health check, cross-tenant) son **saneados**: sin ids de
  cuenta, correos, nombres ni claves — solo tipo, código y conteo (misma
  regla que `src/lib/finzen/error-report.ts`).
- Este documento y la matriz de dependencias no tienen superficie de UI:
  la i18n/a11y no aplica al wire format ni a los docs.

## 8. Verificación

| Qué | Dónde / cómo |
|---|---|
| Ownership de referencias en transacciones internas (POST/PATCH): propia OK · ajena `not_found`/rechazo con **0 escrituras** | suite de BD temporal de `transactions-service` (test nuevo, creado en la implementación) |
| IDs reales vacíos: PATCH `fromAccountId`/`toAccountId: ''` → rechazo con fila intacta; POST interno conserva `invalid_payload`; restore omite la fila; legacy no persiste `''` | `transactions-internal.db.test.ts`, `restore-service.db.test.ts` y `legacy-contract.test.ts` — casos A/B por campo, conteos/fila intactos |
| PATCH no referencial sobre fila histórica permitido; cualquier cambio referencial valida el estado final completo | `transactions-internal.db.test.ts`: edición de descripción heredada + cambios propios/globales/ajenos/vacíos |
| Legacy POST con referencia ajena → `400 invalid_transaction` + **0 escrituras** + headers `Deprecation`/`Sunset`/`Link` intactos | `src/lib/services/__tests__/legacy-contract.test.ts` (caso nuevo) |
| `POST /api/budgets`: lote con una categoría inválida/ajena → `422 invalid_category` y **0 escrituras** (ni presupuesto ni items) | `src/lib/services/__tests__/budgets-service.db.test.ts` (caso nuevo) |
| Restore omite la transacción cross-tenant: conteo correcto, respuesta intacta, idempotencia preservada | `src/lib/services/__tests__/restore-service.db.test.ts` (caso nuevo) |
| Categoría global estricta (`userId: null` **Y** `isSystem: true`): una `isSystem` ajena se rechaza | suite de partidas de presupuesto (caso nuevo) |
| Proyecciones de cuentas scoped por `userId` | suite de BD temporal de `transactions-service` (caso nuevo) |
| Proyecciones de categorías históricas: fixture presupuesto **B → categoría privada de A** excluye la partida y conserva propia/global; recientes legacy → `null`; summary v1 → `Sin categoría`; budget-progress → exclusión; alertas sin nombre no disponible | `budgets-service.db.test.ts`, `analytics-service.db.test.ts` y `alerts-service.db.test.ts`; casos A/B, shapes válidos y datos sanos intactos |
| `DELETE /api/me`: commit completo → `200`; fallo simulado a mitad → `500` y **0 filas borradas** | test nuevo del servicio (BD temporal) |
| `ensureDb` en rutas internas + health check honesto (solo marca si pasó) | mocks de `@/lib/db` existentes (`vi.mock`) + caso nuevo |
| Sin autocreación en producción | test nuevo sobre `ensureSchemaIfVercel` (rama producción: 0 `create` de `User`/`ApiKey`) |
| Dependencias: 0 de los 70 avisos abordables restantes | re-ejecutar `bun audit --production` al cerrar B (lectura) y comparar contra `docs/dependency-audit-2026-12-14.md` |
| Auditoría histórica de referencias cross-tenant | `scripts/audit-cross-tenant-references.ts`: solo lectura y dry-run por naturaleza (sin modo apply), transacción libSQL `read`, `DATABASE_URL` explícita y `--allow-production` antes de conectar a libsql; salida solo con conteos. Clasificador puro en `src/lib/services/reference-ownership-core.ts` y casos A→B / `isSystem` ajena / global estricta / datos sanos en `src/lib/services/__tests__/reference-ownership-core.test.ts`; smoke del script únicamente con SQLite temporal fuera del repo y hash del fichero intacto antes/después |
| Barrera de calidad | `bun run verify` (lint + typecheck + test + build) — los tests **nunca** apuntan a Turso ni a `db/custom.db` (SQLite temporal) |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `backup_restore` e `import_csv`/`import_bank_statement`
(el restore cross-tenant que omiten), `add_budget_item`,
`update_budget_item`, `delete_budget_item` (la validación del lote y la
categoría global estricta), `destructive_undo` (comparte la regla de categoría
global), `deprecate_endpoint` (los headers del POST legacy intactos),
`verify_quality` (la barrera que valida cada bump) y `shared_rate_limit`
(intacta: el cubeto `key:<sha256>` no cambia).

**Specs relacionadas:**

- `docs/specs/services.md` — la convención de servicios que B extiende
  (ownership de referencias + `ensureDb` en todas las rutas).
- `docs/specs/double-entry.md` — el guard que B no cambia.
- `docs/specs/legacy-deprecation.md` — el `400 invalid_transaction` del POST
  legacy con headers intactos.
- `docs/specs/budgets.md` — el lote de `POST /api/budgets` y la categoría de
  una partida.
- `docs/specs/client-data-model.md` — la frontera que B no toca (y el límite
  del `type` al escribir que sigue pendiente).
- `docs/specs/accounts-categories.md` — propiedad de cuentas y categorías.
- `docs/specs/api-v1.md` — el contrato v1 congelado que B preserva.
- `docs/specs/undo.md` — la regla de categoría global que B espeja.
- `docs/dependency-audit-2026-12-14.md` — la evidencia de dependencias (A4).
