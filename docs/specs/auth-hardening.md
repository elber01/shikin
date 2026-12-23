# Spec — Endurecimiento de autenticación (Ola 2)

> Documentación canónica del endurecimiento de autenticación para la
> transición a SaaS comercial: registro validado con consentimiento,
> recuperación y cambio de contraseña, rate limit de auth, OAuth y el
> permiso `read` en las lecturas v1. Es la **fuente del contrato** de las
> rutas de auth de esta ola; `SDD.md` §2 la referencia y `skills.md` solo
> enlaza (una verdad por hecho — convención 13). Índice: `SDD.md` §8.

- **Estado:** `vigente (Paso 2 implementado)` — **aprobada por el dueño (22-dic-2026,
  Ola 2 Paso 0 spec-first); Paso 2 (Seguridad) implementado y revisado (23-dic-2026,
  commit `91234d6`).** Implementado: registro validado con consentimiento, `PATCH /api/me`
  validado, rate limit de auth (6 scopes, ventanas 10 min), permiso `read` en 4 GET v1.
  Pendientes: OAuth Google/Apple, reset de contraseña, cambio de contraseña, sitio público
  (landing, demo, legales), onboarding.
- **Skills:** `get_financial_summary`, `list_transactions`, `list_accounts`
  (solo sus Notas: los GET v1 exigiran permiso `read`). **No se alta ninguna
  skill nueva**: auth, sitio público y onboarding son features de usuario
  final, no capacidades invocables por agentes — la biyección 14↔14 (R11) no
  se toca.
- **Rutas:** `src/app/api/auth/register/route.ts` (existe; se endurece),
  `src/app/api/me/route.ts` (existe; se valida),
  `src/app/api/v1/summary/route.ts` · `src/app/api/v1/accounts/route.ts` ·
  `src/app/api/v1/expenses/route.ts` · `src/app/api/v1/incomes/route.ts`
  (existen; ganan el check `read`). Las rutas de recuperación nacen bajo
  `src/app/api/auth/` (forgot/reset/change — su fichero exacto se fija en el
  paso de implementación).
- **Servicio:** la lógica de negocio nace en `src/lib/services/` (convención
  12); el perfil/baja ya vive en `src/lib/services/user-service.ts`. El
  nombre definitivo del servicio de auth se fija en el paso de implementación.
- **Última actualización:** `2026-12-22`

## 1. Objetivo

Shikin pasa de app de un dueño a **SaaS comercial**. La autenticación
actual cumple para un usuario único pero no para multi-tenant público:

- `POST /api/auth/register` (comportamiento actual en
  `src/app/api/auth/register/route.ts`) acepta cualquier body: sin zod, sin
  consentimiento, sin rate limit, y responde errores con texto en inglés
  suelto (`{ error: '…' }`) en vez de códigos snake_case.
- `PATCH /api/me` (comportamiento actual en `src/app/api/me/route.ts`)
  escribe `preferredLang`/`baseCurrency`/`theme`/`name` **sin validar nada**:
  una moneda o idioma inválido se persiste tal cual.
- No existe recuperación de contraseña: el enlace «¿Olvidaste tu
  contraseña?» de `src/components/auth/auth-form.tsx` es un `mailto:`.
- Cuatro lecturas v1 (`GET /api/v1/summary`, `/accounts`, `/expenses`,
  `/incomes`) **no comprueban permiso**: una key write-only puede leer
  (límite documentado en `docs/specs/api-v1.md` §6).

Esta ola lo cierra: validación estricta, rate limit de auth sobre el
limitador compartido, tokens de restablecimiento de un solo uso (solo
hash), consentimiento explícito al registrarse, OAuth (Google; Apple
opcional) y **permiso `read` en todas las lecturas v1**.

## 2. Contrato de entrada

Todas las rutas de auth son **internas** (sesión NextAuth donde aplique);
ninguna forma parte de `/api/v1/**` ni de `POST /api/mcp`. Los errores de
estas rutas usan el shape del repo
`{ success: false, error: "<snake_case>", message: "…" }` — el cliente
(`apiFetch` en `src/store/finzen-store.ts`) ya infiere el código desde
`error` cuando casa con snake_case.

### `POST /api/auth/register` (interna, sin sesión)

