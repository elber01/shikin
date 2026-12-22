# Spec — Onboarding de 3 pasos y gestión de perfil (Ola 2)

> Documentación canónica de la activación de usuarios nuevos (onboarding
> guiado) y de la gestión del perfil (editar datos, cambiar contraseña,
> cerrar sesión). Es la fuente del comportamiento de onboarding;
> `SDD.md` la referencia desde su índice (una verdad por hecho —
> convención 13). Índice: `SDD.md` §8.

- **Estado:** `borrador` — **aprobada por el dueño (22-dic-2026, Ola 2 Paso 0
  spec-first); la implementación es un paso posterior.** Hoy no existe
  onboarding: un usuario nuevo aterriza en un Dashboard vacío.
- **Skills:** ninguna nueva (feature de usuario final, no capacidad
  invocable por agentes). Para verificación se apoyan en `verify_quality`,
  `unit_test` y `error_boundary`.
- **Rutas:** `src/app/api/me/route.ts` (existe; la validación de sus
  campos la define `docs/specs/auth-hardening.md`),
  `src/components/finzen/settings-view.tsx` (existe; perfil),
  `src/components/finzen/ui/currency-select.tsx` (existe; se reutiliza).
  El onboarding nace como componente del shell (su fichero exacto se fija
  en el paso de implementación).
- **Servicio:** sin servicio nuevo de BD — el onboarding orquesta acciones
  **existentes** (`updatePreferences`, `addAccount`, flujo de gasto y de
  presupuesto); el disparador es un **helper puro** en `src/lib/finzen/`
  (convención 12b; nombre definitivo en el paso de implementación).
- **Última actualización:** `2026-12-22`

## 1. Objetivo

Dos problemas de la Ola 2:

1. **Activación:** un usuario nuevo se registra y aterriza en un shell
   vacío (sin cuentas, sin transacciones, sin presupuesto). La conversión
   de la landing (`docs/specs/public-site.md`) se pierde si el primer
   minuto no guía: moneda base → primera cuenta → primer gasto/presupuesto.
2. **Gestión de perfil:** hoy Ajustes permite idioma, moneda y tema, pero
   el nombre no es editable desde la UI, el email no se muestra como
   identidad de la cuenta, y no hay cambio de contraseña en la app (el
   «¿Olvidaste tu contraseña?» actual es un `mailto:` — lo cierra
   `docs/specs/auth-hardening.md`).

Esta spec define el **onboarding de 3 pasos** (disparador determinista,
con «saltar» persistente) y la **gestión de perfil** (nombre editable,
email solo-lectura, moneda base, seguridad de cuenta).

## 2. Contrato de entrada

### Onboarding (cliente, sin API nueva)

- **Disparador (determinista, testeable):** el onboarding se ofrece solo
  cuando se cumple **todo**:

  ```
  hasLoaded && accounts.length === 0 && transactions.length === 0 && !descartado
  ```

  - `hasLoaded` del store (`src/store/finzen-store.ts`): solo marca una
    carga completa **exitosa** — un fallo de carga (`loadError`) **nunca**
    dispara onboarding (no se confunde empty state con error;
    `docs/specs/design-system-i18n.md`).
  - `descartado` = flag «saltar» persistido (§2.1).
  - El disparador es **autolimitante**: en cuanto el usuario crea una
    cuenta o una transacción (aunque sea fuera del onboarding), la
    condición es falsa y el onboarding no vuelve a aparecer.
- **Pasos (en orden, cada uno con acción real):**
  1. **Moneda base** — selector de moneda (reutiliza
     `src/components/finzen/ui/currency-select.tsx`); persiste vía
     `updatePreferences` (`PATCH /api/me`, validado según
     `docs/specs/auth-hardening.md`).
  2. **Primera cuenta** — flujo existente de creación de cuenta real
     (`addAccount` del store); un pasivo con saldo 0 sigue siendo
     seleccionable (convención de Incremento A).
  3. **Primer gasto o presupuesto** — flujos existentes: el gasto pasa por
     la doble entrada normal (real → `x_<categoryId>`,
     `docs/specs/double-entry.md`); el presupuesto, por el flujo de
     presupuestos existente.
- **Navegación:** cada paso completa con su acción real; «Saltar» descarta
  el onboarding (§2.1). No hay paso simulado ni dato precargado falso.

### 2.1 Persistencia de «saltar» (localStorage — flag de UI, no financiero)

- «Saltar» (y el cierre tras completar) persiste un flag de descarte en
  `localStorage` (p. ej. clave `shikin.onboarding.dismissed`): solo un
  booleano de **estado de UI**.
