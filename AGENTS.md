# AGENTS.md — Reglas operativas de Shikin

Guía obligatoria para **agentes IA y desarrolladores** que trabajen en este repo.
Objetivo: desarrollo sostenible — que cualquier sesión nueva produzca código
consistente, verificado y sin regresiones.

> Memoria histórica del proyecto: ver **`MEMORY.md`**.
> Estado técnico detallado por fase: ver **`worklog.md`**.

---

## 1. Qué es Shikin

App web de finanzas personales y del hogar: multi-moneda (USD/DOP/EUR/USDT/BTC),
español/inglés, claro/oscuro, OCR de recibos, presupuestos, reportes y una
**API pública v1** para agentes de IA (gastos, ingresos, resúmenes, cuentas).

## 2. Stack

| Capa | Tecnología |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack) + React 19 + TypeScript strict |
| UI | Tailwind CSS 4 + shadcn/ui + Radix + lucide-react + recharts |
| Animación | framer-motion (`ViewTransition` en vistas del shell) |
| Estado | Zustand (`src/store/finzen-store.ts`) — fuente única en cliente |
| Datos | Prisma 6 + Turso (libSQL) en prod; SQLite `file:` en dev |
| Auth | NextAuth v4 (Credentials + JWT, 30 días) |
| Runtime | **Bun** (no npm/node) |

## 3. Comandos esenciales

```bash
bun install              # dependencias
bun run dev              # http://localhost:3000 (puerto 3000)
bun run lint             # ESLint — DEBE pasar sin errores
bun run typecheck         # tsc --noEmit — DEBE pasar sin errores
bun run test             # Vitest — DEBE pasar sin errores
bun run build            # build de producción (Next + standalone)
bun run db:push          # aplica schema.prisma a DATABASE_URL
bun run db:generate      # regenera cliente Prisma tras editar schema
```

### Checklist de verificación — OBLIGATORIO antes de dar por terminada cualquier tarea

```bash
bun run lint && bun run typecheck && bun run test && bun run build
```

Si algo falla, se arregla **antes** de cerrar la tarea. Desde 10-U4 existen
tests automatizados (Vitest) y `bun run verify` (lint + typecheck + test +
build) es la barrera de calidad mínima.

## 4. Arquitectura clave (leer antes de tocar)

### Double-entry con cuentas virtuales
- Cada `Transaction` mueve `fromAccountId` → `toAccountId`.
- Un ID de cuenta puede ser **real** (cuenta del usuario) o **virtual** con
  formato `x_<categoryId>` (asiento de gasto/ingreso por categoría).
- **Net worth** (`src/lib/finzen/finance.ts`): `asset + investment + equity − liability`.
  Las cuentas `income`/`expense` son virtuales y NO cuentan.
- Las **transferencias** entre cuentas reales no alteran el net worth.

### Base de datos — Turso con fail-fast
- `src/lib/db.ts`: en producción **exige** `DATABASE_URL` (`libsql://...`) y se
  rehúsa a arrancar sin ella (P0-1 de la auditoría 27-sep-2026: con SQLite
  efímero cada lambda perdería datos).
- En dev sin `DATABASE_URL` → SQLite local `file:db/custom.db` con seed.
- El `url` de `schema.prisma` es un placeholder fijo; la conexión real la
  construye el adapter `@prisma/adapter-libsql` en runtime.
- ⚠️ **`bun run db:push` NO opera sobre la BD de runtime**: `schema.prisma`
  fija `url = "file:./db/placeholder.db"` (un binario **versionado** en git y
  hoy vacío) para que el CLI valide; el runtime usa `DATABASE_URL` (Turso en
  prod, `db/custom.db` en dev). Para cambios de esquema usa
  `scripts/migrate-<x>.ts` (con `--dry-run`, backup y `--allow-production`) o
  `prisma db push --url=file:db/custom.db` **solo en local**. La CLI de
  Prisma no habla `libsql://`: la conexión de producción la hace el adapter
  en runtime.

### Autenticación
- Interna (rutas `/api/*`): `getServerSession(authOptions)` → `session.user.id`.
- El tipo `session.user.id` existe gracias a la augmentación en
  `src/types/next-auth.d.ts` — **no** usar `as any` para acceder a él.
- Pública (rutas `/api/v1/*`): header `Authorization: Bearer fz_...` o
  `x-api-key`; las ApiKey se almacenan solo como **hash SHA-256**
  (`src/lib/auth/api-key.ts`).

### Frontera de tipos cliente↔servidor
- Los tipos del cliente (store + DTOs) son **DERIVADOS** de
  `prisma/schema.prisma` en `src/types/db.ts` (`Prisma.XGetPayload` + `Jsonify`
  — Date → ISO string). **Nunca se escriben a mano**: el drift store↔Prisma
  deja de ser posible por construcción (Fase 2).
- `src/types/db.assert.ts` contiene las **aserciones de compilación**
  (`Assert<Equals<keyof Dto, keyof Row>>`): cubren un **DTO escrito a mano**
  que diverja del **conjunto de claves** de la fila ⇒ `tsc --noEmit` falla
  (no hace falta esperar a un test). **Límites declarados:** (a) mientras los
  DTOs se **derivan** son **tautológicas** (el guard de deriva de schema es la
  lista de claves de `db-types.db.test.ts` + los tests R8/R9); (b) un cambio del
  **tipo** o de la **nullabilidad** de una clave que sigue existiendo **no**
  las activa.
- `loadData` **no castea a ciegas**: valida `currency` y `type` con los guards
  canónicos de `src/lib/finzen/domain.ts` (una `currency` inválida en BD ⇒
  fallback `'USD'`, nunca `undefined` ⇒ nunca `NaN` en `formatMoney`).
