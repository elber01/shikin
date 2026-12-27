# Shikin — Software Design Document (SDD)

> **Rol de este documento:** fuente única de verdad del **diseño** de Shikin y
> de su migración hacia Spec-Driven Development, MCP y multiagentes.
> Bajo SDD, la spec precede al código: ningún cambio de arquitectura o
> contrato se implementa sin reflejarse aquí primero.
>
> Documentos hermanos: reglas operativas → `AGENTS.md` · protocolo de agentes
> de desarrollo → `agent.md` · agente orquestador runtime →
> `agents/orchestrator.md` · memoria viva → `MEMORY.md` · catálogo de
> capacidades → `skills.md` · cronología detallada → `worklog.md`.

## 1. Arquitectura General

- **Patrón Principal:** Monolito modular con Next.js 16 (App Router), Prisma 6 + Turso (libSQL) y API v1 orientada a integración con agentes.
- **Modelo Contable:** Doble entrada con cuentas reales (Asset, Liability, Equity, Investment) y cuentas virtuales (`x_<categoryId>`) para Ingresos y Gastos.
  - Gasto: `fromAccountId` = cuenta real → `toAccountId` = `x_<categoryId>`.
  - Ingreso: `fromAccountId` = `x_<categoryId>` → `toAccountId` = cuenta real (espejo del gasto).
  - Net worth = `asset + investment + equity − liability` (`src/lib/finzen/finance.ts`); las cuentas virtuales `income`/`expense` NO cuentan como riqueza.
- **Fail-Fast:** La aplicación exige `DATABASE_URL` válida en producción (Turso via `@prisma/adapter-libsql`) y `NEXTAUTH_SECRET`.
  - `src/lib/db.ts` se rehúsa a servir con SQLite efímero en producción (fix del hallazgo P0-1: cada lambda perdía datos). El `url` de `schema.prisma` es un placeholder de validación; la conexión real la construye el adapter en runtime.
- **Estado en cliente:** Zustand (`src/store/finzen-store.ts`) es la fuente única del cliente. **Fase 2 (✅ 01-dic-2026):** sus tipos **se derivan** de `prisma/schema.prisma` (`src/types/db.ts` → `Prisma.XGetPayload` + `Jsonify`) ⇒ el drift store↔Prisma deja de ser posible **por construcción**; `loadData` valida `currency`/`type` con los guards canónicos (`src/lib/finzen/domain.ts`) en vez de castear a ciegas.
- **Navegación:** el shell vive en `src/app/page.tsx` (ruta única `/`); las vistas se direccionan con `?view=<viewKey>` y se sincronizan con el store mediante `src/components/finzen/view-route-sync.tsx`. La paleta de comandos (`src/components/finzen/command-palette.tsx`) y el diálogo de atajos (`shortcuts-dialog.tsx`) son UI pura: no alteran ningún contrato de API.
- **Undo (10-U3):** las eliminaciones iniciadas en la UI conservan un snapshot autoritativo del objeto eliminado en memoria del cliente durante 10 segundos. `POST /api/undo`, autenticado con sesión interna, restaura el registro con su ID original. No existe tabla de undo ni persistencia del snapshot: recargar, cerrar la pestaña o cerrar sesión descarta la posibilidad de deshacer.
- **Filtros y drill-down (10-U4):** la vista de transacciones es direccionable con filtros en la query: `/?view=transactions&category=<id>&account=<id>&type=<income|expense|transfer|adjustment>&from=YYYY-MM-DD&to=YYYY-MM-DD&q=<texto>`. La **URL es la fuente de verdad** de los filtros; no hay estado de filtros en el store (el único buffer local es el input de búsqueda, que se re-sincroniza con la URL). El parseo es total: un parámetro inválido se descarta sin error visible.
- **Capa de servicios (Fase 1 ✅ 29-nov-2026; Incremento B ✅ 16-dic-2026):** la lógica de negocio de la API v1, legacy y rutas internas vive en `src/lib/services/` y la consumen API REST, UI y las tools MCP (Fase 3). El **Incremento B** extrajo las mutaciones internas de transacciones, presupuestos y baja de usuario, y aplicó propiedad de referencias en todas las escrituras y proyecciones (`docs/specs/security-hardening.md`).
- **Hardening (Incremento B ✅ 16-dic-2026 — spec vigente en `docs/specs/security-hardening.md`):** (1) toda referencia (`fromAccountId`/`toAccountId`/`categoryId`) en rutas internas, legacy, restore y presupuestos se valida contra el `userId` — la categoría global es solo `userId: null` **Y** `isSystem: true`; (2) `ensureDb()` protege también a las rutas internas, el health check solo marca inicializada si pasó y en producción no se autocrea usuario ni demo key (sin revocar keys existentes); (3) `DELETE /api/me` es atómico vía servicio (commit total o cero cambios); (4) dependencias: actualización **selectiva** según la matriz `docs/dependency-audit-2026-12-14.md` (72 avisos → **2 high residuales** documentados). El contrato v1/MCP queda **congelado**.
- **UI/UX (Incremento A ✅ 18-dic-2026 — spec vigente `docs/specs/design-system-i18n.md`):** idioma/moneda persisten por `updatePreferences` en Ajustes, sidebar, móvil y paleta; `loading` se complementa con `hasLoaded` + `loadError` para distinguir colección vacía de fallo inicial/refresco; se corrigieron el mes anterior del Dashboard, la validación del gasto, la disponibilidad de tarjetas con balance 0, labels/grupos, idioma del documento, overlays localizados y targets táctiles. Sin rediseño ni cambios v1/MCP.
- **Piloto Telegram (Incremento C ✅ 20-dic-2026):** canal de mensajería para registrar gastos/ingresos **por texto** con confirmación humana explícita — un runtime LLM **OpenAI-compatible** (server env, `fetch` + `zod`, cero deps) propone un borrador estricto, la app lo valida de forma **determinista** y **solo la confirmación del dueño escribe**, vía el executor de transacciones compartido con la API v1 (options aditivas, defaults byte-idénticos). Alcance del piloto: Telegram DM con allowlist de Edwin, código de vínculo de un solo uso, solo texto, una operación por mensaje, DOP/USD; **sin** WhatsApp, fotos/audio, transferencias, borrados, ediciones, cuentas ni consultas. Especificación canónica: `docs/specs/telegram-agent.md`. **La migración real y el bot con credenciales reales siguen pendientes del dueño.**

## 2. Contratos de API Pública v1

- **Autenticación:** Header `X-API-Key` o `Authorization: Bearer fz_...` (validación SHA-256 + Rate Limit de 60 req/min).
  - Las keys se almacenan SOLO como hash SHA-256 (`src/lib/auth/api-key.ts`); la clave cruda nunca se loguea; permisos `read`/`read,write` (mutaciones con key sin `write` → `403 forbidden`; **Ola 2, spec-first pendiente:** lecturas con key sin `read` → `403 forbidden` — ver Nota Ola 2); expiradas o desactivadas → `401`.
- **Rate limit compartido (Fase 0):** 60 req/min por **API key** (identificador = hash SHA-256 de la key; **nunca** la key cruda), ventana **fija anclada al primer hit** de cada key, contador en la tabla `RateLimitBucket` de Turso (**1 fila por principal**, sentencia atómica `INSERT … ON CONFLICT DO UPDATE … RETURNING`). El **mismo cubeto** lo comparten `/api/v1/*` y las rutas legacy `/api/agent/*` (un agente no puede saltarse el límite cambiando de ruta). Si el almacén compartido no está disponible (tabla ausente en prod, Turso caído, timeout), el limitador **degrada al contador en memoria por instancia** (comportamiento previo) y registra un log saneado (`reason: table_missing|timeout|unknown`); **nunca** devuelve 5xx por este motivo. Con `FINZEN_RATE_LIMIT_FAIL_MODE=strict` responde `503 rate_limit_unavailable` en lugar de degradar (modo reservado a la exposición MCP, Fase 3).
  - Contrato 429: `{ success: false, error: 'rate_limited', message }` + headers `Retry-After: <s>`, `X-RateLimit-Limit: 60`, `X-RateLimit-Window: 60s` (+ `X-RateLimit-Remaining: 0`, `X-RateLimit-Reset: <unix s>`).
- **Errores:** SIEMPRE `{ success: false, error: "<codigo_snake_case>", message }`.
- **Rutas Principales:**
  - `POST /api/v1/expenses`: Registra gasto (`fromAccountId` real → `toAccountId` virtual).
  - `POST /api/v1/incomes`: Registra ingreso (`fromAccountId` virtual → `toAccountId` real).
  - `GET /api/v1/summary`: Resumen mensual consolidado (`expenses`, `income`, `net`).
  - `GET /api/v1/accounts`: Listado de cuentas del usuario (`?type=&currency=`).
  - `POST /api/v1/accounts`: Crea cuenta real (`asset`|`liability`) con `name`, `subType`, `currency` (DOP|USD), `currentBalance`, `institution`, `lastFour` → `201 { success, account }`. Permite al agente mantener el net worth (préstamos/inversiones) sin intervención humana.
  - `PATCH /api/v1/accounts/:id`: Edición parcial de campos seguros (`name`, `currentBalance`, `institution`, `lastFour`, `subType`). `currentBalance` es **ajuste directo** (los saldos de préstamos/inversiones vienen del banco; NO se recalculan desde transacciones). `currency`/`accountType` → `422 field_not_editable`.
  - `DELETE /api/v1/accounts/:id`: Protege el historial — si la cuenta tiene transacciones (`fromAccountId`/`toAccountId`) → `409 account_has_transactions` (+ `transactionCount`); vacía → borrado físico `200 { success, id, deleted: true }`.
  - Complementarias: `GET /api/v1/expenses|incomes` (`?limit` def 50 máx 200, `?month=YYYY-MM`) y `PATCH`/`DELETE /api/v1/expenses|incomes/:id`.
  - `GET /api/v1/net-worth`: patrimonio neto del usuario en su `baseCurrency` (`netWorth` = asset + investment + equity − liability; `assets` = asset + investment; `equity`; `liabilities`; `currency`). Sin query params. Respuesta: `{ success, currency, netWorth, assets, equity, liabilities }`.
  - `GET /api/v1/budget-progress`: progreso por partida de presupuesto (`?month=YYYY-MM` opcional; **sin** `month` el periodo es el **propio del presupuesto** (`startDate`…`endDate`, `budgetPeriodRange`); `spent` se convierte a `baseCurrency`, `planned` se devuelve tal cual porque `BudgetItem` no tiene moneda). Respuesta: `{ success, currency, period: { from, to, scope }, count, budgetProgress: [{ category, categoryEs, icon, planned, spent, remaining, pct, threshold }] }`.
  - `GET /api/v1/alerts`: las **5 reglas** del motor de alertas unificado (`?month=YYYY-MM` opcional; default = mes actual). Respuesta: `{ success, month, currency, count, alerts: [{ id, type, severity, titleEs, titleEn, messageEs, messageEn, data }] }`.
  - `GET /api/v1/categories`: las categorías propias del usuario (mismo alcance que la legacy; **no** las de sistema, porque `resolve_category` solo resuelve las propias). Respuesta: `{ success, count, categories: [{ id, name, nameEs, nameEn, icon, color, direction, isSystem }] }`.
  - `POST /api/v1/categories`: Crea una categoría propia del usuario con `name` (requerido), `nameEs`, `nameEn`, `icon`, `color` (opcional: clave `cat-N` o HEX heredado; se normaliza a token) y `direction` (default `expense`, sin validación estricta) → `201 { success, category: { id, name, nameEs, nameEn, icon, color, direction, isSystem } }`. Errores: `422 name_required`, `422 invalid_json`. El `userId` sale de la API key, nunca del body.
