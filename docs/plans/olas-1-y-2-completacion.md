# Spec: Completación de Olas 1 y 2

## 1. Resumen

Completar las tareas pendientes de la Ola 1 (fricción y deuda de marca) y Ola 2 (listo para usuarios reales) para que Shikin esté listo para abrir registro público y comenzar a monetizar.

## 2. Objetivo

- **Ola 1:** Eliminar bugs visibles, deuda técnica y agregar infraestructura de calidad (CI, PWA, seguridad).
- **Ola 2:** Completar funcionalidades faltantes para usuarios reales (observabilidad, edición de perfil, demo, contenido legal).

## 3. Tareas

### Ola 1 — Quitar fricción y deuda de marca (12 tareas)

#### 3.1 Bugs visibles

**T1.1: Corregir `x_undefined` en transacciones** — ✅ IMPLEMENTADO 24-dic-2026 (Q1-A: fallback por usuario)
- **Problema:** Cuando una categoría no se resuelve, se guarda `x_undefined` en lugar de manejar el error.
- **Solución:** Categoría **fallback por usuario** (`resolveFallbackCategoryForUser`: 'Uncategorized'/'Sin categoría', idempotente) cuando el payload v1 viene sin categoría — el 201 y el shape son idénticos, sin códigos nuevos (lock de 9 intacto). El path interno y el de Telegram ya validaban referencias; el bug era específico de la escritura v1.
- **Estado:** record/update v1 corregidos + tests con control negativo + `scripts/audit-x-undefined.ts` (solo lectura, conteos; **89 filas históricas en la BD de dev local** — remediación es fase aparte con aprobación del dueño; Turso pendiente del dueño). Spec: `docs/specs/api-v1.md` §6.2.
- **Archivos afectados:** `src/lib/finzen/v1-helpers.ts`, `src/lib/services/transactions-service.ts`, `scripts/audit-x-undefined.ts`

**T1.2: Moneda en importación CSV**
- **Problema:** La importación CSV fuerza DOP como moneda, ignorando la moneda del archivo.
- **Solución:** Detectar la moneda del CSV (si está presente) y usarla; si no, usar la `baseCurrency` del usuario.
- **Archivos afectados:** `src/lib/finzen/csv-parser.ts`, `src/app/api/restore/route.ts`

**T1.3: Dedup por FITID en OFX** — ✅ IMPLEMENTADO 24-dic-2026
- **Problema:** La importación OFX no verifica duplicados por FITID (Financial Institution Transaction ID).
- **Solución:** Columna `Transaction.fitid` (nullable, `@@unique([userId, fitid])`); el servicio interno la persiste y rechaza duplicados (`duplicate_transaction`, código interno — el contrato v1 no cambia).
- **Estado:** schema + migración `scripts/migrate-ofx-fitid.ts` (dry-run/apply/verify/rollback; **no ejecutada en Turso** — pendiente del dueño) + servicio + UI de importación + tests. Spec: `SDD.md` §4.2.
- **Archivos afectados:** `prisma/schema.prisma`, `src/lib/finzen/ofx.ts` (ya parseaba FITID), `src/lib/services/transactions-service.ts`, `scripts/migrate-ofx-fitid.ts`

**T1.4: BOM + sanitización en export CSV**
- **Problema:** El export CSV no incluye BOM (Byte Order Mark) y no sanitiza caracteres especiales.
- **Solución:** Agregar BOM UTF-8 al inicio del CSV; sanitizar comillas, saltos de línea y caracteres de control.
- **Archivos afectados:** `src/lib/finzen/csv-export.ts`

**T1.5: Regex en `date-utils.ts`**
- **Problema:** El parsing de fechas es frágil y no maneja todos los formatos.
- **Solución:** Mejorar las regex para manejar más formatos de fecha (ISO 8601, DD/MM/YYYY, MM/DD/YYYY, etc.).
- **Archivos afectados:** `src/lib/finzen/date-utils.ts`

