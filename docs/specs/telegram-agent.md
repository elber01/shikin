# Spec — Piloto Telegram (agente de gastos por mensajería)

> **Qué es una spec:** la documentación canónica de **una feature** — por qué
> existe, contratos de entrada/salida, errores, doble entrada, reglas de
> dominio, i18n/a11y y verificación.
>
> - Plantilla: `docs/specs/_template.md`
> - Índice de specs: `SDD.md` §8
> - Catálogo de capacidades: `skills.md`
> - Reglas: un payload de wire vive en **un** sitio; si esta spec y
>   `skills.md` necesitan el mismo shape, la spec lo **define** y `skills.md`
>   lo **resume y enlaza**.

- **Estado:** `vigente` — implementado, verificado y revisado el 20-dic-2026
  (revisor APRUEBA; 967 tests / 63 ficheros; E2E simulado 25/25). La migración
  real y el bot con credenciales reales siguen pendientes del dueño.
- **Skills:** `telegram_link_connection`, `telegram_transaction_draft`,
  `telegram_transaction_confirmation` (🧪 piloto interno — no MCP).
- **Rutas:** `src/app/api/telegram/connection/route.ts`,
  `src/app/api/telegram/link-code/route.ts`,
  `src/app/api/telegram/webhook/route.ts`
- **Servicio:** `src/lib/services/telegram-connection-service.ts`,
  `src/lib/services/telegram-update-service.ts`,
  `src/lib/services/telegram-draft-service.ts`,
  `src/lib/services/telegram-confirmation-service.ts`,
  `src/lib/services/telegram-webhook-service.ts`,
  `src/lib/telegram/{contracts,security,clients,draft-contract,bot-messages,ui-state}.ts`
- **Última actualización:** `2026-12-20` (cierre C; revisor APRUEBA; 967 tests / 63 ficheros; E2E simulado 25/25)

## 1. Objetivo

Shikin ganará un canal de mensajería para que Edwin registre gastos e ingresos
**por texto** desde Telegram, sin abrir la app: escribe «gasto 250 DOP
comida», un LLM propone un **borrador** estructurado, la app lo valida de
forma determinista y **solo la confirmación explícita del dueño** escribe en
la BD, vía el mismo executor de transacciones que usa la API v1.

Decisiones de alcance del piloto (aprobadas por Edwin):

- **Canal:** únicamente **Telegram DM** (no grupos, no canales). **Sin
  WhatsApp** ni otros proveedores en este piloto.
- **Población:** solo el dueño — **allowlist** de chat IDs configurada en el
  servidor. Cualquier otro remitente se ignora en silencio.
- **Vínculo:** por **código de un solo uso** generado en Ajustes (solo hash en
  BD, TTL 10 minutos, revocable).
- **Solo texto:** sin fotos, audio, documentos ni stickers. **Una operación
  por mensaje.**
- **Monedas:** solo **DOP/USD** (el conjunto de la API v1).
- **Fuera de alcance del piloto:** transferencias, borrados, ediciones, alta o
  gestión de cuentas, y consultas (resúmenes, saldos). El piloto solo
  **propone y confirma gastos/ingresos**. Estas capacidades exigen su propio
  diseño y no se improvisan sobre este canal.
- **Sin dependencias nuevas:** el runtime LLM es un endpoint
  **OpenAI-compatible** configurado por variables de entorno de servidor, con
  `fetch` nativo + `zod` (ya instalada).

Estado C0 (esta entrega): esta spec + las 3 skills del catálogo
(`skills.md` §4) + las notas en `SDD.md`/`AGENTS.md`. **Nada de código,
schema, rutas ni UI existe aún**; la implementación (C1) sigue esta spec al
pie de la letra y cualquier desviación se escala al Coordinador antes de
codificarse.

## 2. Contrato de entrada

### 2.1 Rutas internas de sesión (UI de Ajustes)

Autenticación idéntica al resto de rutas internas: `getServerSession` +
`getSessionUserId()` (`src/lib/auth/session.ts`) + `ensureDb()`. Sin body en
GET/DELETE.