- Body JSON validado con **zod**:
  - `email` (requerido): string con formato de email; se normaliza
    `trim().toLowerCase()` antes de buscar/crear (hoy ya se normaliza).
  - `password` (requerido): **≥ 8 caracteres** (decisión de esta spec —
    ver §6.5; el mínimo legacy de 6 queda solo en usuarios existentes, que
    no se ven afectados al iniciar sesión). Hash bcrypt cost 12 (como hoy).
  - `name` (opcional): si viene, 1–100 caracteres.
  - `consent` (requerido): debe ser `true` — checkbox obligatorio de
    aceptación de términos y privacidad (páginas legales:
    `docs/specs/public-site.md`). Sin `consent: true` ⇒ `400
    consent_required` **y cero escrituras**.
- Conserva el seed de categorías por defecto del usuario registrado
  (comportamiento actual, `DEFAULT_CATEGORIES`).
- Rate limit: scopes `register:<sha256(ip)>` (§2.1).

### `PATCH /api/me` (interna, sesión obligatoria)

- Body JSON con actualizaciones **parciales** (solo se escriben las claves
  presentes); cada clave presente se valida:
  - `baseCurrency`: guard canónico `isCurrencyCode` de
    `src/lib/finzen/domain.ts` (`USD|DOP|EUR|USDT|BTC`) — **prohibido**
    re-implementar el guard (AGENTS.md §5).
  - `preferredLang` ∈ `es|en` (tipo `Locale` de `src/lib/finzen/currency.ts`).
  - `theme` ∈ `light|dark|system`.
  - `name`: 1–100 caracteres.
- `email` **no es editable** por esta ruta (solo-lectura en el perfil —
  ver `docs/specs/onboarding-profile.md`).
- Hoy la ruta escribe sin validar; esta ola añade la validación **antes**
  de cualquier escritura (cero escrituras en caminos de error).

### `POST /api/auth/forgot-password` (interna, sin sesión) — nueva

- Body: `{ email }`.
- **Siempre `200 { success: true }`**, también si el email no existe, está
  mal formado o ya tiene tokens pendientes: la respuesta **no revela** si
  el email está registrado (anti-enumeración).
- Solo si el email casa con un usuario existente: se genera un token de un
  solo uso (se guarda **solo su hash SHA-256**, modelo `PasswordResetToken`
  — §6.4), se revocan los pendientes anteriores y se envía por email.
  **La entrega usa un proveedor de email transaccional: decisión operativa
  pendiente del dueño (ver §6.7)**; hasta entonces la ruta y el modelo
  existen pero el envío no puede activarse.
- Rate limit: `password-forgot:<sha256(email)>` + `password-forgot-ip:<sha256(ip)>` (§2.1).

### `POST /api/auth/reset-password` (interna, sin sesión) — nueva

- Body: `{ token, password }`.
- El token se busca por **hash**; un token desconocido o ya usado ⇒
  `invalid_token`; caducado ⇒ `expired_token`; `password` no cumple la
  política ⇒ `invalid_password` (cero escrituras en todos los caminos de
  error).
- Éxito: `passwordHash` nuevo (bcrypt 12), token marcado usado
  (`usedAt`) y — si se aprueba el mecanismo `sessionVersion` (§6.6) —
  las sesiones existentes del usuario dejan de ser válidas.
- Rate limit propio (`password-forgot-ip` comparte cubeto; un cubeto
  adicional de reset por IP se decide en implementación con la misma
  convención de hash).

### `POST /api/auth/change-password` (interna, sesión obligatoria) — nueva

- Body: `{ currentPassword, newPassword }`.
- `currentPassword` incorrecto (o usuario inexistente) ⇒ `invalid_credentials`
  (mensaje único, sin revelar cuál de los dos falló); `newPassword` no
  cumple la política ⇒ `invalid_password`; sesión ausente ⇒ `401
  unauthorized`.
- Rate limit: `password-change:<sha256(userId)>` (§2.1).

### Lecturas v1 con permiso `read` — **cambio de contrato v1**

`GET /api/v1/summary`, `GET /api/v1/accounts`, `GET /api/v1/expenses` y
`GET /api/v1/incomes` pasan a exigir permiso `read` vía `hasPermission`
(`src/lib/auth/api-key.ts`): una key **write-only** recibe `403 forbidden`
(código **ya existente** en el contrato v1 — el lock de 9 códigos de
`src/lib/auth/__tests__/v1-contract.test.ts` **no cambia**). Con esto se
cierra el límite «4 GET sin check de permiso» documentado en
`docs/specs/api-v1.md` §6. **Ningún otro payload, status o código de v1
cambia**; el cubeto `key:<sha256>` y la degradación siguen intactos.
Cambio declarado en `SDD.md` §2 (Nota Ola 2) y anotado en
`docs/specs/api-v1.md` §2/§6.

### 2.1 Rate limit de auth