- **Convenciones de payload (innegociables):**
  - `amount > 0` obligatorio; `currency` `DOP`|`USD` (default `DOP`).
  - Cuentas: `accountType` `asset`|`liability` (default `asset`); `subType` `checking|savings|credit_card|cash|crypto_wallet|investment|loan` (default `checking`, alias `credit`→`credit_card`); `currentBalance` número finito (default `0`; pasivo se almacena positivo = deuda).
  - Toda la lógica de cuentas vive en `src/lib/services/accounts-service.ts` (primer servicio de la capa de la Fase 1); las rutas v1 y la interna `/api/accounts` son adaptadores delgados que comparten el servicio y su guard de integridad.
  - `category` texto libre con fuzzy-match (`name`/`nameEs`) y **autocreación** (`src/lib/finzen/v1-helpers.ts`).
  - El **color de categoría es parte del contrato v1**: `POST /api/v1/categories` acepta `color` opcional (clave `cat-N` o HEX heredado); el servicio lo normaliza a token vía `normalizeCategoryColor` (`cat-12` si está vacío o es basura). Las rutas v1 nunca almacenan HEX crudo.
  - Cuenta con prioridad `account_id` > `accountId` > `account` > default; si el usuario especificó una y no existe → `422 account_not_found` (sin fallback silencioso).
  - `date` ISO (default hoy); `importSource: 'api_v1'`; `tags: 'api_v1'`.
- **Rutas legacy `/api/agent/*` (deprecadas en Fase 0):** siguen operativas pero quedan **deprecadas**: (a) autentican con el mismo `authenticateV1Request`, (b) comparten el cubeto de rate limit con v1, (c) normalizan sus errores a `{ success: false, error: "<snake_case>", message }` — el **shape de éxito no cambia** (solo se añade `success: true`) — y (d) responden **siempre** con `Deprecation: true`, `Sunset: Sun, 14 Feb 2027 00:00:00 GMT` y `Link: <sucesor v1>; rel="successor-version"`. **Fase 1 (29-nov-2026): la fecha de `Sunset` se CONFIRMA (no se prorroga) porque ya existen todos los sucesores v1** — `summary` → `/api/v1/summary`, `/api/v1/net-worth`, `/api/v1/budget-progress`, `/api/v1/alerts`; `transactions` → `/api/v1/expenses`, `/api/v1/incomes`; `accounts` → `/api/v1/accounts`; `categories` → `/api/v1/categories`. El **retiro físico** de las legacy es **posterior** al `Sunset` (no en esta fase). **Asimetría conocida (Fase 1):** en el legacy, `budgetProgress` se calcula con el **periodo propio del presupuesto** (`budget_period`) mientras que las alertas de umbral de presupuesto usan el **mes de referencia** (`reference_month`, política vigente del cliente): con un presupuesto multi-mes ambos números pueden divergir. Los sucesores v1 usan `budget_period` en ambos casos.
- **Nota U3 (10-nov-2026):** U3 no cambia ningún payload, status code ni código de error de `/api/v1/*`. Un DELETE ejecutado por la API v1 o por un agente sigue siendo físico y no genera un snapshot de undo en la UI. `/api/undo` es un endpoint **interno de sesión** y no forma parte de la API pública v1.
- **Nota U4 (15-nov-2026):** U4 no cambia ningún payload, status code ni código de error de `/api/v1/*`. El drill-down es navegación interna del shell (query params de la ruta `/`), no un contrato de API. La única dependencia nueva del proyecto es el runner de tests (Vitest + Vite, en `devDependencies`); no altera los contratos v1 ni el modelo de datos.
- **Nota Fase 1 (29-nov-2026):** los contratos v1 **existentes** (`/api/v1/expenses|incomes|summary|accounts`) quedan **CONGELADOS**: la extracción a `src/lib/services/` es **preservadora de comportamiento** (mismos status, mismos payloads, mismos códigos de error). `GET /api/v1/summary` **NO** convierte a `baseCurrency` (`currency` es la moneda **más frecuente** del mes: estadística, no conversión) — esa limitación queda documentada como deuda y la corrección vive en los endpoints nuevos. El legacy `GET /api/agent/summary` **sí** se corrige en Fase 1 (conversión a `baseCurrency`, `equity` incluido en el patrimonio, validación de `month` → `400 invalid_month`, y `budgetProgress` con el periodo propio del presupuesto) conservando **intacto** su shape de éxito.
- **Nota B (implementada y revisada 16-dic-2026):** el Incremento B **no altera ningún payload, status ni shape** de `/api/v1/*` ni de `POST /api/mcp`. Dos correcciones documentadas **antes** de codificarse (regla de la convención 12): (a) el `POST /api/agent/transactions` rechaza con `400 invalid_transaction` (código ya existente en su contrato) una cuenta/categoría referenciada que sea **inexistente o de otro usuario** — el guard de doble entrada no cambia; (b) las lecturas de cuentas/categorías que **proyectan** las respuestas de los servicios están scoped por `userId` (los shapes válidos no cambian; para datos sanos el resultado es idéntico). Detalle completo: `docs/specs/security-hardening.md`; evidencia de dependencias: `docs/dependency-audit-2026-12-14.md`.
- **Nota C (20-dic-2026, piloto Telegram implementado — spec `docs/specs/telegram-agent.md`):** el Incremento C **no altera ningún payload, status ni código** de `/api/v1/*` ni de `POST /api/mcp` — ambos quedan **congelados**. Las 3 skills del piloto (`telegram_link_connection`, `telegram_transaction_draft`, `telegram_transaction_confirmation`) son **sesión interna + webhook propio** y están **fuera de superficie MCP** (sin API key, sin tools). La única extensión al código compartido es **aditiva**: un tercer parámetro `options` (`client`/`metadata`/`resolved`) en el executor de transacciones, con **defaults byte-idénticos** para v1 (`tags`/`importSource` = `api_v1`); Telegram escribe `tags`/`importSource` = `telegram`. `src/app/api/v1/**`, `src/app/api/agent/**`, `src/lib/mcp/**` y la auth v1 **no se tocan**. Los códigos de error del piloto (snake_case) viven en la spec §4; reutilizan el vocabulario del repo (`unauthorized`, `invalid_json`, `payload_too_large`, `rate_limited`, `rate_limit_unavailable`, `internal_error`, `invalid_amount`, `invalid_currency`, `invalid_date`, `account_not_found`, `category_not_found`) y añaden los propios del canal.
- **Nota Ola 2 (spec-first 22-dic-2026 — implementación PARCIAL):** endurecimiento de autenticación para SaaS comercial (specs `docs/specs/auth-hardening.md`, `docs/specs/public-site.md`, `docs/specs/onboarding-profile.md`). **Cambio de comportamiento v1 implementado (Paso 2, 23-dic-2026):** los 4 GET (`GET /api/v1/summary`, `GET /api/v1/accounts`, `GET /api/v1/expenses`, `GET /api/v1/incomes`) ahora exigen permiso `read` ⇒ una key **write-only** recibe `403 forbidden` (código **ya existente** en el contrato v1: el lock de 9 códigos no cambia). Ningún otro payload, status, código ni cubeto de v1 cambia. **Rate limit de auth implementado (Paso 2):** scopes propios (`login:`, `login-ip:`, `register:`, `password-forgot:`, `password-forgot-ip:`, `password-change:` — identificadores **hasheados**, ventanas de 10 min, degradación por fallback como 11-A0) sobre el mismo limitador compartido. **Registro validado + consentimiento implementado (Paso 2):** `POST /api/auth/register` con zod (email≤254, password≥8, name 1-100, consent), `PATCH /api/me` validado, checkbox de consentimiento en auth-form. **Pendientes (Pasos 3-5):** OAuth Google/Apple, reset de contraseña, cambio de contraseña, sitio público (landing, demo, legales), onboarding. Detalle, decisiones pendientes del dueño y verificación: `docs/specs/auth-hardening.md`.

## 3. Servidor MCP (Model Context Protocol)

> **Estado:** ✅ **Fase 3 cerrada, commiteada y desplegada** (03-dic-2026;
> diseño aprobado por el dueño el 02-dic-2026 · revisor **APRUEBA**, 0
> bloqueantes; 6 avisos resueltos antes de cerrar · `bun run verify` exit 0 ·
> **463 tests / 37 ficheros** · E2E MCP **24/24** · regresión v1 **50/50** ·
> commit y verificación de deploy registrados en la cronología 11-A3 de
> `worklog.md`).
> **Spec canónica:** `docs/specs/mcp-server.md` (9 secciones). Esta §3 es el
> **resumen de diseño**; el contrato de wire (payloads, errores, envelopes)
> vive en la spec, no aquí — *una verdad por hecho* (convención 13, §5).

- Las capacidades de `src/lib/services/` se exponen como **tools MCP** con
  `@modelcontextprotocol/sdk`, sin duplicar la lógica de negocio: el MCP
  consume los **mismos servicios** que la API REST v1.
- Reutilización directa de la autenticación por `ApiKey` existente: una misma
  key del usuario autentica la API REST y las tools MCP (misma tabla `ApiKey`:
  hash, permisos, `isActive`, `expiresAt`, `lastUsedAt`).

### 3.1 Superficie: 16 tools (biyección 1:1 con las skills)

| # | Tool (= skill) | Permiso | Servicio |
|---|---|---|---|
| 1 | `list_accounts` | `read` | `accounts-service.ts` (`listAccountsForUser`) |
| 2 | `list_categories` | `read` | `categories-service.ts` (`listCategoriesForUser`) |
| 3 | `list_transactions` | `read` | `transactions-service.ts` (`listTransactionsForUser`) |
| 4 | `get_financial_summary` | `read` | `analytics-service.ts` (`getV1MonthlySummaryForUser`) |
| 5 | `get_net_worth` | `read` | `analytics-service.ts` (`getNetWorthForUser`) |
| 6 | `budget_progress` | `read` | `analytics-service.ts` (`getBudgetProgressForUser`) |
| 7 | `alerts` | `read` | `alerts-service.ts` (`getAlertsForUser`) + motor puro `src/lib/finzen/alerts.ts` |
| 8 | `record_expense` | `write` | `transactions-service.ts` (`recordExpenseForUser`) |
| 9 | `record_income` | `write` | `transactions-service.ts` (`recordIncomeForUser`) |
| 10 | `update_transaction` | `write` | `transactions-service.ts` (`updateExpenseForUser` / `updateIncomeForUser`) |
| 11 | `delete_transaction` | `write` | `transactions-service.ts` (`deleteApiTransactionForUser`) |
| 12 | `create_account` | `write` | `accounts-service.ts` (`createAccountForUser`) |
| 13 | `update_account` | `write` | `accounts-service.ts` (`updateAccountForUser`) |
| 14 | `delete_account` | `write` | `accounts-service.ts` (`deleteAccountForUser`) |
| 15 | `record_transfer` | `write` | `transactions-service.ts` (`recordTransferForUser`) — **Vía 1**, sin ruta v1 |
| 16 | `get_fx_rates` | `read` | `fx-service.ts` (`getFxRates`) — **Vía 1**, ruta interna FX |