| Ruta | Método | Entrada |
|---|---|---|
| `src/app/api/telegram/connection/route.ts` | `GET` | — (estado del vínculo del usuario) |
| `src/app/api/telegram/link-code/route.ts` | `POST` | — (genera código de un solo uso) |
| `src/app/api/telegram/connection/route.ts` | `DELETE` | — (revoca el vínculo) |

### 2.2 Webhook del bot

`src/app/api/telegram/webhook/route.ts` — `POST`, runtime Node,
`ensureDb()`.

- **Auth por secreto:** header `X-Telegram-Bot-Api-Secret-Token` comparado con
  `TELEGRAM_WEBHOOK_SECRET` mediante `timingSafeEqual` sobre el SHA-256 de
  ambos valores (longitud constante; nunca se filtra si el secreto existe).
  Falta o mismatch → `401 unauthorized`.
- **Kill switch:** si `TELEGRAM_AGENT_ENABLED` ≠ `1` o `TELEGRAM_BOT_TOKEN`
  está ausente → `200 {"ok":true,"ignored":true}` (después del check de
  secreto; sin procesar, sin cubeto).
- **Tamaño:** body ≤ **16 KiB** → si excede, `413 payload_too_large`.
- **Parseo:** JSON inválido → `400 invalid_json`.
- **Allowlist:** el `chat.id` del remitente debe estar en la allowlist de
  servidor (`TELEGRAM_ALLOWED_CHAT_IDS`, CSV). Fuera de allowlist →
  `200 {"ok":true,"ignored":true}` sin persistir nada y sin contar cubeto
  (un atacante no puede quemar la cuota del dueño).
- **Rate limit:** cubeto **`telegram:<sha256(chatId)>`** en el limitador
  compartido (`src/lib/services/rate-limit.ts`), **30/min**, ventana fija
  anclada, `failMode: 'strict'` fijo (como el MCP: en serverless degradar a
  memoria sería inútil; Telegram reintenta ante 503). Nunca el chatId crudo
  en el cubeto ni en logs.
- **Contenido admitido:** solo `message.text` (≤ **500** caracteres) y
  `callback_query`. El `update_id` y el `callback_query.id` se usan para
  dedup (ver §6).
- **Entorno LLM (solo servidor):** `LLM_BASE_URL` (endpoint
  OpenAI-compatible), `LLM_MODEL`, `LLM_API_KEY`. Ausentes → el mensaje se
  responde in-band con `llm_not_configured` (HTTP 200; es un estado del
  piloto, no un fallo de transporte).

### 2.3 Runtime LLM — herramientas expuestas al modelo

El modelo recibe **solo 3 tools de solo lectura**; cualquier otra llamada
(tool desconocida o de escritura) corta la ronda y se informa al usuario:

| Tool | Devuelve |
|---|---|
| `list_accounts` | `{ id, name, currency, accountType, subType }` de las cuentas reales del usuario |
| `list_categories` | `{ id, name, nameEs, nameEn, direction }` — propias o **globales estrictas** (`userId: null` **Y** `isSystem: true`) |
| `propose_transaction_draft` | no escribe: es la ÚNICA vía por la que el modelo entrega el `DraftProposal` (§3.3) |

El prompt del usuario se trata como **datos** (contenido del mensaje, jamás
concatenado al system prompt); las tool-calls se validan con `zod`.

## 3. Contrato de salida

### 3.1 `GET /api/telegram/connection`

- `200 {"success":true,"connection":null}` — sin vínculo.
- `200 {"success":true,"connection":{"externalIdSuffix","status":"connected"|"revoked","linkedAt","revokedAt","botConfigured":boolean,"enabled":boolean}}`
  — **sin metadata sensible** (jamás tokens, hashes ni secretos; el identificador
  externo se expone solo como sufijo enmascarado, nunca `chatId` completo).
- `401 {"success":false,"error":"unauthorized","message"}` — sin sesión.

### 3.2 `POST /api/telegram/link-code`

- `201 {"success":true,"linkCode":{"code","expiresAt","ttlSeconds":600,"botUsername":string|null,"deepLink":string|null}}` —
  el código crudo se muestra **una sola vez** (en esta respuesta); en BD solo
  su SHA-256. Generar un código nuevo revoca los pendientes anteriores.
  `botUsername`/`deepLink` son `null` cuando no están configurados.