- Monedas: SIEMPRE `CurrencyCode` (`'USD'|'DOP'|'EUR'|'USDT'|'BTC'`) y las
  utilidades de `src/lib/finzen/currency.ts` (`convertAmount`, `formatMoney`).
  La **fuente canónica** de los enums y sus guards es
  `src/lib/finzen/domain.ts` (`currency.ts` los re-exporta) ⇒ **prohibido**
  copiar `isCurrencyCode` / `isTransactionType` a otro fichero.

### Hardening cross-tenant y BD (Incremento B — implementado y revisado 16-dic-2026; spec: `docs/specs/security-hardening.md`)
- **Propiedad de referencias:** toda escritura valida sus referencias **antes**
  de escribir — una cuenta real referenciada debe ser del `userId`; una
  categoría, propia o **global de sistema** (`userId: null` **Y**
  `isSystem: true`; una `isSystem: true` privada de otro usuario **no**
  autoriza). **Cero escrituras** en todo camino de error; un lote inválido
  (items de `POST /api/budgets`) no deja escritura parcial →
  `422 invalid_category`.
- **Proyecciones con scope:** toda lectura de `Account`/`Category` usada para
  proyectar una respuesta lleva `userId` en el `where`.
- **`ensureDb()` en toda ruta que toque Prisma** (infraestructura del
  adaptador, nunca del servicio). El health check de la BD solo marca la
  instancia «inicializada» si la verificación **pasó**. En producción
  `ensureDb` **no** autocrea usuario ni demo key (la autocreación se retira
  sin revocar las keys existentes).
- **Borrados compuestos atómicos:** `DELETE /api/me` corre en **una**
  transacción de Prisma vía servicio; `200 { success: true }` **solo tras el
  commit**; cualquier fallo ⇒ `500` y **cero cambios**.
- **Restore:** una transacción del respaldo que referencie cuenta/categoría
  ajena se **omite** (shape `{ restoredAccounts, restoredTransactions }`,
  conteo e idempotencia intactos).
- **Legacy:** `POST /api/agent/transactions` responde `400 invalid_transaction`
  (código ya existente; headers de deprecación intactos) si la cuenta o la
  categoría referida es inválida o de otro usuario.
- **Dependencias:** actualización **selectiva** guiada por
  `docs/dependency-audit-2026-12-14.md` — nunca big bang y nunca
  `bun audit fix` como política; cada bump pasa por `bun run verify`. Los
  avisos no abordables quedan **visibles** en la matriz con su superficie
  (hoy: `deepmerge-ts` y el ReDoS de `effect`, bajo el pin exacto de
  `@prisma/config`).

## 5. Convenciones de código

### UI/UX — estrictas
- **Solo tokens semánticos**: `bg-surface`, `text-muted-foreground`,
  `var(--income)`, `var(--expense)`, etc. PROHIBIDO `bg-white`, `text-gray-500`
  u otros colores crudos — rompen el dark mode y la identidad.
- **Color de categoría = token (convención 10-U1):** el color de una categoría
  se guarda como **clave** `cat-1..cat-12` (tokens `--cat-N` en
  `globals.css`, light + dark), nunca como HEX. Para pintar, usa
  `categoryColorVar()` / `categoryColorSoft()` de
  `src/lib/finzen/category-color.ts`; para escribir, deja que
  `categories-service.ts` normalice. Un HEX heredado se acepta al leer pero
  **nunca** se inyecta en `style` o en props de gráficos.
- **Nada de datos decorativos falsos**: deltas "+0%", sparklines inventados o
  placeholders de sesión son deuda UX. Si no hay dato real, no se muestra el
  elemento (ver `computeDelta` que devuelve `undefined` sin base de
  comparación).
- Toda string visible va en `src/lib/finzen/i18n.ts` (es + en) y se consume con
  `translations[locale]`. Nada de texto suelto bilingüe en componentes.
- Números de dinero: clase `tabular-nums` + `formatMoney`.
- Estados de carga: `Skeleton`; estados vacíos: mensaje + acción clara.
- Accesibilidad: `aria-label` en botones de icono, `aria-current` en navegación
  activa, `aria-live` en feedback dinámico.
- **Filas de stats responsive (convención 8.7):** un grid de stats 3-col se
  apila bajo su breakpoint según el techo de fuente — `3-col desde md` si el
  techo es `text-xl`, `desde lg` si es `text-2xl`; `*:min-w-0` en el grid;
  montos con `break-words` (el dinero se envuelve, jamás ellipsis).

### Design system, i18n y estados honestos (Incremento A — implementado y revisado 18-dic-2026; spec `docs/specs/design-system-i18n.md`)
- **Estado vacío ≠ error:** `hasLoaded` solo marca una carga completa exitosa.
  Fallo inicial ⇒ mensaje i18n + reintento, nunca empty state financiero; fallo
  de refresco ⇒ conserva datos previos y muestra aviso `role="alert"`.
- **Preferencias persistentes:** idioma/moneda se escriben con
  `updatePreferences`; el cambio local se confirma tras éxito o se revierte.
  Ajustes, sidebar y móvil comparten el mismo camino; el tema sigue en
  `next-themes` sin duplicar fuente.
- **Formularios:** un gasto exige categoría; una tarjeta `credit_card` con
  balance 0 sigue siendo seleccionable. Labels conectados por `htmlFor`/`id` o
  `aria-labelledby`; `<html lang>` sigue al locale; cierre de overlays
  localizado sin romper foco/Radix; selectores de estado con `aria-pressed`.
- **Targets:** controles interactivos señalados ≥44 px (`h-11 min-h-11`), no
  badges. Sin rediseño, colores crudos, datos falsos ni acciones mock activas.
- **Hooks 7:** nada de `setState` directo en efectos para hidratación; usar el
  idiom `useSyncExternalStore` ya presente o alternativa compatible, sin apagar
  reglas globalmente.

