# Spec — Rutas legacy `/api/agent/*` y su deprecación

> Documentación canónica de las 4 rutas legacy de Shikin (`/api/agent/*`),
> de su proceso de deprecación y de su relación con los sucesores v1.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md`.

- **Estado:** `vigente` (deprecadas, **operativas** hasta el retiro físico)
- **Skills:** `get_financial_summary` (legacy), `list_transactions` (legacy)
- **Rutas:** `src/app/api/agent/summary/route.ts`, `src/app/api/agent/transactions/route.ts`, `src/app/api/agent/accounts/route.ts`, `src/app/api/agent/categories/route.ts`
- **Servicio:** `src/lib/services/analytics-service.ts`, `src/lib/services/alerts-service.ts`, `src/lib/services/transactions-service.ts`, `src/lib/services/categories-service.ts`, `src/lib/services/double-entry.ts`
- **Última actualización:** `2026-12-14`

## 1. Objetivo

Las rutas `/api/agent/*` son la **primera** API pública de Shikin (fases
7.5–7.9). Los agentes reales de Edwin las consumen hoy, así que **no se
borran**: se **deprecan** (Fase 0) y se les da sucesores v1 (Fase 1).

Este spec fija:

1. Qué **cambia** en una ruta legacy (auth, rate limit, shape de error,
   headers de deprecación).
2. Qué **NO** cambia (**shape de éxito intacto**) y por qué.
3. Cuándo se retiran físicamente y qué anuncia cada ruta.

## 2. Contrato de entrada

- **Auth unificada**: `X-API-Key: fz_...` **o** `Authorization: Bearer
  fz_...` vía `authenticateV1Request` (`src/lib/auth/v1-api.ts`). Ya **no**
  se usa `validateApiKey` (verificado por test).
- **Permisos**: `read` para los GET; `write` para `POST
  /api/agent/transactions`.
- **Rate limit compartido**: el **mismo cubeto** `key:<sha256>` que
  `/api/v1/*` ⇒ un agente no puede saltarse el límite cambiando de ruta.
- **Query params propios del legacy** (no existen en v1):
  - `GET /api/agent/summary`: `month` (`YYYY-MM`, opcional; defecto = mes
    actual).
  - `GET /api/agent/transactions`: `limit?`, `type?`
    (`income`\|`expense`\|`transfer`\|`adjustment`), `categoryId?`,
    `fromDate?`, `toDate?`, `search?`.
- **Body del legacy** (`POST /api/agent/transactions`): el agente manda las
  cuentas **explícitamente**:
  `{ type, amount, currency?, fromAccountId, toAccountId?, categoryId?,
  description?, date?, tags? }`.

## 3. Contrato de salida

### Shape de éxito — CONGELADO

`GET /api/agent/summary` devuelve **exactamente 16 claves** (lock en
`src/lib/services/__tests__/legacy-contract.test.ts`):

```
success · user · baseCurrency · language · period · netWorth · totalAssets ·
totalLiabilities · monthIncome · monthExpenses · savings · savingsRatio ·
transactionCount · budgetProgress · alerts · recentTransactions
```

- `alerts[]` conserva sus **2 claves** `{ severity, message }`.
- `budgetProgress[]` conserva sus **8 claves** `{ category, categoryEs, icon,
  pct, planned, remaining, spent, threshold }`.
- `recentTransactions[]` conserva sus **8 claves** `{ amount, category,
  categoryEs, currency, date, description, id, type }`.

Los demás endpoints:

- `GET /api/agent/transactions` → `{ success, count, transactions[] }` con 10
  claves por transacción (`amount, category, categoryId, currency, date,
  description, id, importSource, tags, type`).
- `GET /api/agent/categories` → `{ success, count, categories[] }` con 8
  claves por categoría (`color, direction, icon, id, isSystem, name, nameEn,
  nameEs`); **solo las categorías propias** del usuario (las de sistema no se
  listan).
- `GET /api/agent/accounts` → shape de éxito histórico, intacto.
- `POST /api/agent/transactions` → `{ success, id, type, amount, currency,
  description, date, category }`.

### Headers de deprecación — en TODAS las respuestas (2xx, 4xx, 429, 503)

| Header | Valor |
|---|---|
| `Deprecation` | `true` |
| `Sunset` | `Sun, 14 Feb 2027 00:00:00 GMT` (constante `LEGACY_API_SUNSET` en `src/lib/http/deprecation.ts`) |
| `Link` | `<sucesor>; rel="successor-version"` (uno o varios, separados por `, `) |

Sucesores anunciados (`LEGACY_SUCCESSOR` en `src/lib/http/deprecation.ts`):

| Ruta legacy | Sucesores v1 |
|---|---|
| `/api/agent/summary` | `/api/v1/summary`, `/api/v1/net-worth`, `/api/v1/budget-progress`, `/api/v1/alerts` |
| `/api/agent/transactions` | `/api/v1/expenses`, `/api/v1/incomes` |
| `/api/agent/accounts` | `/api/v1/accounts` |
| `/api/agent/categories` | `/api/v1/categories` |

Las 4 rutas **tienen** sucesor ⇒ la fecha de `Sunset` se **confirma sin
prórroga**. El **retiro físico** es **posterior** al `Sunset` (no en esta
fase).

## 4. Errores

Las rutas legacy normalizan sus errores al **shape v1**:
`{ success: false, error: "<snake_case>", message }`.

| Código | Status | Cuándo |
|---|---|---|
| `missing_api_key` | 401 | sin key |
| `invalid_api_key` | 401 | key inexistente/inactiva/expirada |
| `forbidden` | 403 | la key no tiene el permiso requerido |
| `rate_limited` | 429 | límite de la key agotado |
| `invalid_month` | 400 | `month` con formato distinto de `YYYY-MM` (corrección de la Fase 1: antes 500) |
| `invalid_payload` | 400 | faltan `type`, `amount` o `fromAccountId` |
| `invalid_amount` | 400 | `amount <= 0` (predicado histórico: `Number(amount) <= 0`; `amount: "abc"` produce un 500, comportamiento heredado) |
| `invalid_transaction` | 400 | la doble entrada real ↔ virtual no se respeta. **[IMPLEMENTADO — Incremento B]** también cuando una cuenta/categoría referenciada por el asiento es **inválida o de otro usuario** (mismo código y status; 0 escrituras; los 3 headers de deprecación intactos — `docs/specs/security-hardening.md`) |
| `internal_error` | 500 | fallo de escritura (0 filas) |

Todas las respuestas de error **conservan los 3 headers** de deprecación.

## 5. Doble entrada y efecto en el patrimonio

- El legacy **manda las cuentas explícitamente**; el servicio
  (`recordRawTransactionForUser` en
  `src/lib/services/transactions-service.ts`) las valida con el guard puro
  `validateDoubleEntry` (`src/lib/services/double-entry.ts`).
- El guard comprueba los **2 casos inequívocos**:
  - `expense` + categoría + destino resuelto ≠ `x_<categoryId>` ⇒ violación.
  - `income` + categoría + `fromAccountId` ≠ `x_<categoryId>` ⇒ violación.
- El **caso ambiguo** (ingreso sin categoría) **no** se valida: se comporta
  como antes (decisión explícita del dueño).
- `transfer` / `adjustment` y cualquier otro tipo ⇒ sin validación (el guard
  devuelve `null`).
- Las correcciones de la Fase 1 en el legacy (conversión a `baseCurrency`,
  `equity` dentro del VALOR de `netWorth`, `invalid_month`, periodo propio
  del presupuesto) **no alteran el shape**: cambian **cifras**, no claves.

## 6. Reglas de dominio

1. **El shape de éxito no cambia**: solo se **añade** `success: true`
   (aditivo) y se normalizan los errores.
2. **Correcciones permitidas dentro del shape congelado**: el valor de una
   clave puede corregirse (documentado en `SDD.md` §2, nota Fase 1); **no**
   puede añadirse ni quitarse una clave.
3. **Asimetría conocida**: el legacy calcula `budgetProgress` con el periodo
   **propio del presupuesto** (`budget_period`), mientras que las alertas de
   umbral de presupuesto usan el **mes de referencia** (`reference_month`).
   Con un presupuesto multi-mes ambos números pueden divergir. Los sucesores
   v1 usan `budget_period` en ambos casos.
4. **Retiro**: cuando llegue el `Sunset`, las rutas se borran. Antes de
   borrarlas hay que migrar a los agentes que las usan a los sucesores v1
   (`Link`).
5. **El guard de doble entrada vive en un servicio**, nunca en el handler.
6. **[IMPLEMENTADO — Incremento B] Referencias con propiedad**: el
   `recordRawTransactionForUser` valida además que las cuentas reales del
   asiento y la `categoryId` referida sean del `userId` de la key (o globales
   de sistema: `userId: null` **Y** `isSystem: true`). Una referencia
   inválida/ajena ⇒ `400 invalid_transaction` (código ya existente; el guard
   puro no cambia) con **0 escrituras** y los 3 headers intactos. Hoy el
   servicio no valida la propiedad de esas referencias (hallazgo de la
   auditoría 14-dic-2026).

## 7. i18n y a11y

- El legacy no tiene i18n (mensajes técnicos en inglés).
- `alerts[]` del legacy se **proyecta** desde el motor canónico
  (`toLegacyAlerts()` en `src/lib/finzen/alerts.ts`) al shape histórico
  `{ severity, message }`: los textos son los del motor, en inglés.
- La accesibilidad no aplica al wire format legacy; aplica a la UI interna
  que usa los mismos datos (`AGENTS.md` §5).

## 8. Verificación

| Qué | Dónde |
|---|---|
| Lock del shape de éxito (16 claves), de los sub-shapes y de los headers | `src/lib/services/__tests__/legacy-contract.test.ts` |
| Auth unificada, headers y ausencia de `validateApiKey` en las 4 rutas | `src/lib/auth/__tests__/v1-contract.test.ts` |
| Anti-drift de la fecha `Sunset` (literal en `SDD.md`, `AGENTS.md` y `skills.md`) | `src/lib/http/__tests__/deprecation.test.ts` |
| Doble entrada del POST legacy (`invalid_transaction`, 0 escrituras) | `src/lib/services/__tests__/legacy-contract.test.ts` |
| E2E de servicios de la Fase 1 (13–19: rutas legacy) | `scripts/e2e-phase1-services.js` |
| E2E del rate limit compartido v1 + legacy (mismo cubeto) | `scripts/e2e-rate-limit-v1.js` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `get_financial_summary` (la proyección legacy de
los mismos cálculos), `list_transactions` (el listado legacy), más las
skills v1 que son sus sucesores: `get_net_worth`, `budget_progress`,
`alerts`, `list_categories`, `list_accounts`, `record_expense`,
`record_income`.

**Specs relacionadas:**

- `docs/specs/api-v1.md` — los sucesores v1 (contrato vivo).
- `docs/specs/services.md` — los servicios que estas dos rutas comparten.
- `docs/specs/double-entry.md` — el guard que el legacy aplica.
- `docs/specs/alerts.md` — el motor y su proyección legacy.
- `docs/specs/security-hardening.md` — la propiedad de referencias que B añade
  al POST legacy (aprobado).
