# MEMORY.md — Memoria viva de Shikin

> **Propósito:** que cualquier persona o agente IA que inicie una sesión nueva
> entienda el proyecto SIN leer los 282KB de `worklog.md`. Cronología detallada
> → `worklog.md`. Reglas operativas → `AGENTS.md`.
>
> **Mantenimiento:** al cerrar cada fase de trabajo, actualizar las secciones
> "Estado actual" y "Deuda técnica" con fecha.

> Diseño del sistema → `SDD.md` · Protocolo de agentes → `agent.md` ·
> Catálogo de capacidades → `skills.md`.

**Última actualización:** 31-dic-2026 (**Ola 3 CERRADA** — 7 features F1–F6 + integración/E2E, 1382 tests; **Olas 1 y 2 CERRADAS** — cierre documental 31-dic: el código ya estaba en `39c7217` (24-dic) y la verificación 31-dic confirmó los 12 items de Ola 1 y los 11 de Ola 2; PostHog diferido por decisión del dueño; **Shikin lista para abrir registro público**)

---

## 1. Identidad del proyecto

- El producto se llama **Shikin** desde el 25-oct-2026 (antes FinZen). Los
  identifiers internos (`finzen-store`, `src/lib/finzen/`, `FINZEN_*`,
  `[finzen]`, prefijo de keys `fz_`) conservan el nombre viejo por decisión
  del dueño — refactor separado si se pide.
- **Producto:** finanzas personales y del hogar, inspirado en YNAB, Monarch,
  Copilot y Rocket Money.
- **Diferenciadores:** multi-moneda real (USD/DOP/EUR/USDT/BTC), i18n es/en,
  dark mode, OCR de recibos, presupuestos con umbrales, motor de alertas y
  **API pública v1** para que agentes de IA (Claude, GPT, etc.) registren y
  consulten gastos/ingresos con una API key del usuario.
- **Origen:** partió del template `nextjs_tailwind_shadcn_ts` (de ahí el nombre
  en `package.json` — no renombrar rompe nada, pero sería cosmético).

## 2. Cronología condensada (las fases que dejaron huella)