**T1.6: Moneda por defecto = `baseCurrency`**
- **Problema:** Muchas partes del código asumen DOP como moneda por defecto.
- **Solución:** Reemplazar todas las ocurrencias de `'DOP'` hardcoded por `user.baseCurrency`.
- **Archivos afectados:** Múltiples (buscar `'DOP'` en el código)

#### 3.2 Deuda de marca

**T1.7: Prefijos `shikin-*` en clases CSS**
- **Problema:** Las clases CSS aún usan prefijo `finzen-*`.
- **Solución:** Reemplazar todas las clases `finzen-*` por `shikin-*` en componentes y estilos.
- **Archivos afectados:** Todos los `.tsx` y `.css` que usen `finzen-*`

**T1.8: Quitar "Turso + Auth" del footer**
- **Problema:** El footer muestra texto de debug "Turso + Auth".
- **Solución:** Remover el texto de debug del footer.
- **Archivos afectados:** `src/components/finzen/footer.tsx` o similar

**T1.9: Borrar `/api/route.ts`**
- **Problema:** Existe una ruta de debug `/api/route.ts` que no se usa.
- **Solución:** Eliminar el archivo.
- **Archivos afectados:** `src/app/api/route.ts`

#### 3.3 Infraestructura

**T1.10: Cabeceras de seguridad en `next.config.ts`**
- **Problema:** Faltan cabeceras de seguridad (CSP, X-Frame-Options, etc.).
- **Solución:** Agregar cabeceras de seguridad en `next.config.ts`.
- **Archivos afectados:** `next.config.ts`

**T1.11: `manifest.ts` (PWA)**
- **Problema:** No hay manifest PWA para instalación en dispositivos móviles.
- **Solución:** Crear `src/app/manifest.ts` con información de la app (nombre, iconos, colores, etc.).
- **Archivos afectados:** `src/app/manifest.ts`

**T1.12: Workflow de GitHub Actions con `bun run verify`**
- **Problema:** No hay CI/CD automático.
- **Solución:** Crear `.github/workflows/verify.yml` que ejecute `bun run verify` en cada push/PR.
- **Archivos afectados:** `.github/workflows/verify.yml`

### Ola 2 — Listo para usuarios reales (4 tareas pendientes)

**T2.1: Sentry/PostHog (observabilidad)** — ✅ SENTRY IMPLEMENTADO 24-dic-2026 (Q4: Sentry solo; PostHog DIFERIDO)
- **Problema:** No hay monitoreo de errores ni analytics.
- **Solución:** `@sentry/nextjs` **11.29.0 pin exacto** (spike: soporte Next 16 + Turbopack confirmado por peer deps y build verde; `sendDefaultPii` de v10 → `dataCollection` de v11 según guía de migración oficial). Sin DSN = **no-op total** (cero red; CI/dev sin cambios). Init en `src/instrumentation.ts` (servidor, `SENTRY_DSN`) + `src/instrumentation-client.ts` (cliente, `NEXT_PUBLIC_SENTRY_DSN`). Scrubber puro `src/lib/observability/scrub.ts` en `beforeSend` (emails→`[redacted-email]`, keys `fz_`→`[redacted-key]`, sin headers/cookies/bodies/queries; conserva tipo/nombre/digest/stack/tags). Cableado por **bridge** en `error-report.ts`: todo `reportError` (route/view/global/undo/mcp) envía su payload saneado — los boundaries NO se tocaron (diseño más seguro que `captureException` crudo). Source maps (`withSentryConfig`) diferidos hasta que el dueño cree el proyecto.
- **Pendiente del dueño:** crear proyecto Sentry + pegar DSN en Vercel.
- **Archivos afectados:** `src/lib/observability/{sentry,scrub}.ts`, `src/instrumentation{,-client}.ts`, `src/lib/finzen/error-report.ts`, `package.json` (+1 dep, lockfile aditivo), README, `.env.example`, tests (`scrub.test.ts`, `sentry.test.ts` + control negativo)