- **Correspondencia 1:1 con las skills** de `skills.md` §1–§2: el **nombre de
  la tool = el nombre de la skill** (sin traducción ni alias) ⇒ la biyección
  es **verificable por test** (regla **R11**, `skills.md` §7) y el
  `agents/orchestrator.md` (el *system prompt* del servidor) sigue hablando el
  mismo idioma que el catálogo.
- **Las 4 helpers** `✅ lista` (`resolve_category`, `resolve_account`,
  `get_default_account`, `normalize_category_color`) **no son tools**: las
  invocan por dentro `record_expense`/`record_income`.
- **Payload:** el de v1 **byte-idéntico** en 11 tools; **5 envelopes nuevos**
  (`list_transactions`, `update_transaction`, el `direction` de
  `delete_transaction`, y los de **Vía 1** `record_transfer` + `get_fx_rates`)
  donde v1 no tiene equivalente — documentados en
  `docs/specs/mcp-server.md` §3.3.
- **Fuera de superficie, por diseño** (justificación en la spec §6.6): las
  3 tools de partidas de presupuesto (ruta interna de sesión + recibo de
  undo), `backup_restore` (`POST /api/restore` preserva ids ⇒ un agente podría
  reclamar ids ajenos), `convert_currency` (tasas estáticas), las 3 de
  ingesta (OCR/CSV/OFX hoy en el navegador), las 5 de operación de consola y
  las 15 recetas de desarrollo. **El MCP no expone ninguna ruta legacy
  `/api/agent/*` ni `POST /api/undo`.**
- **El piloto Telegram (Incremento C) no añade tools MCP:** sus 3 skills
  (`telegram_link_connection`, `telegram_transaction_draft`,
  `telegram_transaction_confirmation`) son `🧪 piloto interno` — sesión
  interna del dueño + webhook propio del bot, sin API key. La biyección R11 se
  mantiene (hoy **16 ↔ 16** tras la Vía 1; Telegram no la altera) y
  `POST /api/mcp` no cambia (§2 Nota C0).

### 3.2 Transporte

- **HTTP *stateless*, `POST /api/mcp` solamente** (`GET`/`DELETE`/`OPTIONS` →
  **405**). Sin `Mcp-Session-Id`: el servidor **nunca** lo emite ni lo valida
  ⇒ **cero estado entre invocaciones** ⇒ nada que compartir entre lambdas y
  ningún almacén de sesiones. En Vercel (serverless) es el único modo
  viable: un servidor con sesiones exigiría afinidad de lambda.
- **Respuesta JSON** (`application/json`) con escape hatch por variable de
  entorno (`FINZEN_MCP_RESPONSE=sse`) para clientes que exijan
  `text/event-stream`. El `GET` abriría un SSE *forever* que **pinnearía la
  lambda** ⇒ se rechaza con 405.
- **Runtime Node** (`runtime = 'nodejs'`): Prisma + libSQL **no** corren en
  Edge. `maxDuration = 30` acota el coste de una petición colgada.
- **Transporte `stdio`** para desarrollo local (un script en `scripts/`), con
  la **misma** credencial leída de la **entorno** (nunca de un argumento de
  CLI) y el **mismo** cubeto de rate limit.
- **Transporte HTTP = adaptador *one-shot* propio** (`src/lib/mcp/dispatch.ts`),
  **no** `WebStandardStreamableHTTPServerTransport` del SDK: cada `POST` crea
  su propio `McpServer` (semántica del SDK) y entrega **un** mensaje. El
  transporte *sessionable* del SDK exigiría estado compartido entre lambdas y
  su `GET` de SSE abriría un stream *forever* (pinnearía la lambda).
  **Consecuencia:** los límites que el SDK aplica en su transporte HTTP los
  aplica **nuestro adaptador** con los **mismos valores** — body **≤ 4 MiB**
  (⇒ **413** `payload_too_large`) y *batch* **≤ 100** mensajes (⇒ **400**
  `invalid_request`) — y la cabecera `MCP-Protocol-Version` se valida contra
  las versiones soportadas **por el SDK** (⇒ **400** `invalid_request`; si
  falta, se ignora). Detalle: `docs/specs/mcp-server.md` §2.3-bis.

### 3.3 Autenticación

- **La misma `ApiKey` de v1** (hash SHA-256, `isActive`, `expiresAt`,
  permisos `read`/`read,write`). **No** se toca `src/lib/auth/api-key.ts` ni
  `authenticateV1Request`.
- **Módulo nuevo** en `src/lib/auth/` (`mcp-api`) que **no** reutiliza
  `authenticateV1Request` **a propósito**: esa función consume el cubeto
  `key:<sha256>` ⇒ contaminaría el presupuesto REST y contaría doble.
- Cabeceras: `X-API-Key` (preferida) **o** `Authorization: Bearer fz_…`.
- El **`userId` sale siempre de la key**; el body de una tool **no** acepta
  `userId` ⇒ no hay superficie de IDOR por parámetro.
- El **permiso se comprueba por tool** (`read` para las 7 de lectura, `write`
  para las 7 de escritura) ⇒ **403 `forbidden`**.
- **Nunca** se loguea la key cruda: solo el `keyPrefix`.

### 3.4 Rate limit compartido

- **Cubeto nuevo: `mcp:<sha256(key)>`** (mismo limitador, **otra** fila de
  `RateLimitBucket`; **sin cambio de schema** ⇒ sin migración). **60/min**,
  ventana fija anclada al primer hit, **mismo** almacén compartido (Turso).
- **`failMode: 'strict'` fijo en el MCP**: si el almacén compartido no
  responde ⇒ **503 `rate_limit_unavailable`**, **nunca** degradación a
  memoria — en serverless un cubeto en memoria sería **inútil** (el agente
  multiplicaría su cuota por el número de lambdas).
- **La API REST v1 queda intacta**: sigue con su cubeto `key:<sha256>` y su
  degradación por variable de entorno. El MCP **no** llama a
  `authenticateV1Request` ⇒ **no consume** el cubeto REST (y viceversa).

### 3.5 Errores — un solo vocabulario

- **Transporte** ⇒ status HTTP + envelope JSON-RPC con `data.error`
  snake_case: `missing_api_key`, `invalid_api_key`, `forbidden`,
  `rate_limited`, `rate_limit_unavailable`, `method_not_allowed`,
  `invalid_json`, `invalid_request`, `unsupported_media_type`,
  `not_acceptable`, `payload_too_large`, `internal_error`.
- **Tool** ⇒ `isError: true` + texto `"<código>: <mensaje del servicio>"`,
  **sin** `structuredContent`: los códigos de negocio del servicio,
  **verbatim** (los mismos que REST).
- **Excepción** ⇒ `internal_error` **saneado** (sin stack, sin SQL, sin ruta
  de fichero). Es **obligatorio**: el SDK devuelve al agente el mensaje crudo
  de una excepción si el handler no la intercepta (comprobado empíricamente).
- **Códigos nuevos (solo MCP):** `invalid_direction` (la dirección de
  `update_transaction`/`delete_transaction` viaja en la entrada) y
  `payload_too_large` (transporte: body > 4 MiB ⇒ **413**). **Ninguno toca el
  lock de 9 códigos v1** (el MCP vive fuera de `/api/v1/**`).

### 3.6 Regla de alta de una tool

Cada tool MCP nace de (1) una skill documentada en `skills.md`, (2) una
función de servicio testeable en `src/lib/services/`, (3) su contrato en la
spec de su feature, y (4) el nombre que invoca el agente (que **es** el
nombre de la skill). El `description` de la tool es el texto **verbatim** del
campo `Descripción:` del catálogo ⇒ regla **R11** (test) que impide el
drift. **Nunca** lógica inline en el handler MCP: el dispatcher solo
adapta (auth → permiso → validación de forma → servicio → forma del
resultado).

### 3.7 Dependencias y runtime

- **Una** dependencia nueva: `@modelcontextprotocol/sdk` (**pin exacto**); el
  peer `zod` ya está instalado y pasa a ser dependencia real.
- El SDK entra **solo** en el bundle de **servidor** (verificable: el bundle
  del cliente no lo contiene). Contingencia de build: declararlo como paquete
  externo del servidor en `next.config.ts` si el bundler tropezara con él.

## 4. Modelo de Datos (`prisma/schema.prisma`)

9 modelos, dialecto SQLite con `previewFeatures = ["driverAdapters"]`:

| Modelo | Rol | Campos / convenciones clave |
|---|---|---|
| `User` | Dueño de todos los datos | `email` unique, `passwordHash`, `preferredLang`, `baseCurrency`, `theme` |
| `Session` | NextAuth | `sessionToken` unique (producción usa JWT; el modelo queda por compatibilidad) |
| `Account` | Cuentas reales y virtuales | `accountType` asset\|liability\|equity\|income\|expense · `subType` · `currency` · `currentBalance` |
| `Category` | Clasificación | `name`/`nameEs`/`nameEn`, `direction` income\|expense\|transfer, `isSystem`, `sortOrder`, `userId` nullable (globales del sistema), `color` = **clave de token** `cat-1..cat-12` (nunca HEX — el CSS se resuelve en la vista) |
| `Transaction` | Asiento double-entry | `type` income\|expense\|transfer\|adjustment · `fromAccountId`/`toAccountId` (reales o `x_<categoryId>`) · `categoryId` (SetNull) · `tags` (string CSV) · `importSource` |
| `Budget` / `BudgetItem` | Presupuestos | `period`, `plannedAmount`, `alertThresholdPct` (default 80) |
| `ApiKey` | Integración IA | `keyHash` unique SHA-256 · `keyPrefix` · `permissions` (CSV) · `lastUsedAt` · `expiresAt` · `isActive` |
| `RateLimitBucket` | Rate limit compartido (Fase 0) | `id` = *scope* (`key:<sha256>`; nunca la key cruda) · `hits` · `windowStartMs`/`expiresAtMs`/`updatedAtMs` = **BigInt** (epoch-ms; **no cabe en `Int`/Int32** — Prisma+SQLite rechaza la conversión) · 1 fila por principal · **sin** relación con `User`/`ApiKey` (el scope es opaco: el limitador servirá también a `user:`/`session:`) |

- La relación Account↔Transaction es **por convención de strings, sin FK** — es lo que habilita los IDs virtuales `x_<categoryId>`.
- Índices: `[userId, occurredOn]`, `[fromAccountId]`, `[categoryId]` (Transaction); `[userId]` (Account, Category, ApiKey).
- `schema.prisma` es la única fuente de verdad de datos.

### 4.1 Modelos aditivos del piloto Telegram (Incremento C — implementados)

> **Estado:** IMPLEMENTADOS en el schema (**13 modelos**) y cubiertos por los
> tests R8. El script `scripts/migrate-telegram-agent.ts` está listo
> (dry-run/apply/verify/rollback + `--allow-production`), pero **la migración
> real no se ha ejecutado**. La tabla `Transaction` solo ganó la relación
> inversa `telegramDraft` — nada de su payload ni de su código cambia. Campos,
> índices, invariantes y retención completos: `docs/specs/telegram-agent.md` §6.6.

| Modelo | Rol | Campos / invariantes clave |
|---|---|---|
| `TelegramConnection` | Vínculo DM del dueño | `chatId` unique (allowlist) · `status` connected\|revoked · máx. 1 activa por usuario · re-vínculo del mismo chat vivifica la fila existente |
| `TelegramLinkCode` | Código de un solo uso | `codeHash` unique — **solo hash**, nunca el crudo · TTL 10 min · un solo uso (`usedAt`) · revocable · purga 24 h |
| `TelegramDraft` | Borrador pending→confirmed | `payload` (DraftProposal validado) · `confirmBy` (+15 min) · `transactionId` unique (1:1 con la única Transaction) · purga 7 días |
| `TelegramUpdate` | Update de Telegram con dedup | `telegramUpdateId` **BigInt** unique · `callbackId` unique · `body` saneado (texto ≤ 500) · `status`/`ignoreReason` · purga 30 días |