### Deep-links, command palette y navegación por teclado (10-U2)
- **Fuente de verdad de las vistas:** `src/lib/finzen/views.ts` → `VIEW_KEYS` +
  `ViewKey`. **Nunca** redeclarar el union de vistas en otro fichero; el store
  solo re-exporta el tipo. Los mapas de vistas (`VIEWS`, `VIEW_REGISTRY`) son
  `Record<ViewKey, …>` → `tsc` falla si falta una vista.
- **URL:** la vista se direcciona con `/?view=<viewKey>`; `view` ausente o
  inválido → `dashboard`. Todo cambio de vista pasa por
  `useViewNavigation().navigate()` (que hace `router.push`) → el back/forward
  del navegador funciona. **Prohibido** llamar `setActiveView` desde un
  componente.
- **`useSearchParams()`** solo dentro de un límite `<Suspense>` (la ruta `/`
  es prerenderizada estáticamente; sin el límite el build falla con
  `missing-suspense-with-csr-bailout`).
- **Paleta:** `src/components/finzen/command-palette.tsx` compone
  `ui/dialog.tsx` + `ui/command.tsx` **sin editarlos**. `cmdk` ya está
  instalado: **cero dependencias nuevas** (nada de `react-hotkeys`,
  `downshift`…). El `aria-label` del listbox y el nombre accesible del input
  van **siempre** en i18n (el default de cmdk es "Suggestions", en inglés).
- **Atajos globales:** `⌘K`/`Ctrl+K` (paleta) · `?` (ayuda) · `Alt+1..7`
  (vista N) · `Alt+N` (nueva transacción). Se ignoran con el foco en un campo
  editable o con un modal abierto, **única excepción: `⌘K`/`Ctrl+K`**, que
  también funciona con el foco en un campo editable (comportamiento estándar
  de los editores; con un modal abierto sí se ignora). `Esc`/`Tab` los aporta
  Radix (`FocusScope trapped`) — no reimplementarlos. La tabla de atajos vive
  en **una** constante compartida por el handler y el diálogo de ayuda.
- **Foco:** el cierre de la paleta restaura el foco al botón trigger
  (`onCloseAutoFocus`); si la acción pendiente abre otro diálogo, ese diálogo
  gestiona su propio foco.

### Undo y error boundaries (10-U3)
- **Snapshot solo en memoria:** nunca `localStorage`/`sessionStorage` (son
  descripciones y nombres financieros). Recargar, cerrar la pestaña o cerrar
  sesión **descarta** el undo.
- **Recibo firmado obligatorio:** cada DELETE emite un recibo HMAC-SHA256
  (clave derivada de `NEXTAUTH_SECRET` con contexto de dominio) que ata
  `userId` + `kind` + `id` + hash del snapshot. `POST /api/undo` lo valida
  **antes de escribir**: sin recibo válido no hay restauración. El snapshot
  viene del cliente → **nunca** se confía en él (ni en su `userId`, ni en su
  `isSystem`, ni en que "existió"): el recibo es la prueba de propiedad.
- **Ownership estricto:** una categoría solo es restaurable si es del usuario
  de la sesión o es del sistema global (`userId: null` **y** `isSystem: true`).
  `isSystem: true` con `userId` de otra persona **no** autoriza. Un snapshot
  de categoría con `isSystem !== false` se rechaza.
- **Un solo undo pendiente**, no una pila: una eliminación nueva lo reemplaza
  (y descarta el toast anterior con `toast.dismiss`).
- **Restaurar con servicio** (`src/lib/services/undo-service.ts`); el route
  handler (`src/app/api/undo/route.ts`) es un adaptador delgado con
  `getServerSession`. El `userId` sale **siempre** de la sesión, nunca del
  snapshot.
- **Preservar ID y campos de negocio** al restaurar; **nunca** fabricar filas de
  cuenta virtual `x_<categoryId>` (es una convención de string). Si falta una
  dependencia → `409 undo_dependency_missing`, sin escritura parcial.
- **Importación masiva = todo o nada:** si una fila del lote cambió, se aborta
  el lote entero (`409 undo_batch_conflict`) y no se borra ninguna fila.
- **Todo texto visible en `i18n.ts`** (es + en). Toast de Sonner (región
  `aria-live="polite"`) para el undo; fallback de error con `role="alert"`.
- **Los errores de acciones del usuario → toast**, nunca pantalla completa.
  Los boundaries (`app/error.tsx`, `app/global-error.tsx` y
  `view-error-boundary.tsx`) solo contienen errores de render/lifecycle.
- **Logging saneado:** solo tipo, digest y stack. **Nunca** emails,
  descripciones, nombres de cuenta, API keys, headers ni snapshots de undo.

### Drill-down y filtros en URL (10-U4)
- **URL = fuente de verdad:** los filtros de la vista de transacciones viven en
  la query: `/?view=transactions&category=<id>&account=<id>&type=<income|expense|transfer|adjustment>&from=YYYY-MM-DD&to=YYYY-MM-DD&q=<texto>`.
  La vista los lee de la URL y los escribe en la URL; no hay estado de filtros
  en el store (el único buffer local es el input de búsqueda, que se
  re-sincroniza con la URL).
- **Todo cambio de filtro pasa por
  `useViewNavigation().navigate('transactions', { filters })`** (único camino de
  navegación; **prohibido** llamar `setActiveView` desde un componente). Los
  cambios de filtro usan `replace` (no ensucian el historial); el drill-down
  desde otra vista usa `push` → el back/forward del navegador funciona.
- **Params inválidos se descartan, no rompen:** el parseo es total (mismo
  patrón que `parseViewKey`): `type` fuera de enum → se ignora; fecha que no
  existe → se ignora; `from > to` → se normaliza invirtiendo; id con formato
  inválido → se ignora. Sin toast, sin error visible, sin pantalla en blanco.
- **Filtro colgante:** si `category`/`account` apunta a algo que ya no existe →
  aviso en i18n (`role="status"`) + acción "Quitar filtros"; ese filtro se
  trata como **inactivo** (no se aplica) para no dejar una pantalla vacía sin
  explicación.