Scopes sobre el **mismo limitador compartido** de
`src/lib/services/rate-limit.ts` (tabla `RateLimitBucket`, ventana fija
anclada al primer hit). El identificador es **siempre un hash SHA-256**:
nunca el email, la IP ni la contraseña en claro; el **scope nunca se
loguea** (misma regla que 11-A0).

| Scope | Identificador hasheado | Política inicial (ventana 10 min) | Ruta(s) |
|---|---|---|---|
| `login:<sha256(email\|ip)>` | email+IP del intento | 10 intentos / 10 min | login de credenciales (NextAuth) |
| `login-ip:<sha256(ip)>` | IP de origen | 30 intentos / 10 min | login de credenciales (NextAuth) |
| `register:<sha256(ip)>` | IP de origen | 5 registros / 10 min | `POST /api/auth/register` |
| `password-forgot:<sha256(email)>` | email | 3 solicitudes / 10 min | `POST /api/auth/forgot-password` |
| `password-forgot-ip:<sha256(ip)>` | IP de origen | 10 solicitudes / 10 min | `POST /api/auth/forgot-password` |
| `password-change:<sha256(userId)>` | userId de sesión | 5 cambios / 10 min | `POST /api/auth/change-password` |

- Las políticas son la **propuesta inicial de esta spec** (ajustables por
  el dueño sin romper contrato: son configuración de cubeto, no wire).
- **IP:** primer valor de `x-forwarded-for` (Vercel) con fallback
  razonable; se hashea antes de formar el scope.
- **Degradación (idéntica a 11-A0):** si el almacén compartido falla ⇒
  fallback al contador en memoria + log saneado
  (`{ scope: 'rate-limit', reason, name }`), **nunca 5xx**. El modo
  `strict` sigue reservado al MCP: endurecer auth con `strict` cortaría
  logins enteros si Turso cae (decisión documentada en §6.3).
- Contrato 429: `{ success: false, error: 'rate_limited', message }` +
  headers `Retry-After` / `X-RateLimit-*` (mismo shape que v1).

### 2.2 OAuth (Google; Apple opcional)

- **Google** vía `GoogleProvider` de NextAuth en `src/lib/auth/auth-options.ts`
  (hoy solo existe `CredentialsProvider`). Credenciales por entorno
  (`AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET`); **nunca en código**.
- **Apple opcional** (mismo patrón, marcado opcional en el plan de la Ola 2).
- **Vínculo por email verificado:** si el email del perfil OAuth ya existe
  como usuario, se inicia sesión en esa cuenta; si no, se crea el usuario.
- **Usuarios OAuth no pueden entrar por credenciales:** su `passwordHash`
  se genera como hash de un secreto aleatorio (bcrypt de `randomBytes`),
  por lo que `bcrypt.compare` contra cualquier contraseña escrita falla.
  Es el comportamiento **deseado**, no un bug (§6.2).
- Sin adaptador de Prisma: el perfil OAuth vive en el JWT de sesión (no hay
  tabla `Account` de NextAuth). Límite conocido declarado en §6.6.
- **Consentimiento en OAuth:** mecanismo pendiente de decisión del dueño
  (§6.7) — el checkbox del registro de credenciales no aplica a este flujo.

## 3. Contrato de salida

Errores (SIEMPRE): `{ success: false, error: "<snake_case>", message: "…" }`.

| Ruta | Éxito |
|---|---|
| `POST /api/auth/register` | `201 { success: true, user: { id, email, name } }` — hoy devuelve `200 { id, email, name }` sin `success`; el cliente actual (`src/components/auth/auth-form.tsx`) solo lee el body en errores, así que el cambio no rompe el formulario |
| `PATCH /api/me` | `200 { success: true, user: { id, email, name, preferredLang, baseCurrency, theme } }` — hoy devuelve el objeto `user` pelado; `updatePreferences` del store ignora el body (verificado), por lo que el envoltorio es seguro |
| `POST /api/auth/forgot-password` | `200 { success: true }` — **siempre** (anti-enumeración) |
| `POST /api/auth/reset-password` | `200 { success: true }` |
| `POST /api/auth/change-password` | `200 { success: true }` |
| GET v1 (4 rutas) | **Sin cambio de shape**: solo se añade el camino `403 forbidden` para keys write-only |

## 4. Errores