**T2.2: Editar perfil/contraseña en Ajustes** — ✅ IMPLEMENTADO 24-dic-2026
- **Problema:** No hay forma de que el usuario edite su perfil o cambie su contraseña.
- **Solución:** Perfil: nombre editable (`PATCH /api/me`) + toast + `session.update()`; email SOLO LECTURA con nota del límite declarado (gana la spec aprobada `onboarding-profile.md` §2/§6.4 — sin ruta de cambio de email en la Ola 2). Seguridad: form de cambio de contraseña (`POST /api/auth/change-password`, ya existía) con toggle de visibilidad, errores código→i18n, `Retry-After` en el 429 y foco gestionado. Extra necesario: el callback `session` de auth-options ahora lee el nombre fresco de la BD (el JWT conserva el del login; sin esto el nombre no refresca hasta re-login).
- **Archivos afectados:** `src/components/finzen/settings-view.tsx`, `src/lib/auth/auth-options.ts`, `src/lib/finzen/i18n.ts`, tests (`session-name-freshness`, `settings-profile-contract`)

**T2.3: Demo en vivo sin login (o cuenta demo read-only)**
- **Problema:** No hay forma de probar la app sin registrarse.
- **Solución:** Crear ruta `/demo` que muestre la app con datos de ejemplo (read-only) o botón "Probar demo" en la landing.
- **Archivos afectados:** `src/app/demo/page.tsx`, `src/components/landing/landing-page.tsx`

**T2.4: Páginas `/privacy`, `/terms`, `/support` (verificar contenido)** — ✅ IMPLEMENTADO 24-dic-2026 (Q5: es+en; gate de redacción del dueño PENDIENTE)
- **Problema:** Las páginas existen con contenido real en español, hardcodeado y con errores de exactitud.
- **Solución:** Contenido corregido contra el stack real (Vercel/Turso/Resend/Google OAuth; sin promesa de "notificación por email" de cambios — no existe el mecanismo; sin mención de facturación — no hay pasarela; typos "functioning"/"paraassistirte"/"terminiar" y voseo corregidos) + i18n es/en (claves `legal.*`) + conmutador de idioma mínimo (store locale; SSG conservado). Test de contrato estático (`legal-contract.test.ts`): enlaces resueltos, sin placeholders, paridad es/en, stack real.
- **Pendiente del dueño:** revisar la redacción final (gate `public-site.md` §6.2) + confirmar que `soporte@shikin.app` es el buzón real (consistente en /support y footer de la landing).
- **Archivos afectados:** `src/app/{privacy,terms,support}/page.tsx`, `src/components/legal/legal-content.tsx`, `src/lib/finzen/i18n.ts`

## 4. Orden de implementación

**Fase 1: Bugs visibles (Ola 1)**
1. T1.1: Corregir `x_undefined`
2. T1.2: Moneda en importación CSV
3. T1.3: Dedup por FITID en OFX
4. T1.4: BOM + sanitización en export CSV
5. T1.5: Regex en `date-utils.ts`
6. T1.6: Moneda por defecto = `baseCurrency`

**Fase 2: Deuda de marca (Ola 1)**
7. T1.7: Prefijos `shikin-*` en clases CSS
8. T1.8: Quitar "Turso + Auth" del footer
9. T1.9: Borrar `/api/route.ts`

**Fase 3: Infraestructura (Ola 1)**
10. T1.10: Cabeceras de seguridad
11. T1.11: `manifest.ts` (PWA)
12. T1.12: Workflow de GitHub Actions

**Fase 4: Completar Ola 2**
13. T2.1: Sentry/PostHog
14. T2.2: Editar perfil/contraseña
15. T2.3: Demo en vivo
16. T2.4: Contenido legal

## 5. Verificación

- `bun run verify` debe pasar (lint + typecheck + test + build)
- Tests unitarios para cada corrección
- Tests de integración para flujos completos
- Verificación manual en navegador (dark mode, responsive, i18n)

## 6. Criterios de salida

- ✅ Todas las tareas de Ola 1 completadas
- ✅ Todas las tareas pendientes de Ola 2 completadas
- ✅ `bun run verify` en verde
- ✅ Sin errores nuevos en producción
- ✅ Documentación actualizada (SDD.md, MEMORY.md, worklog.md)