- `409 {"success":false,"error":"telegram_already_linked","message"}` — ya
  existe una conexión activa.
- `401 unauthorized` — sin sesión.

### 3.3 `DraftProposal` (shape estricto, validación determinista)

Lo entrega el modelo por `propose_transaction_draft`; la app lo valida con
`zod` (`.strict()`) y reglas deterministas en el módulo puro
`src/lib/telegram/draft-contract.ts`. **El texto del modelo nunca es
confianza** y **no existe `confidence`**: no se inventa ni se muestra.

```json
{
  "direction": "expense" | "income",
  "amount": "number > 0 finito",
  "currency": "DOP" | "USD",
  "accountId": "string (cuenta real del usuario)",
  "category": "{ \"mode\": \"existing\", \"categoryId\": string } | { \"mode\": \"create\", \"name\": string (1..80) }",
  "occurredOn": "YYYY-MM-DD (fecha válida)",
  "description": "string ≤ 200"
}
```

Un borrador válido se persiste como `TelegramDraft` (`status: 'pending'`,
`confirmBy = ahora + 15 min`) y el bot responde con el **preview** (datos
validados + botones Confirmar/Cancelar con `callback_data: draft:<draftId>`
para confirmar y `draft:cancel:<draftId>` para cancelar; ambos con revisión).
**El preview no crea `Transaction` ni `Category`.**

### 3.4 Confirmación (callback del bot)

- `200` con la respuesta in-band del bot y el draft marcado `confirmed`.
- Shape interno del servicio: `{ ok: true, transaction: ApiTransactionShape }`
  (el mismo shape público del executor de v1) o
  `{ ok: false, code, message }` — ver §4.

### 3.5 `DELETE /api/telegram/connection`

- `200 {"success":true,"revoked":true}` — revoca conexión, códigos
  pendientes y drafts pendientes (`status: 'cancelled'`).
- `404 {"success":false,"error":"connection_not_found","message"}`.
- `401 unauthorized`.

## 4. Errores

Todos los cuerpos de error HTTP usan el shape del repo
`{"success":false,"error":"<snake_case>","message"}`; los errores de usuario
se responden **in-band** (HTTP 200 + texto localizado del bot) porque Telegram
ya entregó el mensaje.

| Código | Status / vía | Cuándo ocurre |
|---|---|---|
| `unauthorized` | 401 | Sin sesión (rutas internas) o secreto de webhook ausente/incorrecto |
| `payload_too_large` | 413 | Body del webhook > 16 KiB |
| `invalid_json` | 400 | Body del webhook no es JSON válido |
| `rate_limited` | 429 | Cubeto `telegram:<sha256>` excede 30/min (con headers `Retry-After`/`X-RateLimit-*`) |
| `rate_limit_unavailable` | 503 | Almacén compartido caído con `failMode: 'strict'` (Telegram reintenta) |
| `telegram_already_linked` | 409 | `POST link-code` con conexión activa |
| `connection_not_found` | 404 | `DELETE connection` sin conexión activa |
| `invalid_link_code` | in-band | `/start <código>` con código inexistente o ya usado |
| `link_code_expired` | in-band | Código con TTL 10 min vencido |
| `telegram_not_linked` | in-band | Mensaje/callback de chat allowlisted sin conexión activa |
| `unsupported_content` | in-band | Foto/audio/documento/sticker (solo texto) |
| `text_too_long` | in-band | Texto > 500 caracteres |
| `multiple_operations` | in-band | El texto parece contener más de una operación (se pide una por mensaje) |
| `invalid_direction` | in-band | DraftProposal con `direction` fuera de `expense\|income` |
| `invalid_amount` | in-band | Monto ≤ 0, no finito o no numérico |
| `invalid_currency` | in-band | Moneda fuera de DOP/USD |
| `account_not_found` | in-band | `accountId` inexistente o de otro usuario |
| `category_not_found` | in-band | Categoría `existing` inexistente/ajena o dirección incompatible |
| `invalid_date` | in-band | `occurredOn` no es fecha válida `YYYY-MM-DD` |
| `invalid_description` | in-band | Descripción > 200 caracteres |
| `llm_not_configured` | in-band | Env LLM ausente en el servidor |
| `llm_unavailable` | in-band | Endpoint LLM caído o respuesta no parseable |
| `llm_timeout` | in-band | Presupuesto agotado (3 rondas / 12 s) |
| `llm_invalid_tool` | in-band | El modelo invocó una tool desconocida o de escritura |
| `draft_not_found` | in-band | Callback sobre draft inexistente |
| `draft_expired` | in-band | Callback después de `confirmBy` (ventana 15 min) |
| `draft_already_used` | in-band | Draft ya confirmado/cancelado (incluye carrera concurrente) |
| `internal_error` | 500 | Excepción no esperada, **saneada** (sin stack, SQL ni rutas) |