| Código | Status | Cuándo | Endpoint(s) |
|---|---|---|---|
| `invalid_email` | 400 | `email` ausente o con formato inválido | `POST /api/auth/register` |
| `invalid_password` | 400 | `password`/`newPassword` ausente o por debajo de la política | `register` · `reset-password` · `change-password` |
| `invalid_name` | 400 | `name` presente pero vacío o > 100 caracteres | `register` · `PATCH /api/me` |
| `consent_required` | 400 | `consent` ausente o no `true` (cero escrituras) | `POST /api/auth/register` |
| `email_taken` | 409 | el email normalizado ya está registrado | `POST /api/auth/register` |
| `invalid_currency` | 400 | `baseCurrency` fuera del guard canónico | `PATCH /api/me` |
| `invalid_language` | 400 | `preferredLang` ∉ `es\|en` | `PATCH /api/me` |
| `invalid_theme` | 400 | `theme` ∉ `light\|dark\|system` | `PATCH /api/me` |
| `unauthorized` | 401 | sesión inexistente/expirada | `PATCH /api/me` · `change-password` |
| `invalid_credentials` | 401 | `currentPassword` incorrecta (mensaje único, sin revelar si el usuario existe) | `POST /api/auth/change-password` |
| `invalid_token` | 400 | token de reset desconocido o ya usado | `POST /api/auth/reset-password` |
| `expired_token` | 400 | token de reset caducado | `POST /api/auth/reset-password` |
| `forbidden` | 403 | key sin permiso `read` (código **ya existente** en v1) | los 4 GET v1 |
| `rate_limited` | 429 | cubeto de auth agotado (headers `Retry-After` + `X-RateLimit-*`) | login · register · forgot · reset · change |

Notas de vocabulario: `invalid_email`/`invalid_password`/`invalid_name`/
`invalid_currency` reutilizan el estilo de los códigos de cuentas
transacciones (`docs/specs/api-v1.md` §4); `invalid_token`/`expired_token`
son nuevos (solo rutas internas, fuera del lock v1); `consent_required` y
`email_taken` son nuevos (rutas internas). **Ninguno toca el lock de 9
códigos v1**: la única emisión nueva en v1 es `forbidden`, que ya estaba.

## 5. Doble entrada y efecto en el patrimonio

**No aplica.** La autenticación no crea ni modifica `Transaction`: no hay
asientos real ↔ `x_<categoryId>` de por medio y el net worth
(`src/lib/finzen/finance.ts`) no se ve afectado. El único efecto sobre
datos de negocio es el seed de categorías del registro (categorías, no
asientos) y el hash de contraseña.

## 6. Reglas de dominio

1. **Registro atómico y con consentimiento:** sin `consent: true` no hay
   escritura alguna (usuario ni categorías). El seed de categorías por
   defecto se conserva tal cual (comportamiento actual).
2. **OAuth no equivale a credenciales:** un usuario creado/verificado por
   Google tiene `passwordHash` aleatorio ⇒ el login por credentials es
   imposible por construcción. Documentado como invariante, no como bug.
3. **Rate limit con degradación honesta:** los cubetos de auth usan el
   almacén compartido; si falla, degradan a memoria con log saneado y
   **nunca** producen 5xx (un 5xx en login sería un outage autoinfligido).
   `strict` queda reservado al MCP (`FINZEN_RATE_LIMIT_FAIL_MODE=strict`
   no afecta a auth).
4. **Tokens de reset: patrón `TelegramLinkCode`** (ver
   `prisma/schema.prisma` y `docs/specs/telegram-agent.md` §6.6): solo el
   **hash SHA-256** en BD, un solo uso (`usedAt`), caducidad (`expiresAt`;
   propuesto **30 min** — el link code usa 10 min porque su canal es
   interactivo, el email puede tardar), y **pedir uno nuevo revoca los
   pendientes** del mismo usuario. Purga de caducados: 24 h. El token en
   claro solo existe en el email; jamás se loguea.
5. **Política de contraseña (decisión de esta spec, ajustable por el
   dueño):** mínimo **8** caracteres en registro/cambio/reset (hoy el
   registro exige 6 y el medidor de `src/components/auth/auth-form.tsx` lo
   refleja; el paso de implementación actualiza el texto i18n
   `auth.passwordHint`). Los usuarios existentes **no** se ven afectados:
   la política se aplica al escribir, no al verificar.
6. **`sessionVersion` (opcional, decisión pendiente):** mecanismo para
   «cerrar todas las sesiones» tras un cambio/reset de contraseña — un
   campo en `User` comparado por el callback `jwt` de
   `src/lib/auth/auth-options.ts`. **No** forma parte del modelo aditivo
   confirmado (solo `PasswordResetToken` entra en `SDD.md` §4); si se
   aprueba, requiere su propia migración. Detalle en
   `docs/specs/onboarding-profile.md`.