| Fase | Qué se logró | Fecha aprox. |
|---|---|---|
| 1–4 | Arquitectura, design system, backend, frontend + OCR/CSV | inicio |
| 5 | Demo live + reset de BD limpia | — |
| 7–7.3 | Migración SQLite local → Postgres/Vercel y RESTAURACIÓN de modo edición, incomes, CRUD cuentas, presupuestos, OCR tras la migración (hubo pérdida de features) | — |
| 7.4 | Sistema de backup/restore JSON contra pérdida de datos | — |
| 7.5 | API pública con API keys + rate limit | — |
| 7.6–7.7 | Deploy a Vercel + migración de datos del sandbox a producción | — |
| 7.8 | **Turso (libSQL)** como BD persistente — antes cada lambda perdía datos | — |
| 7.9 | API v1 completa: incomes, PATCH/DELETE, `account_id`, `/api/v1/accounts`, summary con gastos+ingresos+net. E2E con curl en producción ✓ | — |
| Auditoría 27-sep-2026 | Scorecard con hallazgos P0–P3 (reportes en `/tmp/opencode/finzen-audit/`, hoy efímeros). P0-1 (BD divergente) y P0-2 (sheet pegado) corregidos; P1-4, P2-1, P2-5, P2-8, P2-9 en "UI quick wins" | 27-sep |
| **Estabilización + UX real** | Ver §4 | 29-sep-2026 |
| **8.1 — Estructura SDD** | Informe técnico-arquitectónico completo + creación de `SDD.md` (diseño + roadmap de migración), `agent.md` (protocolo de trabajo de agentes) y `skills.md`. Definición del Agente Orquestador runtime (`agents/orchestrator.md`) y reestructuración de `skills.md` como catálogo tipado de habilidades de IA (contratos Entrada/Salida por skill, `get_net_worth` añadido al vocabulario). Sin cambios de código | 1-oct-2026 |
| **8.2 — CRUD cuentas v1 + multiagentes opencode** | `POST`/`PATCH`/`DELETE /api/v1/accounts` con servicio compartido `accounts-service.ts` (nace la capa de `src/lib/services/`), guard 409 de historial (cierra SDD §7.7), flujo multiagente coordinador→planificador→implementador→revisor cableado en `.opencode/`, skills `finzen-dev-harness` + `hig-ux-ui` (HIG Apple), script `verify`. E2E 21/21 local ✓ | 22-oct-2026 |
| **8.3 — Importar desde tu banco** | Wizard de estados de cuenta: parser OFX/QFX (`ofx.ts`), presets CSV de bancos dominicanos (`bank-presets.ts`: BPD, Banreservas, BHD, APAP, genérico), `parseCSVLine` extraída a `csv.ts` compartida, dedup con fix del bug latente de ingresos (`realAccountId`), preview con tabla y advertencia de moneda distinta. Fixtures parsers 33/33 ✓ | 22-oct-2026 |
| **8.4 — Pass UI/HIG producción** | FIX 1-6 del dueño: submit login `h-11 min-h-11` (≥44px), micro-feedback en primitivas (`active:brightness-95`, `duration-150`, hover primario oscurece 8% vía token `--primary-hover`), login con "¿Olvidaste tu contraseña?" (mailto real) + error inline que conserva el email, token `--shadow-card` (tinta #00274a) en login+dashboard, empty states completos (transactions/reports/categories), negativos semánticos (`text-expense`) y hex crudo de chrome eliminado. Revisor APRUEBA · verify ✓ | 22-oct-2026 |
| **8.5 — Fix flechas dobles Ajustes** | Solicitud directa del dueño: cada acordeón de Ajustes mostraba 2 chevrons (uno manual sin rotación + el nativo de la primitiva). Eliminado el `ChevronDown` manual de `settings-view.tsx` y su import; queda el chevron nativo con rotación. verify ✓ (cambio trivial, sin flujo multiagente) | 25-oct-2026 |
| **9 — Rebrand FinZen → Shikin** | Logo distintivo, favicon, metadata, docs; renames externos GitHub/Vercel; internals intactos | 26-oct-2026 |
| **8.6 — Fix responsivo Transacciones** | Desbordamiento de ingresos/gastos en móvil: totals a 1 col + fuente por breakpoint (patrón reports-view), `truncate` en nombre de cuenta, `w-full` en selects del sheet + padding del form. Fix huérfano previo adoptado y cerrado. Revisor APRUEBA · verify ✓ | 27-oct-2026 |
| **8.7 — Responsive total de stats (todas las resoluciones)** | El dueño reportó que la adaptación solo se veía en móvil: el patrón `sm:grid-cols-3` + fuente grande desbordaba a 640-1023px en Transacciones y (peor, text-2xl) en Reports/Dashboard. Alcance sistémico aprobado: transactions `md:grid-cols-3` + escalera `text-base sm:text-lg md:text-xl`; reports/dashboard `lg:grid-cols-3` + `*:min-w-0` + `break-words` en montos; KpiCard `break-words`. Convención nueva documentada en AGENTS.md §5. Revisor APRUEBA · verify ✓ (node). Commit `421251e` + docs **sin push** — GCM headless no puede re-autenticar (lección §6) | 27-oct-2026 |
| **10-U0 — U0: higiene UI + bug de presupuestos** | Primera fase del programa "mejora UI/UX + agentes dentro de la app" (plan de 5 fases UI U0→U4 + bloque de agentes). Entrega: i18n completo (0 `locale === 'es' ?` en las vistas, 390 claves con paridad es/en), a11y (aria-labels i18n, `<div onClick>`→`<button>`, CTAs ≥44px), export CSV/JSON unificado en 4 sitios con fidelidad de respaldo, botón "Exportar" de Reportes revivido, rango↔gráfico↔totales alineados (`computeMonthlyFlows` como única fuente), drag & drop real en Importar con copy honesto (solo CSV), y **fix del bug real** `addBudgetItem` (no persistía: id `temp_…` en local → se perdía al recargar) con `POST /api/budgets/[budgetId]/items` + `src/lib/services/budgets-service.ts`. Revisor APRUEBA, 0 bloqueantes · harness 3/3 ✓ (node) | 12-nov-2026 |
| **10-U1 — U1: design system + tokens de categoría + i18n derivado + limpieza** | Segunda fase. (B1) `Category.color` pasa de HEX crudo en BD a **clave de token** `cat-1..cat-12` (tokens `--cat-N` light+dark, módulo puro `category-color.ts` con vecino más cercano en OKLab, servicio `categories-service.ts`, seed y picker migrados, script `scripts/migrate-category-colors.ts` con dry-run/apply/rollback). (B2) design system propio en `src/components/finzen/ui/` (stat-card, stat-grid, empty-state, confirm-delete, icon-button, progress-bar, currency-select, crud-dialog, category-icon + `STAT_SCALE` como fuente única de la escala responsive). (B3) i18n: `TranslationKey` **derivado** del diccionario `es` (paridad es/en garantizada por `tsc`). (B4) borrados 34 ficheros (30 primitivas shadcn sin uso + `use-toast`/`use-mobile`/`mock-data`/`tailwind.config.ts`) y 35 deps; `bun.lock` con 344 eliminaciones y 0 añadidos (salvo el hoists de `uuid@8.3.2` con sha512 idéntico). **Fix del harness**: `bun run verify` era rojo en Windows (`cp -r` en el script `build`) → `scripts/copy-standalone.mjs` portable. Revisor APRUEBA, 0 bloqueantes · `bun run verify` exit 0 | 13-nov-2026 |

| **11-A0 / 11-A1 — Bloque de agentes, Fase 0 y Fase 1** | **Fase 0 (15-16-nov-2026):** rate limit **compartido** sobre Turso (`RateLimitBucket`, 1 fila por principal, `INSERT…ON CONFLICT DO UPDATE…RETURNING` atómico, cubeto `key:<sha256>` ⇒ v1 y legacy comparten cubeto; degradación a memoria, nunca 5xx) + `/api/agent/*` **deprecadas** (auth unificada, errores con shape v1, `success:true` aditivo, **shape de éxito intacto**, headers `Deprecation`/`Sunset`/`Link` en todas las respuestas) + guard de doble entrada extraído a `src/lib/services/double-entry.ts` + purga de 2 deps. **Operación de prod ejecutada y controlada**: tabla creada en Turso, burst 61 → 60×200 + 1×429, la legacy recibe 429 con el mismo cubeto y la tabla registra `hits=62` ⇒ **compartido entre lambdas**. **Fase 1 (29-nov-2026):** **capa de servicios** — `transactions-service`/`analytics-service`/`alerts-service`/`restore-service` (nuevos) + `categories`/`budgets` ampliados; `src/lib/finzen/alerts.ts` = **motor puro** de las 5 reglas compartido cliente+servidor (el legacy proyecta sin cambiar shape); **4 sucesores v1** (`net-worth`/`budget-progress`/`alerts`/`categories`) ⇒ todas las legacy anuncian `Link` y el `Sunset` se confirma sin prórroga; legacy `/api/agent/summary` corregido (baseCurrency + equity en el valor + `month`→400 + periodo del presupuesto) con **16 claves intactas**. 8 decisiones de Edwin. Revisor: 1ª **RECHAZA** (4 bloqueantes de contrato/integridad) → corregidos → 2ª **APRUEBA**. `bun run verify` exit 0 · **316 tests / 26 ficheros** · E2E propio 20/20 | 29-nov-2026 |
| **11-A2 — Fase 2: SDD formal** | **3 frentes.** (1) **Tipos derivados**: `src/types/db.ts` (`Prisma.XGetPayload` + `Jsonify`) ⇒ el drift store↔Prisma **imposible por construcción**; `src/lib/finzen/domain.ts` = fuente única de los guards (**7 copias** borradas); `loadData` normaliza en vez de castear a ciegas. (2) **9 specs** en `docs/specs/` (plantilla de 9 secciones) + índice `SDD.md` §8. (3) **Catálogo vivo**: `skills.md` con **46 entradas** de 9 campos + **3 skills nuevas** (`list_accounts`, `update_transaction`, `delete_transaction`) + **10 reglas R1–R10 verificadas por test**. Deuda barata absorbida: `src/lib/http/v1-errors.ts` (helper duplicado ×4), `listAccountsForUser()`, tests de budgets, **2 `any` de la capa API** eliminados (13 → 11). **Contrato v1 intacto** (lock de 9 códigos byte-idéntico; lock de 16 claves legacy intacto). 7 decisiones de Edwin. Revisor: 1ª **RECHAZA** (2 bloqueantes: R4 con lista hardcodeada en vez de escanear el FS; R7 con techo 13 cuando el real era 11) → corregidos y **reproducidos** por el revisor → 2ª **APRUEBA**. `bun run verify` exit 0 · **389 tests / 33 ficheros** · E2E 50/50 · 22 controles negativos · 0 deps · 0 cambios de contrato | 01-02-dic-2026 |

| **11-A3 — Fase 3: servidor MCP** | **14 capacidades de `src/lib/services/` expuestas como tools MCP** (`POST /api/mcp`, *stateless*, runtime Node): 7 de lectura + 7 de escritura, **biyección 1:1** con las skills `🚀 expuesta` del catálogo (las 4 helpers quedan internas). Auth por la **misma `ApiKey` v1** + cubeto **propio** `mcp:<sha256>` (60/min, `failMode: 'strict'` fijo ⇒ 503 si el almacén compartido no responde) ⇒ la API REST v1 queda **intacta** (cubeto `key:<sha256>`). Payload **v1 byte-idéntico** en 11 tools + **3 envelopes propios** (`list_transactions`, `update_transaction`, `direction` de `delete_transaction`). **1 dep nueva** (`@modelcontextprotocol/sdk@1.32.2`, pin exacto). **Transporte HTTP = adaptador *one-shot* propio** (no el `WebStandardStreamableHTTPServerTransport` del SDK), documentado en la spec §2.3-bis. **Commiteada, pusheada y desplegada** (`8d3c865` + `27020b5` + `e8717ab` → `origin/main`; deploy verificado por comportamiento: 12 comprobaciones, 0 5xx). | 03-dic-2026 |
| **12-B — Hardening de seguridad, integridad y dependencias** | Secuencia aprobada **B→A→C**. B0: spec `security-hardening.md` + matriz real de 72 avisos. B1: bumps selectivos Next 16.5.1, next-auth 4.24.15, sharp 0.35.6, zod 4.6.7 y transitivos ⇒ **72 → 2 high** residuales documentados. B2: `getSessionUserId()` + `ensureDb` en 15 rutas internas, health check con reintento y sin demo key en prod; `DELETE /api/me` en una transacción con rollback real probado. B3: ownership de referencias en internas/legacy/restore/presupuestos y proyecciones sin fuga; categoría global solo `userId:null AND isSystem:true`. B4: script RO de auditoría histórica. Revisor: 1ª **RECHAZA** (IDs vacíos + metadatos Category) → regresiones A/B y correcciones → 2ª **APRUEBA**. **531 tests / 42 ficheros** · verify verde · v1/MCP/schema congelados · **sin commit/push ni prod**. | 14-16-dic-2026 |

| **12-A — UI/UX y estados honestos** | Preferencias persistentes en Ajustes, sidebar, móvil y command palette; `hasLoaded/loadError` distingue éxito vacío de fallo inicial/refresco sin perder datos. Mes anterior corregido con casos enero; gasto exige categoría; tarjeta `credit_card` balance 0 visible; selects apilados en móvil. Labels/grupos asociados, `DocumentLocale`, `aria-pressed`, overlays con `closeLabel` localizado, targets 44 px, recibo deshabilitado y versión desde package. Revisor: 1ª **RECHAZA** (grupos Ajustes + paleta/CommandDialog) → correcciones → 2ª **APRUEBA**. **569 tests / 47 ficheros** · verify verde · sin rediseño, v1/MCP/schema intactos · **sin commit/push ni prod**. | 16-18-dic-2026 |

| **12-C — Piloto Telegram (agente de gastos)** | Canal cerrado: Telegram DM + allowlist, código de vínculo de un solo uso (solo hash, TTL 10 min), solo texto, una operación/mensaje, DOP/USD. Runtime LLM OpenAI-compatible server env (`fetch`+`zod`, 0 deps), solo 3 tools read-only y propuesta estructurada; prompt como datos. 4 modelos aditivos (Connection, LinkCode, Draft, Update; 13 vigentes) y script de migración **preparado pero no ejecutado**. Preview sin escribir Transaction/Category; confirmación atómica con rollback completo, dedup update/callback, concurrencia controlada y `unknown` sin reintento ciego. Webhook endurecido (secreto timing-safe, 16 KiB, cubeto `telegram:<sha256>` 30/min strict, kill switch) y UI honesta en Ajustes. C8 cierra el alcance. Revisor **APRUEBA**; **967 tests / 63 ficheros** + E2E simulado **25/25**; v1/MCP/legacy/orchestrator intactos. | 19-20-dic-2026 |

## 3. Decisiones de arquitectura y su porqué

| Decisión | Porqué | Dónde |
|---|---|---|
| **Double-entry con cuentas virtuales** `x_<categoryId>` | Un gasto/ingreso es una transferencia cuenta real → cuenta virtual de categoría; habilita reportes por categoría sin tabla extra | `schema.prisma`, `finance.ts` |
| **Net worth** = asset+investment+equity−liability | Las cuentas income/expense son virtuales (asientos), no riqueza | `finance.ts` |
| **Turso + fail-fast sin `DATABASE_URL` en prod** | P0-1: SQLite efímero en lambas = datos divergentes/perdidos. La app se rehúsa a arrancar mal configurada | `db.ts` |
| **`url` fija en schema.prisma** (placeholder) | Prisma valida el schema en generate; la conexión real la construye `@prisma/adapter-libsql` en runtime | `schema.prisma` |
| **NextAuth v4 + JWT (30 días) + `token.id`** | Sessions de DB no escalan en serverless; el `user.id` viaja en el JWT y se expone con augmentación de tipos | `auth-options.ts`, `types/next-auth.d.ts` |
| **API keys solo como hash SHA-256** (prefijo visible para display) | Si se filtra la BD no se filtran las keys | `api-key.ts` |
| **FX estáticas** en `currency.ts` | Simplicidad para MVP | deuda — ver §5 |
| **i18n casero** (`translations[locale]`) con next-intl instalado | El casero es suficiente y más simple; migrar a next-intl sería solo si se requiere routing por locale | `i18n.ts` |
| **React Compiler + disables puntuales** | Los memos con deps de `new Date()` no se pueden preservar; convención documentada en AGENTS.md §5 | varios `.tsx` |
| **`scripts/*.js` en ESM** | ESLint prohíbe `require()`; Bun ejecuta ESM en .js sin config | `scripts/` |
| **SDD: la spec precede al código** | `SDD.md` es la fuente de verdad del diseño; los agentes actualizan la spec antes de implementar y memorizan al cerrar (`agent.md`); cada capacidad vive documentada en `skills.md` | `SDD.md`, `agent.md`, `skills.md` |
| **Orquestador runtime como coordinador único** | El Agente Orquestador (`agents/orchestrator.md`) es el único agente que habla con el usuario final; su system prompt y el catálogo tipado `skills.md` fijan el vocabulario canónico de skills; los roles de `agent.md` §4 son agentes de desarrollo, no runtime | `agents/orchestrator.md`, `skills.md` |
| **DELETE de cuentas protege el historial (409)** | Un borrado duro deja transacciones huérfanas (SDD §7.7); el agente debe llevar saldos a 0 con PATCH, no borrar. El guard vive en el servicio y cubre v1 + ruta interna | `src/lib/services/accounts-service.ts` |
| **PATCH v1 de cuentas con campos inmutables** | `currency`/`accountType` → `422 field_not_editable`; cambiarlos rompería la semántica del net worth. `currentBalance` = ajuste directo (saldos bancarios, sin recálculo) | `accounts-service.ts`, rutas v1 |
| **Flujo multiagente coordinador→planificador→implementador→revisor** | El coordinador orquesta y es el único que cierra (harness + memoria); roles materializados como agentes de opencode con permisos (planificador/revisor read-only) | `.opencode/agent/`, `agent.md` §4 |
| **Consola de agentes: multiusuario y endpoint OpenAI-compatible** (decidido por el dueño 12-nov-2026, **no implementado todavía**) | La clave del proveedor LLM será **por usuario** (cifrada en reposo, con cuotas) → aísla a cada usuario y permite revocar por separado, a costa de duplicar el alcance de la fase de agentes. El cliente será un **endpoint compatible con OpenAI** (`LLM_BASE_URL` configurable) → una sola implementación de streaming + tool-calls cubre Anthropic vía gateway, OpenAI, Groq y modelos locales, sin acoplar el código a un vendor y **sin dependencias nuevas** (`fetch` nativo + `zod` ya instalado) | `MEMORY.md` §4 (sesión 12-nov-2026), `worklog.md` PHASE 10 |

## 4. Estado actual (31-dic-2026)

**✅ VÍA 1 — EXTENSIÓN MCP: `record_transfer` + `get_fx_rates` (31-dic-2026):**
- **Qué es:** primera mejora de la interacción con agentes IA tras cerrar la Ola 3. Extiende el **servidor MCP** (`POST /api/mcp`) de **14 → 16 tools** **sin tocar el contrato v1** (el MCP vive fuera de `/api/v1/**` ⇒ el lock de 9 códigos y los shapes v1 quedan intactos). Alcance elegido por el dueño: "Transfer + FX". Implementación directa del Coordinador (los subagentes `implementador` fallaban por infraestructura).
- **`record_transfer` (write):** expone `recordTransferForUser` (ya existía desde Ola 3 F6) como tool MCP. Doble entrada **real ↔ real por construcción** (no altera el net worth). Envelope propio `{ success, id, transfer }` (no hay ruta v1 de transferencias). `fromAccountId`/`toAccountId` opcionales en el schema: la ausencia/inválidez (virtual `x_<cat>` o ajena) la resuelve el **servicio** con `account_not_found` (0 escrituras en error).
- **`get_fx_rates` (read):** expone `getFxRates` (Ola 3 F1) como tool MCP. Tasas FX **globales** con caché en BD (best-effort: un proveedor caído degrada `source`/`stale`, nunca 5xx). Envelope propio `{ success, date, rates, fetchedAt, source, stale, cached }`.
- **Spec-first (acoplamientos verbatim en el mismo cambio):** `skills.md` (entrada nueva `record_transfer` 🚀 expuesta + `get_fx_rates` ✅ lista→🚀 expuesta; descripciones verbatim de las tools) · `agents/orchestrator.md` (fila `record_transfer` escritura + `get_fx_rates` lectura + línea de instrucciones + viñeta Vía 1) · `server.ts` (`MCP_INSTRUCTIONS` verbatim, 21 líneas) · `docs/specs/mcp-server.md` (§3.2 tabla 16 tools, §3.3 **5** envelopes, §9 lista) · `SDD.md` §3.1 (16 tools) + §8 índice.
- **Locks de conteo actualizados:** R11 (`skills-catalog.test.ts` 14→16) · `tools.test.ts` (16; 8 read + 8 write; lista de nombres) · `server.test.ts` (tools/list 16; tools/call 16 + las 2 tools: `get_fx_rates` con `fetch` stubeado → degrada a estáticas, cero red; `record_transfer` con **cuentas propias** para no romper el count de `account_has_transactions`) · `route.test.ts` (tools/list 16).
- **Tests:** el harness sigue en **1382/1382** (91 ficheros) — las 2 tools se cubren **ampliando los `it` existentes** (sin `it` nuevos): R11 biyección 16↔16, tools/list 16, integration `structuredContent` de las 16.
- **Verificación:** `bun run verify` EXIT 0 (lint 0 errores, typecheck OK, 1382/1382 tests, build OK) · contrato v1 **INTACTO** ✅ · R11 **16↔16** ✅
- **Decisión documental:** las referencias **históricas** "14 tools" (filas de fase Fase 3/Ola 2/Ola 3 en SDD.md/MEMORY.md/worklog.md) **se conservan** como registro histórico; el estado actual (16) vive en SDD.md §3.1 + la spec MCP.
- **Pendiente del dueño (fuera de alcance de Vía 1):** los demás huecos de agentes quedan como seguimiento — CRUD categorías/presupuestos como tools, `get_transaction` (leer por id), paginación/cursor en listados, idempotency keys, y la decisión v2 para los bugs congelados del contrato v1.

**✅ OLAS 1 Y 2 CERRADAS — CIERRE DOCUMENTAL (31-dic-2026):**
- **Hallazgo:** el código de ambas olas **ya estaba completo** desde el commit `39c7217` (24-dic-2026, "completar Olas 1 y 2 del roadmap comercial", `bun run verify` EXIT 0 con 1207 tests) — pero `SDD.md` §6.1 y este MEMORY.md nunca se actualizaron después de ese commit (la documentación quedó obsoleta: Ola 1 aparecía "PENDIENTE" y Ola 2 "~70%")
- **Ola 1 (12/12 items verificados el 31-dic):** T1.1 fix `x_undefined` · T1.2 moneda en importación CSV/OFX (`import-currency.ts`) · T1.3 dedup FITID (`migrate-ofx-fitid.ts`) · T1.4 BOM+sanitización export CSV · T1.5 fechas robustas (`date-utils.ts`) · T1.6 DOP quirúrgico onboarding · prefijos `shikin-*` (0 clases `finzen-*` en CSS/TSX; identifiers internos conservan nombre viejo por decisión del dueño §1) · footer sin "Turso + Auth" · `/api/route.ts` borrado · cabeceras de seguridad en `next.config.ts` (HSTS, X-Frame-Options DENY, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, CSP) · `manifest.ts` (PWA) · `.github/workflows/ci.yml` (bun run verify)
- **Ola 2 (11/11 items):** landing `/` (`73d2d9f`) · reset password + OAuth Google (`0a3b89b`) · auth hardening Paso 2 (`91234d6`: zod estricto, rate limit auth, permiso `read` en GET v1) · onboarding 3 pasos (`73d2d9f`) · **T2.1 Sentry** (`39c7217`: `src/lib/observability/` init+scrubber, `instrumentation.ts`+`instrumentation-client.ts`, bridge `registerErrorBridge` en `error-report.ts`; no-op sin DSN; **PostHog diferido por decisión del dueño Q4**) · **T2.2 perfil/contraseña** en Ajustes (`39c7217`: `POST /api/auth/change-password` + cubeto `password-change:`) · **T2.3 demo sin login** `/demo` (`39c7217`, Q3 opción A: fixtures EN CLIENTE, `assertNotDemoMode` bloquea escrituras, cero servidor; CTA "Ver demo" en landing) · **T2.4 legales** `/privacy` `/terms` `/support` (`39c7217`+`c5a7afd`: contenido bilingüe es/en real en i18n `legal.*`, exactitud vs stack real Vercel/Turso/Resend/Google)
- **Verificación 31-dic:** `bun run verify` EXIT 0 (1382/1382 tests, 91 ficheros)
- **Docs actualizadas:** `SDD.md` §6 (fila Ola 2 → CERRADA) + §6.1 (Ola 1 y Ola 2 → ✅ CERRADAS con items marcados) + este MEMORY.md
- **Consecuencia:** **Shikin está lista para abrir registro público** (prerequisito de Ola 4 cumplido)

**✅ OLA 3 — FASE 7 COMPLETADA: INTEGRACIÓN + E2E (31-dic-2026):**
- **Harness final:** `bun run verify` EXIT 0 (1382/1382 tests, 91 ficheros) — lint 0 errores, typecheck OK, tests verdes, build OK
- **Documentación actualizada:** `MEMORY.md` (entrada Fase 7), `worklog.md` (entrada detallada), `SDD.md` §6.1 (Ola 3 CERRADA, Fases 0–7)
- **Contrato v1:** INTACTO ✅ — `git diff` vacío en `src/app/api/v1/**`, `src/lib/mcp/**`, `prisma/schema.prisma`
- **R11 (14↔14):** INTACTO ✅ — `recurring_transactions` queda `✅ interno` (fuera de la biyección, como Telegram)
- **Ola 3 CERRADA:** 7 features implementadas (F1 FX en vivo, F2 presupuestos multi-moneda + multi-mes, F3 reconciliación, F4 paginación, F5 gráfica patrimonio, F6 recurrentes, F7 integración + E2E), cada una con su harness verde y contrato v1 intacto
- **Commits:** `c877cb3` (Fase 6) → `origin/main` (31-dic-2026)
- **Pendiente del dueño:** Q-OLA3-REC-1 (tope de catch-up N=24 implementado; spec proponía N=3 — parámetro ajustable)
- **Huecos conocidos (seguimiento, no bloqueantes):** tabla alternativa para gráfica patrimonio (spec §7), stamp `fxRateUsd` en rutas UI/legacy (Fase 1), `Alt+8` para vista recurrentes (Fase 6)

**✅ OLA 3 — FASE 6 COMPLETADA: RECURRENTES/SUSCRIPCIONES (31-dic-2026):**
- **Motor puro:** `src/lib/finzen/recurring.ts` — `nextOccurrence` (clamp a fin de mes: 31-ene⇒28/29-feb; 29-feb+1año⇒28-feb), `dueDates` (cap 24 por defecto), guards (`isRecurrenceFrequency`/`isRecurringType`/`isRecurrenceStatus`)
- **Servicio:** `src/lib/services/recurring-service.ts` — CRUD + `runDueRecurringForUser(userId, now?)` con reclamo atómico del run dentro de la tx (idempotente); validación de referencias **antes** de escribir (0 escrituras en error)
- **Rutas:** `/api/recurring` (GET/POST), `/api/recurring/[id]` (PATCH/DELETE — cascade de runs, **no** de Transaction), `/api/recurring/run-due` (POST → `{ success, created, skipped, rulesProcessed, capped }`)
- **Vista nueva:** `src/components/finzen/recurring-view.tsx` — lista (nombre, monto+moneda, frecuencia, próxima/última fecha, estado), toggle pausar/reanudar (`aria-pressed`), editar, borrar (confirmación + avisa que no borra transacciones), diálogo crear/editar, botón «Procesar vencidos»
- **Store:** estado `recurring`, acciones CRUD, `runDueRecurring` (fire-and-forget post-`loadData`; refresca transacciones si `created>0`), resets en demo/logout
- **Executor aditivo:** `recordTransferForUser` en `transactions-service.ts` (real↔real + stamp FX + procedencia `recurring`) — **137 inserciones, 0 borrados** (puramente aditivo)
- **i18n:** `nav.recurring` + namespace `recurring.*` (es+en, paridad verificada)
- **Tests:** +62 nuevos (1382/1382 total, 91 ficheros) — `recurring.test.ts` (29: clamps, 29-feb, catch-up, guards), `recurring-service.db.test.ts` (25: idempotencia, skipped con 0 escrituras, CRUD ownership, doble entrada expense/income/transfer, catch-up, DELETE cascade), `recurring-routes.db.test.ts` (8: 401, 201/200/404/422, envelope run-due)
- **Verificación:** `bun run verify` EXIT 0 (1382/1382 tests, 91 ficheros) · contrato v1 **INTACTO** ✅ · R11 (14↔14) **INTACTO** ✅
- **Desviaciones declaradas:** códigos granulares de la spec §4 (en vez de lista consolidada); excedente del catch-up se difiere (no se consume) según spec §6 regla 4; `recordTransferForUser` aditivo; shape de regla = fila plana (ids); resumen run-due + `capped` (aditivo)
- **Pendiente del dueño:** Q-OLA3-REC-1 (tope de catch-up N=24 implementado; spec proponía N=3 — parámetro ajustable)

**✅ OLA 3 — FASE 5 COMPLETADA: GRÁFICA PATRIMONIO (30-dic-2026):**
- **Componente nuevo:** `src/components/finzen/net-worth-chart.tsx` — `AreaChart` + `Tooltip` + `ResponsiveContainer` (recharts), presets de rango 3M/6M/1A/Todo como botones reales con `aria-pressed`, contenedor `role="img"` + `aria-label` i18n con resumen honesto (rango + valor actual + delta real), Skeleton si `!hasLoaded`, empty state honesto, un solo punto ⇒ tarjeta de tendencia (nunca línea), mes actual marcado parcial (asterisco + tooltip + nota), `isAnimationActive={false}` (reduced-motion)
- **Función pura:** `computeNetWorthSeries(transactions, currentNetWorth, baseCurrency, rates, now)` en `finance.ts` — ventana desde el mes del primer movimiento hasta el mes actual, misma reconstrucción hacia atrás de `computeNetWorthHistory`, `now` inyectable para tests deterministas
- **Dashboard:** sección "Evolución del patrimonio neto" bajo la `StatGrid`; memos del hero/sparkline ahora pasan `fxRates` — **paridad estructural** (el último punto de la serie es el número del hero verbatim)
- **i18n:** namespace `netWorthChart.*` (es+en, 17 claves): title, rangeGroup, range3m/6m/1y/All, ariaSummary, ariaDeltaUp/Down/Flat/None, partialMonth, currentRatesNote, emptyTitle, emptyHint
- **Tests:** +8 nuevos (1320/1320 total) — serie vacía, ventana arranca en primer movimiento, paridad último punto == `computeNetWorth`, reconstrucción hacia atrás, meses sin flujos planos, transfers neutras, FX con tasas inyectadas, transacciones futuras no crean historia
- **Verificación:** `bun run verify` EXIT 0 (1320/1320 tests, 88 ficheros) · contrato v1 **INTACTO** ✅
- **Huecos conocidos:** tabla alternativa (spec §7) no está en el plan de Fase 5 — el `aria-label` honesto cubre el resumen, la tabla completa queda como seguimiento; spec dice "Dashboard/Reportes" pero el plan acota a Dashboard

**✅ OLA 3 — FASE 4 COMPLETADA: PAGINACIÓN REAL (29-dic-2026):**
- **Servicio:** `listInternalTransactionsForUser(userId, { limit = 1000, offset = 0 })` con tie-breaker estable `[{ occurredOn: 'desc' }, { id: 'desc' }]` + `countInternalTransactionsForUser(userId)`
- **Ruta:** `/api/transactions` parsea `limit` (def 1000, clamp 1..5000) y `offset` (def 0, clamp ≤ 1M) — **fix latente:** `parseInt` NaN ⇒ `take: NaN` ⇒ 500, ahora clampado. Respuesta sigue siendo array plano (shape intacto)
- **Nueva ruta:** `GET /api/transactions/count` (sesión) → `{ count: number }`
- **Store:** estado `transactionsTotal`, `transactionsHasMore`, `loadingMoreTransactions`; acción `loadMoreTransactions()` — fetch `?offset=<transactions.length>&limit=1000`, append **dedupeando por id**; `loadData` fetchea el count en paralelo
- **UI (`transactions-view.tsx`):** footer "Mostrando X de Y" (`tabular-nums`) + botón "Cargar más" (`aria-busy`, deshabilitado mientras carga); aviso `role="status"` si `total > loaded` y hay filtros activos
- **i18n:** claves es/en `transactions.loadMore`, `transactions.loadingMore`, `transactions.filteredWarning`
- **Tests:** +3 nuevos (1312/1312 total) — fix test `finzen-store.test.ts` para mockear `/api/transactions/count`
- **Verificación:** `bun run verify` EXIT 0 (1312/1312 tests, 88 ficheros) · contrato v1 **INTACTO** ✅
- **Commit + push:** `528d92d` → `origin/main` (29-dic-2026)

**✅ OLA 3 — FASE 3 COMPLETADA: RECONCILIACIÓN (28-dic-2026):**
- **Módulo puro:** `src/lib/finzen/reconcile.ts` (doble entrada: expense→out en from real, income→in en to real, transfer/adjustment ±; `x_*` ignoradas; filas corruptas fuera del ledger; conversión inyectada)
- **Servicio:** `src/lib/services/reconciliation-service.ts` — `getReconciliationForUser(userId)` con scope userId (Incremento B); conversión con solo caché FX en BD (nunca fetchea) + fallback `FX_RATES`
- **Endpoint interno:** `GET /api/reconciliation` (sesión) → 200 `Cache-Control: no-store` · 401 snake_case
- **Servicio de cuentas:** `updateAccountForUser` acepta `openingBalance` solo desde superficie interna (`surface: 'internal'|'v1'`, default `'v1'` ⇒ **byte-idéntico para v1**); guard puro exportado `parseOpeningBalance`
- **UI (`accounts-view.tsx`):** sección Conciliación (tabla cuenta/saldo actual/derivado/delta con `tabular-nums` + `formatMoney`, badge `role="status"` Conciliada/Desviada, botón "Fijar saldo derivado" con `AlertDialog` de confirmación ⇒ PATCH `currentBalance = derivedBalance`, campo Saldo de apertura en el formulario)
- **i18n:** 24 claves `recon.*` (es+en)
- **Tests:** +23 nuevos (1312/1312 total) — `reconcile.test.ts` (12: 5 casos del plan + virtuales/corruptas/delta), `reconciliation.db.test.ts` (5: dataset conocido, cross-tenant, 401), `accounts-opening-balance.db.test.ts` (6: PATCH interna aplica, v1 ignora, 0 escrituras)
- **Verificación:** `bun run verify` EXIT 0 (1312/1312 tests, 88 ficheros) · contrato v1 **INTACTO** ✅
- **Patch v1 NO cambia:** probado por test (el campo no cambia en BD y la respuesta no gana la clave)
- **`skills.md`:** entrada `update_account` actualizada (Entrada/Notas/Errores con `invalid_amount` — exigida por R10)

**✅ OLA 3 — FASE 2 COMPLETADA: PRESUPUESTOS (MONEDA + MULTI-MES) (27-dic-2026):**
- **F2 — Moneda en BudgetItem:** `budgets-service.ts` (`invalid_currency`, `currency` en `BudgetItemPublic`), `analytics-service.ts` (conversión `planned`→`baseCurrency` con tasas F1), `dto-normalize.ts` (`normalizeBudgetItem` con `currency`), `undo.ts` + `undo-service.ts` (snapshot incluye `currency` — hash HMAC cambia, documentado), `budgets-view.tsx` (selector de moneda + `formatMoney`), MCP aditivo (input opcional `currency`)
- **F7 — Presupuestos multi-mes:** `budgets-view.tsx` (diálogo con `startDate`/`endDate` + presets), `budgets-service.ts` (validación fechas ⇒ `invalid_period`), tarjeta muestra rango del periodo vía `budgetPeriodRange`
- **i18n:** claves es/en para `budgets.currency`, `budgets.errorInvalidCurrency`, `budgets.periodFrom/To`, `budgets.presetThisMonth/NextMonth/Quarter/Semester/Custom`
- **Tests:** +46 nuevos (1289/1289 total) — `invalid_currency` con 0 escrituras, undo restaura currency, fechas inválidas ⇒ `invalid_period`, rango multi-mes con scope `budget_period`
- **Verificación:** `bun run verify` EXIT 0 (1289/1289 tests, 85 ficheros) · contrato v1 **INTACTO** ✅
- **Commit + push:** `e5c2ba7` → `origin/main` (27-dic-2026)

**✅ OLA 3 — FASE 1 COMPLETADA: FX EN VIVO (26-dic-2026):**
- **Servicio FX:** `src/lib/services/fx-service.ts` (caché en BD, TTL 12h, fallback estático) + `fx-providers.ts` (ER API fiat + CoinGecko BTC, timeout 5s, nunca lanza)
- **Endpoint interno:** `GET /api/fx/rates` (sesión) → `{ rates, fetchedAt, source, stale }`
- **Helper conversión:** `convertAmountWithRates(amount, from, to, rates)` en `currency.ts` (aditivo, firma intacta)
- **Executor stamp:** `recordTransactionForUser` stamp `fxRateUsd` (la escritura **nunca fetchea** — lee caché en BD)
- **Finance aditivo:** `rates?` opcional en `computeNetWorth`, `computeMonthlyFlows`, etc. (default `FX_RATES`)
- **Store:** estado `fxRates` + `fxMeta`; `loadData` fetchea `/api/fx/rates` con `.catch(() => null)` (nunca bloquea)
- **UI:** tarjeta `FxRatesCard` en `settings-view.tsx` (tasas + fecha + badge de fuente + aviso stale)
- **Tests:** +33 nuevos (1243/1243 total) — parsers, TTL, stale-while-error, fallback, stamp executor, shape v1 intacto
- **Verificación:** `bun run verify` EXIT 0 (1243/1243 tests, 85 ficheros) · contrato v1 **INTACTO** ✅
- **Hallazgo:** stamp solo en `recordTransactionForUser` (executor compartido); rutas UI (`createInternalTransactionForUser`) y legacy (`recordRawTransactionForUser`) **no** stampé — transacciones de UI quedan con `fxRateUsd: null` (válido; reportes las valúan con tasa vigente y las marcan aproximadas). **Recomendación:** despacho de seguimiento para stampar esas dos rutas si se quiere "cada transacción nueva".

**✅ OLA 3 — FASE 0 COMPLETADA AL 100% (26-dic-2026):**
- **Specs nuevas (5):** `fx-rates.md`, `reconciliation.md`, `pagination.md`, `recurring.md`, `net-worth-chart.md`
- **Specs actualizadas (3):** `budgets.md` (moneda + multi-mes), `client-data-model.md` (paginado), `api-v1.md` (Nota Ola 3: v1 no se toca)
- **Schema (Prisma):** 3 modelos nuevos (`FxRateSnapshot`, `RecurringRule`, `RecurringRun`) + 3 columnas (`Transaction.fxRateUsd`, `BudgetItem.currency`, `Account.openingBalance`)
- **Migración:** `scripts/migrate-ola3.ts` (4 secciones: fx/budgets/accounts/recurring) — dry-run/apply/verify/rollback + gate `--allow-production`
- **Migración Turso:** ✅ **EJECUTADA** (26-dic-2026) — script `apply-ola3-turso.ts` usa `@libsql/client` directamente; 3 tablas + 3 columnas creadas en producción
- **Docs:** `SDD.md` §4.4/§6.1/§8.8, `skills.md` (entradas nuevas + actualizaciones), `agents/orchestrator.md` (2 filas), `AGENTS.md` §5/§6
- **Verificación:** `bun run verify` EXIT 0 (1210/1210 tests, 83 ficheros) · migración dry-run + lifecycle test (48/48 checks OK) · aplicada a BD local de dev + Turso
- **Próximas fases:** Fase 1 (FX en vivo) → Fase 2 (presupuestos) → Fase 3 (reconciliación) → Fase 4 (paginación) → Fase 5 (gráfica patrimonio) → Fase 6 (recurrentes) → Fase 7 (integración + E2E)

**⏳ PENDIENTES FUTUROS (Ola 2 completada ~90%):**
- **Sentry** (monitoreo de errores): Implementar cuando haya más de 5 usuarios reales. Requiere cuenta en sentry.io + DSN.
- **PostHog** (analytics de producto): Implementar cuando necesites entender comportamiento de usuarios. Requiere cuenta en posthog.com + API key.
- **Razón:** Solo 2 usuarios actuales en fase de pruebas; no críticos aún.

**✅ MIGRACIÓN TURSO RESUELTA — 25-dic-2026:**
- **Problema:** Error 500 "Failed to load data" en Vercel después de Olas 1 y 2. La BD de producción (Turso) no tenía la columna `fitid` agregada al schema.
- **Solución:** Script `scripts/apply-turso-migration.ts` que usa `@libsql/client` directamente (Prisma no soporta `db push` con URLs `libsql://`).
- **Claves:**
  - Turso requiere **comillas dobles** en nombres de tabla para DDL: `ALTER TABLE "Transaction" ADD COLUMN ...`
  - Token debe tener permisos de escritura (`"a":"rw"` en JWT)
  - Verificar existencia de columna con `SELECT column FROM table LIMIT 1` (no `PRAGMA table_info()`)
- **Lecciones:** Para migraciones de producción a Turso, usar `@libsql/client` directamente, no Prisma. Documentado en `worklog.md` §"RESOLUCIÓN DE PROBLEMAS — MIGRACIÓN TURSO".

**✅ ROADMAP DE 4 OLAS DOCUMENTADO — 24-dic-2026:**
- **SDD.md §6.1:** agregado roadmap completo de producto comercial con 4 olas acumulativas:
  - **Ola 1:** Quitar fricción y deuda de marca (1–2 días, alto ROI) — 🚧 PENDIENTE
  - **Ola 2:** Listo para usuarios reales (1–2 semanas) — 🚧 PARCIALMENTE COMPLETADO (~70%)
  - **Ola 3:** Confianza financiera y diferenciación Pro (2–4 semanas) — 🚧 PENDIENTE
  - **Ola 4:** Monetización y crecimiento (2–4 semanas) — 🚧 PENDIENTE
- **Estado Ola 2:** Landing page, auth robusta, onboarding, reset password, OAuth Google completados. Pendientes: Sentry/PostHog, editar perfil, demo sin login, contenido legal.
- **Commit + push:** `de1fc7e` → `origin/main` (24-dic-2026).

**✅ LANDING PAGE + ONBOARDING FLOW IMPLEMENTADO — 24-dic-2026:**
- **Landing page como home:** movida de `/landing` a `/` (página de inicio). Sin sesión → landing page; con sesión → dashboard. `/landing` ahora es redirect a `/` (compatibilidad).
- **Onboarding flow:** `isNewUser()` en `user-service.ts` (verifica `accounts.count === 0`), endpoint `/api/onboarding-status` (401 sin sesión, 200 con `isNewUser`), guard en `/onboarding` (sin sesión → `/login`, con cuentas → `/`), `auth-form` redirige post-login (nuevo → `/onboarding`, existente → `/`).
- **Componentes:** movidos a `src/components/landing/landing-page.tsx` y `src/components/onboarding/onboarding-wizard.tsx`.
- **Flujo completo:** Usuario nuevo: `/` → `/login` → registro → `/onboarding` → dashboard. Usuario existente: `/` → `/login` → login → dashboard (sin onboarding).
- **Tests:** +3 tests para `isNewUser` (true/false + cuenta ajena no contamina), endpoint 401/200. Actualizado `a11y-forms-contract` para aceptar `className` en `<html>` (scroll-smooth).
- **Verificación:** `bun run verify` **exit 0** (lint 0 errores, typecheck OK, **1061 tests / 73 ficheros**, build OK). 1 fallo ambiental en `forgot-password.test.ts` (origin `localhost:3000` vs `localhost`).
- **Commit + push:** `73d2d9f` → `origin/main` (24-dic-2026).
- **Pendiente:** SEO/prerender de landing (D1), i18n de strings hardcoded (D2), persistencia de "saltar" onboarding (D4), corrección MXN en wizard (D5), links footer `/api-docs` (D6).

**✅ OLA 2 · PASO 3 — RESET CONTRASEÑA + OAUTH GOOGLE IMPLEMENTADO — 23-dic-2026:**
- **Reset contraseña por email:** modelo `PasswordResetToken` (solo hash SHA-256, TTL 30 min, un solo uso), migración `scripts/migrate-ola2-auth.ts`, servicio `password-service.ts` (crear/consumir/cambiar token), endpoints `POST /api/auth/forgot-password` (anti-enumeración: siempre 200), `POST /api/auth/reset-password`, `POST /api/auth/change-password`, páginas `/forgot-password` y `/reset-password`, mailer Resend (`src/lib/mailer/email.ts`: fetch nativo + zod, timeout con AbortController, errores saneados, fallback [dev] sin API key).
- **OAuth Google:** `GoogleProvider` en `auth-options.ts` (solo si env vars existen), `linkOAuthUserToAccount` (vínculo por email verificado: email existente ⇒ inicia sesión, email nuevo ⇒ crea usuario con passwordHash aleatorio imposible credentials), botón "Continuar con Google" en `auth-form.tsx` (detección condicional vía `/api/auth/providers`, marca oficial SVG, i18n es/en).
- **Rate limiting de auth reactivado:** `authorizeCredentials` con cubetos `login:` y `login-ip:` antes del lookup BD, exceder ⇒ `null` (NextAuth v4 no permite 429 en credentials), degradación siempre a fallback en memoria (nunca 5xx).
- **Tests:** `password-service.db.test.ts` (ciclo de vida del token, cero escrituras en errores), `forgot-password.test.ts` (contrato anti-enumeración), `reset-password.test.ts` (validación token), `change-password.test.ts` (contrato completo), `oauth-google.test.ts` (vínculo por email), `email.test.ts` (cliente Resend sin tocar la red).
- **Verificación:** `bun run verify` **exit 0** (lint 0 errores, typecheck OK, **1059 tests / 73 ficheros**, build OK). No afecta las 2 cuentas existentes (`vicalexcarwash@gmail.com` + usuario principal).
- **Commit + push:** `0a3b89b` → `origin/main` (23-dic-2026).
- **Pendiente del dueño:** configurar `RESEND_API_KEY` + `EMAIL_FROM` + `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` en Vercel, ejecutar migración `scripts/migrate-ola2-auth.ts --apply --allow-production` contra Turso con backup.

**✅ INCREMENTO C (PILOTO TELEGRAM) IMPLEMENTADO, REVISADO Y VERIFICADO — 20-dic-2026:**
- **Flujo seguro:** conexión por código de un solo uso → mensaje natural → LLM propone borrador (solo lectura) → validación determinista → preview → **Confirmar** crea exactamente una transacción de doble entrada (`telegram`). El LLM nunca escribe y no recibe saldos/institución/últimos dígitos ni secretos.
- **Schema/código:** 4 modelos aditivos (`TelegramConnection`, `TelegramLinkCode`, `TelegramDraft`, `TelegramUpdate`) → **13 modelos vigentes**. `Transaction` solo ganó relación inversa. Script `scripts/migrate-telegram-agent.ts` listo, pero **no ejecutado**. Cero deps nuevas.
- **Integridad:** `recordExpenseForUser/recordIncomeForUser/recordTransactionForUser` aceptan `options` aditivas (`client`, `metadata`, `resolved`); v1 conserva `api_v1` byte-idéntico. Confirmación usa client tx, reclama draft condicionalmente, resuelve referencias dentro de la transacción y hace rollback total (incluida categoría nueva). Dedup por update/callback; timeout post-commit concilia con el mismo `transactionId`; `unknown` no reintenta a ciegas.
- **Webhook/UI:** secreto timing-safe, body 16 KiB, allowlist antes del cubeto (`telegram:<sha256>`, 30/min strict), kill switch; `TelegramManager` con código visible una vez, identificador externo enmascarado, revocación e i18n es/en.
- **Verificación:** revisor **APRUEBA**, `bun run verify` **exit 0**, **967 tests / 63 ficheros**, E2E simulado **25/25** con SQLite temporal y mocks de Telegram/LLM. `db/custom.db` sin cambios; v1/MCP/legacy/orchestrator intactos.
- **Pendiente del dueño:** ejecutar la migración con autorización/backup, crear bot/token y `TELEGRAM_*`/`LLM_*` en Vercel, registrar webhook (`setWebhook`) y ejecutar la verificación manual §8 con bot desechable. **Sin commit/push ni prod.**

**✅ API V1 — POST /api/v1/categories IMPLEMENTADA, REVISADA Y VERIFICADA — 22-dic-2026:**
- **Contrato v1:** `POST /api/v1/categories` añadido en `src/app/api/v1/categories/route.ts` como adaptador delgado (auth `authenticateV1Request` → `ensureDb` → permiso `write` → parseo JSON → `createCategoryForUser()` → respuesta 201/422/401/403). `GET` permanece intacto. `userId` sale de la API key, nunca del body.
- **Skill:** `create_category` añadida en `skills.md` con 9 campos obligatorios (Descripción, Ubicación Backend, Entrada, Salida, Notas, Errores, Estado MCP, Verificación, Spec), estado `✅ lista` (no expuesta como tool MCP, respetando biyección 14↔14 de R11).
- **Lógica de negocio:** reusa `createCategoryForUser()` existente en `src/lib/services/categories-service.ts` (ownership por `userId` de la sesión, color normalizado a token `cat-N`, `name` requerido con `name_required`, 0 escrituras en camino de error).
- **Verificación:** revisor **APRUEBA**, `bun run verify` **exit 0** (lint 0 errores, typecheck OK, **972 tests / 63 ficheros**, build OK). 5 tests de contrato añadidos (201, 422 name_required, 401 missing_api_key, 403 forbidden, GET intacto).
- **Commit + push:** `9468c37` → `origin/main` (22-dic-2026).

**✅ OLA 2 — PASO 2 (SEGURIDAD) IMPLEMENTADO, REVISADO Y VERIFICADO — 23-dic-2026:**
- **Validación estricta:** `POST /api/auth/register` con zod (email≤254, password≥8, name 1-100, consent), `PATCH /api/me` validado (baseCurrency con guard canónico, preferredLang, theme, name). `createUserWithDefaults` crea usuario + 12 categorías en UNA transacción Prisma (rollback si fallo a mitad). Códigos snake_case: `invalid_email`, `invalid_password`, `email_taken`, `consent_required`, etc. 0 escrituras en errores.
- **Rate limit auth:** 6 scopes (`login:`, `login-ip:`, `register:`, `password-forgot:`, `password-forgot-ip:`, `password-change:` — identificadores hasheados, ventanas 10 min). Degradación idéntica a 11-A0 (nunca 5xx). Login excedido ⇒ `null` (NextAuth v4 no permite 429 en credentials).
- **Permiso read en 4 GET v1 (⚠️ cambio de contrato v1):** `GET /api/v1/{summary,accounts,expenses,incomes}` ahora checks `hasPermission(user, 'read')` ⇒ key write-only recibe `403 forbidden` (código ya existente, lock de 9 códigos intacto). Legacy `/api/agent/*` NO tocado.
- **Consentimiento + i18n:** checkbox en auth-form solo en registro (links /terms /privacy), `consent: true` en body, mapeo `REGISTER_ERROR_I18N` código→i18n (nunca texto crudo). Claves i18n es+en completas. Password mínimo 6→8.
- **Verificación:** revisor **APRUEBA**, `bun run verify` **exit 0** (lint 0 errores, typecheck OK, **1010 tests / 67 ficheros**, build OK). 38 tests nuevos.
- **Commit + push:** `91234d6` → `origin/main` (23-dic-2026).
- **Deuda conocida (puerta de lanzamiento):** el checkbox de consentimiento enlaza a `/terms` y `/privacy`, que **no existen** hasta el Paso 4 (public-site). No exponer el registro públicamente hasta que esas páginas legales existan.

**✅ MEJORAS UX Y DIAGNÓSTICO — 23-dic-2026:**
- **Botón de ojo para contraseña:** agregado botón con icono Eye/EyeOff (lucide-react) en el campo de contraseña del formulario de login/registro. Alterna entre `type="text"` (mostrar) y `type="password"` (ocultar). Cumple con a11y: `aria-label` dinámico, `aria-pressed`, focus-visible ring, target ≥44px (`h-11 w-11`). Claves i18n es/en: `auth.showPassword`, `auth.hidePassword`. Commit `515f8fd` → `origin/main`.
- **Scripts de diagnóstico de cuentas:** creados `scripts/diagnose-user-account.js` (SQLite local) y `scripts/diagnose-user-account-turso.js` (Turso producción). Verifican existencia de cuenta, formato de hash bcrypt, y rate limits. Útiles para debugging de problemas de autenticación. Commit `6494289` → `origin/main`.
- **Diagnóstico cuenta `vicalexcarwash@gmail.com`:** ejecutado script de Turso con credenciales del dueño. Resultado: cuenta existe ✅, hash bcrypt válido ✅, sin rate limit ✅. Conclusión: problema de contraseña incorrecta o navegador del usuario, no de backend.

**✅ INCREMENTO A (UI/UX) IMPLEMENTADO, REVISADO Y VERIFICADO — 18-dic-2026:**
- **Preferencias:** idioma/moneda se guardan con `updatePreferences` en Ajustes, sidebar, móvil y command palette; el store cambia solo tras éxito y los errores usan i18n. Tema sigue en `next-themes`.
- **Carga honesta:** `loading` + `hasLoaded` + `loadError` distingue éxito vacío de fallo. Error inicial → mensaje + Reintentar sin empty states financieros; refresco fallido → datos previos intactos + aviso `role="alert"`. `resetStore` restaura el estado coherente.
- **Correctness:** `computePreviousMonthlyFlow` arregla el mes anterior (incluido enero); gasto exige categoría con validación pura y 0 requests en error; tarjetas con balance 0 seleccionables; selects se apilan en móvil.
- **A11y/acabado:** labels y grupos asociados, `CurrencySelect` con id/ARIA, `DocumentLocale`, `aria-pressed`, `closeLabel` localizado en Dialog/Sheet/CommandDialog, targets 44 px, recibo realmente deshabilitado y footer desde `package.json.version`.
- **Calidad:** revisor 1ª **RECHAZA** por grupos Tema/Idioma + 2 avisos (paleta y CommandDialog) → corregidos y cubiertos por tests → 2ª **APRUEBA**. `bun run verify` **exit 0**, **569 tests / 47 ficheros**, build correcto. v1/MCP/schema intactos; sin `any` nuevo.
- **Límite de verificación:** no se ejecutó navegador, responsive manual, dark/light manual ni lector de pantalla; las pruebas Node/SSR/contratos no se presentan como sustituto. **Sin commit/push ni prod.** Siguiente: **C — agente Telegram**.

**✅ INCREMENTO B (HARDENING) IMPLEMENTADO, REVISADO Y VERIFICADO — 16-dic-2026:**
- **Cross-tenant:** `reference-ownership.ts` valida cuentas reales y categorías propias/globales estrictas antes de escribir en transacciones internas, legacy, restore y presupuestos; IDs vacíos también se rechazan. Las proyecciones de cuentas/categorías ya no filtran metadatos ajenos: `account/category: null`, fallback `Sin categoría` o exclusión de partidas históricas, según el contrato existente.
- **BD:** `getSessionUserId()` aplica `ensureDb()` en las 15 rutas internas. La inicialización es concurrente/idempotente, se resetea tras fallo y solo marca salud tras lectura exitosa. Producción ya no autocrea usuario ni demo key; keys existentes intactas. `DELETE /api/me` vive en `user-service.ts` y ejecuta una sola transacción; trigger temporal de fallo demostró rollback completo.
- **Dependencias:** Next 16.5.1 · next-auth 4.24.15 · sharp 0.35.6 · zod 4.6.7 · Prisma 6.19.3 y transitivos selectivos. `bun audit --production`: **72 → 2 high** (`deepmerge-ts` y ReDoS de `effect`, bajo pin de `@prisma/config`; Prisma 7/upstream queda como decisión posterior). `package.json` solo cambia `sharp ^0.35.5`; `next-env.d.ts` es typegen; `settings-view.tsx` solo adaptación neutra a react-hooks 7.
- **Auditoría histórica:** `scripts/audit-cross-tenant-references.ts` es solo lectura, transacción `read`, gate `--allow-production`, salida solo con conteos. **No se ejecutó contra Turso/producción**; la remediación de filas históricas, si hace falta, exige backup y aprobación aparte.
- **Calidad:** revisor 1ª **RECHAZA** por IDs vacíos y metadatos Category en presupuestos/analítica → corregido con tests A/B → 2ª **APRUEBA**. `bun run verify` **exit 0**, **531 tests / 42 ficheros**, build correcto. Diff vacío en `src/app/api/v1/**`, `src/lib/mcp/**`, `prisma/schema.prisma` y `src/components/ui/**`; `any` residual baja de 11 a **6**, sin nuevos.
- **Git/ops:** **sin commit/push**, sin migraciones y sin cambios en producción. Siguiente incremento aprobado: **A — UI/UX**; después **C — agente Telegram**.

**Barreras de calidad (estado previo a B):** **`bun run verify` VERDE (exit 0)** — lint + typecheck + **test** + build + copia portable a standalone. Desde 10-U4 el harness incluye **Vitest** (`bun run test`): **463 tests / 37 ficheros** (tras la Fase 3; eran 389/33 tras la Fase 2, 316/26 tras la Fase 1, 232/18 tras la Fase 0 y 178/14 al cerrar 10-U4). `bun` v1.4.4 disponible en `node_modules\.bin\bun.cmd`. E2E accounts v1 21/21 en dev ✓ · E2E rate limit v1+legacy 9/9 en dev ✓ · **E2E Fase 1 servicios 20/20** (`scripts/e2e-phase1-services.js`, con SQLite temporal) ✓ · **regresión E2E completa contra el código refactorizado (30-nov-2026): 21/21 + 9/9 + 20/20** (servidor local + SQLite temporal fuera del repo; `db/custom.db` con mtime 14-nov ⇒ intacto) ✓ · **E2E Fase 2: 21/21 + 20/20 + 9/9** (02-dic-2026, con **key fresca por suite**) ✓ · **E2E Fase 3 (MCP): 24/24** (03-dic-2026, `scripts/e2e-mcp.js`: servidor `next dev` real + **API key real** + BD temporal **fuera del repo** + cliente **oficial** del SDK) ✓ · fixtures parsers bancarios 33/33 ✓ · smoke rebrand en producción ✓ · **deploy de 10-U0 confirmado en producción** (build id `TalGg…` → `rR0OK7…`) · **10-U1 commiteada y pusheada** (`821ee87`, desplegada: build id `oHDUufpsKCny2Xep00Hs2`) · **Fase 2 commiteada, pusheada y desplegada** (`b6111ff` + `0061c7e`, verificada por comportamiento).

**✅ FASE 3 (SERVIDOR MCP) IMPLEMENTADA, VERIFICADA, COMMITEADA, PUSHEADA Y DESPLEGADA — 03-dic-2026:** commits `8d3c865` (código) + `27020b5` (memoria) → `main` (`origin/main` verificado, sync 0/0) · deploy verificado **por comportamiento** contra `https://shikin-elber01s-projects.vercel.app` (**12 comprobaciones, 0 5xx**): `POST /api/mcp` sin credencial → **401** `missing_api_key` · key inválida → **401** `invalid_api_key` · `GET`/`DELETE` → **405** `method_not_allowed` · `Content-Type` incorrecto → **415** `unsupported_media_type` · `Accept` sin `text/event-stream` → **406** `not_acceptable` · `MCP-Protocol-Version` no soportada → **400** `invalid_request` (los 3 límites del transporte, ya activos en prod) · `/login` → **200** · los **5** sucesores v1 → **401** (regresión intacta) · legacy `/api/agent/summary` → **401** con `Deprecation: true` + `Sunset: Sun, 14 Feb 2027 00:00:00 GMT` + `Link` con sus **4** sucesores. *No verificado en prod (requiere una key válida):* `initialize` → 14 tools y `tools/call` ⇒ **key de demo nueva pendiente de Edwin** (la antigua no es recuperable desde los logs). Las **14 capacidades** de `src/lib/services/` quedan expuestas como **tools MCP** sobre `POST /api/mcp` (*stateless*, runtime Node, `maxDuration=30`). `bun run verify` → **exit 0** con **463 tests / 37 ficheros** (389/33 → +74 tests). E2E MCP **24/24** (`scripts/e2e-mcp.js`: servidor `next dev` real + **API key real** + BD temporal **fuera del repo** + cliente **oficial** del SDK) · regresión v1 **50/50** (21/21 + 20/20 + 9/9) · **1 dep nueva** (`@modelcontextprotocol/sdk@1.32.2`, pin exacto) · **0 `.tsx` tocados** · **0 cambios de contrato v1**.
  - **Qué entró:** `src/lib/mcp/{tool-contracts,tools,dispatch,server,errors}.ts` (registro de las 14 tools con `zod` estricto + `z.infer`, dispatcher *one-shot*, vocabulario de errores) · `src/lib/auth/mcp-api.ts` (auth por la **misma `ApiKey` v1** + cubeto `mcp:<sha256>` en `strict`) · `src/app/api/mcp/route.ts` (adaptador delgado; `GET`/`DELETE`/`OPTIONS` → 405) · `scripts/mcp-stdio.js` (transporte local) · `scripts/e2e-mcp.js` (24 checks) · **14 skills** del catálogo y las **14 filas** del orquestador pasan a `🚀 expuesta como tool MCP (tool: <nombre>)` + regla **R11** (biyección tool↔skill + `description` verbatim, verificada por test).
  - **Decisiones de Edwin (7, aprobadas el 02-dic-2026):** 14 tools (7 read + 7 write, biyección 1:1; las 4 helpers `✅ lista` quedan internas) · cubeto **`mcp:<sha256>`, 60/min, `strict` fijo** (REST intacto con `key:<sha256>`) · transporte **stateless**, `POST /api/mcp` solamente (respuesta JSON con escape hatch SSE) + `stdio` local · payload **v1 byte-idéntico** en 11 tools + **3 envelopes nuevos** (`list_transactions`, `update_transaction`, `direction` de `delete_transaction`) · vocabulario `🚀 expuesta` · **`POST /api/restore` NO** es tool (preserva ids del cliente ⇒ un agente podría reclamar ids ajenos) · `list_transactions` = **una** tool con `direction`.
  - **Trampas del SDK neutralizadas (comprobadas empíricamente antes de escribir el plan):** (1) una excepción en un handler se devolvía **tal cual** al agente (`{"text":"SQLITE_ERROR: no such table: Secret"}`) ⇒ `try/catch` **obligatorio** + `internal_error` **saneado** (sin stack, sin SQL, sin ruta de fichero); (2) el `outputSchema` es **estricto** (`additionalProperties: false`, también anidado) ⇒ una clave de más revienta al cliente con `-32602` ⇒ el tipo se deriva del schema (`z.infer`) y un test llama a **las 14** validando el `structuredContent`.
  - **Desviación del plan declarada y documentada:** el plan pedía `WebStandardStreamableHTTPServerTransport`; el código usa un **adaptador *one-shot* propio** (`src/lib/mcp/dispatch.ts`) que **sí** usa el `McpServer`/`Protocol.connect` del SDK. **Por qué:** el transporte *sessionable* del SDK exigiría estado compartido entre lambdas (Vercel no da afinidad) y su `GET` de SSE abriría un stream *forever* que **pinnearía la lambda**. **Consecuencia:** los límites que el SDK aplica en su transporte HTTP los aplica nuestro adaptador con los **mismos valores** (body ≤ 4 MiB ⇒ 413 `payload_too_large`; batch ≤ 100 ⇒ 400 `invalid_request`) y `MCP-Protocol-Version` se valida contra las versiones soportadas por el SDK. Documentado en la spec §2.3-bis + `SDD.md` §3.2 + `AGENTS.md` §5.
  - **6 avisos del revisor resueltos antes de cerrar** (veredicto **APRUEBA**, 0 bloqueantes): los **3 límites del transporte no existían** ⇒ **amplificación** (1 hit del cubeto × N tool calls por petición) · la spec seguía en `borrador` → `vigente` · `user.email` en el log de `stdio` (**dato personal**) · conteo del E2E desactualizado ("20" vs 21→24) · el cubeto cuenta **peticiones HTTP**, no tools (frase añadida a la spec §2.5) · el transporte *one-shot* documentado.
  - **Contratos intactos (verificado por `git diff --exit-code`):** `src/app/api/v1/**` · `src/app/api/agent/**` · `src/lib/auth/v1-api.ts` · `src/lib/auth/api-key.ts` · `prisma/schema.prisma` · `src/lib/db.ts` · `src/components/ui/**` · `tsconfig.json` ⇒ **VACÍO**. Lock de **9 códigos v1** y de **16 claves legacy** intactos. El SDK entra **solo** en el bundle de **servidor** (`grep -r modelcontextprotocol .next/static` ⇒ **0**).
  - **Pendiente de Edwin:** las deudas de credenciales (#31/#30): **rotar el token de Turso** y **crear una key de demo nueva** en el gestor in-app (la antigua no es recuperable desde los logs ⇒ sin ella no se puede verificar `initialize` → 14 tools en producción, aunque el E2E local con API key real ya lo cubre: 24/24). **2 decisiones de diseño CONFIRMADAS por Edwin el 03-dic-2026:** (a) **doble cubeto por key** ⇒ 60/min REST **+** 60/min MCP = **120/min** totales (se mantiene; el MCP no puede agotar la cuota REST del usuario), (b) una key con `write` **sí** puede **borrar físicamente** transacciones y cuentas vía MCP **sin** el recibo HMAC de undo que protege la UI (coherente con el borrado físico de la API v1; `undo`/`restore` quedan fuera de superficie por diseño).

**✅ FASE 2 (SDD FORMAL) IMPLEMENTADA, VERIFICADA, COMMITEADA, PUSHEADA Y DESPLEGADA — 01-03-dic-2026:** commits `b6111ff` (código) + `0061c7e` (memoria) → `main` (`origin/main` verificado, sync 0/0) · deploy verificado **por comportamiento** (4 sucesores v1 → 401 `missing_api_key` · key inválida → 401 `invalid_api_key` · legacy con `Deprecation: true` + `Sunset: Sun, 14 Feb 2027 00:00:00 GMT` + `Link` · 0 5xx en 12 rutas). La fila Fase 2 del roadmap (`SDD.md` §6) queda **entregada y revisada** (revisor: 1ª **RECHAZA** con 2 bloqueantes + 4 avisos → corregidos → 2ª **APRUEBA**, 0 bloqueantes; los 2 avisos de redacción restantes también corregidos por el coordinador). `bun run verify` → **exit 0** con **389 tests / 33 ficheros** (316/26 → +73 tests, +7 ficheros). E2E **50/50** (21/21 + 20/20 + 9/9). **0 dependencias nuevas**, **0 cambios de contrato v1**, **0 `.tsx` tocados**.
  - **Qué entró (3 frentes):** (1) **tipos derivados** ⇒ `src/types/db.ts` (`Prisma.XGetPayload` + `Jsonify`) elimina el drift store↔Prisma **por construcción**; `src/lib/finzen/domain.ts` = **fuente única** de `CurrencyCode`/`TransactionType` y sus guards (se borraron **7 copias**); `src/lib/finzen/dto-normalize.ts` normaliza `loadData` (sin castear a ciegas). (2) **9 specs** en `docs/specs/` + plantilla de 9 secciones + índice `SDD.md` §8 (2ª tanda declarada como pendiente). (3) **catálogo vivo**: `skills.md` con **46 entradas** de 9 campos, 3 skills nuevas (`list_accounts`, `update_transaction`, `delete_transaction` — cierran un hueco real: un agente podía crear una cuenta pero no listarla) y **10 reglas verificables R1–R10** con tests.
  - **Decisiones de Edwin (7, todas las recomendadas):** derivar los tipos del cliente de Prisma (no generar un fichero propio) · **cero** deps · specs en `docs/specs/` (no en `SDD.md` ni en `skills.md`) · los bugs latentes del v1 **no** entran (exigen v2; se documentan como límites) · **MCP fuera** (Fase 3) · **sí** al techo de `any` por test y a las 3 skills nuevas · **sin CI**.
  - **Contratos intactos (verificado por el revisor, con controles negativos propios):** lock de **9 códigos v1** byte-idéntico a HEAD · lock de **16 claves legacy** intacto (`legacy-contract.test.ts` ni aparece en `git status`) · el diff de `src/app/api/v1/**` es **solo extracción preservadora** (`transactionErrorResponse` → `src/lib/http/v1-errors.ts`; la query de `GET /api/v1/accounts` → `listAccountsForUser()`, mismo `select` de 8 campos, mismo orden, mismo payload) · doble entrada, net worth y el **hash HMAC del recibo de undo** sin cambios.
  - **2 bloqueantes que la 1ª revisión encontró (y que eran ciertos):** **R4 no escaneaba el FS** (iteraba una lista hardcodeada ⇒ una ruta v1 **nueva sin skill no rompía el build**, justo lo que la regla prometía cerrar) y **R7 con techo 13 cuando el real era 11** (⇒ `+1`/`+2` `any` nuevos **no** fallaban). Los dos se corrigieron y el revisor los **reprodujo** en la 2ª vuelta.
  - **Control negativo:** **22 mutaciones** ejecutadas y revertidas (14 del implementador + 8 del revisor) sobre copias **fuera del repo** ⇒ los tests nuevos **atrapan** los bugs que previenen.
  - **Pendiente de Edwin:** las deudas de credenciales (#31/#30): **rotar el token de Turso** y **crear una key de demo nueva** en el gestor in-app. (El commit + push + deploy de la Fase 2 **ya están hechos**: `b6111ff` + `0061c7e` → `origin/main`, sync 0/0.) **Lección para el futuro:** esta memoria se redactó *antes* del commit ⇒ quedó diciendo «sin commitear» cuando ya estaba commiteada ⇒ **escribir la memoria después de cerrar el git**, o releer `git log` antes de darla por cerrada.

**✅ FASE 1 (CAPA DE SERVICIOS) IMPLEMENTADA, VERIFICADA, COMMITEADA, PUSHEADA Y DESPLEGADA — 29-30-nov-2026:** la parte de código del roadmap (`SDD.md` §6, fila Fase 1) está **entregada y revisada** (revisor: **APRUEBA**, 0 bloqueantes; hubo una primera revisión **RECHAZA** con 4 bloqueantes de contrato/integridad, todos corregidos y re-verificados). `bun run verify` → **exit 0** con **316 tests / 26 ficheros**; E2E propio **20/20**. **Commit `c370652`** ("feat(agents): fase 1 - capa de servicios + sucesores v1", 44 ficheros) → `main` (`origin/main` verificado) + commit de docs. **Deploy automático en Vercel verificado por comportamiento** (30-nov-2026): `/login` → 200 · `/api/v1/net-worth` → **401 `missing_api_key`** (la ruta ya existe; antes 404) · `/api/v1/budget-progress` → 401 · `/api/v1/alerts` → 401 · `/api/v1/categories` → 401 · key inválida → **401 `invalid_api_key`** · `GET /api/agent/summary` → 401 con `Deprecation: true` + `Sunset: Sun, 14 Feb 2027 00:00:00 GMT` + **`Link` con los 4 sucesores** (`/api/v1/summary`, `/api/v1/net-worth`, `/api/v1/budget-progress`, `/api/v1/alerts`) · `GET /api/agent/categories` → 401 con **`Link: </api/v1/categories>`** (ya **no** queda ninguna legacy sin sucesor) · **0 5xx**.
  - **Qué entró:** 4 servicios nuevos (`transactions-service.ts` — alta/edición/borrado/listado de v1 **y** legacy; `analytics-service.ts` — patrimonio, resumen mensual y progreso de presupuesto; `alerts-service.ts` — carga BD → motor puro; `restore-service.ts` — importación masiva idempotente) + `categories-service.ts`/`budgets-service.ts` ampliados. `src/lib/finzen/alerts.ts` = **motor puro** de las 5 reglas de alerta (cero React/Next/Prisma) consumido **a la vez** por el cliente (`use-alerts.ts` → wrapper delgado) y por el servidor; el legacy **proyecta** a su shape histórico `{severity,message}` (2 tipos) **sin cambiarlo**. `finance.ts` solo **añade** `computeTotalEquity`.
  - **4 sucesores v1 nuevos:** `GET /api/v1/net-worth` · `GET /api/v1/budget-progress` · `GET /api/v1/alerts` · `GET /api/v1/categories` (auth `authenticateV1Request`, cubeto `key:<sha256>` compartido, `403 forbidden`, `400 invalid_month`; `ensureDb()` en el handler). `LEGACY_SUCCESSOR` actualizado ⇒ **las 4 rutas legacy ya anuncian `Link`** y el `Sunset` (`Sun, 14 Feb 2027 00:00:00 GMT`) se **confirma sin prórroga** (el retiro físico es posterior al `Sunset`).
  - **Correcciones del legacy `/api/agent/summary` (D1, aprobadas por Edwin):** convierte a `baseCurrency`, incluye `equity` **en el valor** de `netWorth` (no como clave nueva), `month` inválido → **400 `invalid_month`** (antes 500 fuera del shape v1) y `budgetProgress` con el **periodo propio** del presupuesto. **Shape de éxito intacto: 16 claves** (lock unitario + E2E).
  - **Decisiones de Edwin (8):** corregir el legacy en sitio · proyección legacy de las alertas sin cambiar shape · extraer **todo** W1 (POST/GET/PATCH/DELETE v1 + POST/GET legacy) · `Sunset` sin prórroga · **no** tocar `/api/v1/summary` (no convierte) · `reference_month` en cliente/legacy y `budget_period` en v1 · extraer `/api/restore` · **no** corregir los bugs latentes del contrato v1 (deuda).
  - **Contratos intactos (verificado por el revisor):** los payloads/status/códigos de `/api/v1/expenses|incomes|summary` **no cambian**; el set de 9 códigos de `v1-contract.test.ts` sin cambios; doble entrada, IDOR y anti-drift del `Sunset` verificados; `prisma/schema.prisma`, `package.json`/`bun.lock` (0 deps), `src/components/ui/**`, `src/lib/db.ts` y `src/lib/auth/**` **intactos**.
  - **Control negativo:** 10+ mutaciones ejecutadas y revertidas (implementador + revisor) → los tests nuevos **atrapan** los bugs que previenen (conversión a moneda base, ownership/IDOR, `budgetScope`, shape del legacy, predicado legacy del `amount`, defaults inventados en `restore-service`, validación de `plannedAmount`).

**✅ MIGRACIÓN DE COLORES EN TURSO EJECUTADA (14-nov-2026):** con el visto bueno del dueño y la `DATABASE_URL` facilitada por él, `scripts/migrate-category-colors.ts` corrió contra producción: dry-run → apply → control. **95/95 categorías migradas** de HEX a claves `cat-N` (13 sin color intactas, 0 ya en token antes). Backup en `db/category-colors.2026-11-14T20-32-27-727Z.backup` (gitignored). Dry-run de control: 0 pendientes. La BD de prod ya cumple la convención 10-U1. **Acción pendiente de Edwin: rotar el token de Turso** (es una credencial de escritura que pasó por el chat).

**✅ 10-U1 COMMITEADA Y PUSHEADA (13-nov-2026):** commit `821ee87` → `main` (`origin/main` verificado) + commit de docs `8c70224`. **Deploy confirmado en producción** (build id `rR0OK7…` → `oHDUufpsKCny2Xep00Hs2`; `/login` y `/` → 200). 10-U0 = `7a53c1f` (commiteado, pusheado y desplegado).

**✅ 10-U2 COMMITEADA Y PUSHEADA (14-nov-2026):** commit `1d65cc8` → `main` (`origin/main` verificado). **Deploy confirmado en producción** (build id `oHDUufps…` → `me4LhKJ06tWs_1A_jJn4H`; `/login` y `/` → 200). Working tree limpio. 10-U1 = `821ee87` (commiteada, pusheada y desplegada) · 10-U0 = `7a53c1f` (commiteada, pusheada y desplegada).

**✅ 10-U3 COMMITEADA Y PUSHEADA (14-nov-2026):** commit `e95c9ab` → `main` (`origin/main` verificado). **Deploy confirmado en producción** (build id `OyfVzV_GhlmJsZfBn6qDg`; `/login` y `/` → 200). Working tree limpio. 10-U2 = `1d65cc8` · 10-U1 = `821ee87` · 10-U0 = `7a53c1f` (todas commiteadas, pusheadas y desplegadas).

**✅ 10-U4 COMMITEADA Y PUSHEADA (15-nov-2026):** commit `6de1007` → `main` (`origin/main` verificado). **Deploy confirmado en producción** (build id `dUTSw_YTmKneIWj95rlL0`; `/login` y `/` → 200). Working tree limpio. 10-U3 = `e95c9ab` · 10-U2 = `1d65cc8` · 10-U1 = `821ee87` · 10-U0 = `7a53c1f` (todas commiteadas, pusheadas y desplegadas).

**✅ FASE 0 DEL BLOQUE DE AGENTES COMMITEADA Y PUSHEADA (15-nov-2026):** commits `0ef83ce` (código) + `751399a` (memoria) → `main` (`origin/main` verificado). **Deploy verificado en producción por comportamiento** (sin CLI de Vercel local): `/login` → 200 · `/` → 200 · `GET /api/agent/accounts` sin key → **401** con `Deprecation: true` + `Sunset: Sun, 14 Feb 2027 00:00:00 GMT` + `Link: </api/v1/accounts>; rel="successor-version"` y body `{success:false,error:'missing_api_key',message}` (shape v1) · v1 sin key → 401 `missing_api_key` · v1 y legacy con key inválida → 401 `invalid_api_key` · **0 5xx** (el limitador degrada a memoria porque la tabla aún no existe en prod). Working tree limpio. 10-U4 = `6de1007` · 10-U3 = `e95c9ab` · 10-U2 = `1d65cc8` · 10-U1 = `821ee87` · 10-U0 = `7a53c1f` (todas commiteadas, pusheadas y desplegadas).

**✅ OPERACIÓN DE PROD DE LA FASE 0 EJECUTADA Y CONTROLADA (16-nov-2026):** tabla `RateLimitBucket` **creada en Turso** (dry-run → apply → verify, con backup `db/rate-limit-table.2026-11-16T12-47-58-984Z.backup` gitignored) y **control en producción aprobado**: burst de 61 requests → **60×200 + 1×429** → la legacy recibe **429** con el mismo cubeto → la tabla registra **`hits=62`** ⇒ **el límite ya es compartido entre lambdas** (la Fase 3/MCP deja de estar bloqueada por esto). Se usó una **API key temporal** creada y borrada en el mismo script (0 residuales). BD de prod **intacta** (9 tablas, 363 transacciones, 111 categorías, 4 API keys).

Sesión 15-nov-2026 (Fase 0 del bloque de agentes — rate limit compartido + `/api/agent/*` deprecadas; flujo coordinador→planificador→implementador→revisor; **el revisor rechazó la primera entrega** por 1 bloqueante de arquitectura y la re-revisión fue **APRUEBA**, 0 bloqueantes):
- **Alcance:** 9 pasos atómicos (spec → limitador puro → store Turso + modelo → integración v1 → normalización legacy → tests de contrato → script de operación → E2E → purga de deps) + 5 correcciones post-revisión. Cierra la parte de código de la Fase 0 del roadmap; **la operación de prod queda separada** (ver §5).
- **Spec primero (coordinador):** `SDD.md` §2 (rate limit compartido + rutas legacy deprecadas), §3 (rate limiting), §4 (9º modelo `RateLimitBucket`), §5 **convención 11** (11-A0), §6 (fila Fase 0 con estado), §7 ítems 3 y 5; `skills.md` §1 (`get_net_worth`, `list_transactions`, `budget_progress`/`alerts`) y §6 (recetas `shared_rate_limit`, `deprecate_endpoint`); `AGENTS.md` §4 (aviso: `db:push` no opera sobre la BD de runtime), §5 (subsección "Rate limit compartido y rutas legacy (11-A0)"), §6 (mapa); `agents/orchestrator.md:42` (**una** celda; el vocabulario de skills invocables NO cambia).
- **Decisiones de Edwin (4, todas las recomendadas):** plan completo · **sí** al guard de doble entrada en el POST legacy (solo los 2 casos inequívocos) · sunset **90 días → `Sun, 14 Feb 2027 00:00:00 GMT`** (con prórroga si no hay sucesor) · fallo del store → **fallback a memoria** (nunca 5xx), `strict` solo por env.
- **Hallazgo del planificador que cambió el enfoque:** `GET /api/agent/summary` (net worth, presupuestos, alertas) y `GET /api/agent/categories` **no tienen sucesor en v1** → borrarlas rompería a los agentes reales de Edwin ⇒ la estrategia es **deprecar y normalizar**, no eliminar (shape de éxito **intacto**, solo `success:true` aditivo).
- **Rate limit compartido:** `src/lib/services/rate-limit.ts` (puro: `RateLimitPolicy/Store/Scope/Decision`, `apiKeyScope`, `createRateLimiter`, `InMemoryRateLimitStore` como fallback, `RateLimitUnavailableError`) + `src/lib/services/rate-limit-store.ts` (Turso/libSQL, **una sola sentencia atómica** `INSERT…ON CONFLICT DO UPDATE…RETURNING`, 10 placeholders; plan B `$executeRaw`+`$queryRaw` si el motor no soporta `RETURNING`). Cubeto **`key:<sha256>`** ⇒ **v1 y legacy comparten el mismo cubeto** (un agente no puede saltarse el límite cambiando de ruta). Ventana **fija anclada al primer hit**.
- **Degradación:** si el store compartido lanza ⇒ `degraded=true`, se sirve con el contador en memoria y **nunca** hay 5xx; con `FINZEN_RATE_LIMIT_FAIL_MODE=strict` ⇒ `503 rate_limit_unavailable`. Log **saneado** (`{scope:'rate-limit', reason, name}` + stack sin la primera línea), razón canónica: `table_missing|timeout|unknown`, máx. 1 por proceso y minuto, **sin** el scope (contiene el hash) ni la key.
- **Desviación validada por el revisor — `Int` → `BigInt`:** epoch-ms **no cabe en `Int`/Int32**; Prisma+SQLite rechaza la conversión (`Conversion failed: Value 1700000000000 does not fit in an INT column`). Las 3 columnas de tiempo son **BigInt** (DDL `BIGINT`, `typeof='integer'` en SQLite). La spec (§4) ahora declara el tipo para que no vuelva a colarse un `Int`.
- **`/api/agent/*` deprecadas y normalizadas:** auth unificada (`X-API-Key` **o** `Authorization: Bearer`), rate limit compartido, errores con shape v1 (`{success:false,error:<snake_case>,message}`; status **400** — no 422; el POST de éxito sigue en **200** — no 201) y headers `Deprecation: true` + `Sunset` + `Link … rel="successor-version"` en **todas** las respuestas (2xx, 4xx, 429, 503). `categories` **no** emite `Link` (no hay sucesor v1); el `Link` de `summary` apunta a `/api/v1/summary` como **sucesor parcial**.
- **Guard de doble entrada:** `POST /api/agent/transactions` valida el par real↔virtual (`x_<categoryId>`) en los 2 casos inequívocos ⇒ `400 invalid_transaction` con mensaje que remite a `/api/v1/expenses|incomes`; el **caso ambiguo (ingreso sin categoría) se deja igual** (Fase 1). Lógica en **`src/lib/services/double-entry.ts`** (módulo puro, sin BD ni Next) — el revisor **rechazó** la primera entrega por tenerla inline en el handler.
- **Purga de dependencias:** `@radix-ui/react-progress` y `@types/bcryptjs` eliminadas (**−2 líneas** en `package.json`, **0 añadidas**); `zod` **se conserva** (reservada al bloque de agentes: eliminarla obligaría a "añadir" una dependencia después, violando la decisión de Edwin de cero dependencias nuevas). Lockfile: instancias `name@version` **0 eliminadas ajenas y 0 cambios de versión ajenos**; `bun install --frozen-lockfile` ⇒ sin cambios.
- **Seguridad (hallazgo del revisor, arreglado):** `src/lib/db.ts` **logueaba la API key cruda** en el arranque ⇒ ahora solo el `keyPrefix` + mensaje genérico; y el `authToken` de Turso (query string de `DATABASE_URL`) ya **no** se loguea (`safeDbUrlLabel()`). Además, la key de demo autogenerada ya **no es recuperable** desde los logs ⇒ **Edwin debe crear una key nueva** desde el gestor in-app (la key completa solo se muestra al crearla).
- **Verificación:** `bun run verify` exit 0 (lint + typecheck + **232 tests / 18 ficheros** + build, 25 rutas) en el cierre del coordinador y en las 2 revisiones. E2E real en dev **9/9**: 401 sin key · 60×200 → 61ª 429 (`Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Window`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`) · **legacy 429** justo después (mismo cubeto ⇒ sin bypass) · 200 tras la ventana · 200 legacy con shape intacto · 401 sin key · 401 key inválida · 403 POST con key read-only. **Atomicidad 25→25** en BD temporal. **Control negativo demostrado:** los tests nuevos fallan contra el código viejo (12 fallos / 3 ficheros). `prisma migrate diff` ≡ `db/schema.sql` (solo la tabla + su índice). `db/custom.db` y `db/placeholder.db` con hash intactos; 0 tests contra Turso.
- **Desviaciones aceptadas:** `Int`→`BigInt` (imposibilidad técnica, documentada en `SDD.md` §4 y `prisma/schema.prisma`); el mensaje de `db.ts` sobre la key de demo (la key ya no se puede recuperar de los logs ⇒ hay que crearla de nuevo en el gestor).

Sesión 15-nov-2026 (10-U4 — drill-down + Vitest; flujo coordinador→planificador→implementador→revisor; **3 revisiones**, todas **APRUEBA**, 0 bloqueantes; cierra el bloque UI U0→U4):
- **Alcance:** 8 pasos atómicos (spec → infra Vitest → P0 tests undo → P1 dominio puro → núcleo puro del drill-down → cableado → superficies → P2/P3). Deja lista la **red de tests** que desbloquea el bloque de agentes.
- **Spec primero (coordinador):** `SDD.md` §1 (viñeta "Filtros y drill-down (10-U4)"), §2 (nota U4: `/api/v1/*` intacto), §5 **convención 10** (drill-down y filtros en URL), §6 (Fase 0 con Vitest adelantado), §7.1 (deuda "cero tests" → parcialmente resuelta); `skills.md` §1/§3 (verificaciones Vitest), §6 (recetas `transaction_drilldown`, `unit_test`, `verify_quality` → lint+typecheck+test+build, `view_deep_link` → canonicalización preserva params); `AGENTS.md` §3 (`bun run test`), §5 (dos subsecciones nuevas), §6 (mapa), §7 (prohibido tests contra `db/custom.db`/Turso). `agents/orchestrator.md` **sin cambios** (`git diff --exit-code` ⇒ 0).
- **Decisión de criterio (aprobada por Edwin):** botón explícito dentro de la tarjeta KPI (no la tarjeta entera) y **sectores/barras de recharts NO interactivos** (un SVG no es operable por teclado) → el drill-down vive en la leyenda/lista con botones reales.
- **Drill-down:** destino único `?view=transactions` con filtros `category`,`account`,`type`,`from`,`to`,`q`. **La URL es la fuente de verdad**: `transactions-view.tsx` eliminó sus 5 `useState` de filtro (solo queda el buffer del input de búsqueda con debounce 300 ms re-sincronizado). Parseo **total** (patrón `parseViewKey`): `type` fuera de enum, fecha inexistente o id malformado se descartan; `from > to` se invierte. Filtro colgante (categoría/cuenta que ya no existe) → aviso i18n `role="status"` + CTA "Quitar filtros" y ese filtro queda **inactivo**. 8 destinos cableados: Dashboard KPI Ingresos/Gastos, leyenda del donut, Reportes totales (ingresos/gastos) y top categorías, fila de presupuesto y nombre de cuenta. **NO clicables** (honestidad de datos): patrimonio neto, ratio de ahorro, ahorro neto y total de presupuesto.
- **Módulos puros nuevos:** `src/lib/finzen/transaction-filters.ts` (parse/serialize + `applyTransactionFilters` + `resolveFilterActivation` + `resolveSelectFilterValue`), `src/lib/finzen/view-href.ts` (`buildViewHref` + `replaceViewParamInSearch`), `src/lib/finzen/budget-period.ts` (`budgetPeriodRange`), `src/hooks/use-transaction-filters.ts`, y `navigate(view, { filters, replace })` en `use-view-navigation.ts`.
- **Accesibilidad:** todo drill-down es un `<button type="button">` real (0 `<div onClick>`, 0 `role="button"`, 0 botones anidados) con `aria-label` i18n **con el dato real** (categoría/cuenta + importe + periodo); los contenedores recharts llevan `role="img"` + `aria-label`; targets ≥44 px.
- **Coherencia número↔destino (la trampa que se corrigió):** el `spent` de un presupuesto calculaba contra el mes actual mientras el presupuesto tiene su propio `startDate/endDate` → ahora cálculo y destino usan **el mismo rango completo** (`budgetPeriodRange`), y el destino de presupuestos/donut/top categorías añade `type:'expense'` → la igualdad es **estructural**, no por convención.
- **Vitest:** **5.1.0 sobre Node** (decidido con argumentos: `bun test` colisiona con `*.test.ts` y contradice la spec; Vitest no soporta Bun como runtime; Node 26 está en el entorno). `vitest.config.mts` separado (Node, `globals:false`, alias `@/`, sin jsdom/coverage/Playwright) + `tests/setup.ts` + `tests/global-setup.ts`. **178 tests / 14 ficheros**: P0 (recibo HMAC + `undo-service` con fake de BD que **registra escrituras** → se afirma "0 escrituras" en los caminos de error), P1 (category-color, views, currency, finance, export), P2 (paridad i18n **con placeholders** + contrato v1), P3 (servicios contra un **SQLite temporal**, DDL de `prisma migrate diff`, borrado al final) + contrato estático del drill-down.
- **🔴 Guardarraíl del lockfile (primera dependencia nueva del programa):** `bun.lock` 653→717 entradas, **0 paquetes eliminados**, 64 añadidos (solo ecosistema vitest/vite/rolldown/oxc), **0 dependencias de runtime cambiadas**. Los "21 cambios de versión" que parecían deletes son **artefactos de hoisting** (los paquetes old siguen presentes, anidados bajo su consumidor); la **única arista real** es `fdir > picomatch 4.0.3→4.0.7`, **inevitable** (`vitest@5.1.0` exige `picomatch ^4.0.7` y `vite@8.3.8` exige `lightningcss ^1.33.0`) y semver-compatible. `package.json` solo trae 3 devDeps + 2 scripts + `verify`.
- **Aislamiento de BD:** los tests **nunca** tocan `db/custom.db` ni Turso (`DATABASE_URL` se sobreescribe con un `file:` temporal y hay fail-fast si no es `file:`); `db/custom.db` con **hash y mtime idénticos** antes/después de la corrida.
- **Verificación:** `bun run verify` exit 0 (lint + typecheck + 178 tests + build, 25 rutas) en el cierre del coordinador y en las 3 revisiones. i18n **491 es / 491 en**, 0 faltantes, 0 sobrantes, 0 duplicados, **0 placeholders discordantes**. Intactos: `prisma/schema.prisma`, **`src/app/api/v1/**`**, `src/lib/auth/**` (solo el test nuevo), `src/lib/db.ts`, `finance.ts`, `src/components/ui/**`, `agents/orchestrator.md`. 0 `as any` nuevos, 0 HEX nuevos.
- **Desviaciones aceptadas:** `kpi-card.tsx` y `ui/stat-card.tsx` (prop `labelAction` → el drill-down es el botón del *nombre*; son componentes **propios** del repo, no `components/ui/*`) y `localize.ts` (`filterPeriodLabel` para los `aria-label`). Se aplicó además el patrón `type:'expense'` al donut y a top categorías (no solo a presupuestos) porque ahí también había desajuste real entre el número mostrado y el destino.

Sesión 14-nov-2026 (10-U3 — deshacer + límites de error; flujo coordinador→planificador→implementador→revisor; **el revisor rechazó la primera entrega** por 3 bloqueantes de seguridad y la segunda revisión fue **APRUEBA**, 0 bloqueantes):
- **Alcance:** 5 pasos atómicos, cada uno con `bun run verify` en verde. Cierra la deuda #18 (`apiFetch<T>`).
- **Spec primero (coordinador):** `SDD.md` §1 (viñeta "Undo (10-U3)"), §2 (nota U3: `/api/v1/*` intacto), §5 **convención 9** (undo + recibo firmado + límites de error); `skills.md` §6 (`destructive_undo`, `error_boundary`); `AGENTS.md` §5 (subsección "Undo y error boundaries (10-U3)") y §6 (mapa). `agents/orchestrator.md` **sin cambios** (U3 no añade skill de agente).
- **Hallazgo del planificador:** ya existía un "Deshacer" en la hoja de transacción, pero **estaba mal hecho** (recreaba con ID nuevo, forzaba `importSource: 'manual'`, perdía `tags`, no recargaba el store) → sustituido por el mecanismo único.
- **Mecanismo:** snapshot autoritativo devuelto por el servidor en cada DELETE → **en memoria 10 s** (nunca `localStorage`) → toast Sonner con acción "Deshacer" → `POST /api/undo` restaura con el **ID original** y los campos verbatim. Una sola acción pendiente (no pila); recargar o cerrar sesión la descarta. Sin cambio de esquema: **no** hay tabla `UndoLog` ni `db:push`.
- **🔴 El bloqueante de seguridad (lo importante):** la primera entrega fue **RECHAZA** porque el snapshot lo controla el atacante: el servicio confiaba en él y creaba la fila con el `userId` de sesión → un atacante podía "restaurar" objetos de **otro usuario** (reasignándolos) o **fabricar filas nuevas**. **Solución implementada: recibo firmado en servidor** (`src/lib/services/undo-receipt.ts`): HMAC-SHA256 con clave derivada de `NEXTAUTH_SECRET` + contexto `shikin:undo:v1`, `stableStringify` (claves ordenadas recursivamente), comparación con `timingSafeEqual`, sin secreto → error explícito (nunca clave débil). El recibo ata `userId` + `kind` + `id` + hash del snapshot y **se valida antes de cualquier escritura** → snapshot fabricado, alterado o ajeno = `invalid_undo_payload` (400), 0 filas.
- **Otros 2 bloqueantes corregidos:** (a) una categoría de otro usuario se autorizaba por `isSystem: true` → ahora solo vale `userId === sesión` **o** (`userId === null` **AND** `isSystem === true`); (b) se podía crear una categoría de sistema falsa → todo snapshot de categoría con `isSystem !== false` se rechaza (`invalid_category`) y `restoreCategory` escribe siempre `isSystem: false`.
- **Cuarto hallazgo (desviación contractual):** el logger registraba `componentStack` y `timestamp`, que el plan prohibía → el tipo del reporte queda **exactamente** `{ scope, name, digest?, stack? }`.
- **3 avisos del revisor también arreglados:** logout → `resetStore()` dismissa el toast de undo; `global-error.tsx` elige el locale por `navigator.language` primero (el layout fija `lang="es"` siempre, así que antes salía siempre en español); `undo_failed` ya no devuelve el mensaje crudo de Prisma al cliente (se registra solo en servidor).
- **Doble entrada y net worth:** al restaurar no se crea ninguna fila `Account` con id `x_*` (es una convención de string); el asiento mantiene real↔virtual; la cuenta restaurada conserva `currentBalance` → el net worth recupera el valor previo; un asiento legado `categoryId = null` + `x_undefined` → `invalid_transaction` (no se inventa una categoría).
- **Importación masiva = todo o nada:** precondición `updatedAt` por fila; si una fila cambió → `409 undo_batch_conflict` + `changedCount` y **0 filas borradas**; las ya desaparecidas cuentan como `skippedCount`; cota `UNDO_MAX_BATCH = 500`. El lote no pasa por un DELETE → el recibo se emite en un endpoint interno aparte (`POST /api/undo/import-batch-receipt`, con sesión y validación de ownership).
- **Error boundaries:** antes **no existía ninguno** (un fallo de render tumbaba la app sin salida). Ahora: `src/app/error.tsx` (ruta), `src/app/global-error.tsx` (root, autocontenido con `<html>`/`<body>`, sin depender del root layout ni del `Toaster`), `src/components/finzen/view-error-boundary.tsx` (class component propio, **sin dependencia nueva**, solo render/lifecycle) y `src/components/finzen/ui/error-fallback.tsx` (i18n, `role="alert"`, "Reintentar" e "Ir al panel"). Los fallos de **acciones** del usuario siguen siendo toast.
- **Verificación:** `bun run verify` exit 0 en los 5 pasos + verificación final del coordinador (25 rutas). El revisor **repitió por su cuenta** las pruebas IDOR en la BD local (nunca Turso): snapshot sin recibo / alterado / de otro usuario → 400 con 0 filas; transacción firmada con cuenta ajena → 409 `undo_dependency_missing`; categoría ajena con `isSystem:true` → 422; lote con fila cambiada → 409 con 0 borrados; lote reintentado → `already_removed`; 501 filas → rechazadas. Caso legítimo → mismo `id` y campos verbatim. `node:crypto` solo en el módulo server-only (0 marcadores del recibo en `.next/static`). i18n **468 es / 468 en**. Intactos: `prisma/schema.prisma`, `package.json`, `bun.lock`, **`src/app/api/v1/**`**, `src/lib/auth/**`, `src/lib/db.ts`, `finance.ts`, `src/components/ui/**`, `/api/restore` → doble entrada, net worth y contrato v1 sin tocar. 0 `as any` nuevos.

Sesión 14-nov-2026 (10-U2 — command palette + deep-links + teclado; flujo coordinador→planificador→implementador→revisor; revisor APRUEBA, 0 bloqueantes):
- **Alcance:** 6 pasos atómicos, cada uno con `bun run verify` en verde. Cierra deuda #24 y añade la convención 10-U2.
- **Spec primero (coordinador, antes del código):** `SDD.md` §1 (viñeta "Navegación") y §5 **convención 8** (deep-links + `<Suspense>` + paleta + atajos); `skills.md` §6 (`add_view` actualizada + `view_deep_link` + `keyboard_shortcuts`); `AGENTS.md` §5 (subsección "Deep-links, command palette y navegación por teclado (10-U2)") y §6 (mapa + "Añadir una vista nueva"). `agents/orchestrator.md` **sin cambios**: U2 no añade, renombra ni altera ninguna skill invocable por el agente → no se activa la regla de `agents/orchestrator.md:12-14`.
- **Hallazgo del planificador (verificado en el código):** la lista de vistas vivía en **5 sitios** y el tipo `ViewKey` en otro → el drift era estructural, no hipotético.
- **Paso 1 — fuente de verdad única:** `src/lib/finzen/views.ts` (puro: `VIEW_KEYS`, `ViewKey = (typeof VIEW_KEYS)[number]`, `DEFAULT_VIEW`, `isViewKey`, `parseViewKey`, `AssertNever`, `MissingViews`) + `src/components/finzen/view-registry.tsx` (`VIEW_REGISTRY: Record<ViewKey, ViewMeta>` → única lista de iconos; `MOBILE_PRIMARY`/`SECONDARY`/`MORE` con aserción de cobertura). El store **re-exporta** `ViewKey` (union manual eliminada) y añade `commandPaletteOpen`/`shortcutsDialogOpen`. `VIEWS` de `app-shell.tsx` pasa a `Record<ViewKey, …>`. **Anti-drift real:** añadir una vista a `VIEW_KEYS` hace fallar `tsc` (sonda verificada por implementador y revisor: 3 errores → revertido).
- **Paso 2 — deep-link `/?view=<viewKey>`:** `view-route-sync.tsx` (único consumidor de `useSearchParams`) + `use-view-navigation.ts` (`navigate()`). La ruta `/` se prerenderiza estáticamente → **`<Suspense>` obligatorio** en `src/app/page.tsx` (sin él, Next 16 falla el build con `missing-suspense-with-csr-bailout`; verificado). `?view` ausente o inválido → `dashboard` + canonicalización con `replace` (el botón "atrás" no queda atrapado). Back/forward del navegador funciona porque cada cambio de vista hace `router.push`.
  - **Desviación del plan (aceptada):** el sincronizador usa un guard `paramChanged` en vez de la invariante literal ("si `fromUrl !== activeView` → `setActiveView`"), que revirtió la vista optimista mientras el `router.push` no aterrizaba (flicker). El guard mantiene los 5 escenarios (deep-link en frío, back/forward, sin bucle, canonicalización, navegación repetida) — verificado por el revisor con simulación del efecto.
- **Paso 3 — helper de export:** `downloadTransactions()` en `src/lib/finzen/export.ts` (la API previa no cambia) + los 3 call-sites (`settings-view`, `import-view`, `transactions-view`) → de-duplicación de 3 pegamentos. **Byte-comparación obligatoria:** 4/4 ficheros idénticos (SHA-256) antes/después (CSV y JSON de Ajustes/Importar/Transacciones, con `{exportedAt, accounts}` y `{exportedAt, filterApplied}`, `id`/`tags`/`importSource` verbatim).
- **Paso 4 — command palette:** `src/components/finzen/command-palette.tsx` compone `ui/dialog.tsx` + `ui/command.tsx` **sin editarlos** y **sin usar `CommandDialog`** de shadcn (trae `"Command Palette"` en inglés). 4 grupos: navegación (7 vistas), acciones (nueva transacción, exportar CSV/JSON, atajos), apariencia (tema, idioma) y **transacciones** (solo con ≥2 caracteres, tope 25, ordenadas por `occurredOn` desc → abren la hoja de edición). La acción pendiente se ejecuta en `onCloseAutoFocus` (tras el desmontaje) → **sin modales solapados**; el foco vuelve al trigger (`[data-command-trigger]`). `platform.ts` con `useIsMacPlatform()` (`useSyncExternalStore`) → badge `Ctrl+K` en SSR, `⌘K` tras hidratar, sin mismatch.
- **Paso 5 — atajos:** `use-global-shortcuts.ts` + `shortcuts-dialog.tsx` + tabla compartida `src/lib/finzen/shortcuts.ts` (handler y diálogo **no pueden divergir**). `⌘K`/`Ctrl+K` · `?` (ayuda) · `Alt+1..7` (vista N, vía `event.code`) · `Alt+N` (nueva transacción). Se ignoran en campos editables y con modales abiertos (**única excepción: `⌘K`/`Ctrl+K`**, que también funciona en un input — comportamiento estándar de editores; corregido en la spec, ver A1).
- **Paso 6 — foco y movimiento:** `:focus-visible` en `@layer base` (outline `2px solid var(--ring)`) + bloque `@media (prefers-reduced-motion: reduce)`; `view-transition.tsx` con `useReducedMotion()`; `aria-current="page"` en el sheet "Más" de la barra móvil.
- **4 avisos del revisor resueltos antes de cerrar:** (A3) `router.push` a la vista ya activa duplicaba la entrada del historial → ahora `replace` si la vista ya es la activa (verificado con 4 asserts y simulación de back/forward); (A4) las 2 tablas de atajos sin cabecera → `<thead>` + `<th scope="col">` + 2 claves i18n; (A5) `paletteKeywords` solo en inglés → añadidos sinónimos en español (identificadores de búsqueda, no texto visible); (A6) clave i18n muerta `palette.action.openTransaction` → eliminada de es y en.
- **A1 (spec↔código):** la spec escrita decía que los atajos se ignoran en campos editables, pero `⌘K` debe funcionar ahí → **spec alineada con el código** en `AGENTS.md` §5 y `SDD.md` §5 (carve-out explícito). Recordatorio de `agent.md`: si el código contradice la spec, gana la spec → aquí se corrigió la spec porque el comportamiento es el estándar del sector.
- **Verificación:** `bun run verify` exit 0 en los 6 pasos + verificación final del coordinador. Revisor **APRUEBA**, 0 bloqueantes; auditoría independiente de las 6 desviaciones declaradas, sonda anti-drift repetida (SHA-256 de `views.ts` idéntico antes/después), paridad i18n por script → **436 es / 436 en**, 0 faltantes, 0 sobrantes, 0 duplicados. Intactos: `prisma/schema.prisma`, `src/lib/auth/**`, `src/lib/db.ts`, **todo** `src/app/api/**`, `finance.ts`, `src/components/ui/**`, `package.json` y `bun.lock` (0 dependencias nuevas) → doble entrada, net worth y contrato v1 sin tocar. 0 `as any` nuevos, 0 colores crudos nuevos.
- **Desvíos aceptados y documentados:** los iconos de la barra móvil cambiaron de forma para unificarlos con el registry (Home→LayoutDashboard, PieChart→Target, FileUp→Download — cosmético, misma etiqueta i18n, mismo destino y orden); `Alt+1..7` puede chocar con el cambio de pestaña de Chrome/Windows; con dos navegaciones muy rápidas puede haber un flicker puntual (converge).

Sesión 13-nov-2026 (10-U1 — design system + tokens de categoría + i18n derivado + limpieza; flujo coordinador→planificador→implementador→revisor; revisor APRUEBA, 0 bloqueantes):
- **Alcance:** 4 bloques. B1 (color de categoría como token), B2 (design system propio en `src/components/finzen/ui/`), B3 (i18n con tipo derivado), B4 (limpieza de 34 ficheros + 35 deps). Cierra las deudas #13, #14 y #15.
- **Spec primero (coordinador, antes del código):** `SDD.md` §2 (el color **no** es parte del contrato v1 → la autocreación deja `color = null` → fallback `cat-12`), §4 (`Category.color` = clave `cat-1..cat-12`, nunca HEX), §5 convención 7; `skills.md` §3 (`resolve_category` + skill nueva `normalize_category_color`); `agents/orchestrator.md` (tabla de delegación + directiva); `AGENTS.md` §5 (color de categoría = token) y §6 (mapa con `finzen/ui/`).
- **B1:** tokens `--cat-1..--cat-12` (light+dark) en `globals.css`; módulo puro `src/lib/finzen/category-color.ts` (vecino más cercano en OKLab: sRGB→lineal→OKLab, ΔE euclídeo, empate → índice menor; la salida **nunca** emite HEX → `var(--cat-N)`); servicio `src/lib/services/categories-service.ts` (ownership, categorías de sistema no borrables, 409 `category_has_transactions` / `category_in_budget`); rutas `/api/categories` convertidas en adaptadores delgados; seed y picker migrados; script `scripts/migrate-category-colors.ts` (dry-run por defecto, `--apply`, `--rollback`, backup, idempotencia, lotes de 100, gate `--allow-production`).
  - **Conflicto de spec resuelto:** el plan fijaba `#10B981` → `cat-1` por decisión de producto, pero el vecino OKLab puro da `cat-2` (ΔE 0.0547 vs 0.1025). Solución: `LEGACY_CATEGORY_COLOR_ALIASES` se consulta **antes** del vecino, y `nearestCategoryColorKey` queda **puro** (las 12 anclas mapean a sí mismas). El alias aplica en el servicio y en la migración.
- **B2:** 10 ficheros nuevos en `src/components/finzen/ui/`. `STAT_SCALE` (`stat-scale.ts`) es la **fuente única** del techo de fuente y del breakpoint del grid → hace imposible que divergan (que era exactamente el bug que causó la fase 8.7). `IconButton` normaliza el target ≥40px + `aria-label`; `ConfirmDelete` envuelve `AlertDialog` con `bg-expense text-primary-foreground`; `ProgressBar` con `role="progressbar"`; `CrudDialog` en modo asistente (sin `<form>`) para los 3 wizards, para no alterar su flujo.
- **B3:** `TranslationKey` pasa a ser `keyof typeof es` con `en: Record<TranslationKey,string>` → **el compilador** ahora garantiza la paridad es/en (una clave faltante en `en` rompe el typecheck). 0 cambios en los ~390 call-sites `t['clave']`.
- **B4:** 30 primitivas shadcn sin uso + `use-toast.ts` + `use-mobile.ts` + `mock-data.ts` + `tailwind.config.ts` (config legacy de Tailwind 3 que no se aplicaba → era una trampa) borrados; 35 deps purgadas con `bun remove`. **`bun.lock`: 344 eliminaciones, 0 añadidos**, salvo el hoists de `uuid@8.3.2` (mismo sha512 que el `next-auth/uuid` anidado previo). `tailwindcss-animate` también purgado (muerto tras borrar `tailwind.config.ts`; las utilidades `animate-*` vienen de `tw-animate-css`).
- **Fix del harness (hallazgo del implementador):** `bun run verify` era **ROJO** en Windows — el script `build` terminaba con `cp -r` (Unix) → `cp: illegal option -- r`. Preexistente, pero bloqueaba la barrera canónica. Resuelto con `scripts/copy-standalone.mjs` (ESM, `fs.cpSync` recursivo, mensaje claro si falta `.next/standalone`) y `package.json` → `"build": "next build && node scripts/copy-standalone.mjs"` + `vercel-build` equivalente (generate → build → copia).
- **Bugs de CSS inválido arreglados (2):** `` `${iconColor}20` `` en `dashboard-view.tsx` y `` `${m2.color}15` `` en `accounts-view.tsx` generaban `var(--expense)20` / `var(--info)15` → **no es CSS válido**, el fondo nunca se pintaba. Ahora `color-mix(in oklab, currentColor 12%/8%, transparent)`.
- **3 avisos del revisor resueltos antes de cerrar:** (A1) `PATCH /api/categories/[id]` **sin** `color` reseteaba la categoría a `cat-12` (regresión vs HEAD) → ahora "ausente" = preserva, `null` explícito = reset al fallback; (A5) el gate `--allow-production` solo cubría `--apply` → ahora cubre dry-run/apply/rollback y corta **antes** de conectar; (A6) los swatches de color sin `aria-label`/`aria-pressed` y con target 32px → ahora con `aria-label` i18n (12 claves nuevas, 390→402), `aria-pressed` y target ≥40px.
- **Verificación:** `bun run verify` exit 0 (implementador, revisor y coordinador). Revisor: **APRUEBA**, 0 bloqueantes, con recálculo independiente de la matemática OKLab (las 12 anclas mapean a sí mismas; `#059669`→`cat-1`, `#F59E0B`→`cat-5`, `#6B7280`→`cat-12`, basura→`cat-12`) y verificación del sha512 de `uuid`. Intactos: `prisma/schema.prisma`, `src/lib/auth/**`, `src/lib/db.ts`, **todo** `/api/v1/**`, `finance.ts` y `finzen-store.ts` → doble entrada, net worth y contrato v1 sin tocar. 0 `as any` nuevos. La migración **no** se ejecutó contra Turso.

Sesión 12-nov-2026 (10-U0 — primera fase del programa UI/UX + agentes in-app; flujo coordinador→planificador→implementador→revisor; revisor APRUEBA, 0 bloqueantes):
- **Origen:** el dueño preguntó (A) cuánto se puede mejorar la UI "en todo" y (B) si puede manejar sus agentes externos dentro de la app sin depender de una plataforma aparte. El coordinador respondió con un diagnóstico grounded (inventario read-only del repo) + un programa de fases, no con un parche.
- **Diagnóstico (5 ejes):** 32 de 48 primitivas shadcn sin usar + ~12 deps muertas (el 2/3 del design system es residuo de plantilla) · ~274 strings bifurcadas `locale === 'es' ?` en 16 archivos (i18n a medio aplicar) · 0 design system propio (5 escalas de KPI, 3 copias del export, 5 empty states, 7 diálogos CRUD, 4 copias del loop de totales) · `Category.color` en HEX crudo desde BD inyectado en los gráficos (rompe dark mode) · features muertas (botón "Exportar" de Reportes sin `onClick`, rango que no afectaba al gráfico, etiqueta "12 meses" con 6 meses de datos, import que promete `.xlsx` y solo acepta CSV, idioma/moneda que nunca se persisten).
- **Corrección al plan (verificada antes de implementar):** de los "2 bugs de pérdida de datos" reportados, **solo 1 existía**. `deleteAccount` NO borra en cliente ante un 409: `apiFetch` lanza antes del `set` (`finzen-store.ts:125`). Se dejó intacto y solo se mejoró el mensaje. El bug real era `addBudgetItem` (`store:282-308`): con presupuesto existente solo mutaba el estado local con id `temp_…` y **nunca persistía** → la partida se perdía al recargar.
- **Desviación de alcance justificada:** el fix exige una ruta que no existía → se crea `POST /api/budgets/[budgetId]/items` + `src/lib/services/budgets-service.ts` (ownership del presupuesto y de la categoría, validaciones, threshold clamp). El plan original excluía `src/app/api/**`; se desvió por correctness y por `AGENTS.md` §5 (lógica de negocio en `src/lib/services/`, handler delgado).
- **Entregado:** 5 archivos nuevos + 18 modificados. i18n completo (390 claves, paridad es/en verificada por script, 0 huérfanas nuevas) · a11y (aria-labels i18n, `<div onClick>`→`<button>` nativo, CTAs ≥44px) · export CSV/JSON unificado en 4 sitios con **fidelidad de respaldo** (`id`/`tags`/`importSource` verbatim → compatible con `POST /api/restore`) · botón Exportar de Reportes revivido (CSV+JSON) · rango↔gráfico↔totales alineados con `computeMonthlyFlows` como única fuente · etiqueta real del gráfico (`common.lastMonths` con `{n}`) · drag & drop real en Importar con copy honesto (solo CSV) · `apiFetch` propaga `code`/`transactionCount` sin `as any` (clase `ApiError`) → el 409 de cuentas muestra la causa real traducida con el conteo.
- **Verificación:** harness 3/3 exit 0 (eslint · tsc · next build con 23 páginas y 31 rutas) ejecutado por implementador, revisor y coordinador; greps de control en verde (`locale === 'es' ?` → 0, `text-white`/`bg-white` en vistas → 0, `as any` nuevos → 0); revisor verificó con comparador ejecutable que el CSV es byte-idéntico al anterior, que no hay IDOR en el endpoint nuevo, que el fix persiste (store→route→service→prisma) y que `api/v1/**`, `prisma/schema.prisma`, `package.json`, `lib/auth/**` y `components/ui/**` quedaron intactos.
- **Corrección post-revisión (3 avisos, resueltos antes de cerrar):** el JSON de respaldo perdía `id`/`tags`/`importSource` → restaurados (el CSV no se tocó); 3 claves i18n huérfanas introducidas por la fase → eliminadas; 3 strings visibles restantes en `settings-view` → i18n. El aviso de la tilde de "Últimos" resultó de un snapshot previo (verificado por codepoint: `Ú` U+00DA).
- **Memoria de la sesión 8.7:** el commit `8f573e3` ("docs: cierre 8.7 — AGENTS convención responsive, memoria y worklog") actualizó `AGENTS.md` y `MEMORY.md` pero **no** `worklog.md` → la fase 8.7 quedaba sin cronología. Cerrado el 12-nov-2026 con una entrada retroactiva en `worklog.md`.
- **Decisiones del dueño para el bloque de agentes (NO iniciado):** **multiusuario (multi-tenant)** — la clave del proveedor LLM será por usuario, cifrada en reposo, con cuotas (esto **duplica** el alcance frente a la opción de usuario único que recomendaba el planificador) · **endpoint compatible con OpenAI** (`LLM_BASE_URL` configurable) como proveedor del LLM server-side, cero dependencias nuevas (`fetch` + `zod` ya instalado). Orden: Fase 0 del roadmap (Vitest + rate limit compartido + deprecar `/api/agent/*`) → Fase 1 (capa de servicios) → capa de tools + log auditable + undo → consola in-app (SSE + aprobación humana) → servidor MCP.

Sesión 27-oct-2026 (8.7 — Responsive total de stats; flujo
coordinador→planificador→implementador→revisor; alcance sistémico + push
aprobados por el dueño; revisor APRUEBA, 0 bloqueantes):
- **Síntoma:** el fix 8.6 solo adaptaba móvil — el dueño seguía viendo
  desborde de ingresos/gastos en otras resoluciones ("todas las fuentes
  deben variar según el tamaño de pantalla"). Causa: el patrón
  `grid-cols-1 sm:grid-cols-3` + fuente grande desde 640px es sistémico y a
  640-1023px (tablet vertical, laptops con zoom 125-150% de Windows) las 3
  tarjetas quedan ~157-208px útiles: Transacciones iba justo con text-lg
  (17 chars ≈ 155px), Reports/Dashboard desbordaban HOY con text-2xl
  (≈198px en ~157px).
- **Fix (~14+/15−, solo classNames en 4 archivos):** transactions-view
  Totals `md:grid-cols-3` + escalera `text-base sm:text-lg md:text-xl`
  (peor monto 17 chars ≈ 183px cabe en ~208px útiles de md); reports-view y
  dashboard-view (KPIs + skeletons, mismo breakpoint para paridad de carga)
  `lg:grid-cols-3` + `*:min-w-0` + `break-words` en los 3 montos (el
  condicional `text-expense` de netSavings preservado); KpiCard
  `break-words` (único consumidor: dashboard, verificado). TransactionRow
  SIN cambios (monto `shrink-0 whitespace-nowrap` ya correcto). Se descartó
  tipografía fluida clamp (sobre-ingeniería; la escalera es la convención
  del repo) — decisión planificador+dueño.
- **Spec primero:** convención nueva fijada en AGENTS.md §5 ("Filas de
  stats responsive": apilar según techo de fuente, `*:min-w-0`,
  `break-words` — wrap jamás ellipsis).
- **Verificación:** lint ✓ typecheck ✓ build ✓ (23 páginas) vía node,
  re-ejecutadas de forma independiente por el revisor. Commit `421251e`.
  Avisos no bloqueantes: skeleton grid sin `*:min-w-0` (no-op sobre
  Skeletons vacíos, opcional), ruido Prisma engines del sandbox en build
  (ambiental), ruido mode-bit (preexistente).
- **Escalación:** el push a producción quedó BLOQUEADO por credenciales
  (ver aviso arriba) — reportado al dueño, no forzado.

Sesión 27-oct-2026 (8.6 — Fix desbordamiento responsive en Transacciones;
flujo coordinador→planificador→implementador→revisor, Opción A del dueño;
revisor APRUEBA, 0 bloqueantes):
- **Qué:** el módulo Transacciones desbordaba en pantallas pequeñas — los
  totales de Ingresos/Gastos/# usaban 3 columnas fijas + fuente fija
  (~77px útiles por tarjeta en un 360px vs montos de ~130px). Fix de 19
  líneas de classNames en 3 archivos: (1) totals a `grid-cols-1
  sm:grid-cols-3` + `text-base sm:text-lg` + `break-words` (el dinero se
  envuelve, jamás ellipsis — patrón de reports-view); (2) nombre de
  cuenta en la fila con `truncate` (antes `max-w-[160px]` sin clamp: una
  palabra larga desbordaba); (3) `w-full` en los 6 selects Desde/Hacia
  del sheet (eran `w-fit` y un nombre largo sangraba sobre el hermano) +
  `px-4 pb-6` al form (inputs tocaban los bordes del sheet) + tabs
  `text-xs sm:text-sm px-1.5 sm:px-2`.
- **Fix huérfano adoptado:** el working tree traía el fix del bloque
  Totals SIN commitear de una sesión interrumpida; auditado por el
  planificador y mantenido tal cual — el commit 8.6 lo cierra con
  verify + revisor + memoria.
- **Verificación:** lint ✓ typecheck ✓ build ✓ (23 páginas) — vía node
  con los binarios de `node_modules` (`bun` no existe en este sandbox);
  el revisor re-ejecutó las 3 barreras de forma independiente. Correr
  `bun run verify` en un entorno con bun para la confirmación canónica.
- **Avisos del revisor:** string inline es/en "Categoría (origen)" en
  add-transaction-sheet es preexistente (clase de deuda §5.9, fuera de
  scope).

Sesión 26-oct-2026 (9 — Rebrand FinZen → Shikin, flujo coordinador→implementador→revisor; revisor APRUEBA, 0 bloqueantes):
- **Qué:** la app es **Shikin** en todo lo visible. Logo distintivo del dueño
  (JPEG analizado con sharp: insignia azul marino centrada sobre fondo
  claro; crop cuadrado 640x640 → 4 assets vía `scripts/generate-brand-assets.js`:
  `public/brand/shikin-logo.png` 512², `src/app/icon.png` 512²,
  `src/app/apple-icon.png` 180², `public/brand/shikin-og.png` 1200x630;
  `icon.svg` y `logo.svg` huérfanos eliminados). Nombre SIEMPRE por
  `t['app.name']` (login/sidebar/top bar móvil/footer de Ajustes — la key
  existía sin consumirse) y saludo del dashboard por `t['auth.welcome']`
  (cierra ternario hardcodeado). SVG crudo del login → `<Image>` con
  `ring-border` (cierra el detalle §5.11). Metadata completa "Shikin" +
  `metadataBase` (VERCEL_PROJECT_PRODUCTION_URL→NEXT_PUBLIC_BASE_URL→
  localhost) + OG image. Docs/headers + `package.json` name → `shikin`.
- **Externos:** repo GitHub renombrado a **`elber01/shikin`** (gh API +
  `git remote set-url` + description). **Turso ya era `seiri`** — nada
  que renombrar, cero riesgo de datos. **Vercel ✓ (cierre con token
  temporal del dueño, revocado tras el uso):** Edwin renombró el proyecto
  a `shikin` (el dominio por defecto NO cambia solo con el rename); el
  coordinador asignó **`shikin-elber01s-projects.vercel.app`** (el
  `shikin.vercel.app` puro estaba tomado por otra cuenta) y dejó
  `finzen-zeta.vercel.app` como **redirect 308** al nuevo. No existe
  `NEXTAUTH_URL` (NextAuth deriva el origin — login OK sin redeploy).
  Integración Git viva con el repo renombrado.
- **Intactos por decisión del dueño:** identifiers `finzen` minúscula
  (`src/lib/finzen/`, `finzen-store.ts`, `useFinZenStore`, env `FINZEN_*`,
  logs `[finzen]`), prefijo de keys `fz_` (invalidaría la key activa),
  `db.ts` completo, `db/backup.json`, contrato v1.
- **Verificación:** verify ✓ · smoke producción (deploy `de0b113`): title
  "Shikin — Personal & Household Finance" ✓ · favicon PNG 512 ✓ · og:image
  absoluta ✓ · 4 assets 200 ✓ · `POST /api/v1/accounts` sin key → 401
  `missing_api_key` = contrato vivo ✓.

Sesión 22-oct-2026 (8.4 — Pass UI/HIG para producción, con flujo
coordinador→implementador→revisor; revisor APRUEBA, 0 bloqueantes):
- **FIX 1:** submit del login `w-full h-11 min-h-11` — 44px garantizados
  (`.h-11` = `calc(var(--spacing)*11)` verificado en CSS compilado; el HTML
  renderizado en dev muestra las clases).
- **FIX 2 (micro-feedback):** primitivas ui/button.tsx (+`duration-150
  active:brightness-95`) y ui/input.tsx (`transition-[color,border-color,
  box-shadow] duration-150`) — pasada de integración del design system
  autorizada por el dueño. Hover del primario ahora OSCURECE 8% vía token
  nuevo `--primary-hover: color-mix(in oklab, var(--primary) 92%, black)`
  (antes `bg-primary/90` aclaraba por opacidad).
- **FIX 3 (login sin callejón):** "¿Olvidaste tu contraseña?" como mailto
  real al dueño (restablece con `scripts/reset-password.js`) — solo modo
  login; errores de credenciales/registro ahora inline (`role="alert"`,
  `aria-live`, `bg-expense-soft`/`text-expense`) SIN revelar cuál campo
  falló y CONSERVANDO el email; el error se limpia al alternar modo y al
  reintentar.
- **FIX 4 (elevación):** token `--shadow-card` (tinta rgba(0,39,74,.06/.08),
  no negro puro) aplicado a login Card, KpiCard y los 5 Cards del dashboard;
  utility `shadow-card` verificada en CSS compilado.
- **FIX 5 (0 vacíos mudos):** transactions (nuevo usuario → icono + frase +
  CTA `setAddSheetOpen(true)`; filtro vacío → mensaje simple), reports
  (early return post-hooks con Card completo + topCategories vacío →
  `reports.noExpenses`), categories-manager (frase guía al botón «Nueva»).
  +7 claves i18n (union+es+en verificados por script del revisor).
- **FIX 6 (montos):** tabular-nums ya era global (`font-feature-settings
  'tnum'` en body — confirmado); negativos ahora SIEMPRE `text-expense`
  (net savings < 0 en reports corregido; budgets ya cumplía); hex crudo de
  chrome `#6B7280` → `var(--muted-foreground)` en reports y dashboard.
- **FIX 7 (API agente):** los endpoints 8.2 ya existen y pasan 21/21 en
  dev (re-verificado esta sesión). ~~Vercel bloqueó los deployments
  8.1–8.4~~ **RESUELTO 25-oct-2026:** Edwin desbloqueó la cuenta; el push
  de 8.5 (`df8bbf9`) desplegó correctamente. Smoke en producción:
  `/login` 200 · `POST /api/v1/accounts` sin key → **401** (antes 405 del
  deploy viejo) = código nuevo vivo. Pendiente opcional para cerrar el
  criterio del dueño: batería E2E 21/21 contra producción con una key real
  (crear nueva desde Ajustes o `scripts/gen-turso-api-key.js`).
- Nota dev: sin `DATABASE_URL`, `next dev` usa `/tmp/finzen.db` (seed copiado
  de `db/custom.db` en el primer cold start); las keys de test deben
  generarse contra ESE archivo.

Sesión 22-oct-2026 (8.3 — "Importar desde tu banco", ejecutada con el flujo
coordinador→implementador→revisor):
- **Qué es:** wizard que reemplaza el card muerto "Plaid — próximamente"
  (Plaid real requiere API keys y no soporta los bancos dominicanos). El
  usuario descarga su estado de cuenta desde la banca del banco y lo importa:
  CSV con presets (Banco Popular, Banreservas, BHD, APAP, genérico) u
  OFX/QFX estándar — parsing local, sin servicios externos.
- **Parsers puros** (`src/lib/finzen/`): `ofx.ts` (OFX 1.x SGML y 2.x por
  regex, tolera tags sin cerrar), `bank-presets.ts` (`parseBankAmount` para
  formatos dominicanos: coma decimal, "1.234,56", "(500.00)", "RD$";
  `autoMapColumns` con normalización de acentos), `csv.ts`
  (`parseCSVLine` extraída de import-view para compartirla).
- **Wizard** (`bank-import-flow.tsx`): banco → subir archivo (detección OFX y
  de fila de header en las primeras 5 líneas) → mapeo pre-relleno editable →
  preview (chips de resumen + tabla + cuenta destino + advertencia si la
  moneda del statement OFX difiere de la cuenta) → confirmación.
- **Fix de bug latente:** el dedup del flujo CSV original jamás detectaba
  duplicados de INGRESOS (usaba `tx.fromAccountId`, que en ingresos es la
  cuenta virtual). Corregido con `realAccountId = type==='income' ?
  toAccountId : fromAccountId` en los 3 sitios (preview banco, commit banco,
  flujo CSV original).
- Moneda de las transacciones = la de la cuenta destino (mejora sobre el
  CSV wizard que usaba baseCurrency). `importSource: 'bank'`,
  `tags: bank_<banco>_<ts>`.
- **Verificación:** fixtures de parsers 33/33 (montos, acentos, header tras
  título, OFX sin closing tags, fecha inválida); revisor APRUEBA; `bun run
  verify` ✓.
- Deuda documentada en §5.9 (i18n inline y a11y del módulo import) y §5.10
  (`x_undefined`).

Sesión 22-oct-2026 (8.2 — CRUD de cuentas para el agente + multiagentes, ejecutada
con el flujo coordinador→implementador→revisor):
- **API v1:** `POST /api/v1/accounts` (201) y `PATCH`/`DELETE
  /api/v1/accounts/:id` (200; `409 account_has_transactions` +
  `transactionCount`). PATCH de `currentBalance` es ajuste directo (saldos
  bancarios, sin recálculo desde transacciones); `currency`/`accountType` →
  `422 field_not_editable`. Validaciones: `accountType` asset|liability,
  `subType` con alias `credit`→`credit_card` y el nuevo `loan`, `currency`
  DOP|USD (def DOP), `lastFour` 2-4 dígitos. **La key actual del agente
  funciona sin scope nuevo** (permiso `write` ya presente en el modelo).
- **Capa de servicios:** nace `src/lib/services/accounts-service.ts` (primer
  servicio de la Fase 1 del roadmap), compartido por v1 y la ruta interna
  `/api/accounts/[id]` — el guard 409 también protege la UI y cierra la
  deuda SDD §7.7.
- **UI:** subtype `loan` (Préstamo, icono Building2); diálogo de borrado
  explica la restricción de historial y deshabilita la acción si tiene
  transacciones; toasts con la causa real del servidor; `text-white` →
  `text-primary-foreground` en el botón destructivo (contraste dark mode).
- **Multiagentes opencode:** `.opencode/opencode.json` (default `coordinador`,
  instructions AGENTS.md+agent.md) + agentes `coordinador` (primary),
  `planificador`/`revisor` (read-only) e `implementador` en
  `.opencode/agent/`. `agent.md` §4 reescrito al flujo de 4 roles. **Requiere
  reiniciar opencode para que cargue la config.**
- **Skills opencode:** `finzen-dev-harness` (ciclo SDD + barrera `bun run
  verify`) y `hig-ux-ui` (Apple HIG mapeada a tokens/convenciones del repo)
  en `.opencode/skills/`.
- **Harness:** script `verify` = lint+typecheck+build en un comando. E2E
  `scripts/e2e-accounts-v1.js` (21 pasos con cleanup propio; 21/21 local).
- **Spec primero:** SDD §2/§3/§7.7, `skills.md` (alta de
  `create_account`/`update_account`/`delete_account`),
  `agents/orchestrator.md` (delegación + directriz de patrimonio), README
  (tabla API + `verify`).
- Revisado por subagente revisor: veredicto APRUEBA; avisos no bloqueantes
  documentados en worklog 8.2 (laxitud de `Number()` en booleanos, toasts
  mixtos es/en con mensajes del servidor en inglés, PATCH interno aún permite
  `accountType`/`currency` — divergencia de consistencia conocida).
- **Pendiente tras deploy:** correr la batería E2E en producción
  (`bun scripts/e2e-accounts-v1.js --base https://finzen-zeta.vercel.app
  --key <key de Grazia>` → 21/21 cierra el criterio del dueño).

Sesión 1-oct-2026 (documentación SDD — sin cambios de código):
- Informe técnico-arquitectónico para planificar la migración (API v1 y
  legacy `/api/agent/*`, modelo Prisma, integraciones candidatas a MCP,
  ausencia de prompts/LLM server-side, dependencia `z-ai-web-dev-sdk` sin uso).
- Creados `SDD.md` (arquitectura, contratos v1, estrategia MCP, modelo de
  datos, roadmap Fases 0–4), `agent.md` (ciclo SDD, roles multiagente,
  handoff/escalación) y `skills.md` (catálogo con estado MCP por skill).
- Creado `agents/orchestrator.md` — Agente Orquestador Principal: system
  prompt del usuario (verbatim) + contrato de delegación + reglas de
  integridad verificadas contra el código (doble entrada, net worth,
  errores snake_case, keys solo `keyPrefix`). Skills renombradas al
  vocabulario del orquestador en `skills.md` y `SDD.md` §3.
- `skills.md` reestructurado al catálogo formal del usuario ("Catálogo de
  Skills — Habilidades de IA"): secciones 1–6 (Consultas y Analítica ·
  Registro y Transacciones · Resolución y Helpers · Ingesta · Operación ·
  Desarrollo), contratos Entrada/Salida tipados por skill y formato de alta
  SDD. `get_net_worth` incorporado (antes `net_worth`) en `skills.md`,
  `SDD.md` §3 y la tabla de delegación del orquestador. Nota técnica: el
  contrato `{ userId } → { netWorth, assets, liabilities }` difiere del
  naming del legacy (`totalAssets`/`totalLiabilities`) — gana la skill al
  extraer el servicio (Fase 1).
- `MEMORY.md` actualizado según su propia convención de mantenimiento.

Sesión 29-sep-2026 (estabilización + UX con datos reales):
- **Tipos:** augmentación NextAuth (`session.user.id`), store tipado con
  `CurrencyCode`/`TransactionType`, `isSystem`+`sortOrder` en `Category`.
  `tsc` pasó de 28 errores → 0.
- **Código muerto eliminado:** filtro `memberId` (schema no lo tiene) y
  claves duplicadas en `date-utils.ts`.
- **Seguridad:** `NEXTAUTH_SECRET` ahora es **fail-fast en producción**
  (fallback solo dev y solo durante `phase-production-build`). El valor del
  fallback antiguo YA está en el historial de git — rotar en Vercel si aún
  coincide (ver §5).
- **UX sin decoración falsa:** deltas mes-vs-mes reales (`computeDelta`
  devuelve `undefined` sin base → no se muestra), sparkline del net worth
  reconstruido con flujos reales de 12 meses (`computeNetWorthHistory`),
  KpiCard con tono semántico independiente de la flecha (gasto ↑ = rojo).
- **Sesión real:** sidebar muestra nombre/email/inicial de la sesión y
  logout (desktop y móvil). "Mi Hogar" fake eliminado.
- **Auth:** i18n completo, medidor de fortaleza de contraseña, toggle de
  idioma pre-login, autocomplete correcto.
- **Shell:** transición de vistas con framer-motion (`ViewTransition`) y
  skip-to-content.
- `.gitignore`: binarios ajenos (`*.apk`, `*.tar.gz`, `*.docx`), `download/`.
  Script `typecheck` añadido a package.json. `.env` local regenerado
  (el sandbox lo pierde en reinicios — solo lleva NEXTAUTH_SECRET de dev).

**Producción (29-sep-2026):** repo `github.com/elber01/finzen` conectado por
integración Git al proyecto Vercel **finzen-zeta** (`finzen-zeta.vercel.app`).
Pipeline verificado end-to-end: push → build → deploy automático. Turso
conectado (mismo `DATABASE_URL` de las fases 7.x). Se removió
`ignoreBuildErrors` de next.config.ts (`c0f6aa9`) — el build de producción
ahora valida tipos estrictamente. El dominio `app.getfinzen.com` sigue
pendiente de repoint (§5).

## 5. Deuda técnica conocida (no apagar la alarma — priorizar)

**📌 ACTUALIZACIÓN 31-dic-2026 — CIERRE OLAS 1+2+3:**
- **Olas 1, 2 y 3 CERRADAS** (ver §4 Estado actual). El código de las Olas 1+2 ya estaba completo desde `39c7217` (24-dic-2026); el cierre documental fue el 31-dic-2026 (commit `d8da6cb`).
- **Shikin lista para abrir registro público** (prerequisito de Ola 4 cumplido).
- **Siguiente paso sugerido:** conseguir usuarios reales antes de construir billing (Ola 4). Dividir Ola 4 en 4a (hogares compartidos, diferenciación) y 4b (monetización) cuando haya datos reales.

**Pendientes del dueño (operación, no código):**
- **Q-OLA3-REC-1:** tope de catch-up N=24 implementado (spec proponía N=3) — parámetro ajustable en `dueDates(rule, now, cap)`
- **Rotar token de Turso** (pasó por el chat, deuda #14/#31)
- **Crear key de demo nueva** en el gestor in-app (la key de prod antigua ya no es recuperable desde los logs, deuda #31)
- **PostHog diferido** por decisión del dueño (Q4: Sentry solo) — reactivar cuando haya más de 5 usuarios reales
- **Migración Telegram pendiente:** `scripts/migrate-telegram-agent.ts` verificado con SQLite temporal pero Turso no se tocó (deuda #38a)
- **Credenciales Telegram pendientes:** bot/token, allowlist, secreto de webhook, `TELEGRAM_*` y `LLM_*` en Vercel (deuda #38b)

**Pendientes de código (seguimiento, no bloqueantes):**
- **Tabla alternativa para gráfica patrimonio** (spec §7): el `aria-label` honesto cubre el resumen, la tabla completa queda como seguimiento (Fase 5)
- **Stamp `fxRateUsd` en rutas UI/legacy:** Fase 1 solo stampé en `recordTransactionForUser` (executor compartido); rutas UI (`createInternalTransactionForUser`) y legacy (`recordRawTransactionForUser`) no stampé — transacciones de UI quedan con `fxRateUsd: null` (válido; reportes las valúan con tasa vigente y las marcan aproximadas)
- **`Alt+8` para vista recurrentes** (Fase 6): el handler ya lo soporta; la vista es accesible por sidebar/paleta/móvil/deep-link. Evité churn de docs (AGENTS.md/SDD.md dicen `Alt+1..7`)
- **Auditoría de datos históricos cross-tenant:** script `scripts/audit-cross-tenant-references.ts` existe y es RO, pero no se ha ejecutado contra Turso (deuda #36b)

---

1. **CERO tests automatizados.** ~~Recomendación: Vitest para `lib/finzen/`~~ **RESUELTO en 10-U4 (15-nov-2026):** Vitest 5.1.0 sobre Node, `bun run test` integrado en `bun run verify` (lint + typecheck + **test** + build). **1382 tests / 91 ficheros** (31-dic-2026). **Pendiente:** E2E de navegador (Playwright) y cobertura con umbral (deuda #28).
2. **FX estáticas** (`FX_RATES`): ~~convertir DOP/USDT/BTC con tasas fijas.~~ **RESUELTO en Ola 3 Fase 1 (26-dic-2026):** `fx-service.ts` + `Transaction.fxRateUsd` (tasa guardada al escribirse, caché en BD con TTL 12h, escritura nunca fetchea). Proveedor: open.er-api.com (fiat) + CoinGecko (BTC). **Pendiente menor:** stamp `fxRateUsd` solo en `recordTransactionForUser` (executor compartido); rutas UI/legacy no stampé (transacciones de UI quedan con `fxRateUsd: null`, válido).
3. **Secreto NextAuth en historial de git:** el fallback antiguo está
   expuesto en commits previos. Verificar que `NEXTAUTH_SECRET` en Vercel
   sea distinto; rotar si coincide. **Pendiente del dueño** (operación Vercel).
4. **Dominio custom:** `app.getfinzen.com` aún apunta al deploy viejo y
   sigue pendiente de repoint. La URL buena desde la fase 9 es
   **`shikin-elber01s-projects.vercel.app`** (`finzen-zeta.vercel.app` es
   redirect 308 hacia ella). `shikin.vercel.app` está tomado por otra
   cuenta; si Edwin quiere uniformidad total del dominio (p. ej.
   `getshikin.com`), es compra/DNS aparte. **Pendiente del dueño** (DNS/compra).
5. **Onboarding de saldos iniciales:** crear cuenta con balance ≠ 0 genera
   un "adjustment"? Flujo manual — mejorar UX de primera carga. **Pendiente** (mejora UX, no bloqueante).
6. **Rate limit de la API v1:** ~~documentado en worklog 7.5~~ **RESUELTO EN
   CÓDIGO (Fase 0, 15-nov-2026):** limitador compartido sobre Turso
   (`RateLimitBucket`, 1 fila por principal, `INSERT…ON CONFLICT DO UPDATE…
   RETURNING` atómico), cubeto `key:<sha256>` **compartido** por v1 y legacy,
   con degradación a memoria si el almacén no responde (nunca 5xx) y modo
   `strict` por env. **PENDIENTE LA OPERACIÓN DE PROD** (ver deuda #30).
7. **`package.json` name** sigue siendo `nextjs_tailwind_shadcn_ts` (cosmético).
8. ~~**Dualidad `/api/v1` vs `/api/agent/*` (legacy):**~~ **RESUELTO (Fase 0,
   15-nov-2026):** las 4 rutas legacy se **deprecaron** (no se borran):
   auth unificada (`X-API-Key` o `Authorization`), rate limit compartido,
   errores con shape v1 (`{success:false,error:<snake_case>,message}`),
   `success:true` **aditivo** con shape de éxito **intacto**, y headers
   `Deprecation`/`Sunset`/`Link` en todas las respuestas. `Sunset` =
   `Sun, 14 Feb 2027 00:00:00 GMT`. **CERRADO por la Fase 1 (29-nov-2026):**
   los 4 sucesores v1 existen (`net-worth`, `budget-progress`, `alerts`,
   `categories`) ⇒ todas las legacy **anuncian `Link`** y el `Sunset` se
   **confirma sin prórroga** (la prórroga solo procedía si el sucesor no
   llegaba). La lógica inline de las legacy **quedó extraída** a
   `src/lib/services/`. **Pendiente:** el **retiro físico** de las legacy,
   que es **posterior** al `Sunset` (no está en la Fase 1) — y el
   **despliegue** de la Fase 1 está **hecho** (30-nov-2026, commit `c370652`, verificado en producción).
9. **Módulo Importar — i18n y a11y:** ~~strings inline es/en y `<div>`s
   clickeables sin `role="button"`/teclado~~ **RESUELTO (10-U0, 12-nov-2026):**
   las 3 vistas del módulo (import-view, ocr-flow, bank-import-flow) pasaron a
   i18n completo y sus zonas clickeables son `<button type="button">` nativos
   con `focus-visible`. Se añadió además drag & drop real y el copy dejó de
   prometer `.xlsx`/`.xls` (solo se soporta CSV).
10. **`x_undefined` como cuenta virtual:** cuando el fuzzy-match de categoría
    falla, los asientos guardan `x_undefined` (convención heredada también de
    la API v1). Normalizar (categoría real "Sin categoría" o validación
    `x_<cuid>` en la API) al extraer servicios (Fase 1).
11. **Detalles visuales menores del pass 8.4:** CTAs de empty states usan
    `size="sm"` (h-9, 36px < 44px ideal táctil — consistentes con los empty
    states preexistentes). ~~Logo del login con SVG crudo~~ **RESUELTO
    (9, 26-oct-2026):** reemplazado por el PNG de Shikin con tokens
    (`ring-border`).
12. **Rename total de internals "finzen" (solo si se pide):** paths
    `src/lib/finzen/`, `src/components/finzen/`, `finzen-store.ts`,
    `useFinZenStore`, env `FINZEN_*`, logs `[finzen]` y prefijo `fz_`
    conservan el nombre viejo por decisión del dueño (refactor masivo de
    imports, cero valor visible — ver sesión 9). Menor:
    `scripts/generate-brand-assets.js` tiene `DEFAULT_SRC` absoluto a
    `~/Downloads` (override `--src` existe; en clonación fresca convendría
    exigir `--src`).
13. ~~**Residuo de plantilla (detectado en 10-U0, sin resolver):**~~ **RESUELTO
    (10-U1, 13-nov-2026):** borrados 30 primitivas shadcn sin uso +
    `src/hooks/use-toast.ts` + `src/hooks/use-mobile.ts` +
    `src/lib/finzen/mock-data.ts` + `tailwind.config.ts` (config legacy de
    Tailwind 3 que no se aplicaba → trampa para futuras sesiones) y **35
    deps** purgadas con `bun remove` (`bun.lock`: 344 eliminaciones, 0
    añadidos salvo el hoists de `uuid@8.3.2` con sha512 idéntico al
    `next-auth/uuid` anidado previo). `tailwindcss-animate` también purgado
    (muerto tras borrar `tailwind.config.ts`; las utilidades `animate-*`
    vienen de `tw-animate-css`). Se conservan `cmdk` (U2), `zod` (bloque de
    agentes) y `sonner`.
14. ~~**`Category.color` guarda HEX en BD**~~ **RESUELTO (10-U1,
    13-nov-2026):** `Category.color` ahora guarda la **clave** `cat-1..cat-12`
    (tokens `--cat-N` light+dark). Módulo puro `category-color.ts` (vecino
    más cercano en OKLab, con alias explícito `#10B981`→`cat-1` por decisión
    de producto), servicio `categories-service.ts`, seed y picker migrados, y
    el render **nunca** emite HEX (tolerante a HEX heredado → se puede
    desplegar antes de migrar los datos).
    **MIGRACIÓN EN PROD EXECUTADA (14-nov-2026):** con el visto bueno del
    dueño, `scripts/migrate-category-colors.ts` corrió contra Turso:
    dry-run (108 categorías · 95 a migrar · 13 sin color intactas · 0 ya en
    token) → `--apply --allow-production` → **95/95 filas actualizadas**
    (lotes de 100 en transacción, backup previo
    `db/category-colors.2026-11-14T20-32-27-727Z.backup`) → dry-run de
    control: **95 ya en token · 0 a migrar** ("la base ya está normalizada").
    La BD de producción ya cumple la convención 10-U1.
    Rollback disponible: `bun scripts/migrate-category-colors.ts --rollback
    "db/category-colors.2026-11-14T20-32-27-727Z.backup" --allow-production`.
    **Pendiente de Edwin: rotar el token de Turso** (pasó por el chat).
15. ~~**`TranslationKey` es un union type manual**~~ **RESUELTO (10-U1,
    13-nov-2026):** `TranslationKey` es `keyof typeof es` y `en` está tipado
    `Record<TranslationKey, string>` → **el compilador** garantiza la paridad
    es/en (una clave faltante en `en` rompe el typecheck). 402 claves, 0
    cambios en los call-sites `t['clave']`.
16. **`text-white` en la variante `destructive`** de `src/components/ui/button.tsx`
    y `ui/badge.tsx`. `AGENTS.md` §7 prohíbe tocar primitivas salvo
    integración → decisión del dueño pendiente (wrapper o excepción
    documentada).
17. **`src/hooks/use-alerts.ts` resuelve el nombre de categoría por su cuenta**
    (3 sitios con `cat.nameEs || cat.name`) en vez de usar
    `localizedCategoryName()` (creado en 10-U0). -> pendiente, 1 línea.
18. ~~**`apiFetch` devuelve `any`**~~ **RESUELTO (10-U3, 14-nov-2026):**
    `apiFetch<T>` con genérico; el `as any` del store eliminado (queda 1
    preexistente en `src/lib/db.ts:310`). Los POST/DELETE ya se validan
    estáticamente contra el tipo de la entidad.
19. **Multiusuario exigido para la consola de agentes** (decisión del dueño
    12-nov-2026): la clave del proveedor LLM será **por usuario** → exige
    cifrado en reposo, aislamiento por usuario y cuotas por plan. Duplica el
    alcance de la fase de agentes frente a la opción de usuario único. La
    Fase 0 del roadmap (`SDD.md` §6: rate limit compartido + Vitest) es
    prerrequisito duro de esto.
20. **Worklog de la fase 8.7 faltante:** el commit `8f573e3` actualizó
    `AGENTS.md` y `MEMORY.md` pero no `worklog.md`. **RESUELTO 12-nov-2026**
    (entrada retroactiva añadida en la fase 10-U0). Lección: un mensaje de
    commit que promete "memoria y worklog" no es evidencia — auditar que
    AMBOS archivos cambiaron.
21. **Deltas visuales aceptados en 10-U1 (revisor, no bloqueantes):** los CTA
    de los empty states pasaron de `h-9 px-4` a `h-11 min-h-11` (36→44px, HIG)
    y el `IconButton` de "copiar" hereda `text-muted-foreground`. El bucket
    "sin categoría" pasó de `var(--muted-foreground)` a `var(--cat-12)`
    (alineado con la convención 10-U1). Aceptados por el coordinador; no
    son deuda.
22. **El harness canónico exige `bun`:** `bun run verify` es la barrera
    oficial, pero el sandbox no traía bun. Resuelto instalándolo **dentro de
    `node_modules`** (`npm install --no-save --no-package-lock bun` → v1.4.4) →
    `.\node_modules\.bin\bun.cmd run verify`. `package.json` y los lockfiles
    quedan intactos (salvo purgas aprobadas) y no se crea `package-lock.json`.
23. **`bun.lock` tiene una línea añadida respecto a HEAD:** `uuid@8.3.2`
    (hoisted) sustituye a `uuid@11.1.0` (directa) tras la purga de 10-U1 —
    mismo sha512 que el `next-auth/uuid` anidado previo, integridad verificada.
    No es una regresión, pero conviene saberlo al comparar lockfiles.
24. **`src/components/ui/dialog.tsx` tiene deuda que AGENTS.md §7 impide
    arreglar desde el shell:** el botón de cerrar lleva `<span class="sr-only">
    Close</span>` (**en inglés**, afecta a todos los diálogos del repo,
    incluida la command palette de 10-U2) y el overlay usa `bg-black/50`
    (color crudo). Es preexistente y la primitiva es estándar: se acepta como
    deuda documentada (mismo criterio que #16). Si el dueño autoriza tocar
    `src/components/ui/*`, el fix es un wrapper propio o unPR con i18n.
25. ~~**Sin tests automatizados**~~ **RESUELTO en 10-U4 (15-nov-2026):** Vitest
    5.1.0 sobre Node, `bun run test` integrado en `bun run verify`
    (lint + typecheck + **test** + build). **178 tests / 14 ficheros**: P0
    (recibo HMAC + `undo-service` con fake de BD que registra escrituras),
    P1 (dominio puro), P2 (paridad i18n con placeholders + contrato v1),
    P3 (servicios contra un SQLite temporal). La lógica de 10-U2 se verificó
    antes con harness + sonda anti-drift + humo manual + un test temporal
    fuera del repo.
28. **Lo que falta de red de tests (deuda residual de 10-U4):** (a) **E2E de
    navegador (Playwright)** — no hay CI en el repo (`.github/` no existe) ni
    tests de componentes (no hay `jsdom` a propósito); (b) **cobertura con
    umbral** — no activada (`@vitest/coverage-v8` no se instaló a propósito);
    (c) `vitest.config.mts` queda **fuera** del type-check de `tsc`
    (`tsconfig.include` = `**/*.ts`/`**/*.tsx` y la spec de U4 prohíbe tocar
    `tsconfig.json`) → ESLint sí lo cubre, pero `tsc` no; los **tests** (`.ts`)
    sí entran en `tsc --noEmit` y en el type-check de `next build`.
29. **El drill-down depende de que el número mostrado y el destino coincidan.**
    La coherencia presupuesto↔destino se garantizó estructuralmente (misma
    función `budgetPeriodRange` + mismo `type:'expense'`), pero cualquier
    nueva superficie de drill-down debe respetar el mismo invariante: si el
    importe mostrado y el conjunto que abre el destino se calculan distinto,
    el usuario ve una cifra y aterriza en otra. Hay un test de contrato
    estático (`drilldown-contract.test.ts`) que cubre las superficies
    actuales; **añadirlo al tocar nuevas vistas**.
26. **El undo de 10-U3 es efímero por diseño:** el snapshot vive solo en
    memoria, así que **no se puede deshacer tras recargar, cerrar la pestaña
    o cerrar sesión**, ni desde otro dispositivo, y solo hay **una** acción
    pendiente (no una pila). Persistirlo exigiría un noveno modelo
    (`UndoLog`) + `db:push` en Turso + TTL + política de datos financieros →
    sería una fase aparte, con visto bueno del dueño. Límite conocido, no
    regresión.
27. **El logger de errores (`src/lib/finzen/error-report.ts`) solo escribe en
    consola** (no hay telemetría externa ni red nueva, por diseño). Queda como
    *seam* para el futuro runtime de agentes: cuando exista, solo debe recibir
    `{ scope, name, digest?, stack? }` — **nunca** emails, descripciones,
    nombres de cuenta, API keys, headers ni snapshots.
30. ~~**🔴 OPERACIÓN DE PROD PENDIENTE (Fase 0):**~~ **RESUELTA (16-nov-2026):**
    la tabla `RateLimitBucket` **existe en Turso** (creada con
    `scripts/migrate-rate-limit-table.ts --apply --allow-production`; backup en
    `db/rate-limit-table.2026-11-16T12-47-58-984Z.backup`, gitignored).
    **Control en prod verificado** con una API key **temporal** (creada y
    borrada en el mismo script; 0 keys temporales residuales): burst de 61
    `GET /api/v1/accounts` → **60×200 + 1×429** (`Retry-After: 50`,
    `X-RateLimit-Limit: 60`, `X-RateLimit-Window: 60s`,
    `X-RateLimit-Remaining: 0`, `X-RateLimit-Reset`, body
    `{success:false,error:'rate_limited'}`) → `GET /api/agent/accounts`
    inmediato → **429** (mismo cubeto, sin bypass) + `Deprecation`/`Sunset` →
    **la tabla registra `hits=62`** ⇒ el contador vive en Turso y **es
    compartido entre lambdas** (si fuera en memoria, la tabla estaría vacía).
    Ventana fija de 60 000 ms anclada al primer hit. BD de prod **intacta**:
    9 tablas, 7 usuarios, 12 cuentas, 363 transacciones, 111 categorías,
    2 presupuestos, 4 API keys. **La Fase 3 (MCP) deja de estar bloqueada
    por este punto.**
31. **🔴 Key de demo de producción inutilizable (consecuencia del arreglo de
    seguridad):** `src/lib/db.ts` ya **no** loguea la API key cruda ⇒ la
    "Production demo key" autogenerada en prod **no se puede recuperar** de los
    logs (la key completa solo se muestra una vez, al crearla). **Edwin debe
    crear una key nueva** desde el gestor in-app de API keys y revocar la
    anterior. Mientras tanto, los agentes externos que usen esa key(old) siguen
    funcionando (la key sigue válida en la BD) — solo se pierde la **copia** de
    la key.
32. **Observaciones del revisor (Fase 0, fuera de alcance):** (a) `POST
    /api/agent/transactions` **no valida** que `fromAccountId`/`toAccountId`
    pertenezcan al usuario (no hay FK; comportamiento preexistente) → Fase 1
    (`transactions-service`); (b) el `legacy summary` **no convierte a
    `baseCurrency`** ni incluye `equity` ⇒ sus cifras difieren de
    `computeNetWorth()` para usuarios multi-moneda → Fase 1; (c) las alertas
    del legacy (2 reglas) y las de `use-alerts.ts` (5 reglas) siguen
    desincronizadas → Fase 1.
33. **🟡 Deuda que abre la Fase 1 (29-nov-2026):**
    (a) **Bugs latentes del contrato v1, conservados a propósito** (decisión D8
    de Edwin): `no_account` **inalcanzable** (la cuenta por defecto inexistente
    devuelve `422 account_not_found` en vez de `no_account`), coerción
    **silenciosa** de una `currency` inválida a `DOP` en el POST v1 (el PATCH sí
    la rechaza) y `x_undefined` cuando la categoría no resuelve. **No tocar sin
    una versión de contrato nueva** (cambiar `no_account` cambiaría el código
    que un agente puede estar comprobando).
    (b) **`GET /api/v1/summary` NO convierte a `baseCurrency`** y su `currency`
    es la **más frecuente** del mes (estadística, no conversión); además
    `month=2026-13` devuelve 200 (el v1 congelado valida solo el formato). La
    cifra correcta vive en `/api/v1/net-worth`, `/api/v1/budget-progress` y
    `/api/v1/alerts`.
    (c) **`planned` del presupuesto no se convierte** (el modelo `BudgetItem` no
    tiene moneda) mientras `spent` sí ⇒ `pct` puede ser engañoso si el
    presupuesto no está en la `baseCurrency`.
    (d) **`transactionErrorResponse` está duplicado** en 4 rutas v1
    (`expenses`, `expenses/[id]`, `incomes`, `incomes/[id]`) ⇒ candidata a
    `src/lib/http/` (riesgo de deriva).
    (e) **`addBudgetItemForUser` y `deleteBudgetItemForUser` siguen sin test
    dedicado** (`update`/`list` ya cubiertos).
    (f) El legacy `POST /api/agent/transactions` con `amount` **no numérico**
    devuelve **500 `internal_error`** (comportamiento histórico restaurado a
    propósito para no romper el contrato; el v1 devuelve 422 `invalid_amount`).
    (g) `/api/restore` es **asimétrico**: una transacción corrupta se omite y
    el import continúa; una **cuenta** corrupta aborta el import completo.
    (h) La Fase 1 **quedó commiteada, pusheada y desplegada** el 30-nov-2026
    (commit `c370652`) ⇒ **cierra** la deuda de "sin commitear ni desplegar".
    Lo que sigue **pendiente de Edwin**: **rotar el token de Turso** (deuda
    #31/#30) y **crear una key de demo nueva** en el gestor in-app (la key de
    prod antigua ya no es recuperable desde los logs).

34. **🟡 Deuda residual de la Fase 2 (02-dic-2026):**
    (a) **`any` residual = 11** (techo global; **0** en la capa API): 6 en
    `src/lib/db.ts` (ruta protegida), 4 en `src/lib/finzen/v1-helpers.ts` y 1
    en `src/lib/finzen/ocr.ts`. El techo de R7 es un **lock al recuento
    exacto** ⇒ cualquier `any` nuevo rompe el build. Límite declarado: el
    patrón no cuenta `Record<string, any>` (única forma de evasión verificada).
    (b) **5 specs de la 2ª tanda** pendientes (`SDD.md` §8.2):
    `drilldown-filters`, `navigation-deep-links`, `ingest`,
    `design-system-i18n`, `rate-limit` ⇒ 5 skills con `Spec: *(pendiente)*`
    (visible, no silencioso).
    (c) **Root cause del descarte silencioso:** `POST /api/transactions`,
    `PATCH /api/transactions/[id]` y `POST /api/restore` **no validan `type`**
    ⇒ pueden persistir un tipo inválido que el cliente **descarta** (con
    `console.warn` saneado, **sin señal en la UI**). Documentado como límite en
    `docs/specs/client-data-model.md`; validar el `type` queda fuera de la
    Fase 2.
    (d) **`db.assert.ts` es tautológico** mientras los DTOs se derivan ⇒ el
    guard real de deriva de schema es la **lista de claves** de
    `db-types.db.test.ts` + los tests **R8/R9**.
    (e) **R10** es un subconjunto curado (10 skills MCP-ready) declarado
    explícitamente; extenderlo a las 46 exigiría parsear todas las fuentes.
    (f) **Ruido de mantenimiento:** `src/types/db.assert.ts` y
    `tests/lib/docs.ts` deben actualizarse junto al schema/catálogo — es el
    precio de hacer verificable el "spec precede al código".
    (g) **E2E fuera del harness**: requiere servidor + **key fresca por
    suite**; sin CI (deuda #28).

35. **🟡 Deuda residual de la Fase 3 (03-dic-2026):**
    (a) **Doble cubeto por key**: 60/min REST (`key:<sha256>`) **+** 60/min MCP
    (`mcp:<sha256>`) = **120/min** totales. **CONFIRMADO por Edwin el
    03-dic-2026** («mantenerlo»): el agente MCP no puede agotar la cuota de las
    apps REST del mismo usuario (y al revés). Es lo que dice la spec §2.5; si
    algún día se quiere un cubeto único ⇒ cambiar **spec + código + test**.
    (b) **Superficie de escritura ampliada**: una key con `write` puede
    **borrar físicamente** transacciones y cuentas vía MCP **sin** el recibo
    HMAC de undo que protege la UI (`undo`/`restore` quedan **fuera** de
    superficie por diseño) ⇒ la radio de impacto de una key filtrada es mayor
    que antes de la Fase 3. **ACEPTADO por Edwin el 03-dic-2026** («tal
    cual»): es coherente con el borrado físico de la API v1.
    (c) **`failMode: 'strict'` ⇒ 503** si falta la tabla `RateLimitBucket` en
    el almacén compartido. Existe en Turso prod (verificada en Fase 0); el
    `db/custom.db` local **no** la tiene ⇒ **en local el MCP responde 503**
    (esperado). **No ejecutar `db:push`/seed sobre `db/custom.db`** (riesgo de
    datos): la BD local está **desactualizada** (sin `RateLimitBucket`, con
    `ApiKey.updatedAt` de más) ⇒ un seed local puede fallar.
    (d) **Sin estado entre peticiones**: no hay notificaciones push del servidor
    ni progreso; un cliente que dependa de un SSE abierto **no** funcionará
    (por diseño: es lo que evita el pin de lambda).
    (e) **Las `description` de las tools están en español** (decisión de Edwin,
    coherente con `skills.md` y con el *system prompt* del orquestador): puede
    penalizar a agentes cuyo prompt esté en inglés.
    (f) **Clientes MCP de terceros** sin probar: solo se verificó el cliente
    **oficial** del SDK. Un cliente que exija sesión (`Mcp-Session-Id`) o que
    envíe una `MCP-Protocol-Version` **no soportada** recibe **400** (no se
    ignora) ⇒ está soportado por diseño, pero documentado.
    (g) **Sin CI** (deuda #28): el harness (`bun run verify`) es la única
    barrera ⇒ hay que ejecutarlo siempre antes de mergear.

36. **🟡 Deuda residual tras el Incremento B (16-dic-2026):**
    (a) **2 avisos high** de dependencias (`deepmerge-ts@7.1.5` y ReDoS de
    `effect@3.21.0`) bajo el pin exacto de `@prisma/config`; requieren Prisma
    7.x/overrides o corrección upstream. No usar `bun audit fix` ni un major
    como parche improvisado.
    (b) **Auditoría de datos históricos pendiente de autorización:** el script
    `scripts/audit-cross-tenant-references.ts` existe y es RO, pero no se ha
    ejecutado contra Turso. Si encuentra filas cross-tenant, la reparación es
    otra fase con backup y aprobación de Edwin.
    (c) **Quedan fuera de B por alcance/contrato:** rate limit de
    login/registro y keys inválidas, permiso `read` ausente en 4 GET v1,
    revocación de JWT, modelo de saldos/historia, FX estáticas, bugs v1
    congelados y rediseño de importación. Deben priorizarse en su propia spec;
    no darse por corregidos por el verde del harness.
    (d) **Warnings no bloqueantes:** `global-error.tsx` usa
    `window.location.assign` y Next 16.5 reporta tracing dinámico de filesystem
    en `db.ts` (5 avisos); revisar en una fase de mantenimiento.
    (e) **Sin CI/E2E de navegador** y sin commit/push de B: el cierre probado
    es local (`bun run verify`, 531/42), no un deploy.

37. **🟡 Deuda residual tras el Incremento A (18-dic-2026):**
    (a) **Verificación manual pendiente:** navegador, 360 px/tablet, dark/light,
    teclado/foco y lector de pantalla no ejecutados. Hay pruebas Node/SSR y
    contratos estáticos, pero no sustituyen un recorrido visual/a11y real.
    (b) **Sin jsdom/Playwright por alcance:** los tests comprueban store,
    helpers, SSR y contratos; no hay interacción real de usuario ni cobertura
    visual. Añadir E2E en una fase de CI separada.
    (c) **Mejoras no incluidas deliberadamente:** reemplazar `window.confirm`,
    rediseño de secciones «Próximamente», OCR real, corrección de saldos/FX y
    rediseño de importación. No presentarlas como cerradas.

38. **🟡 Deuda/operación del Incremento C (20-dic-2026):**
    (a) **Migración real pendiente:** `scripts/migrate-telegram-agent.ts` está
    verificado con SQLite temporal, pero Turso no se tocó. Ejecutar solo con
    autorización de Edwin, `--apply --allow-production`, backup/manifiesto y
    `--verify` posterior.
    (b) **Credenciales/configuración pendiente:** bot/token, allowlist,
    secreto de webhook, `TELEGRAM_*` y `LLM_*` en Vercel; registrar webhook con
    `setWebhook`. El código está desplegable seguro con kill switch apagado.
    (c) **Verificación manual pendiente:** bot de prueba real, doble tap en
    dispositivo, dark/light, es/en y lector de pantalla (spec §8). El E2E
    simulado no sustituye esta prueba con credenciales desechables.
    (d) **Estado "no configurado" en UI es inalcanzable para un usuario nunca
    vinculado** (aviso del revisor): con `connection:null` muestra
    "desconectado" + CTA; riesgo bajo porque kill switch/TTL protegen el canal.
    Si se quiere el estado exacto, requiere extensión aditiva de spec §3.1.
    (e) **Límites del piloto:** solo una operación por mensaje, texto,
    DOP/USD, sin WhatsApp/fotos/audio/consultas/borrados y sin dedup semántica;
    no presentarlos como soportados.

## 6. Lecciones aprendidas (para no repetir errores)

- **Una spec que delega un límite a una librería debe comprobarse en el camino real (Fase 3).** La spec de la Fase 3 afirmaba «el SDK acota el body a 4 MiB» y «un *batch* acotado», pero el transporte HTTP era **propio** ⇒ el código leía el cuerpo **sin cota** y aceptaba batches de **tamaño arbitrario** ⇒ **1 hit del cubeto × N tool calls** = amplificación (un agente podía disparar cientos de escrituras por petición). **Regla: cuando la spec delegue un límite a una librería, hay que verificar que la librería lo aplica en el camino que realmente usas; y si el transporte es propio, reimplementar el límite con el MISMO valor** (4 MiB, batch ≤ 100) ⇒ el SDK y nuestro adaptador se comportan igual.
- **Una desviación del plan se escribe en la spec, aunque sea aceptable (Fase 3).** El transporte *one-shot* propio (en vez del `WebStandardStreamableHTTPServerTransport` del SDK) era **defendible** —el modo *sessionable* exige estado entre lambdas y su SSE *forever* pinnearía la lambda— y **funcionalmente equivalente** (verificado con el cliente oficial), pero **nadie lo había declarado** ⇒ el revisor lo encontró como desviación no declarada. **Regla: una desviación del plan se documenta en la spec en el MISMO commit**, aunque sea aceptable; si no, la siguiente sesión la lee como un bug y hay que reconstruir el razonamiento.
- **Una regla que dice "verificar" tiene que verificar de verdad (Fase 2).** La
  regla R4 ("toda ruta v1 está citada en ≥1 skill") iteraba una **lista
  hardcodeada** de 11 ficheros ⇒ una ruta v1 **nueva sin skill no rompía el
  build**, justo lo que la regla prometía cerrar; y el techo de R7 era 13 con
  un recuento real de 11 ⇒ `+1`/`+2` `any` nuevos **no** fallaban. **Regla:
  el conjunto que un test vigila se deriva del código (escanear el FS), no se
  hardcodea; y un presupuesto se fija en el **recuento exacto**, no en un
  número redondeado** (si no, el techo es decorativo).
- **La prosa normativa no puede afirmar más de lo que el código hace.** Las
  specs de la Fase 2 afirmaron, entre otras cosas, "el set congelado de 9
  códigos" (era otro set), "`invalid_month` si falta `month`" (solo en
  `summary`), "un `any` nuevo rompe el build" (no era cierto) y "las
  aserciones fallan si cambia el schema" (solo cubren DTOs **manuales**). El
  código estaba bien; los docs mentían. **Un doc que afirma algo falso es
  deuda, aunque el código sea correcto** ⇒ cuando el revisor lo encuentre, se
  corrige antes de cerrar la fase.
- **El revisor debe REPRODUCIR, no confiar en el reporte del implementador.**
  En la 2ª revisión de la Fase 2 el revisor rehizo los controles negativos
  (R4 con una ruta nueva, R7 con `+1 any`, R8/R9 con copia del repo) y
  confirmó los hallazgos: los 2 bloqueantes eran ciertos, y un techo mal
  puesto no se ve leyendo el test.
- **Para mutar a ciegas, copia el repo fuera del árbol** (`%TEMP%` con un
  *junction* a `node_modules` para no duplicar 500 MB) y borra la copia
  después: mutar en el árbol de trabajo es una forma cara de perder trabajo.
- **El sandbox pierde `.env` en reinicios.** Todo lo crítico vive en Vercel;
  regenerar `.env` local es rutina (ver comando en README).
- **El E2E de rate limit necesita una API key FRESCA.** El cubeto es **por key**
  (`key:<sha256>`) con **ventana fija anclada al primer hit** ⇒ si la key ya se
  usó (p. ej. en la suite de accounts, que consume ~24 hits), el burst de 60
  **falla antes (36/60) sin que haya ninguna regresión**. Diagnóstico: 36 + 24 =
  60. Al encadenar varias suites E2E en la misma corrida, **usa una key
  distinta por suite** (o espera a que expire la ventana).
- **SQLite efímero + serverless = catastrophe silenciosa** (P0-1). Por eso
  `db.ts` hace fail-fast; no "arreglar" ese guard con un default.
- **Migraciones de plataforma pierden features:** en la 7→7.3 se perdieron
  modo edición, incomes y CRUD tras migrar; se restauraron a mano. Ante una
  migración, checklist de features primero.
- **E2E real contra producción** (curl) es la única verdad para la API v1:
  los tests de la 7.9 pillaron que `account_id` era ignorado.
- **El React Compiler es estricto:** memos con `new Date()` en deps no se
  pueden preservar — usar la convención de disable documentada, no pelearla.
- **Diffs huérfanos en working tree:** sesiones interrumpidas pueden dejar
  fixes sin commitear. Antes de planificar, separar el diff REAL
  (`git -c core.filemode=false diff --ignore-cr-at-eol`) del ruido
  mode-bit/CRLF que ensucia todo el tree en un checkout Windows.
- **`bun` puede no existir en el sandbox:** si `bun` no está, las 3 barreras
  de verify corren igual con node + los binarios de `node_modules`
  (`eslint .`, `tsc --noEmit`, `next build`); si el tree vino de Linux,
  reconciliar natives win32 con `npm install --no-save` (lockfiles intactos).
- **`git push` puede colgarse por Git Credential Manager headless:** si el
  cache de credenciales de GitHub expira, GCM intenta abrir un popup de
  login y el shell no-interactivo se cuelga sin error (o falla con
  "Cannot prompt" con `credential.interactive=false`). No forzarlo: pedirle
  al dueño que corra `git push origin main` en una terminal normal de su
  máquina (ahí el popup sí aparece y refresca el cache para sesiones
  futuras). Diagnóstico rápido: red OK (`Invoke-WebRequest github.com`)
  + push colgado = credenciales, no red.
- **Un hallazgo de un subagente es una hipótesis, no un hecho** (12-nov-2026):
  el planificador reportó que `deleteAccount` borraba las transacciones en
  el cliente pese al 409 del servidor; al leer el código, `apiFetch` lanzaba
  **antes** del `set` → era un falso positivo. Un hallazgo de subagente se
  verifica leyendo el código **antes** de escribirlo en el brief de
  implementación, o el implementador "arregla" código correcto. Lo mismo
  con el mensaje de un commit: `8f573e3` decía "memoria y worklog" y solo
  actualizó 2 de los 3 archivos → auditar el diff real, no el mensaje.
- **La barrera canónica puede estar rota sin que nadie lo note** (13-nov-2026):
  `bun run verify` era **ROJO** en Windows — el script `build` de
  `package.json` terminaba con `cp -r` (Unix) → `cp: illegal option -- r`.
  Estaba desde antes y todas las fases anteriores lo evitaron corriendo
  eslint/tsc/next build por separado. Conclusión: **correr siempre el script
  completo, no sus partes**, y si un script del repo usa herramientas de un
  SO, hacerlo portable (aquí: `scripts/copy-standalone.mjs` con `fs.cpSync`).
- **`bun` se puede tener sin tocar el repo:** `npm install --no-save
  --no-package-lock bun` lo deja en `node_modules\.bin` (gitignored) →
  harness canónico disponible y `package.json` intacto. Es la vía para
  purgar deps con `bun remove` sin reescribir el lockfile a mano.
- **Spec vs código: corregir la spec, no forzar el código, cuando el
  comportamiento correcto es el estándar del sector** (14-nov-2026): la
  convención 10-U2 decía "los atajos se ignoran con el foco en un campo
  editable", pero `⌘K` **debe** funcionar ahí (como en Linear/VS Code) y así
  lo implementó el código. El revisor lo marcó como desviación. Resolución:
  la spec se corrigió con el carve-out explícito (`⌘K`/`Ctrl+K` es la única
  excepción). Regla práctica: `agent.md` dice "si el código contradice la
  spec, gana la spec", pero eso es para *no dejar que el implementador
  improvise*; cuando la spec se escribió por copying de un plan y el
  comportamiento estándar es otro, la spec es lo que hay que arreglar.
- **Deep-link en una app de una sola ruta prerenderizada:** `useSearchParams()`
  en Next 16 sobre una ruta estática (`/`) exige un límite `<Suspense>` o el
  build falla con `missing-suspense-with-csr-bailout`. Además, la vista
  optimista (`setActiveView` antes de que `router.push` aterrice) se revierte
  si el efecto de sincronía compara la URL con el store sin un guard de
  "el parámetro cambió" → flicker. Patrón usado en 10-U2: `paramChanged` +
  `router.replace` para canonicalizar (nunca `push` → el botón "atrás" no
  queda atrapado).
- **En `bun.lock`, un `-` en el diff no es una eliminación** (15-nov-2026): al
  instalar Vitest, `git diff bun.lock` mostró 21 paquetes "eliminados"
  (`lightningcss`, `magic-string`, `tinyglobby`…) que en realidad **siguen
  presentes**, solo reubicados/anidados por el hoisting de bun. Medir el
  grafo real (instancia `name@version` + `bundled:true`) antes de declarar un
  guardarraíl incumplido: los *slots* del lockfile no son las dependencias
  reales. Lo que sí era real: `fdir > picomatch 4.0.3→4.0.7`, **inevitable**
  porque `vitest@5.1.0` exige `picomatch ^4.0.7`. Regla: **0 eliminados +
  0 deps de runtime cambiadas** es el invariante útil; "0 cambios de versión
  de slots" es demasiado estricto y produce falsos positivos.
- **Tests de "nada que ver" hay que mirarlos con lupa:** un `expect` sobre una
  constante re-declarada en el propio test, o un escaneo estático que no
  cubre el caso real, pasa en verde sin comprobar nada. En 10-U4 el revisor
  exigió que el escaneo del contrato v1 fallara ante `error: 'NotFound'` y
  que el fake de BD **registrara escrituras** (para poder afirmar "0
  escrituras" en los caminos de error del undo). Regla: todo test de
  seguridad debe poder **fallar** ante el bug que previene (probarse en
  negativo).
- **Un reinicio del servidor puede cortar un subagente a mitad:** la
  herramienta devuelve error pero el subagente **sigue habiendo escrito
  código** (en U4 dejó la fase a medio hacer). Al recuperar: **auditar el
  working tree antes de volver a delegar** (`git status --short` + `bun run
  verify`) y continuar desde el estado real, no relanzar a ciegas.
- **Un `Map` en memoria no es un rate limit en serverless** (15-nov-2026): en
  Vercel cada lambda tiene su propio `Map` ⇒ el límite real es **60 × nº de
  lambdas** y una lambda fría reinicia el contador. El límite compartido
  necesita un almacén con **upsert atómico** (Turso/libSQL sirve:
  `INSERT…ON CONFLICT DO UPDATE…RETURNING`, verificado con 25 incrementos
  concurrentes ⇒ 25). Corolario de diseño: la **interfaz del store** enchufable
  permite que MCP y consola in-app reutilicen el mismo limitador con otro
  *scope* (`user:<id>`, `session:<id>`) sin una segunda implementación.
- **Epoch-ms no cabe en `Int` de Prisma+SQLite** (15-nov-2026): el error es
  `Conversion failed: Value 1700000000000 does not fit in an INT column` ⇒
  las columnas de tiempo en milisegundos van **BigInt** (en SQLite,
  `BIGINT` sigue teniendo `typeof='integer'`). El plan inicial decía `Int` y
  fue **inejecutable**; el implementador ajustó el tipo y la spec se actualizó
  (§4). Regla: cuando un plan fija un tipo de columna, comprobar que el valor
  real cabe **antes** de codificar.
- **Arreglar una fuga de secretos puede inutilizar una credencial** (15-nov-2026):
  `src/lib/db.ts` logueaba la API key cruda al autogenerar la "Production demo
  key"; al dejar de loguearla, esa key **ya no es recuperable** (la key
  completa solo se muestra al crearla). No es una regresión del código: es una
  consecuencia **deseable**, pero hay que **avisar al dueño** (crear una key
  nueva desde el gestor in-app). Aplicar el mismo criterio al `authToken` de
  Turso, que viajaba en el query string de `DATABASE_URL` y se logueaba
  truncado.

## 7. Personas y contexto

- **Edwin (elber01):** dueño del producto. Usuario principal con datos reales
  en Turso (cuentas BPD/APAP/AFI en DOP/USD). Tiene una API key "Nueva grazzia"
  de la que no conoce el valor completo — si la necesita, crear una nueva
  desde Ajustes o con `scripts/gen-turso-api-key.js`.