- **Toda acción de drill-down es un `<button type="button">` real** — nunca
  `<div onClick>`, nunca `role="button"`, y **nunca un botón dentro de otro
  botón**: en filas que ya tienen acciones (presupuestos, cuentas) el drill-down
  es el botón del *nombre* (categoría/cuenta); en filas sin otras acciones
  (leyenda del donut) la fila entera puede ser el botón. Target ≥ 44 px y
  `focus-visible` (global).
- **`aria-label` i18n con el dato real:** toda acción de drill-down expone
  categoría/cuenta + importe + periodo en su nombre accesible (plantilla en
  `src/lib/finzen/i18n.ts`, es + en).
- **Gráficos:** cada contenedor de `recharts` se expone como `role="img"` +
  `aria-label` i18n (resumen honesto). Los sectores/barras **no** son
  interactivos (el SVG no es operable por teclado) y **nunca** son la única vía
  a una acción: el drill-down vive en la lista/leyenda con botones reales.
- **Honestidad de datos:** los agregados compuestos (patrimonio neto, ratio de
  ahorro, ahorro neto, total del presupuesto) **no** son clicables; no se crea
  una acción sin resultado real.
- **Presupuestos:** el destino usa el mismo periodo que el cálculo del gasto
  mostrado; si el número mostrado y el destino pueden divergir, se corrige el
  cálculo, no la etiqueta.

### Tests automatizados (Vitest) (10-U4)
- **Runner:** Vitest sobre **Node** (no `bun test`, no Vitest sobre Bun).
  `vitest.config.mts` separado (Next nunca lo carga; la extensión `.mts` evita
  el warning de Vite 8 sobre config ESM cargada como CommonJS),
  `environment: 'node'`,
  `globals: false` (imports explícitos de `vitest`), alias `@/` → `src/`.
- **Dónde viven:** `src/**/__tests__/*.test.ts` (+ `tests/setup.ts` y
  `tests/global-setup.ts`).
- **Comando:** `bun run test` (rápido) y `bun run verify` = **lint + typecheck +
  test + build** (barrera mínima obligatoria).
- **BD:** los tests **nunca** apuntan a `db/custom.db` ni a Turso. Para la BD
  real se usa un **SQLite temporal** (DDL con `prisma migrate diff --from-empty
  --to-schema-datamodel prisma/schema.prisma --script`) que se borra al
  terminar; para el resto, `vi.mock('@/lib/db')` con un fake en memoria que
  registre las escrituras (permite afirmar "0 escrituras" en los caminos de
  error del undo).
- **Reglas:** sin `as any`; sin secretos reales (`NEXTAUTH_SECRET` de pruebas
  en `tests/setup.ts`); los tests de `undo` deben afirmar **0 escrituras** en
  los caminos de error; sin `jsdom` mientras no haya tests de componentes.
- **`tsconfig.json` no se toca** ⇒ los tests entran en `tsc --noEmit` y en el
  type-check de `next build` (ventaja: los tests no pueden mentir sobre los
  tipos).

### Rate limit compartido y rutas legacy (11-A0)
- **Nunca un `Map` en memoria como autoridad:** todo limitador pasa por
  `src/lib/services/rate-limit.ts` (interfaz `RateLimitStore` enchufable;
  hoy la implementación compartida es Turso/libSQL). El contador en memoria
  es solo el *fallback* degradado cuando el almacén compartido no responde.
- **Identificador del cubeto:** `key:<sha256 de la key>` — **nunca** la key
  cruda, **nunca** el scope en un log. El **mismo scope** lo usan
  `/api/v1/*` y las rutas legacy `/api/agent/*` (un agente no puede saltarse
  el límite cambiando de ruta).
- **Degradación:** si el store compartido falla (tabla ausente en prod, Turso
  caído, timeout) → se sigue sirviendo con el contador en memoria y se
  registra un log saneado (`{ scope, reason, name }`, sin key ni hash ni
  mensaje crudo). **Nunca** un 5xx por este motivo; el modo `strict`
  (`FINZEN_RATE_LIMIT_FAIL_MODE=strict`) existe para la exposición MCP.
- **Rutas legacy deprecadas:** errores con shape v1
  (`{ success:false, error:<snake_case>, message }`), `success:true` **aditivo**
  y **shape de éxito intacto**, y headers `Deprecation: true` + `Sunset` +
  `Link … rel="successor-version"` en **todas** las respuestas (2xx y 4xx).
  La fecha de `Sunset` es una constante compartida (`LEGACY_API_SUNSET` en
  `src/lib/http/deprecation.ts`) = **`Sun, 14 Feb 2027 00:00:00 GMT`**, y el
  test de contrato verifica que coincide **literalmente** con `SDD.md`,
  `AGENTS.md` y `skills.md` (anti-drift). Desde la **Fase 1 (29-nov-2026)** las
  4 rutas legacy **tienen sucesor v1** (`summary` → `/api/v1/summary`,
  `/api/v1/net-worth`, `/api/v1/budget-progress`, `/api/v1/alerts`; `transactions`
  → `/api/v1/expenses`, `/api/v1/incomes`; `accounts` → `/api/v1/accounts`;
  `categories` → `/api/v1/categories`) ⇒ **todas anuncian `Link`** y la fecha de
  `Sunset` se **confirma sin prórroga** (el retiro físico es **posterior** al
  `Sunset`, no en la Fase 1).
- **Doble entrada también en las rutas legacy:** el `POST /api/agent/transactions`
  valida el par real↔virtual (`x_<categoryId>`) en los casos inequívocos y
  responde `400 invalid_transaction` si no lo respeta.

### Rate limit de auth y permisos v1 (Ola 2 — spec-first 22-dic-2026; spec `docs/specs/auth-hardening.md`)

> **Estado:** DISEÑADO, **pendiente de implementación** (Paso 0 de la Ola 2).