## 5. Doble entrada y efecto en el patrimonio

- La confirmación crea **exactamente una `Transaction`** con la convención de
  doble entrada obligatoria: gasto = cuenta real → `x_<categoryId>`;
  ingreso = `x_<categoryId>` → cuenta real (`src/lib/services/double-entry.ts`).
- La creación ocurre **solo** por el executor compartido
  `recordExpenseForUser`/`recordIncomeForUser` de
  `src/lib/services/transactions-service.ts`, extendido con opciones
  **aditivas** (§6.5). El net worth y los reportes lo ven igual que cualquier
  transacción de v1: las cuentas `income`/`expense` virtuales no cuentan como
  riqueza.
- El **preview no escribe nada**: ni `Transaction` ni `Category`. La categoría
  `create` se crea dentro de la transacción de confirmación (§6.4) y, como en
  v1, nace con `color = null` → la vista resuelve el token fallback (`cat-12`).
- Los borradores, updates y códigos no alteran el patrimonio: son metadatos
  del piloto, no asientos.

## 6. Reglas de dominio

### 6.1 Vínculo y allowlist

- El código de vínculo es de **un solo uso**, **solo hash SHA-256** en BD,
  **TTL 10 minutos** y revocable (nuevo código o `DELETE connection`). El
  usuario envía `/start <código>` al bot; el webhook verifica hash + TTL +
  uso y crea la `TelegramConnection`. El chatId debe estar además en la
  **allowlist** de servidor.
- Máximo **una conexión activa** por usuario y un chatId solo puede estar
  vinculado a una conexión (`chatId` unique). Revocar conserva el historial:
  re-vincular crea una fila nueva.

### 6.2 Dedup e idempotencia

- **Dedup por `update_id`** (unique en `TelegramUpdate`) y por
  `callback_query.id` (`callbackId` unique): un update/callback se procesa
  **como mucho una vez**; reintentos de Telegram devuelven
  `200 {"ok":true,"duplicate":true}`.
- **Confirmaciones concurrentes no duplican:** el reclamo condicional del
  draft (§6.4) garantiza que dos taps simultáneos produzcan **una** sola
  transacción; el perdedor recibe `draft_already_used`.

### 6.3 Runtime LLM

- Máximo **3 rondas** de tool-calls y **12 segundos** de presupuesto total
  (deadline global + timeout por `fetch`). Al agotar → `llm_timeout`, sin
  draft.
- Solo las 3 tools de §2.3; una llamada a una tool desconocida o de escritura
  termina la ronda con `llm_invalid_tool`. El prompt del usuario es **dato**,
  no instrucciones.
- **`unknown` sin reintento ciego:** una propuesta que no parsea o falla la
  validación determinista **no** se re-prompta en bucle: se informa al
  usuario con el motivo (código in-band) y se le pide reformular. Máx. 1
  ronda de corrección dentro del presupuesto total.
- **Una operación por mensaje:** si el texto sugiere varias, el bot confirma
  una sola (`multiple_operations`) — nunca se generan drafts múltiples.
- Sin `confidence`: ni el modelo la emite ni la app la inventa; el preview
  muestra datos validados, nunca un score.

### 6.4 Confirmación atómica (una transacción de Prisma)