### 4.2 Columna aditiva de la Ola 1 (`Transaction.fitid` — dedup OFX, T1.3)

> **Estado:** IMPLEMENTADO en el schema (24-dic-2026). Columna **aditiva** y
> nullable: filas sin FITID (todo lo no-OFX) no chocan entre sí porque
> SQLite/libSQL permiten NULOS múltiples en un unique. La migración real
> (`scripts/migrate-ofx-fitid.ts`, dry-run/apply/verify/rollback +
> `--allow-production`, patrón `migrate-telegram-agent.ts`) está **lista pero
> NO ejecutada contra Turso** (pendiente del dueño, como la de Telegram).
> Spec de la tarea: `docs/plans/olas-1-y-2-completacion.md` + plan
> `docs/plans/olas-1-y-2-plan.md` §3 T1.3.

| Campo | Tipo | Rol | Invariantes |
|---|---|---|---|
| `Transaction.fitid` | `String?` | FITID del OFX (Financial Institution Transaction ID) | `@@unique([userId, fitid])` ⇒ dedup **por usuario** (FITID de bancos distintos no chocan); `null` = sin FITID (fuera del unique). El servicio interno (`createInternalTransactionForUser`) rechaza un FITID ya existente con `duplicate_transaction` (**código interno**: la API pública v1 NO lo expone ⇒ su contrato congelado y el lock de 9 códigos no cambian). |

**Límite conocido (decisión del plan T1.3.10):** el snapshot de undo
(`TransactionUndoSnapshot`) es un `Pick` explícito que **no** incluye `fitid`
— una transacción restaurada por undo pierde su FITID (re-importar el mismo
OFX la duplicaría). No se amplía el snapshot para no mutar el input del
recibo HMAC efímero.

### 4.3 Modelo aditivo de la Ola 2 (`PasswordResetToken` — DISEÑADO, pendiente de migración)

> **Estado:** DISEÑADO en el Paso 0 spec-first de la Ola 2 (22-dic-2026;
> spec `docs/specs/auth-hardening.md` §6.4). **Aún NO está en
> `prisma/schema.prisma`**: la migración se hace en un paso posterior con
> el patrón `scripts/migrate-telegram-agent.ts` (dry-run/apply/verify/
> rollback + `--allow-production`). Los campos/TTL finales quedan según
> las decisiones del dueño listadas en la spec (Q-OLA2-1..5).

| Modelo | Rol | Campos / invariantes clave |
|---|---|---|
| `PasswordResetToken` | Restablecimiento de contraseña | `tokenHash` unique — **solo hash SHA-256**, nunca el crudo (patrón `TelegramLinkCode`) · `expiresAt` (propuesto: creado + 30 min) · `usedAt` un solo uso · pedir uno nuevo revoca los pendientes del usuario · purga 24 h |

### 4.4 Modelos y columnas aditivos de la Ola 3 (Fase 0 — schema implementado 26-dic-2026; migración EJECUTADA contra Turso el 26-dic-2026)

> **Estado:** IMPLEMENTADOS en el schema (**17 modelos**) en el Paso 0
> spec-first de la Ola 3 (specs: `docs/specs/fx-rates.md`,
> `docs/specs/reconciliation.md`, `docs/specs/pagination.md`,
> `docs/specs/recurring.md`, `docs/specs/net-worth-chart.md`). La migración
> `scripts/migrate-ola3.ts` (3 tablas + 3 columnas) **fue ejecutada contra
> Turso el 26-dic-2026** (producción). Todo **aditivo**: columnas nuevas con
> default/nullable (las filas existentes no cambian de forma ni de valores) y
> tablas nuevas. El contrato v1 **no se toca** (Nota Ola 3 de
> `docs/specs/api-v1.md` §1): las columnas nuevas no se proyectan al wire v1.
> **Implementación por feature:** F1 (FX) ✅ · F2 (presupuestos) ✅ ·
> F3 (reconciliación) ✅ · F4 (paginación) ✅ · F5 (gráfica patrimonio) ✅ ·
> **F6 (recurrentes) ✅ (30-dic-2026)**.

| Modelo / campo | Rol | Campos / invariantes clave |
|---|---|---|
| `FxRateSnapshot` | Tasas FX cacheadas en BD (nunca en memoria — serverless) | `date` unique (`YYYY-MM-DD` UTC) · `rates` JSON (unidades por 1 USD) · `source` `er_api`\|`coingecko`\|`static` · `fetchedAt` · 1 fila por día; la escritura de transacciones **nunca fetchea** (lee caché o deja `null`) |
| `RecurringRule` | Regla de transacción recurrente (suscripción/salario) — **implementada F6** | `userId` (cascade) · `type` income\|expense\|transfer · `frequency` weekly\|biweekly\|monthly\|quarterly\|yearly anclada a `anchorDate` (`YYYY-MM-DD`) · `nextRunAt`/`lastRunAt` · `status` active\|paused · índice `[userId, status, nextRunAt]` · el motor es **perezoso** (sin cron en serverless): `runDueRecurringForUser` corre en `loadData` + botón explícito (`src/lib/services/recurring-service.ts` + motor puro `src/lib/finzen/recurring.ts`) |
| `RecurringRun` | Ejecución de una regla — **implementada F6** | `@@unique([ruleId, scheduledFor])` ⇒ **idempotencia** (reclamo atómico DENTRO de la tx que materializa; `P2002` ⇒ `duplicate`) · `status` created\|skipped + `reason` · `transactionId` (la liga al asiento creado por el **executor compartido** — doble entrada garantizada; transfer vía `recordTransferForUser` aditivo) · índice `[userId]` · cascade al borrar la regla (JAMÁS las `Transaction`) |
| `Transaction.fxRateUsd` (`Float?`) | Tasa FX guardada al escribir el asiento | unidades de `currency` por 1 USD; `null` en filas USD/previas a la Ola 3 ⇒ reportes históricos con tasa guardada, valuaciones corrientes con tasa vigente (regla tasa-guardada-vs-actual — `docs/specs/fx-rates.md` §6) |
| `BudgetItem.currency` (`String @default("USD")`) | Moneda del planificado | presupuestos multi-moneda; el guard canónico (`isCurrencyCode`) llega con el servicio (paso siguiente); el wire v1 `budget-progress` **no cambia** (`planned` sigue tal cual) |
| `Account.openingBalance` (`Float @default(0)`) | Saldo de apertura del ledger | base del balance derivado (`openingBalance` + entradas − salidas) para la reconciliación (`docs/specs/reconciliation.md`); el net worth **sigue usando `currentBalance`** hasta decisión del dueño (Q-OLA3-REC-1) |

## 5. Convenciones Transversales (resumen; detalle en `AGENTS.md` §5)

1. Monedas: siempre `CurrencyCode` (`USD|DOP|EUR|USDT|BTC`) + utilidades de `src/lib/finzen/currency.ts`; montos con `tabular-nums`. **Fase 2:** la **fuente canónica** de los enums y sus guards pasa a `src/lib/finzen/domain.ts` (`CURRENCY_CODES`, `TRANSACTION_TYPES`, `isCurrencyCode`, `isTransactionType`); `currency.ts` los **re-exporta** ⇒ los imports existentes no cambian, pero las **copias** de los guards quedan prohibidas (verificable por test: reglas R3/R7 de `skills.md` §7).
2. i18n: toda string visible en `src/lib/finzen/i18n.ts` (es + en), consumida con `translations[locale]`.
3. UI: solo tokens semánticos (`bg-surface`, `var(--income)`, …). Prohibidos colores crudos y datos decorativos falsos (deltas/sparklines sin base real no se muestran).
4. Seguridad: keys solo hasheadas; jamás loguear la clave cruda; secrets fuera del código; `.env` gitignored.
5. React Compiler: disables puntuales SOLO para `react-hooks/preserve-manual-memoization` cuando las deps derivan de `new Date()`.
6. Verificación obligatoria al cerrar cualquier tarea: `bun run verify` = **lint + typecheck + test + build** (desde 10-U4 el test de Vitest forma parte de la barrera).
7. **Color de datos = token (convención 10-U1):** las categorías se colorean con los tokens `--cat-1..--cat-12` (light + dark en `src/app/globals.css`). `Category.color` guarda la **clave** (`cat-7`), nunca un HEX; un valor desconocido o heredado se normaliza al fallback `cat-12` con el vecino más cercano en OKLab. Prohibido inyectar HEX en `style` o en props de gráficos. La lógica de normalización vive en `src/lib/finzen/category-color.ts` y se aplica en el servicio de categorías (`src/lib/services/categories-service.ts`); la migración de datos existentes es un script aparte, idempotente y con rollback (`scripts/migrate-category-colors.ts`).
8. **Deep-links de vista, command palette y navegación por teclado (convención 10-U2):** el shell es una **única ruta `/`** y cada vista es direccionable por el query param `/?view=<viewKey>`, donde `viewKey` ∈ `VIEW_KEYS` (fuente de verdad única: `src/lib/finzen/views.ts`). La URL es la fuente de verdad del deep-link y el store Zustand la refleja en `activeView`; todo cambio de vista hace `router.push('/?view=…')` para que el back/forward del navegador funcione. Como `/` se **prerenderiza estáticamente**, `useSearchParams()` solo puede usarse dentro de un límite `<Suspense>` (error de build: `useSearchParams() should be wrapped in a suspense boundary`). La **command palette** (`cmdk`, ya instalada — cero dependencias nuevas) se abre con `⌘K`/`Ctrl+K` y ofrece navegación de vistas, acciones frecuentes (nueva transacción, exportar, atajos) y búsqueda de transacciones; todas sus strings visibles viven en `src/lib/finzen/i18n.ts` (es + en). Los atajos globales son `⌘K`/`Ctrl+K` (paleta), `?` (ayuda de atajos), `Alt+1..7` (vista N) y `Alt+N` (nueva transacción), y se ignoran dentro de campos editables y con modales abiertos (única excepción: `⌘K`/`Ctrl+K` también funciona con el foco en un campo editable, como en los editores estándar).
9. **Undo y límites de error (convención 10-U3):** los borrados iniciados por la UI ofrecen un único undo de 10 segundos mediante `sonner`. El snapshot vive solo en memoria y una nueva eliminación lo reemplaza. **Cada borrado emite un recibo firmado en servidor (HMAC-SHA256, clave derivada de `NEXTAUTH_SECRET` con contexto de dominio) que liga `userId` + `kind` + `id` + hash del snapshot**; `POST /api/undo` valida el recibo **antes de cualquier escritura**, de modo que un snapshot fabricado, alterado o belonging a otro usuario se rechaza (`invalid_undo_payload`). La restauración usa un servicio en `src/lib/services/undo-service.ts` y conserva el ID y los campos de negocio originales; nunca fabrica cuentas virtuales `x_<categoryId>`. Las importaciones masivas solo se revierten si ninguna fila cambió. Los errores de render se contienen con `error.tsx`, `global-error.tsx` y un boundary de componente; los fallos de acciones del usuario se muestran como toast, no como pantalla completa.
10. **Drill-down y filtros en URL (convención 10-U4):** los agregados de Dashboard, Reportes, Presupuestos y Cuentas son navegables: el destino es siempre `?view=transactions` con filtros (`category`, `account`, `type`, `from`, `to`, `q`). La **URL es la fuente de verdad** de los filtros (compartible, con back/forward del navegador); la vista de transacciones los parsea, los canonicaliza y los escribe de vuelta por `useViewNavigation().navigate('transactions', { filters })`. Los parámetros inválidos se descartan de forma silenciosa y determinista (mismo patrón total que `parseViewKey`: `type` fuera de enum, fecha inexistente o id malformado → se ignoran; `from > to` → se normaliza). Un filtro que apunta a una categoría o cuenta que ya no existe muestra un aviso i18n y una acción de "quitar filtros", y ese filtro se trata como inactivo. Toda acción de drill-down es un `<button type="button">` real con `aria-label` i18n que incluye el dato real (categoría/cuenta + importe + periodo); los gráficos de `recharts` se exponen como `role="img"` + `aria-label` i18n y **nunca** son la única vía a una acción. Los agregados compuestos (patrimonio neto, ratio de ahorro, ahorro neto, total del presupuesto) **no** son clicables: no se crea una acción sin resultado real.
11. **Rate limit compartido y rutas legacy (convención 11-A0):** todo limitador nuevo usa `src/lib/services/rate-limit.ts` (interfaz `RateLimitStore` enchufable: hoy Turso/libSQL); un `Map` en memoria **nunca** es la autoridad (solo *fallback* degradado). El identificador del cubeto es el **hash SHA-256 de la key** (`key:<hash>`), nunca la key cruda, y el **mismo scope** lo usan v1 y legacy. Las rutas deprecadas responden `Deprecation: true` + `Sunset` + `Link … rel="successor-version"`, normalizan sus errores al shape v1 **sin cambiar su shape de éxito**, y su fecha de retiro se prorroga si el sucesor aún no existe.
12. **Capa de servicios (convención 12 — Fase 1):** la lógica de negocio vive en `src/lib/services/`; los route handlers de `src/app/api/**` son **adaptadores delgados** (auth + permiso + parseo del transporte + status + forma del body). Dos familias: (a) **servicios con BD** (`db` + scoping por `userId`), que devuelven la unión discriminada `{ ok: true, … } | { ok: false, code: <snake_case>, message }`; (b) **módulos puros** (cero React / Next / Prisma) para las reglas que cliente y servidor comparten — hoy `src/lib/finzen/alerts.ts` (motor de las 5 reglas) y `src/lib/services/double-entry.ts`. El motor de alertas tiene **una sola implementación**: el cliente (`src/hooks/use-alerts.ts`) y el servidor (`src/lib/services/alerts-service.ts`) la consumen; la ruta legacy **proyecta** el resultado a su shape histórico (`{ severity, message }`, 2 tipos) **sin cambiarlo**. Toda extracción a un servicio es **preservadora de comportamiento**, salvo corrección explícita documentada en esta spec.
13. **SDD formal (convención 13 — Fase 2):** la documentación del sistema tiene **tres capas y ninguna repite un payload**:
    - **`skills.md`** = **catálogo vivo**: una entrada por capacidad invocable con los campos obligatorios **Descripción · Ubicación · Entrada · Salida · Notas · Errores · Estado MCP · Verificación · Spec**.
    - **`docs/specs/<feature>.md`** = **la spec de la feature**: por qué existe, contrato de entrada/salida, errores, doble entrada, reglas de dominio, i18n/a11y y verificación (plantilla: `docs/specs/_template.md`).
    - **`SDD.md`** = **el sistema**: contratos v1 (§2), MCP (§3), modelo de datos (§4), convenciones (§5), roadmap (§6) y el **§8 = índice de specs** (enlaces, sin reescribir contratos).

    Reglas: (a) un payload de wire vive en **un** sitio (la spec lo referencia; `skills.md` resume + enlaza); (b) toda capacidad nueva nace **documentada** (`skills.md` + spec) **antes** de codificarse; (c) el catálogo es **verificable por tests** (reglas R1–R10 en `skills.md` §7), no por una frase; (d) los tipos de la frontera cliente↔servidor se **derivan** de `prisma/schema.prisma` (`src/types/db.ts`) — nunca se escriben a mano.