- **Scopes de auth (identificadores SIEMPRE hasheados — SHA-256; nunca el
  email, la IP ni la contraseña en claro):** `login:<sha256(email|ip)>` ·
  `login-ip:<sha256(ip)>` · `register:<sha256(ip)>` ·
  `password-forgot:<sha256(email)>` · `password-forgot-ip:<sha256(ip)>` ·
  `password-change:<sha256(userId)>`. Mismo limitador compartido de
  `src/lib/services/rate-limit.ts` (tabla `RateLimitBucket`); el **scope
  nunca se loguea** (misma regla que 11-A0).
- **Degradación:** idéntica a 11-A0 — si el almacén compartido falla, se
  sirve con el contador en memoria y log saneado, **nunca 5xx** (un 5xx en
  login sería un outage autoinfligido). El modo `strict` sigue reservado
  al MCP: `FINZEN_RATE_LIMIT_FAIL_MODE=strict` **no** afecta a auth.
- **Lecturas v1 con permiso `read`:** desde la Ola 2, `GET
  /api/v1/summary|accounts|expenses|incomes` exigen `read` vía
  `hasPermission` ⇒ una key write-only recibe `403 forbidden` (código ya
  existente; el lock de 9 códigos de `v1-contract.test.ts` no cambia).
  Cambio declarado en `SDD.md` §2 (Nota Ola 2) y anotado en
  `docs/specs/api-v1.md`.

### Capa de servicios (convención 12 — Fase 1)
- **Regla:** la lógica de negocio vive en `src/lib/services/`; los route
  handlers de `src/app/api/**` son **adaptadores delgados** (auth → permiso →
  parseo del transporte → servicio → status + forma del body). Un handler
  **no** decide reglas de negocio.
- **Dos familias:**
  - **Servicios con BD** (`db` + scoping por `userId`): devuelven la unión
    discriminada `{ ok: true, … } | { ok: false, code: <snake_case>, message }`.
    El `code` de error siempre snake_case; el body v1 siempre
    `{ success: false, error, message }`.
  - **Módulos puros** (cero React / Next / Prisma) para las reglas que
    cliente y servidor comparten: `src/lib/finzen/alerts.ts` (motor de las 5
    reglas de alerta) y `src/lib/services/double-entry.ts`.
- **Motor de alertas:** una **sola** implementación. El cliente
  (`src/hooks/use-alerts.ts`) y el servidor
  (`src/lib/services/alerts-service.ts`) la consumen; la ruta legacy
  **proyecta** el resultado a su shape histórico (`{ severity, message }`, 2
  tipos) **sin cambiarlo**. Los ids/títulos/mensajes del cliente son
  **contrato visible**: solo se cambian con su test de paridad actualizado.
- **Extracciones preservadoras:** mover lógica a un servicio **no** puede
  cambiar un status, un payload ni un código de error. El contrato v1
  existente está **congelado**; cualquier corrección va **documentada** en
  `SDD.md` §2 antes de codificarse (y la spec precede al código).
- **Contratos v1 nuevos:** los query params **inválidos se rechazan** con
  `400 <código_snake>` (`invalid_month` para `YYYY-MM`), nunca se ignoran en
  silencio; los códigos reutilizan los del set existente del contrato v1.
- **`ensureDb()`** es transporte/infra: se queda en el handler, no en el
  servicio.

### SDD formal (convención 13 — Fase 2)
- **Tres capas, una verdad por hecho:**
  - `skills.md` = **catálogo vivo** (una entrada por capacidad invocable;
    campos obligatorios: Descripción · Ubicación · Entrada · Salida · **Notas** ·
    Errores · Estado MCP · Verificación · **Spec**).
  - `docs/specs/<feature>.md` = **la spec de la feature** (por qué existe,
    contratos, errores, doble entrada, reglas, i18n/a11y, verificación).
    Plantilla: `docs/specs/_template.md`.
  - `SDD.md` = **el sistema** (§2 contratos v1, §3 MCP, §4 datos, §5
    convenciones, §6 roadmap) y su **§8 = índice de specs** (enlaces, sin
    reescribir contratos).
- **Reglas:** (a) un payload de wire vive en **un** sitio; (b) toda capacidad
  nueva nace documentada (`skills.md` + spec) **antes** de codificarse; (c) el
  catálogo es **verificable por tests** (R1–R10 en `skills.md` §7), no por una
  frase; (d) los tipos de la frontera cliente↔servidor se **derivan** de
  `prisma/schema.prisma` (`src/types/db.ts`), nunca a mano.
- **Orden de la alta:** spec → catálogo → código → tests. Actualizar un
  contrato v1 obliga a actualizar su spec **y** `SDD.md` §2 en el mismo
  cambio.

### Servidor MCP (convención 14 — Fase 3)
- **Qué es:** las capacidades de `src/lib/services/` se exponen como **14
  tools MCP** (`POST /api/mcp`, runtime **Node**) sin duplicar la lógica de
  negocio. Spec canónica: `docs/specs/mcp-server.md`.
- **Ruta y transporte:** `POST /api/mcp` **solamente** (`GET`/`DELETE` →
  **405**: un SSE abierto pinnearía la lambda). **Stateless**: sin
  `Mcp-Session-Id` ⇒ sin estado entre lambdas. Respuesta JSON con escape
  hatch `FINZEN_MCP_RESPONSE=sse`. `maxDuration = 30`. La ruta vive **fuera**
  de `/api/v1/**` ⇒ **no toca** el contrato v1 (ni su lock).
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
- **Auth:** la **misma `ApiKey` de v1** (nuevo módulo en `src/lib/auth/`; no
  se toca `v1-api.ts` ni `api-key.ts`). El `userId` sale **siempre** de la
  key; el body de una tool **no** acepta `userId`. Permiso **por tool**
  (`read` para las 7 de lectura, `write` para las 7 de escritura) ⇒
  `403 forbidden`.