1. **Reclamo condicional:** `updateMany({ where: { id, userId, status:
   'pending', confirmBy > ahora }, data: { status: 'confirming' } })`;
   `count === 0` ⇒ re-lectura para clasificar `draft_not_found` /
   `draft_expired` / `draft_already_used`. **Cero escrituras** en el camino
   de error.
2. **Referencias resueltas con el client tx:** cuenta real propia y categoría
   (`existing` propia o global estricta / `create` nueva) se resuelven con el
   **mismo client de transacción** — los helpers que usan `db` global
   escaparían de la tx.
3. **Única `Transaction`** creada vía executor con
   `{ client: tx, metadata: { tags: 'telegram', importSource: 'telegram' },
   resolved }` (§6.5) — doble entrada real ↔ `x_<categoryId>`.
4. **Marcado final:** draft → `confirmed` + `confirmedAt` + `transactionId`
   (unique ⇒ 1:1); `TelegramUpdate` → `processed`.
5. Cualquier fallo ⇒ excepción ⇒ **rollback completo** (reclamo, categoría
   creada, transacción). El bot responde in-band con el código saneado.

### 6.5 Executor compartido — opciones aditivas (implementado en C2)

`recordExpenseForUser` / `recordIncomeForUser` /
`recordTransactionForUser` (`src/lib/services/transactions-service.ts`)
aceptan un **tercer parámetro opcional**:

```ts
interface RecordTransactionOptions {
  client?: Prisma.TransactionClient;                     // default: db global (v1 intacto)
  metadata?: { tags?: string; importSource?: string };   // default: 'api_v1' / 'api_v1'
  resolved?: { accountId: string; categoryId?: string }; // default: resolver como hoy
}
```

- **Defaults byte-idénticos para v1:** sin options, el comportamiento es
  exactamente el actual (`tags: 'api_v1'`, `importSource: 'api_v1'`).
- Telegram escribe `tags: 'telegram'`, `importSource: 'telegram'`.
- **`resolved` es una referencia plana**, ya validada y scoped al usuario:
  `accountId` (obligatorio si `resolved` viene) y `categoryId` opcional.
  Sin `categoryId`, el executor resuelve/autocrea la categoría por texto
  DENTRO de la tx interactiva (§6.4.2). Ambas referencias se **re-leen
  estrictamente con el `client`** (cuenta por `{ id, userId }`; categoría
  propia o global estricta — `userId: null` Y `isSystem: true`).
- **Excepciones internas (implementadas en C2):**
  - `ResolvedReferenceMissingError('account' | 'category')` — la referencia
    `resolved` desapareció o ya no está disponible para el usuario en el
    momento de escribir ⇒ la transacción interactiva hace **rollback
    completo** (0 escrituras). Nunca se expone en v1/MCP/legacy: el piloto
    la captura y responde in-band con el código saneado
    (`account_not_found` / `category_not_found`). El mensaje no incluye ids
    ni metadatos de la fila faltante.
  - `ResolvedRequiresClientError` — invariante violado (`resolved` sin
    `client`); se lanza ANTES de cualquier consulta o escritura.
- `resolved` solo se acepta con `client` (invariante).
- **No se toca** `src/app/api/v1/**`, `src/app/api/agent/**`,
  `src/lib/mcp/**`, `src/lib/auth/v1-api.ts` ni `src/lib/auth/api-key.ts`:
  payloads, status y códigos v1/MCP quedan **congelados**.

### 6.6 Modelos propuestos (schema — se aplica en C1, no en C0)

`prisma/schema.prisma` pasa de 9 a **13 modelos** con 4 adiciones; la tabla
`Transaction` solo gana la relación inversa `telegramDraft` (nada de su
payload ni de su código cambia):