14. **Servidor MCP (convención 14 — Fase 3):** las capacidades de `src/lib/services/` se exponen como **tools MCP** sin duplicar la lógica de negocio:
    - **Ruta fuera de `/api/v1/**`** ⇒ el contrato v1 (y su lock) **no** se toca; **runtime Node** (Prisma + libSQL no corren en Edge).
    - **Transporte *stateless*:** `POST` solamente (`GET`/`DELETE` → **405**, porque un SSE abierto pinnearía la lambda); sin `Mcp-Session-Id` ⇒ sin estado entre lambdas ni almacén de sesiones.
    - **Un solo vocabulario de errores:** transporte → status HTTP + envelope JSON-RPC con `data.error` snake_case; tool → `isError: true` + `"<código>: <mensaje del servicio>"` (los `code` del servicio, **verbatim**) ⇒ MCP y REST hablan el mismo idioma.
    - **`try/catch` obligatorio** en el dispatcher: el SDK devuelve al agente el **mensaje crudo** de una excepción (SQL, stack) si no se intercepta ⇒ `internal_error` **saneado** (sin stack, sin SQL, sin ruta de fichero).
    - **`outputSchema` estricto** (`additionalProperties: false`): el tipo del resultado se deriva del schema (error de `tsc` si no) ⇒ un `structuredContent` con una clave de más revienta al cliente.
    - **Nombre de la tool = nombre de la skill** (sin alias) y `description` **verbatim** del catálogo ⇒ biyección verificable por test (regla **R11**).
    - **Rate limit propio:** cubeto `mcp:<sha256(key)>` en el **mismo** limitador compartido, con `failMode: 'strict'` **fijo** (en serverless, degradar a memoria haría el límite inútil). El cubeto REST (`key:<sha256>`) **no** se toca.
    - **Fuera de superficie:** las rutas legacy `/api/agent/*`, `POST /api/undo` (recibo HMAC, interno) y `POST /api/restore` (preserva ids del cliente ⇒ un agente podría reclamar ids ajenos).
    - **Sin `any` nuevo** (techo de R7) y sin secretos ni datos personales en los logs.
15. **Hardening de referencias y de ciclo de vida de BD (convención 15 — Incremento B, aprobado 14-dic-2026, spec: `docs/specs/security-hardening.md`):**
    - **Propiedad de referencias:** toda escritura valida sus referencias antes de escribir — una cuenta real referenciada debe ser del `userId`; una categoría, propia o **global de sistema** (`userId: null` **Y** `isSystem: true`; una `isSystem: true` privada de otro usuario **no autoriza**). Cero escrituras en todo camino de error; un lote inválido no deja escritura parcial.
    - **Proyecciones scoped:** toda lectura de `Account`/`Category` usada para proyectar una respuesta lleva `userId` en el `where`.
    - **`ensureDb()` en toda ruta que toque Prisma** (infra del adaptador); el health check solo marca la instancia inicializada si la verificación pasó; en producción no se autocrea usuario ni demo key (sin revocar keys existentes).
    - **Borrados compuestos atómicos:** un borrado que toca varias tablas (p. ej. `DELETE /api/me`) corre en una transacción de Prisma vía servicio; éxito solo tras commit; fallo ⇒ cero cambios.
    - **Dependencias:** actualización **selectiva** guiada por la matriz vigente (`docs/dependency-audit-2026-12-14.md`), nunca big bang, nunca `bun audit fix` como política; cada bump pasa por `bun run verify`. Los avisos no abordables quedan visibles en la matriz con su superficie y su vía de corrección.
16. **Design system, i18n y estados honestos (convención 16 — Incremento A, spec `docs/specs/design-system-i18n.md`):**
    - **Carga:** `hasLoaded` distingue éxito vacío de fallo; `loadError='load_failed'` nunca contiene texto crudo. Fallo inicial ⇒ mensaje + reintento; fallo de refresco ⇒ datos previos intactos + aviso no destructivo.
    - **Preferencias:** idioma/moneda se escriben con `updatePreferences`; el cambio local se confirma tras éxito o se revierte. Ajustes, sidebar y móvil comparten el mismo camino; tema sigue en `next-themes`.
    - **Formularios y a11y:** gasto exige categoría; tarjeta de crédito con balance 0 sigue seleccionable; labels asociados; `<html lang>` sigue al locale; cierre de overlays localizado; targets interactivos señalados ≥44 px y selectores de estado con `aria-pressed`.
    - **Sin rediseño:** tokens, dark mode, skeletons, empty states reales, reduced motion, deep links, v1/MCP y primitivas se conservan salvo integración explícita.
17. **Piloto Telegram (convención 17 — Incremento C ✅ 20-dic-2026, spec `docs/specs/telegram-agent.md`):**
    - **Canal cerrado:** solo **Telegram DM** con **allowlist** del dueño (sin WhatsApp); vínculo por **código de un solo uso** — solo hash SHA-256, TTL 10 min, revocable; **solo texto** (≤ 500 chars), **una operación por mensaje**, monedas **DOP/USD**; prohibidos fotos/audio, transferencias, borrados, ediciones, cuentas y consultas.
    - **Runtime LLM:** endpoint **OpenAI-compatible** por **server env** (`LLM_BASE_URL`/`LLM_MODEL`/`LLM_API_KEY`), `fetch` + `zod`, **cero dependencias nuevas**; máx. **3 rondas / 12 s**; solo 3 tools **read-only** (`list_accounts`, `list_categories`, `propose_transaction_draft` — esta última no escribe); **tool desconocida o de escritura prohibida**; el **prompt se trata como datos**; `unknown` sin reintento ciego.
    - **Borrador ≠ escritura:** `DraftProposal` estricto (`direction`/`amount`/`currency`/`accountId`/`category existing|create`/`occurredOn`/`description`), **validación determinista** — el texto del modelo nunca es confianza — y **sin confidence inventada**. El preview **no crea** `Transaction` ni `Category`.
    - **Confirmación atómica:** una transacción de Prisma — reclamo **condicional** del draft, referencias resueltas con el **client tx**, creación de la **única** `Transaction` (real ↔ `x_<categoryId>`) y marcado final de draft/update; **rollback completo si falla** (cero escrituras en el camino de error); **dedup** por `update_id`/`callbackId`; **concurrentes no duplican**.
    - **Executor compartido:** extensiones **aditivas** (`client`/`metadata`/`resolved`) en `recordExpenseForUser`/`recordIncomeForUser`/`recordTransactionForUser` con **defaults byte-idénticos** para v1 (`tags`/`importSource` = `api_v1`); Telegram escribe `telegram`; **no se toca** `src/app/api/v1/**`, `src/app/api/agent/**`, `src/lib/mcp/**` ni la auth v1.
    - **Webhook endurecido:** secreto con `timingSafeEqual`, body ≤ **16 KiB**, texto ≤ **500**, cubeto **`telegram:<sha256>`** 30/min con `failMode: 'strict'` fijo (503 si el almacén compartido falla; nunca memoria) y **enabled false ⇒ `200 ignored`**. Errores snake_case en la spec §4; **sin metadata sensible** en respuestas ni logs.
    - **Modelos:** 4 aditivos (§4.1 — 13 modelos vigentes) con retención draft 15 min/7 días, updates 30 días y link codes 24 h; la migración es un script con dry-run/apply/verify/rollback + `--allow-production`, **aún no ejecutado contra Turso**.

## 6. Roadmap de Migración (SDD → Servicios → MCP → Multiagentes)