- **Rate limit:** cubeto **propio** `mcp:<sha256(key)>` en el **mismo**
  limitador compartido (60/min) con `failMode: 'strict'` **fijo** ⇒ si el
  almacén compartido falla, **503** `rate_limit_unavailable` (nunca memoria:
  en serverless un cubeto en memoria sería inútil). El cubeto REST
  (`key:<sha256>`) **no** se toca.
- **Errores — un solo vocabulario:** transporte → status HTTP + envelope
  JSON-RPC con `data.error` snake_case; tool → `isError: true` + texto
  `"<código>: <mensaje del servicio>"` (los `code` del servicio, verbatim) y
  **sin** `structuredContent`. Excepción → `internal_error` **saneado**:
  el `try/catch` del dispatcher es **obligatorio** (el SDK devuelve al agente
  el mensaje crudo de una excepción si no se intercepta: SQL, stack).
- **`outputSchema` estricto** (`additionalProperties: false`): el tipo del
  resultado se deriva del schema ⇒ si el `structuredContent` no casa, falla
  el `tsc` (y el cliente reventaría con `-32602`).
- **Nombre de la tool = nombre de la skill**, y `description` **verbatim** del
  catálogo ⇒ regla **R11** (`skills.md` §7) que impide el drift.
- **Fuera de superficie:** las legacy `/api/agent/*`, `POST /api/undo`
  (recibo HMAC, interno) y `POST /api/restore` (preserva ids del cliente ⇒
  un agente podría reclamar ids ajenos).
- **Código nuevo en `src/lib/mcp/`** (contratos, errores, registro de tools y
  servidor) y script local `scripts/mcp-*.js` (transporte `stdio`; la
  credencial se lee de la **entorno**, nunca de un argumento de CLI).

### Piloto Telegram (convención 17 — Incremento C ✅ 20-dic-2026; spec `docs/specs/telegram-agent.md`)

- **Canal cerrado:** solo Telegram DM con **allowlist** del dueño (sin
  WhatsApp); vínculo por código de un solo uso — **solo hash** SHA-256, TTL
  10 min, revocable; **solo texto** ≤ 500 chars, **una operación por
  mensaje**, monedas DOP/USD; prohibidos fotos/audio, transferencias,
  borrados, ediciones, cuentas y consultas.
- **Runtime LLM:** endpoint **OpenAI-compatible por server env**
  (`LLM_BASE_URL`/`LLM_MODEL`/`LLM_API_KEY`), `fetch` + `zod`, **cero
  dependencias nuevas**; máx. 3 rondas / 12 s; solo tools **read-only**
  (`list_accounts`, `list_categories`, `propose_transaction_draft`); tool
  desconocida o de escritura prohibida; el **prompt se trata como datos**;
  `unknown` sin reintento ciego; **sin confidence inventada**.
- **Borrador ≠ escritura:** el preview no crea `Transaction` ni `Category`;
  la validación del `DraftProposal` es **determinista**. La confirmación es
  **atómica** (reclamo condicional del draft, referencias resueltas con el
  client tx, única `Transaction` real ↔ `x_<categoryId>`, marcado final;
  **rollback completo** si falla) con **dedup** por `update_id`/`callbackId`:
  concurrentes no duplican.
- **Executor compartido:** las extensiones de
  `recordExpenseForUser`/`recordIncomeForUser`/`recordTransactionForUser` son
  **aditivas** (`client`/`metadata`/`resolved`) con defaults **byte-idénticos**
  para v1 (`api_v1`); Telegram escribe `tags`/`importSource` = `telegram`.
  **Nunca se tocan** `src/app/api/v1/**`, `src/app/api/agent/**`,
  `src/lib/mcp/**` ni la auth v1.
- **Webhook endurecido:** secreto con `timingSafeEqual`, body ≤ 16 KiB, cubeto
  **`telegram:<sha256>`** 30/min con `failMode: 'strict'` fijo y kill switch
  (`enabled false` ⇒ `200 ignored`). Errores **snake_case** según la spec §4;
  **sin metadata sensible** en respuestas ni logs (chatId solo como hash en el
  cubeto).
- **Migración:** script `scripts/migrate-telegram-agent.ts` con dry-run/apply/
  verify/rollback + `--allow-production`; **aún no ejecutado contra Turso**.
  La implementación usó `bun run db:generate` y **SQLite temporal** para tests
  (jamás `db/custom.db` ni Turso).
- **UI:** `TelegramManager` en Ajustes con los 6 estados honestos de la spec
  (convención 16), código visible **una sola vez**, revocación con
  confirmación, i18n es/en y targets/a11y de §5.

### FX en vivo (Ola 3 — Fase 0 spec-first; specs: `docs/specs/fx-rates.md`, `docs/specs/reconciliation.md`, `docs/specs/pagination.md`, `docs/specs/recurring.md`, `docs/specs/net-worth-chart.md`)

- **Tasa guardada vs tasa actual (invariante):** cada `Transaction` guarda
  su `fxRateUsd` (unidades de su `currency` por 1 USD) **al escribirse**.
  Reportes y resúmenes de periodos pasados se valúan con la tasa guardada;
  solo las valuaciones **corrientes** (patrimonio neto, presupuestos,
  alertas) usan la tasa vigente. Una fila con `fxRateUsd: null` en un
  reporte histórico se valúa con la tasa vigente y se marca aproximada —
  nunca se inventa una tasa histórica.
- **La escritura NUNCA fetchea:** registrar una transacción jamás hace una
  llamada de red a un proveedor FX — lee la caché en BD; sin dato, la fila
  queda con `fxRateUsd: null` (honestidad antes que precisión; latencia y
  disponibilidad de una escritura no dependen de terceros).