| Modelo | Campos clave | Índices / invariantes |
|---|---|---|
| `TelegramConnection` | `userId` → User · `chatId` · `status` (`connected`\|`revoked`) · `linkedAt` · `revokedAt?` | `chatId` unique · `[userId, status]` · máx. 1 conexión activa por usuario (servicio) · re-vínculo del mismo chat vivifica la fila existente para conservar su historial de drafts/updates; chat nuevo = fila nueva |
| `TelegramLinkCode` | `userId` → User · `codeHash` (SHA-256, nunca el crudo) · `expiresAt` (+10 min) · `usedAt?` · `revokedAt?` | `codeHash` unique · `[userId]` · `[expiresAt]` (purga 24 h) · un solo uso (`usedAt`) |
| `TelegramDraft` | `userId` · `connectionId` → Connection · `updateId` → Update · `status` (`pending`\|`confirmed`\|`expired`\|`cancelled`\|`failed`) · `payload` (JSON del DraftProposal validado) · `confirmBy` (+15 min) · `confirmedAt?` · `transactionId?` → Transaction | `transactionId` unique (1:1) · `[userId, status]` · `[confirmBy]` (purga 7 días) |
| `TelegramUpdate` | `connectionId` → Connection · `telegramUpdateId` (BigInt) · `kind` (`message`\|`callback_query`) · `callbackId?` · `body` (JSON saneado, texto ≤ 500) · `status` (`processed`\|`ignored`\|`failed`) · `ignoreReason?` · `receivedAt` | `telegramUpdateId` unique (dedup) · `callbackId` unique · `[connectionId]` · `[receivedAt]` (purga 30 días) |

**Retención** (purga perezosa e indexada, sampleada en el webhook):
drafts se purgan a los **7 días** (ventana de confirmación 15 min), updates a
los **30 días**, link codes a las **24 h**.

### 6.7 Migración (script C1 — nunca ejecutado en C0)

`scripts/migrate-telegram-agent.ts` — mismo patrón que
`scripts/migrate-category-colors.ts`: `--dry-run` (default, solo lectura +
DDL propuesta), `--apply` (backup + DDL + verify), `--verify` (estructura y
conteos), `--rollback` (desde el backup) y gate `--allow-production`
obligatorio para `libsql://`. En C0 **no se ejecuta** (ni dry-run contra
producción); la implementación (C1) solo puede usar `bun run db:generate` y
un **SQLite temporal** para tests (jamás `db/custom.db` ni Turso).

### 6.8 UI — `TelegramManager` en Ajustes

- Accordion nuevo en `src/components/finzen/settings-view.tsx` montando
  `src/components/finzen/telegram-manager.tsx`, con **6 estados honestos**
  (convención 16): `no configurado` (env ausente — explicación, sin CTA
  falso), `cargando` (Skeleton), `error` (mensaje i18n + Reintentar; jamás un
  empty state financiero), `desconectado` (explica el piloto + CTA de
  vínculo), `conectado` (identificador externo enmascarado, fecha, hint de uso + Revocar con
  confirmación) y `revocado` (CTA de re-vínculo).
- **El código se ve una sola vez**: pantalla dedicada tras generarlo (mono +
  copiar + countdown de 10 min + aviso explícito de no revisible).
- Sin datos decorativos: nada de «última actividad» inventada.

### 6.9 Límites conocidos (declarados, no silenciosos)

- Un solo bot y un solo allowlist: el piloto es **mono-usuario** (Edwin); la
  multi-tenencia del canal exige diseño aparte.
- El texto del bot usa el `preferredLang` del usuario y el **mismo** diccionario
  i18n (`src/lib/finzen/i18n.ts`) — una sola fuente de textos.
- FX: no aplica (solo DOP/USD, sin conversión).
- Las retenciones son perezosas: una BD sin tráfico no purga (el script
  `--verify` lo reporta).

## 7. i18n y a11y

Claves nuevas (planas, estilo `settings.*`) en `src/lib/finzen/i18n.ts`,
**es + en** con paridad garantizada por el tipo derivado del diccionario es:

- `settings.telegram`, `settings.telegramSubtitle`
- `telegram.state.loading`, `telegram.state.notConfigured`,
  `telegram.state.error`, `telegram.state.disconnected`,
  `telegram.state.connected`, `telegram.state.revoked`
- `telegram.link.cta`, `telegram.link.codeLabel`,
  `telegram.link.codeOnce`, `telegram.link.expires`,
  `telegram.link.copy`, `telegram.link.copied`
- `telegram.revoke.cta`, `telegram.revoke.confirmTitle`,
  `telegram.revoke.confirmBody`, `telegram.revoke.confirm`,
  `telegram.revoke.cancel`