| Fase | Objetivo | Criterios de salida |
|---|---|---|
| **0 — Consolidación** | Deprecar `/api/agent/*` (o redirigir a v1) · rate limit sobre almacén compartido · limpiar dependencias muertas (`z-ai-web-dev-sdk`) · Vitest para `lib/finzen/` (finance, currency, date-utils — funciones puras) — **la parte de Vitest se adelanta a 10-U4**; quedan pendientes la deprecación de `/api/agent/*`, el rate limit compartido y la limpieza de `z-ai-web-dev-sdk` | Triple verificación ✓ · tests de dominio ✓ · E2E curl v1 ✓ · **Estado (16-nov-2026):** Vitest adelantado a 10-U4 ✓ · rate limit compartido **implementado y verificado en producción** (`RateLimitBucket` creada en Turso + control: 60×200 → 61ª 429, legacy con el mismo cubeto, `hits=62` en la tabla ⇒ compartido entre lambdas) ✓ · `/api/agent/*` **deprecadas** (normalizadas, con rate limit compartido y headers; no se borran) · auditoría de dependencias: `@radix-ui/react-progress` y `@types/bcryptjs` eliminados; `zod` **se conserva** (reservada al bloque de agentes) |
| **1 — Capa de servicios** | Extraer la lógica de `src/app/api/**` a `src/lib/services/` (transactions, accounts, budgets, alerts); los routes quedan como adaptadores delgados | Contratos v1 intactos (E2E existentes como red de seguridad) · cobertura de servicios · **Estado (29-nov-2026):** servicios nuevos `transactions-service` / `analytics-service` / `alerts-service` + motor puro `src/lib/finzen/alerts.ts`; sucesores v1 `net-worth`, `budget-progress`, `alerts`, `categories`; motor de alertas unificado (5 reglas, cliente + servidor, proyección legacy sin cambio de shape); legacy `/api/agent/summary` corregido (baseCurrency + equity + `month` + periodo del presupuesto) con shape intacto; `LEGACY_SUCCESSOR.categories = ['/api/v1/categories']`; `Sunset` **sin prórroga**; retiro físico de las legacy **posterior** al `Sunset` |
| **2 — SDD formal** | Specs por feature · `skills.md` como catálogo vivo · tipos compartidos generados (fin del drift store↔Prisma) | Toda capacidad nueva nace documentada en `skills.md` antes de codificarse · **Estado (01-dic-2026):** ✅ **implementada y verificada** — *spec primero* (Paso 0: convención 13 + §8 índice de specs + formato del catálogo de 9 campos + 3 skills nuevas `list_accounts` / `update_transaction` / `delete_transaction`); guards canónicos en `src/lib/finzen/domain.ts` (las copias prohibidas); tipos **derivados** del cliente de Prisma (`src/types/db.ts` + `src/types/db.assert.ts`, 0 deps, 0 ficheros generados que puedan quedar obsoletos) y store normalizado (`src/lib/finzen/dto-normalize.ts`); snapshots de undo derivados con `Pick<Dto, …>` (hash HMAC intacto); **9 specs** en `docs/specs/`; `skills.md` migrado al formato de 9 campos (46 entradas) y **10 reglas verificables (R1–R10) por test** (`tests/skills-catalog.test.ts`, `tests/doc-paths.test.ts`, `tests/specs.test.ts`, `tests/no-any-regression.test.ts`); orquesta y catálogo sincronizados con el catálogo. **Fuera de alcance:** bugs latentes del contrato v1 (exigen v2), MCP (Fase 3) y CI |
| **3 — Servidor MCP** | Tools MCP sobre `src/lib/services/` con `@modelcontextprotocol/sdk`, auth por `ApiKey`, transporte HTTP | E2E MCP con API key real · rate limit compartido operativo · **Estado (03-dic-2026):** ✅ **cerrada** — *spec primero* (Paso 0: spec `docs/specs/mcp-server.md` + §3 diseño final + convención 14 + estado `🚀 expuesta` en el catálogo + regla R11 + `agents/orchestrator.md` como *system prompt* del servidor) + **Pasos 1–5** (14 tools registradas · auth por `ApiKey` + cubeto `mcp:` · ruta `POST /api/mcp` *stateless* · tests unitarios + integración · `stdio` local · E2E con API key real) + **revisor APRUEBA** (0 bloqueantes; los 6 avisos se resolvieron antes de cerrar: límites del transporte, estado de la spec, log saneado, conteo del E2E, cubeto por petición y desviación *one-shot* documentada) · `bun run verify` exit 0 (**463 tests / 37 ficheros**) · E2E MCP **24/24** · regresión v1 **50/50** · **commiteada y desplegada** (cronología 11-A3). **Diseño aprobado el 02-dic-2026 (7 decisiones de Edwin):** **14 tools** (7 read + 7 write, biyección 1:1 con las skills; las 4 helpers `✅ lista` quedan internas) · **1 dep nueva** (`@modelcontextprotocol/sdk`, pin exacto; `zod` ya instalada) · **`POST /api/mcp` *stateless*** (runtime Node, `GET`/`DELETE` → 405, `maxDuration=30`, respuesta JSON con escape hatch SSE) · cubeto **`mcp:<sha256>`, 60/min, `strict` fijo** (REST intacto con `key:<sha256>`) · payload **v1 byte-idéntico** en 11 tools + **3 envelopes nuevos** · **`POST /api/restore` NO** es tool · `list_transactions` = una tool con `direction`. **Fuera de alcance:** Fase 4 (multiagentes), bugs latentes del v1 (exigen v2), `/api/undo`, legacy, CI |
| **B — Hardening de seguridad y dependencias (cerrado 16-dic-2026, secuencia B→A→C)** | Cerrar los hallazgos de la auditoría 13/14-dic-2026 sin tocar contratos: propiedad de referencias (internas + legacy + restore + presupuestos + proyecciones), `ensureDb` en rutas internas con health check honesto y sin autocreación en producción, `DELETE /api/me` atómico vía servicio, y bumps selectivos de dependencias | **ESTADO: ✅ IMPLEMENTADO Y REVISADO (APRUEBA)** · spec `docs/specs/security-hardening.md` vigente + matriz `docs/dependency-audit-2026-12-14.md` · v1/MCP/schema congelados · 0 escrituras en todo camino de error · `bun audit --production`: **72 → 2 high residuales** documentados · `bun run verify`: **531 tests / 42 ficheros** · revisor: 1ª RECHAZA (IDs vacíos + metadatos Category) → correcciones A/B → 2ª **APRUEBA** · **sin commit/push** |
| **A — UI/UX y estados honestos (cerrado 18-dic-2026)** | Preferencias persistentes, errores de carga diferenciados de empty states, corrección de deltas/formularios y accesibilidad sin rediseño | **ESTADO: ✅ IMPLEMENTADO Y REVISADO (APRUEBA)** · spec `docs/specs/design-system-i18n.md` vigente · store `loading/hasLoaded/loadError` verificado · persistencia con éxito/error en Ajustes/sidebar/móvil/paleta · labels/grupos, DocumentLocale, overlays y targets · `bun run verify`: **569 tests / 47 ficheros** · revisor: 1ª RECHAZA (grupos Ajustes) + 2 avisos (paleta/CommandDialog) → correcciones → 2ª APRUEBA · manual navegador/lector pantalla pendiente · **sin commit/push** |
| **C — Agente Telegram (piloto; cerrado 20-dic-2026)** | Registrar gastos/ingresos por texto en Telegram DM con borrador LLM y confirmación humana, reutilizando el executor y el rate limit compartido sin tocar v1/MCP | **ESTADO: ✅ IMPLEMENTADO Y REVISADO (APRUEBA)** · spec `docs/specs/telegram-agent.md` vigente + 3 skills 🧪 · 4 modelos aditivos (13 vigentes) · migración preparada pero **no ejecutada** · C2 executor aditivo · C3/C4/C5/C6/C7/C8 implementados · `bun run verify`: **967 tests / 63 ficheros** · E2E simulado **25/25** · revisor APRUEBA (4 avisos no bloqueantes) · **pendiente del dueño:** migración real, credenciales/bot de prueba, setWebhook y verificación manual §8 |
| **Ola 2 — Auth hardening, sitio público y onboarding (spec-first 22-dic-2026)** | Endurecer la autenticación para SaaS comercial (registro validado con consentimiento, rate limit de auth, recuperación/cambio de contraseña, OAuth Google, permiso `read` en los 4 GET v1) · superficie pública (landing Free/Pro/Family, demo sin login, legales, SEO) · onboarding de 3 pasos y gestión de perfil | **ESTADO: ✅ CERRADA 31-dic-2026** — spec-first 22-dic (3 specs: `docs/specs/auth-hardening.md`, `docs/specs/public-site.md`, `docs/specs/onboarding-profile.md`) · implementación 23-dic→24-dic (commits `91234d6`, `0a3b89b`, `73d2d9f`, `39c7217`): auth hardening + landing + onboarding + reset password + OAuth Google + Sentry + perfil + demo sin login + legales · detalle en §6.1 "Ola 2" · PostHog diferido por decisión del dueño (Q4) · `agents/orchestrator.md` **sin cambios** (biyección R11 14↔14 preservada) |
| **4 — Multiagentes** | Roles definidos en `agent.md` (arquitecto, implementador, verificador, ops) operando con skills + MCP | Un flujo completo ejecutado por agentes con verificación automática |

- Cada fase cierra con: triple verificación ✓ + tests de la fase + `MEMORY.md` actualizado + entrada en `worklog.md`.
- Ninguna fase rompe el contrato v1 existente.

## 6.1 Roadmap de Olas (Producto Comercial)

Roadmap de 4 olas para llevar Shikin de MVP a producto comercial. Cada ola es acumulativa y tiene un objetivo claro.

### Ola 1 — Quitar fricción y deuda de marca (1–2 días, alto ROI)

**Objetivo:** Corregir bugs visibles y deuda técnica antes de abrir a usuarios reales.

**Tareas:**
- [x] Corregir `x_undefined` en transacciones (categoría no resuelta) *(T1.1, 24-dic-2026)*
- [x] Moneda en importación CSV (respetar moneda del archivo, no forzar DOP) *(T1.2, 24-dic-2026)*
- [x] Dedup por FITID en OFX (evitar transacciones duplicadas) *(T1.3, 24-dic-2026)*
- [x] BOM + sanitización en export CSV (compatibilidad Excel) *(T1.4, ya estaba)*
- [x] Regex en `date-utils.ts` (mejorar parsing de fechas) *(T1.5, ya estaba)*
- [x] Moneda por defecto = `baseCurrency` del usuario (no hardcodear DOP) *(T1.6, ya estaba)*
- [x] Prefijos `shikin-*` en clases CSS (reemplazar `finzen-*`) *(verificado 31-dic-2026: 0 clases `finzen-*` en CSS/TSX; los identifiers internos `finzen-store`/`src/lib/finzen/`/`FINZEN_*` conservan el nombre viejo por decisión del dueño — MEMORY.md §1)*
- [x] Quitar "Turso + Auth" del footer (texto de debug) *(verificado 31-dic-2026: no existe)*
- [x] Borrar `/api/route.ts` (ruta de debug no usada) *(verificado 31-dic-2026: no existe)*
- [x] Agregar cabeceras de seguridad en `next.config.ts` (CSP, X-Frame-Options, etc.) *(HSTS, X-Frame-Options DENY, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, CSP)*
- [x] `manifest.ts` (PWA) *(existe)*
- [x] Workflow de GitHub Actions con `bun run verify` *(`.github/workflows/ci.yml`)*