- **Por qué es lícito** (y dónde está el límite): `AGENTS.md` §5 (10-U3)
  prohíbe `localStorage`/`sessionStorage` para snapshots de undo porque
  son *descripciones y nombres financieros*. El flag de onboarding **no
  contiene datos financieros** (ni descripciones, ni nombres, ni importes,
  ni ids): es una preferencia de presentación, comparable a las
  preferencias de UI ya persistidas. **Prohibido** ampliar esta clave a
  cualquier dato financiero en el futuro.
- Si el navegador bloquea `localStorage` (modo privado estricto), el
  onboarding puede volver a aparecer: degradación aceptable y documentada
  (nunca un error visible).

### Gestión de perfil (Ajustes — `src/components/finzen/settings-view.tsx`)

- **Nombre:** editable → `PATCH /api/me` con `name` (1–100; código
  `invalid_name` si no — spec de auth-hardening).
- **Email:** **solo-lectura** (identidad de la cuenta; no hay ruta de
  cambio de email en la Ola 2 — límite declarado en §6.4).
- **Moneda base:** `CurrencySelect` (patrón ya presente en Ajustes);
  persiste con `updatePreferences`.
- **Idioma y tema:** sin cambio (flujo existente de
  `docs/specs/design-system-i18n.md`).

### Seguridad de cuenta

- **Cambiar contraseña** → `POST /api/auth/change-password` (contrato en
  `docs/specs/auth-hardening.md` §2): formulario en Ajustes con
  contraseña actual + nueva, errores traducidos por código.
- **Cerrar sesión** → `signOut` de NextAuth + `resetStore` del store
  (existente; limpia datos en memoria).
- **Cerrar todas las sesiones (opcional, Q-OLA2-5):** mecanismo
  `sessionVersion` — un campo en `User` que el callback `jwt` de
  `src/lib/auth/auth-options.ts` compara con el token; al incrementarlo,
  los JWT emitidos antes dejan de validar. **Decisión pendiente del
  dueño**: si se aprueba, requiere migración (campo aditivo en
  `prisma/schema.prisma`) y se dispara tras cambio/reset de contraseña.
  No forma parte del modelo confirmado de la Ola 2 (solo
  `PasswordResetToken` entra en `SDD.md` §4).

## 3. Contrato de salida

- **Sin API nueva:** el onboarding no añade endpoints; usa
  `PATCH /api/me` (cuyo contrato de validación define
  `docs/specs/auth-hardening.md`) y las acciones de store existentes.
- **Onboarding:** componente del shell (UI pura — sin contrato de API).
  Su «salida» es estado de UI: ofrecido, saltado o completado.
- **Perfil:** las respuestas de `PATCH /api/me` son las de la spec de
  auth-hardening (`200 { success: true, user: {…} }`).
- **Estados honestos:** un fallo al persistir un paso (p. ej.
  `invalid_currency`) muestra la causa traducida (toast, nunca pantalla
  completa) y **no** marca el paso como completado.

## 4. Errores

No hay códigos de error nuevos (no hay API nueva). Los que usa esta
feature vienen de sus dependencias:

| Origen | Códigos | Handling en esta feature |
|---|---|---|
| `PATCH /api/me` | `invalid_name`, `invalid_currency`, `invalid_language`, `invalid_theme`, `unauthorized` | toast con causa traducida; el paso queda sin completar |
| `POST /api/auth/change-password` | `invalid_credentials`, `invalid_password`, `rate_limited` | toast con causa traducida |
| Creación de cuenta/gasto (flujos existentes) | los de sus propios contratos | sin cambio (los flujos no se tocan) |

## 5. Doble entrada y efecto en el patrimonio

El onboarding **no crea un camino contable propio**:

- El paso «primera cuenta» crea una cuenta **real** (asset/liability) por
  el flujo existente — sin asientos.
- El paso «primer gasto» usa el flujo normal: `fromAccountId` real →
  `toAccountId` = `x_<categoryId>` (doble entrada por construcción,
  `docs/specs/double-entry.md`).
- Ningún paso fabrica cuentas virtuales, ni toca cuentas `income`/
  `expense` (que no cuentan en el patrimonio).
- «Saltar» no escribe nada: el estado del usuario es idéntico al de no
  haber visto el onboarding.

## 6. Reglas de dominio

1. **El disparador es puro y determinista:** la condición
   `hasLoaded && accounts.length === 0 && transactions.length === 0 &&
   !descartado` vive en un **helper puro** (módulo sin React/Next/Prisma
   en `src/lib/finzen/`, convención 12b) testeable sin DOM. El componente
   solo lo consume; la lógica no se duplica en el componente.