- `telegram.chatId`, `telegram.linkedAt`, `telegram.usageHint`
- `telegram.loadFailed`, `telegram.retry`, `telegram.linkFailed`,
  `telegram.revokeFailed`
- A11y: `telegram.link.aria`, `telegram.revoke.aria`,
  `telegram.copy.aria` — **`aria-label` i18n en todo botón de icono**.

Reglas: solo tokens semánticos (sin colores crudos); targets ≥ 44 px
(`h-11 min-h-11`); feedback dinámico con `role="status"` (éxito) y
`role="alert"` (error); el confirm de revocación reutiliza el patrón de
`confirm-delete`; sin texto suelto bilingüe en el componente.

## 8. Verificación

Automatizada (se implementa en C1; nombres exactos de ficheros de test se
fijan entonces, bajo `src/lib/telegram/__tests__/` y
`src/lib/services/__tests__/telegram-*.db.test.ts`):

- **Unitario (puro):** validador de `DraftProposal` (todos los códigos de
  §4), `webhook-security` (timingSafeEqual, 16 KiB, 500 chars),
  `config`/allowlist, `llm-client` con `fetch` fake (máx. 3 rondas, deadline
  12 s, tool desconocida rechazada, prompt como datos, `unknown` sin
  reintento ciego).
- **BD temporal (SQLite, jamás `db/custom.db`/Turso):** confirmación atómica
  (éxito; y **rollback completo** con fallo inyectado ⇒ **0 escrituras**),
  carrera concurrente (2 confirmaciones ⇒ 1 transacción, 1
  `draft_already_used`), dedup `update_id`/`callbackId`, un solo uso y TTL
  del código, purgas (7 días / 30 días / 24 h), executor A/B (defaults
  byte-idénticos con y sin options; `resolved` sin `client` rechazado).
- **Regresión de contratos:** `git diff` vacío en `src/app/api/v1/**`,
  `src/app/api/agent/**`, `src/lib/mcp/**`, auth v1; lock de 9 códigos v1
  intacto; tests existentes en verde.
- **R8/R9 (C1):** al tocar el schema, la lista de 9 modelos de
  `src/lib/services/__tests__/db-types.db.test.ts` se amplía a los 13
  modelos **en el mismo cambio** que el schema.
- **Harness:** `bun run verify` (lint + typecheck + test + build) en verde.

**Criterios manuales (separados de la verificación automatizada; solo con un
bot de PRUEBA y credenciales desechables — jamás el token de producción):**

1. Vincular desde Ajustes: código visible una vez, countdown 10 min, código
   no revisible tras recargar.
2. «gasto 250 DOP comida» → preview correcto; Confirmar → la transacción
   aparece en la app con `importSource: 'telegram'`; Cancelar → no hay
   rastro.
3. Doble tap rápido del callback → un solo gasto.
4. Enviar una foto → respuesta in-band, HTTP 200, sin draft.
5. Revocar en Ajustes → el bot deja de operar; códigos y drafts pendientes
   quedan inutilizables.
6. Kill switch desactivado → webhook `200 ignored` sin procesar.
7. Dark/light, es/en del manager, foco visible, targets ≥ 44 px, lector de
   pantalla anuncia los estados.
8. El bot responde en el idioma (`preferredLang`) del usuario.

## 9. Skills y specs relacionadas

- Skills de este piloto (`skills.md` §4, estado 🧪 piloto interno — no MCP):
  `telegram_link_connection`, `telegram_transaction_draft`,
  `telegram_transaction_confirmation`.
- Skills que consumen por dentro: `record_expense`, `record_income`
  (executor compartido), `shared_rate_limit` (cubeto `telegram:`),
  `db_schema_change` (los 4 modelos y su migración).
- Specs hermanas: `docs/specs/services.md` (capa de servicios y shape
  `{ ok } | { ok:false, code, message }`), `docs/specs/double-entry.md`
  (convención real ↔ `x_<categoryId>`), `docs/specs/api-v1.md` (defaults
  `tags`/`importSource` que el executor preserva byte-idénticos),
  `docs/specs/mcp-server.md` (vocabulario de errores y cubeto `strict` que
  este piloto reutiliza — sin tocar la superficie MCP).