7. **Decisiones pendientes del dueño (visibles, no silenciosas):**
   - **Q-OLA2-1:** proveedor de email transaccional para
     `forgot-password` (sin él, la ruta existe pero el envío no se activa).
   - **Q-OLA2-2:** incluir Apple OAuth en esta ola o dejarlo futuro.
   - **Q-OLA2-3:** consentimiento en flujos OAuth (interstitial vs
     asumir el del proveedor).
   - **Q-OLA2-4:** política de contraseña final (propuesta: ≥ 8).
   - **Q-OLA2-5:** `sessionVersion` (cerrar todas las sesiones) sí/no.
8. **Límites conocidos de esta ola:** el login de credenciales de NextAuth
   no expone códigos snake_case en su respuesta (gestiona el 401 por su
   cuenta); el rate limit de `login` se aplica en el `authorize` del
   provider. El perfil OAuth no se persiste fuera del JWT (sin adaptador).

## 7. i18n y a11y

- Todas las strings nuevas viven en `src/lib/finzen/i18n.ts` (es + en),
  consumidas con `translations[locale]`: consentimiento (texto del
  checkbox + enlace a `/terms` y `/privacy`), flujo de
  forgot/reset/change (títulos, labels, confirmaciones), y **mensaje
  traducido por código de error** (`invalid_email`, `email_taken`,
  `consent_required`, `rate_limited`, …) — la UI muestra la causa real
  traducida, nunca el texto crudo del servidor (convención 10-U0).
- Claves existentes que se reutilizan/amplían: `auth.*` de
  `src/lib/finzen/i18n.ts` (hoy `auth.forgotPassword`,
  `auth.invalidCredentials`, `auth.weakPassword`, `auth.passwordHint`, …).
- a11y (convenciones de `docs/specs/design-system-i18n.md`): labels
  conectados por `htmlFor`/`id`; errores con `role="alert"` + `aria-live`;
  checkboxes y targets ≥ 44 px (`h-11 min-h-11`); el botón OAuth tiene
  `aria-label` i18n; `<html lang>` sigue al locale; sin colores crudos
  (solo tokens semánticos).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Esquemas zod + shape anti-enumeración de `forgot-password` (200 siempre) | tests de contrato nuevos (Vitest, Node) |
| Tokens de reset: un solo uso, caducidad, revocación — **contra SQLite temporal** (patrón `tests/global-setup.ts`; nunca `db/custom.db` ni Turso) | tests de BD nuevos |
| Scopes de rate limit de auth con store inyectado (política + degradación; 0 escrituras en caminos de error) | tests nuevos siguiendo el patrón de inyección de `src/lib/auth/__tests__/v1-contract.test.ts` |
| Permiso `read` en los 4 GET v1: key write-only ⇒ `403 forbidden`; el lock de 9 códigos **no** cambia | ampliación de `src/lib/auth/__tests__/v1-contract.test.ts` + tests de ruta |
| Validación de `PATCH /api/me` (cada código, cero escrituras en error) | tests de ruta/servicio |
| E2E con curl (patrón `scripts/e2e-*.js`) | script nuevo de la ola |
| OAuth Google | verificación manual con credenciales de prueba del dueño (pendiente) |
| Barrera de calidad | `bun run verify` (lint + typecheck + test + build) |

## 9. Skills y specs relacionadas

**Skills afectadas (solo sus Notas — los GET v1 exigiran `read`):**
`get_financial_summary`, `list_transactions`, `list_accounts`. La skill
`shared_rate_limit` aporta la convención de cubetos que reutilizan los
scopes de auth. **No se alta ninguna skill nueva** (features de usuario
final; la biyección R11 14↔14 no cambia).

**Specs relacionadas:**

- `docs/specs/api-v1.md` — el contrato v1 cuyos 4 GET ganan el check
  `read` (su §6 cierra el límite «4 GET sin check de permiso»).
- `docs/specs/security-hardening.md` — propiedad de referencias y
  fail-fast que esta ola hereda (misma filosofía: validar antes de
  escribir).
- `docs/specs/telegram-agent.md` — el patrón `TelegramLinkCode` (solo
  hash, un solo uso, TTL, revocable) que copia `PasswordResetToken`.
- `docs/specs/design-system-i18n.md` — formularios, estados honestos y
  a11y de los flujos nuevos.
- `docs/specs/public-site.md` y `docs/specs/onboarding-profile.md` —
  specs hermanas de la Ola 2 (consentimiento/enlaces legales y
  cambio/reset de contraseña desde el perfil, respectivamente).