2. **Empty state ≠ error:** sin `hasLoaded` (carga en curso o fallida) no
   hay onboarding — primero el mensaje de carga/error correspondiente
   (convención 16).
3. **«Saltar» es definitivo por dispositivo:** el flag vive en el
   `localStorage` de ese navegador; otro dispositivo/ordenador vuelve a
   ver el onboarding si la condición se cumple (comportamiento aceptado y
   documentado: el flag no es dato de cuenta).
4. **Límites conocidos de la Ola 2 (visibles):** no hay cambio de email
   (la identidad la fija el registro/OAuth); no hay borrado de cuenta
   desde el onboarding (existe en Ajustes — `DELETE /api/me`, spec
   `docs/specs/security-hardening.md`); `sessionVersion` queda como
   decisión (Q-OLA2-5).
5. **Sin datos falsos:** el onboarding no precarga transacciones de
   ejemplo, ni presupuestos sugeridos con importes inventados, ni
   «categorías populares» simuladas. Si un paso no tiene dato real, no se
   muestra (política de `docs/specs/public-site.md` §6.1, extendida a la
   app).
6. **Accesibilidad e i18n:** ver §7 — el onboarding es un flujo de
   formularios como cualquier otro (labels, targets, roles).

## 7. i18n y a11y

- **Toda string visible** en `src/lib/finzen/i18n.ts` (es + en), consumida
  con `translations[locale]`: títulos y descripciones de los 3 pasos,
  «Saltar», «Completado», y las claves de perfil/seguridad (nombre, email
  solo-lectura, cambiar contraseña, cerrar sesión). Claves nuevas bajo
  `onboarding.*` y `profile.*` (los prefijos `auth.*` y `settings.*`
  existentes se reutilizan/amplían, sin duplicar).
- a11y (convenciones de `docs/specs/design-system-i18n.md` y AGENTS.md
  §5): labels conectados por `htmlFor`/`id`; el onboarding es un flujo de
  un paso visible con `aria-live="polite"` en el avance; errores con
  `role="alert"`; targets ≥ 44 px (`h-11 min-h-11`); el botón de icono de
  «saltar/cerrar» con `aria-label` i18n; foco gestionado al cambiar de
  paso (sin trampas de foco); `<html lang>` sigue al locale.
- Dinero del paso 3 con `tabular-nums` + `formatMoney` (si se muestra
  importe).

## 8. Verificación

| Qué | Dónde |
|---|---|
| **Helper puro del disparador** (truth table completa: `hasLoaded` falso, colecciones no vacías, flag descartado, combinaciones) — sin DOM | test unitario Vitest nuevo (patrón de los módulos puros de Fase 2) |
| Persistencia del flag de «saltar» (escritura/lectura y degradación si `localStorage` falla) | test unitario del módulo de flag |
| **Contract-scan estático:** sin datos falsos en onboarding/perfil (importes inventados, categorías sugeridas fake, placeholders) y claves i18n es/en completas para las claves nuevas | test Vitest nuevo en `tests/` (patrón de escaneo de `src/lib/auth/__tests__/v1-contract.test.ts` + paridad es/en existente) |
| Perfil: nombre/email/moneda contra `PATCH /api/me` validado | tests de la spec de auth-hardening (mismo contrato) |
| Verificación manual: disparador en cuenta nueva real, «saltar» persistente, foco/lector de pantalla en el flujo | criterios manuales (§8 de esta spec, pendientes de navegador) |
| Barrera de calidad | `bun run verify` (lint + typecheck + test + build) |

## 9. Skills y specs relacionadas

**Skills de apoyo (verificación; no se alta ninguna skill nueva):**
`verify_quality` (barrera + contract-scan), `unit_test` (helper puro y
flag), `error_boundary` (fallos del flujo contenidos como toast, no como
pantalla completa).

**Specs relacionadas:**

- `docs/specs/auth-hardening.md` — validación de `PATCH /api/me`,
  `change-password`, `sessionVersion` (Q-OLA2-5) y el modelo
  `PasswordResetToken`.
- `docs/specs/public-site.md` — spec hermana de la Ola 2: la conversión
  pública termina donde empieza este onboarding; comparten la política de
  «sin placeholders».
- `docs/specs/design-system-i18n.md` — formularios, estados honestos
  (`hasLoaded`/`loadError`), i18n y a11y que hereda el onboarding.
- `docs/specs/double-entry.md` — la convención real ↔ `x_<categoryId>` que
  respeta el paso «primer gasto».
- `docs/specs/security-hardening.md` — `DELETE /api/me` atómico (baja de
  cuenta, existente) y la filosofía de validar antes de escribir.