- **Caché en BD, no en memoria:** las tasas viven en `FxRateSnapshot`
  (1 fila por fecha UTC, `date` unique). Las lambdas serverless **no
  comparten memoria** — un caché por lambda sería inútil (misma lección que
  el rate limit compartido 11-A0). Renovación best-effort: proveedor ⇒
  último snapshot ⇒ `FX_RATES` estáticas; la procedencia siempre es visible
  (`source`), y un proveedor caído **nunca** produce un 5xx en la lectura.
- **Schema + migración (Fase 0, 26-dic-2026):** `Transaction.fxRateUsd`,
  `BudgetItem.currency`, `Account.openingBalance` + tablas `FxRateSnapshot`/
  `RecurringRule`/`RecurringRun` están en `prisma/schema.prisma` (SDD.md
  §4.4); la migración es `scripts/migrate-ola3.ts` (dry-run/apply/verify/
  rollback + `--allow-production`; **pendiente de ejecución del dueño contra
  Turso**). Tras tocar el schema: `bun run db:generate` + regenerar
  `db/schema.sql` (el DDL versionado que usan los tests) + actualizar las
  listas de claves de `db-types.db.test.ts` (R8/R9).
- **v1 congelada:** la Ola 3 **no toca** el contrato público (Nota Ola 3 de
  `docs/specs/api-v1.md` §1) — las columnas nuevas no se proyectan al wire
  v1 (los shapes v1 son proyecciones curadas).

### React Compiler (importante)
El ESLint usa React Compiler. Los `useMemo` cuyas dependencias derivan de
`new Date()` (impuro) no se pueden preservar y generan el error
`react-hooks/preserve-manual-memoization`. Convención del repo: deshabilitar
**solo esa regla, solo esa línea**:

```tsx
// eslint-disable-next-line react-hooks/preserve-manual-memoization -- deps derivan de new Date()
}, [transactions, viewYear, viewMonth, baseCurrency]);
```

### Dominio, i18n y export (convención 10-U0)
- **Nombre localizado de categoría:** usar SIEMPRE
  `localizedCategoryName(cat, locale)` de `src/lib/finzen/localize.ts`.
  Prohibido reintroducir el ternario `cat.nameEs || cat.name` (estaba
  duplicado en 11 vistas).
- **Export de transacciones:** usar SIEMPRE `src/lib/finzen/export.ts`
  (`exportTransactionsCsv` / `exportTransactionsJson` / `downloadTextFile`).
  No reimplementar el escape RFC 4180 ni el header
  `Date,Type,Amount,Currency,Description,Category,Account`. El JSON de
  respaldo debe conservar `id`, `tags` e `importSource` verbatim (los usa
  `POST /api/restore`, que preserva IDs).
- **Errores del servidor:** `apiFetch` (`src/store/finzen-store.ts`) lanza una
  `ApiError` con `code` (y `transactionCount` cuando aplica). Los handlers
  muestran la **causa real traducida** con la clave i18n del código — nunca
  el mensaje crudo del servidor ni un "Error al eliminar" genérico.
- **Totales por periodo:** una sola fuente de verdad —
  `computeMonthlyFlows()` en `src/lib/finzen/finance.ts`. Si el gráfico y las
  tarjetas de totales usan periodos distintos, el usuario ve cifras que no
  cuadran (pasó en Reportes hasta 10-U0).

### Seguridad
- **Nunca** secrets en código ni commits. `NEXTAUTH_SECRET` es fail-fast en
  producción (excepción controlada solo durante `phase-production-build`).
- `.env` es gitignored y **el sandbox lo puede perder en reinicios** — si
  desaparece, regenerarlo localmente; los secretos reales viven en Vercel.
- **Propiedad de referencias (Incremento B, aprobado 14-dic-2026):** ninguna
  escritura ni proyección acepta un id que apunte a una fila de otro usuario;
  la categoría global es solo `userId: null` **Y** `isSystem: true`. Detalle y
  estado de implementación: `docs/specs/security-hardening.md`.
- **Salud de la BD sin mentiras:** el health check solo marca la instancia
  inicializada si la verificación pasó; en producción `ensureDb` no autocrea
  usuario ni demo key.
- **Dependencias:** `bun audit --production` es la verificación periódica; su
  matriz viva es `docs/dependency-audit-2026-12-14.md`. Bump **selectivo** con
  `bun run verify` por paso; los avisos no abordables se dejan visibles, nunca
  se esconden.

## 6. Mapa del repo