**Estado:** ✅ **OLA 1 CERRADA (24-dic-2026, commit `39c7217`)** — T1.1–T1.6
implementadas en el commit; el resto verificado presente/ausente el
31-dic-2026 al hacer el cierre documental. `bun run verify` EXIT 0.

---

### Ola 2 — Listo para usuarios reales (1–2 semanas)

**Objetivo:** Landing page pública, autenticación robusta, onboarding y páginas legales para abrir registro público.

**Tareas:**
- [x] Landing page pública (`/`) — **COMPLETADO** (24-dic-2026, commit `73d2d9f`)
- [x] Reset de contraseña real por email — **COMPLETADO** (23-dic-2026, commit `0a3b89b`)
- [x] Verificación de email (flujo forgot/reset) — **COMPLETADO** (23-dic-2026)
- [x] Google OAuth — **COMPLETADO** (23-dic-2026)
- [x] Rate limit en login/registro/invalid keys — **COMPLETADO** (23-dic-2026, Paso 2)
- [x] Validación estricta en rutas internas (zod) — **COMPLETADO** (23-dic-2026, Paso 2)
- [x] Permiso `read` en los 4 GET `/api/v1/*` — **COMPLETADO** (23-dic-2026, Paso 2)
- [x] Sentry (observabilidad) — **COMPLETADO** (T2.1, 24-dic-2026, commit `39c7217`): `src/lib/observability/` (init + scrubber de eventos), `instrumentation.ts` + `instrumentation-client.ts`, bridge en `error-report.ts` (`registerErrorBridge`); **solo se activa con `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN`** — sin DSN es no-op exacto (tests `sentry.test.ts` + `scrub.test.ts`). **PostHog diferido por decisión del dueño (Q4: Sentry solo)** — reactivar cuando haya más de 5 usuarios reales
- [x] Onboarding de 3 pasos — **COMPLETADO** (24-dic-2026, commit `73d2d9f`)
- [x] Editar perfil/contraseña en Ajustes — **COMPLETADO** (T2.2, 24-dic-2026, commit `39c7217`): nombre editable + cambio de contraseña vía `POST /api/auth/change-password` (rate limit `password-change:`); tests `settings-profile-contract.test.ts` + `session-name-freshness.test.ts`
- [x] Demo en vivo sin login (o cuenta demo read-only) — **COMPLETADO** (T2.3, 24-dic-2026, commit `39c7217`; Q3 opción A del dueño: fixtures EN CLIENTE, escrituras bloqueadas con `assertNotDemoMode`, cero servidor); CTA "Ver demo" en la landing
- [x] Páginas `/privacy`, `/terms`, `/support` — **COMPLETADO** (T2.4, 24-dic-2026, commits `39c7217` + `c5a7afd`): contenido bilingüe es/en real (i18n `legal.*`), correcciones de exactitud vs el stack real (Vercel/Turso/Resend/Google), sin promesas de facturación (no hay pasarela)

**Estado:** ✅ **OLA 2 CERRADA (31-dic-2026)** — 23-dic/24-dic-2026 en los
commits `91234d6`, `0a3b89b`, `73d2d9f` y `39c7217`; cierre documental el
31-dic-2026. Todos los items hechos; **PostHog diferido por decisión** (no
bloquea el cierre). `bun run verify` EXIT 0 (1382/1382 tests, 91 ficheros).
**Shikin está lista para abrir registro público.**

---

### Ola 3 — Confianza financiera y diferenciación Pro (2–4 semanas)

**Objetivo:** Funcionalidades que diferencian de la competencia y aumentan el valor percibido.

**Tareas:**
- [x] FX en vivo con caché + tasa guardada por transacción *(F1, 26-dic-2026)*
- [x] Moneda en `BudgetItem` (presupuestos multi-moneda) *(F2, 27-dic-2026)*
- [x] Saldos reconciliables o derivados del ledger *(F3, 28-dic-2026)*
- [x] Paginación real (>1,000 movimientos) *(F4, 29-dic-2026)*
- [x] Recurrentes/suscripciones (transacciones automáticas) *(F6, 30-dic-2026)*
- [x] Gráfica interactiva de patrimonio neto *(F5, 30-dic-2026)*
- [x] Presupuestos multi-mes *(F2/F7, 27-dic-2026)*

**Estado:** ✅ **OLA 3 COMPLETADA (Fases 0–7)** — la base spec-first +
schema + migración (Fase 0, 26-dic-2026: 5 specs, 17 modelos, migración
`scripts/migrate-ola3.ts` **ejecutada contra Turso**) y las **7 features
implementadas** una a una, cada una con su harness verde y contrato v1
intacto (detalle por fase en `MEMORY.md` §4):
**F1** FX en vivo (`fx-service.ts` + `Transaction.fxRateUsd`) · **F2**
presupuestos multi-moneda + multi-mes · **F3** reconciliación
(`Account.openingBalance` + balance derivado) · **F4** paginación real ·
**F5** gráfica de patrimonio neto · **F6** recurrentes/suscripciones
(`recurring-service.ts` + motor perezoso idempotente + vista `recurring`).
El contrato v1 **no se tocó** en ninguna fase (Nota Ola 3 de
`docs/specs/api-v1.md` §1). **Fase 7 (integración + E2E) completada
31-dic-2026**: harness final verde (1382/1382 tests, 91 ficheros),
documentación actualizada (`MEMORY.md`, `worklog.md`, `SDD.md`), R11
(14↔14) intacto. **Ola 3 CERRADA.** (La **Vía 1** posterior —extensión MCP
sin tocar el contrato v1— amplió la biyección R11 a **16↔16** con
`record_transfer` + `get_fx_rates`; el estado actual vive en §3.1.)

---

### Ola 4 — Monetización y crecimiento (2–4 semanas)

**Objetivo:** Integrar billing y funcionalidades de crecimiento para generar ingresos.

**Tareas:**
- [ ] Integración de billing (Stripe/LemonSqueezy) con planes Free/Pro/Hogar
- [ ] Cuotas por plan (límites de transacciones, cuentas, etc.)
- [ ] Telegram multi-usuario con `max_tokens` y cuota por plan
- [ ] Hogares compartidos (múltiples usuarios por cuenta)
- [ ] Resúmenes semanales automáticos por email/Telegram

**Estado:** 🚧 **PENDIENTE** (no iniciado)

---

**Notas:**
- Las olas son acumulativas: cada ola asume que la anterior está completa o al menos estable.
- Ola 1 es prerequisito para abrir registro público (sin bugs visibles).
- Ola 2 es prerequisito para monetización (usuarios reales + onboarding).
- Ola 3 y 4 son opcionales pero aumentan el valor comercial del producto.

## 7. Riesgos y Deuda Vigilados (detalle en `MEMORY.md` §5)

1. ~~**Cero tests automatizados.**~~ **PARCIALMENTE RESUELTO (10-U4, 15-nov-2026):** Vitest sobre Node con `bun run test` integrado en `bun run verify` (lint + typecheck + test + build). Suites: P0 (recibo HMAC + `undo-service`), P1 (dominio puro: `category-color`, `views`, `currency`, `finance`, `export`, `transaction-filters`), P2 (paridad es/en con placeholders + contrato de error v1 `{ success: false, error: <snake_case> }`), P3 (servicios contra un SQLite temporal, opcional). **Pendiente:** E2E end-to-end (Playwright) y cobertura con umbral.
2. **FX estáticas** — la tool `convert_currency` exige proveedor externo con caché.
3. ~~**Rate limit en memoria**~~ **RESUELTO (Fase 0, 16-nov-2026):** limitador compartido sobre Turso implementado, probado y **verificado en producción** (tabla `RateLimitBucket` creada y controlada: 60×200 → 61ª 429 con `Retry-After`/`X-RateLimit-*`, la legacy recibe 429 con el mismo cubeto y la tabla registra `hits=62` ⇒ el contador es compartido entre lambdas). **La Fase 3 (MCP) deja de estar bloqueada por este punto.**
4. **Secreto NextAuth en historial de git** — rotar en Vercel si aún coincide.
5. **Dualidad `/api/v1` vs `/api/agent`** — **RESUELTO en Fase 0 (deprecación)**; **Fase 1 (29-nov-2026) cierra los sucesores**: `netWorth` → `/api/v1/net-worth`, `budgetProgress` → `/api/v1/budget-progress`, `alerts` → `/api/v1/alerts`, `categories` → `/api/v1/categories` (las 4 legacy ya anuncian `Link` a su sucesor; `summary` anuncia 4 sucesores). **Pendiente:** el **retiro físico** de las legacy, que es **posterior** al `Sunset` (`Sun, 14 Feb 2027 00:00:00 GMT`, sin prórroga porque los sucesores existen).
6. **Drift de tipos store↔Prisma** — ~~asignación `any` en `loadData`~~ **RESUELTO (Fase 2, 01-dic-2026):** los tipos se **derivan** del cliente de Prisma (`src/types/db.ts` → `Prisma.XGetPayload` + `Jsonify`) en vez de *generar* un fichero propio: el drift deja de ser posible por construcción y el único caso residual (schema editado sin `bun run db:generate`) lo detectan el test **R8/T-DMMF** y la **lista de claves** comparada en `src/lib/services/__tests__/db-types.db.test.ts` (compile-time) y **R9** (runtime: claves de la ruta interna == `keyof` del DTO). Las aserciones de `src/types/db.assert.ts` cubren un **DTO escrito a mano** que diverja del **conjunto de claves** (un cambio de **tipo** o de **nullabilidad** de una clave existente **no** las activa, y mientras los DTOs se deriven son tautológicas: límite declarado, no fallo silencioso). La frontera pasa a ser **derivada**, no *mantenida a mano*; `loadData` valida `currency`/`type` con los guards canónicos (`src/lib/finzen/domain.ts`) en vez de castear a ciegas.
7. **DELETE de cuentas sin verificar referencias** — ~~deja transacciones huérfanas~~ **RESUELTO (8.2, 22-oct-2026)**: guard en el servicio compartido `accounts-service.ts`; las rutas v1 e interna `/api/accounts/:id` rechazan con `409 account_has_transactions` cuando la cuenta tiene transacciones.
8. **Referencias cross-tenant (internas/legacy/restore/presupuestos) y ciclo de vida de BD** — **RESUELTO en el Incremento B (16-dic-2026):** las referencias se validan contra el `userId` (categoría global = `userId: null` **Y** `isSystem: true`), `ensureDb` protege también a las rutas internas, el health check solo marca inicializada si pasó y en producción no se autocrea usuario/demo key. **Pendiente:** auditar los datos históricos con `scripts/audit-cross-tenant-references.ts` antes de cualquier remediación aprobada. Contratos y estado exactos: `docs/specs/security-hardening.md` §6.
9. **Dependencias vulnerables** — **PARCIALMENTE RESUELTO (Incremento B, 16-dic-2026):** 72 avisos → **2 high residuales** (`deepmerge-ts` y ReDoS de `effect`, bajo pin exacto de `@prisma/config`; Prisma 7.x/upstream es decisión posterior). Matriz, versiones efectivas y criterios: `docs/dependency-audit-2026-12-14.md`.

## 8. Índice de Specs (Fase 2)

> **Qué es una spec:** la documentación canónica de **una feature** — por qué
> existe, contratos de entrada/salida, errores, doble entrada, reglas de
> dominio, i18n/a11y y verificación. Plantilla: `docs/specs/_template.md`.
> Este §8 es **solo el índice**: los contratos viven en su spec (o en
> `skills.md` para la capacidad), **nunca se reescriben aquí** (una verdad por
> hecho — ver §5 convención 13).