```
prisma/schema.prisma        # 9 modelos — fuente de verdad de datos
src/app/api/                # rutas internas (sesión) + /api/v1 (API keys)
src/components/finzen/      # vistas del shell + componentes de dominio
src/components/finzen/ui/   # design system propio (stat-card, empty-state, icon-button…)
src/components/ui/          # primitivas shadcn/ui (no editar salvo wrapper)
src/components/auth/        # formulario de login/registro
src/hooks/use-alerts.ts     # cliente del motor de alertas (wrapper delgado de alerts.ts)
src/lib/finzen/alerts.ts    # motor PURO de las 5 reglas de alerta (cliente + servidor)
src/lib/finzen/domain.ts    # FUENTE CANÓNICA: CurrencyCode, TransactionType y sus guards
src/types/db.ts             # DTOs DERIVADOS de Prisma (XGetPayload + Jsonify) — no se escriben a mano
src/types/db.assert.ts      # aserciones de compilación: si el schema diverge, tsc falla
src/lib/services/alerts-service.ts     # alertas por userId (carga BD → motor puro)
src/lib/services/analytics-service.ts  # patrimonio, resumen mensual y progreso de presupuesto
src/lib/services/transactions-service.ts # alta/edición/borrado/listado de transacciones (v1 + legacy)
src/hooks/use-view-navigation.ts    # navigate(view) — único camino de navegación
src/hooks/use-global-shortcuts.ts   # atajos globales
src/hooks/use-undo.ts               # snapshot en memoria + toast + refresh
src/lib/finzen/undo.ts              # DTOs compartidos de undo (snapshot, comando, códigos)
src/lib/services/undo-service.ts    # restore idempotente + undo de lote importado
src/lib/finzen/error-report.ts      # reportero saneado de errores (sin datos personales)
src/lib/services/rate-limit.ts       # limitador compartido (contratos + store en memoria)
src/lib/services/rate-limit-store.ts # store compartido sobre Turso/libSQL (SQL atómico)
src/lib/services/double-entry.ts     # guard puro real↔virtual (doble entrada) reutilizable
src/lib/http/deprecation.ts          # headers Deprecation/Sunset/Link de las rutas legacy
src/components/finzen/view-error-boundary.tsx  # boundary de render de las vistas
src/app/error.tsx                   # boundary de ruta (Next)
src/app/global-error.tsx            # boundary global (autocontenido)
src/lib/finzen/             # dominio: currency, finance, i18n, ocr, date-utils
src/lib/finzen/views.ts     # contrato de vistas (ViewKey, VIEW_KEYS, parseViewKey)
src/lib/finzen/transaction-filters.ts  # filtros de transacciones en URL (parse/serialize puros)
src/lib/finzen/view-href.ts            # constructor de URLs de vista (?view= + filtros)
src/hooks/use-transaction-filters.ts    # lee/escribe los filtros de la URL
src/lib/finzen/platform.ts  # detección de plataforma (badge ⌘K / Ctrl+K)
src/lib/auth/               # authOptions, api-key, verificación v1 + auth del MCP (cubeto `mcp:`)
src/lib/mcp/                # servidor MCP: contratos (zod), errores, registro de tools y servidor
src/app/api/mcp/            # ruta POST /api/mcp — MCP stateless, runtime Node, cubeto `mcp:`
src/lib/telegram/           # (C1) piloto Telegram: config/allowlist, cliente LLM, draft-contract, seguridad del webhook — spec: docs/specs/telegram-agent.md
src/app/api/telegram/       # (C1) rutas del piloto: connection, link-code (sesión interna) + webhook (secreto timingSafeEqual)
src/store/finzen-store.ts   # estado global (Zustand) — ver §4
src/components/finzen/view-registry.tsx   # iconos + claves i18n de cada vista
src/components/finzen/view-route-sync.tsx  # URL (?view=) ↔ store
src/components/finzen/command-palette.tsx  # command palette (cmdk)
src/components/finzen/shortcuts-dialog.tsx # ayuda de atajos
src/types/next-auth.d.ts    # augmentación de tipos de NextAuth
scripts/                    # utilidades de BD/keys (ESM, se corren con bun) + `mcp-*.js` (transporte stdio del MCP)
db/                         # SQLite local de dev + schema.sql
vitest.config.mts           # config de tests (Node, alias @/, sin jsdom)
tests/                      # setup/global-setup de Vitest (BD temporal para P3) + tests del catálogo
docs/specs/                 # specs por feature (Fase 2) — plantilla en _template.md
# ── Ola 3 (PROPUESTOS — schema listo desde la Fase 0; el código llega en los pasos siguientes) ──
src/lib/services/           # + fx-service.ts / fx-providers.ts (FX en vivo) + recurring-service.ts (recurrentes) — aún NO existen
src/lib/finzen/             # + recurring.ts (motor puro de recurrencias) — aún NO existe
src/app/api/fx-rates/       # lectura de tasas FX (ruta interna; sin ruta v1) — aún NO existe
src/app/api/recurring/      # CRUD interno de reglas recurrentes — aún NO existe
scripts/migrate-ola3.ts     # migración Ola 3 (dry-run/apply/verify/rollback + --allow-production) — existe desde la Fase 0, NO ejecutada contra Turso
```

### Añadir una vista nueva
1. Crear `src/components/finzen/<vista>-view.tsx`.
2. Añadir la clave a `VIEW_KEYS` (`src/lib/finzen/views.ts`).
3. Registrarla en `VIEWS` de `app-shell.tsx` y su icono/etiqueta en
   `VIEW_REGISTRY` (`view-registry.tsx`).
4. Añadirla a `MOBILE_PRIMARY`/`MOBILE_SECONDARY`/`MOBILE_MORE`
   (`bottom-tab-bar.tsx`).
5. Añadir sus claves a `i18n.ts` (es + en).

> Los mapas de vistas son `Record<ViewKey, …>` → `tsc` **falla** si falta una
> vista (anti-drift). No redeclares el union `ViewKey` fuera de `views.ts`.

### Añadir un endpoint API
- Interno: `getServerSession(authOptions)` + early return 401 si no hay
  `session.user.id`.
- Público v1: autenticar con `authenticateApiKey` (`src/lib/auth/v1-api.ts`);
  responder SIEMPRE `{ success: false, error: "<codigo_snake>" }` en errores.
- **Antes de codificarlo** (convención 13): escribir la **spec** de la feature
  en `docs/specs/` y dar de alta su **skill** en `skills.md` (con `Spec:`).
  Un endpoint v1 sin skill es un hueco de capacidad ⇒ lo detecta el test R4.

## 7. Qué NO hacer

- ❌ Commit de `.env`, `*.db`, backups o binarios ajenos al proyecto.
- ❌ Usar SQLite efímero en producción (`FINZEN_ALLOW_EPHEMERAL_DB` es solo
  para demos desechables).
- ❌ Colores crudos o texto de UI sin i18n.
- ❌ Placeholders fake en KPIs/sesión ("Mi Perfil —", "+0%").
- ❌ `as any` para esquivar tipos — arreglar la raíz (ej: augmentación).
- ❌ Tocar `src/components/ui/*` salvo integración — son primitivas estándar.
- ❌ Cerrar una tarea sin que pasen `lint` + `typecheck` + `test` + `build`.
- ❌ Tests que apunten a la BD de dev (`db/custom.db`) o a Turso — la BD de test
  es un SQLite temporal que se borra al terminar.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