### 8.1 Primera tanda (Fase 2 — 9 specs)

> **Actualizado 01-dic-2026.** La columna «Skills cubiertas» refleja lo que
> declara cada spec en su §9 (la spec manda; este §8 es **solo el índice**).

| Spec | Feature | Skills cubiertas | Contratos v1 relacionados |
|---|---|---|---|
| `docs/specs/api-v1.md` | API pública v1 (11 rutas) | `record_expense`, `record_income`, `update_transaction`, `delete_transaction`, `list_transactions`, `get_financial_summary`, `get_net_worth`, `budget_progress`, `alerts`, `list_categories`, `create_account`, `update_account`, `delete_account`, `list_accounts` | §2 completo (auth, rate limit) · la spec §4 detaila los **21 códigos reales** y §4.2 el **lock de 9** |
| `docs/specs/legacy-deprecation.md` | Rutas legacy `/api/agent/*` + su deprecación | `get_financial_summary` (legacy), `list_transactions` (legacy) + sus sucesores v1 | §2 "Rutas legacy" |
| `docs/specs/services.md` | Capa de servicios (`src/lib/services/`) | transversal (toda skill §1–§3 con `Ubicación Backend: src/lib/services/…`) | §5 convención 12 |
| `docs/specs/alerts.md` | Motor de las 5 reglas de alerta | `alerts`, `shared_alerts_engine`, `budget_progress`, `get_financial_summary` | §2 `GET /api/v1/alerts` |
| `docs/specs/double-entry.md` | Guard real↔virtual y efecto en el patrimonio | transversal (`record_expense`, `record_income`, `update_transaction`, `delete_transaction` + el `POST` legacy) | §1 "Modelo Contable" |
| `docs/specs/undo.md` | Undo con recibo HMAC (UI interna) | `destructive_undo`, `delete_transaction`, `delete_account` | — (interno, no v1) |
| `docs/specs/budgets.md` | Presupuestos y sus partidas | `budget_progress`, `add_budget_item`, `update_budget_item`, `delete_budget_item`, `alerts` | §2 `GET /api/v1/budget-progress` |
| `docs/specs/accounts-categories.md` | CRUD de cuentas y de categorías | `create_account`, `update_account`, `delete_account`, `list_accounts`, `list_categories`, `normalize_category_color`, `resolve_category`, `resolve_account` | §2 cuentas |
| `docs/specs/client-data-model.md` | Frontera cliente↔servidor (DTOs derivados) | transversal (`list_transactions`, `list_accounts`, `list_categories`, `budget_progress`, `add_budget_item`, `update_budget_item`, `delete_budget_item`, `destructive_undo`) | §1 "Estado en cliente" |

### 8.2 Segunda tanda (pendientes — visibles, no silenciosas)

`docs/specs/drilldown-filters.md` · `docs/specs/navigation-deep-links.md` ·
`docs/specs/ingest.md` (CSV/OFX/OCR/restore) · `docs/specs/rate-limit.md`.

> `docs/specs/design-system-i18n.md` está implementada y revisada (índice §8.5).
> El piloto Telegram ya tiene su implementación y su índice vive en §8.6.

### 8.3 Specs de la Fase 3 (servidor MCP)

### 8.3 Specs de la Fase 3 (servidor MCP)

| Spec | Feature | Skills cubiertas | Contratos relacionados |
|---|---|---|---|
| `docs/specs/mcp-server.md` | Servidor MCP: 16 tools, transporte *stateless*, auth, cubeto `mcp:`, errores | las 16 skills expuestas (`list_accounts`, `list_categories`, `list_transactions`, `get_financial_summary`, `get_net_worth`, `budget_progress`, `alerts`, `get_fx_rates`, `record_expense`, `record_income`, `record_transfer`, `update_transaction`, `delete_transaction`, `create_account`, `update_account`, `delete_account`) | §3 (diseño) · §5 convención 14 · los payloads reutilizados viven en `docs/specs/api-v1.md` |

### 8.4 Incremento B (hardening de seguridad y dependencias — aprobado 14-dic-2026)

| Spec | Feature | Skills cubiertas | Contratos v1 relacionados |
|---|---|---|---|
| `docs/specs/security-hardening.md` | Hardening: propiedad de referencias, `ensureDb`/health check, `DELETE /api/me` atómico, dependencias selectivas | transversal: `backup_restore`, `import_csv`, `import_bank_statement`, `add_budget_item`, `update_budget_item`, `delete_budget_item`, `destructive_undo`, `deprecate_endpoint`, `verify_quality`, `shared_rate_limit` | §2 Nota B (legado `400 invalid_transaction` por referencia ajena, proyecciones scoped) · la evidencia de dependencias vive en `docs/dependency-audit-2026-12-14.md` |

### 8.5 Incremento A (UI/UX, i18n y estados honestos)

| Spec | Feature | Skills cubiertas | Contratos relacionados |
|---|---|---|---|
| `docs/specs/design-system-i18n.md` | Preferencias persistentes, estados de carga/error, deltas/formularios, labels, overlay e i18n/a11y | `error_boundary`, `keyboard_shortcuts`, `verify_quality`, `unit_test` | §1 estado cliente · §5 convención 16 · `docs/specs/client-data-model.md` · sin cambios v1/MCP |

### 8.6 Incremento C (piloto Telegram — implementado y revisado)

| Spec | Feature | Skills cubiertas | Contratos relacionados |
|---|---|---|---|
| `docs/specs/telegram-agent.md` | Piloto Telegram: vínculo por código de un solo uso, borrador LLM validado y confirmación atómica vía executor compartido | `telegram_link_connection`, `telegram_transaction_draft`, `telegram_transaction_confirmation` — 🧪 piloto interno, no MCP | ninguno v1/MCP — sesión interna + webhook propio; v1/MCP congelados (§2 Nota C) · convención 17 (§5) · 4 modelos aditivos (§4.1) · migración real y credenciales pendientes del dueño |

### 8.7 Ola 2 (auth hardening, sitio público y onboarding — spec-first 22-dic-2026)

> **Estado:** specs APROBADAS por el dueño (22-dic-2026); **implementación
> pendiente** (Paso 0 = solo documentación). Las specs nacen en `borrador`
> y pasarán a `vigente` al implementarse.

| Spec | Feature | Skills cubiertas | Contratos relacionados |
|---|---|---|---|
| `docs/specs/auth-hardening.md` | Endurecimiento de auth para SaaS: registro validado con consentimiento, `PATCH /api/me` validado, forgot/reset/change de contraseña, rate limit de auth (scopes hasheados), OAuth Google (Apple opcional) y permiso `read` en los 4 GET v1 | `get_financial_summary`, `list_transactions`, `list_accounts` (solo Notas: GET v1 exigen `read`) + `shared_rate_limit` (convención de cubetos) | §2 Nota Ola 2 (**cambio de comportamiento v1 declarado**: keys write-only → `403 forbidden` en los 4 GET; lock de 9 códigos intacto) · §4.3 (`PasswordResetToken`, pendiente de migración) |
| `docs/specs/public-site.md` | Superficie pública: landing (propuesta de valor, capturas reales, tabla Free/Pro/Family, CTAs), demo sin login (Q6 pendiente), legales `/privacy` `/terms` `/support` con contenido real, robots/sitemap | ninguna nueva (features de usuario final); verificación con `verify_quality`, `unit_test`, `error_boundary` | ninguno v1/MCP — páginas estáticas/SSG · política «sin placeholders» (AGENTS.md §5/§7) |
| `docs/specs/onboarding-profile.md` | Onboarding de 3 pasos (moneda base → primera cuenta → primer gasto/presupuesto) con disparador determinista y «saltar» persistente (flag de UI en localStorage, no financiero); gestión de perfil (nombre editable, email solo-lectura, moneda base) y seguridad (cambiar contraseña, cerrar sesión, `sessionVersion` opcional) | ninguna nueva; verificación con `verify_quality`, `unit_test`, `error_boundary` | `PATCH /api/me` validado (spec de auth-hardening) · doble entrada intacta (el primer gasto usa el flujo normal) |

### 8.8 Ola 3 (confianza financiera y diferenciación Pro — spec-first 26-dic-2026)

> **Estado:** specs APROBADAS por el dueño en el plan de la Ola 3; **Fase 0
> (specs + schema + migración) completada el 26-dic-2026**; las features
> siguen pendientes de implementación (los pasos 1+ de cada spec). Las specs
> nacen en `borrador` y pasarán a `vigente` al implementarse.

| Spec | Feature | Skills cubiertas | Contratos relacionados |
|---|---|---|---|
| `docs/specs/fx-rates.md` | FX en vivo con caché en BD (`FxRateSnapshot`) + tasa guardada por transacción (`Transaction.fxRateUsd`); lectura best-effort (proveedor → caché → estático) | `get_fx_rates` (nueva), `convert_currency` (tasas en vivo; Estado MCP `✅ lista`) | ninguno v1/MCP — ruta interna propuesta; conversión pura aditiva (`rates?`) · §4.4 · deuda §7.2 se cierra al implementarse |
| `docs/specs/reconciliation.md` | Saldos reconciliables: `Account.openingBalance` + balance derivado del ledger vs `currentBalance` manual (delta visible; fuente autoritativa = decisión del dueño Q-OLA3-REC-1) | `get_net_worth`, `update_account` (shapes intactos) | ninguno v1/MCP — proyecciones internas aditivas · §4.4 · doble entrada intacta |
| `docs/specs/pagination.md` | Paginación real de transacciones (cursor opaco sobre orden estable, acumulación en el store, tope de página); resuelve el truncado silencioso a 1,000 filas | `list_transactions` (v1 congelada: `limit ≤ 200` sin cursor — Q-OLA3-PAG-1) | ninguno v1/MCP — solo ruta interna + store · cliente-data-model |
| `docs/specs/recurring.md` | Transacciones recurrentes/suscripciones: reglas + motor perezoso idempotente que materializa asientos vía el executor compartido — **`vigente` (F6, 30-dic-2026)** | `recurring_transactions` (`✅ interno`; fuera de la biyección R11 como el piloto Telegram — Q-OLA3-REC-3) | ninguno v1/MCP — CRUD interno + motor (`run-due`) · §4.4 · doble entrada por el executor (+ `recordTransferForUser` aditivo) |
| `docs/specs/net-worth-chart.md` | Gráfica interactiva de patrimonio neto (serie mensual derivada del ledger, accesible, sin modelos nuevos) | `get_net_worth` (shape intacto) | ninguno v1/MCP — cálculo en cliente sobre datos del store · hermanas: fx-rates + reconciliation |

### 8.9 Reglas del índice

1. **Una verdad por hecho:** un payload de wire vive en **un** sitio. Si la spec
   y `skills.md` necesitan el mismo shape, la spec lo referencia y `skills.md`
   resume + enlaza.
2. **Toda spec tiene las 9 secciones** de `docs/specs/_template.md` y
   referencia ≥1 skill existente (verificable por test: regla R6 de
   `skills.md` §7).
3. **Toda skill con campo `Spec:`** apunta a la spec de su feature, o marca
   `*(pendiente)*` — la incompletitud es **visible**, nunca silenciosa.
4. **Índice ≠ contrato:** al cambiar un contrato v1 se actualizan su spec y
   el §2 de este documento; el §8 solo **añade o quita filas**.
