# Spec — Sitio público: landing, demo y legales (Ola 2)

> Documentación canónica de la superficie pública de Shikin: landing de
> conversión, demo sin login, páginas legales y metadata/SEO. Es la fuente
> del contrato de estas páginas; `SDD.md` la referencia desde su índice
> (una verdad por hecho — convención 13). Índice: `SDD.md` §8.

- **Estado:** `borrador` — **aprobada por el dueño (22-dic-2026, Ola 2 Paso 0
  spec-first); la implementación es un paso posterior.** Hoy no existe
  ninguna superficie pública: `/` muestra el formulario de auth a anónimos
  (comportamiento actual en `src/app/page.tsx`).
- **Skills:** ninguna nueva (el sitio público es una feature de usuario
  final, no una capacidad invocable por agentes). Para verificación se
  apoyan en `verify_quality`, `unit_test` y `error_boundary`.
- **Rutas:** `src/app/page.tsx` (la ruta `/` cambia de experiencia para
  anónimos), `src/app/login/` (existe), `src/app/manifest.ts` (existe);
  nacen `/privacy`, `/terms`, `/support` y los metadata routes de Next
  (`robots.ts` y `sitemap.ts` en `src/app/` — ficheros exactos del paso de
  implementación).
- **Servicio:** no hay servicio de BD: estas páginas son estáticas/SSG. La
  demo (si se aprueba la opción de servidor) consume los servicios
  existentes con scoping; nada de lógica inline en handlers.
- **Última actualización:** `2026-12-22`

## 1. Objetivo

Shikin pasa a **SaaS comercial** y necesita una superficie pública que
**adquiera y convierta usuarios** antes del login:

1. **Landing** con propuesta de valor, capturas reales, tabla de planes
   Free/Pro/Family y CTAs hacia registro/login.
2. **Demo sin login** para que un visitante pruebe el producto antes de
   registrarse (mecanismo pendiente de decisión — Q6, §6.3).
3. **Páginas legales reales** (`/privacy`, `/terms`, `/support`) —
   requisito del consentimiento al registrarse
   (`docs/specs/auth-hardening.md`) y de cualquier SaaS que pida datos.
4. **Metadata/SEO** (robots + sitemap + metadatos por ruta) para que la
   landing sea indexable.

Hoy `/` es una ruta cliente que pinta `AuthForm` a anónimos: no hay
propuesta de valor, ni legales, ni indexación.

## 2. Contrato de entrada

### Landing (`/` para anónimos)

- Página **prerenderizada (server component)**: el HTML de la landing debe
  existir en el build para SEO (hoy `src/app/page.tsx` es `'use client'` y
  renderiza el shell/auth en cliente).
- Con sesión activa, el visitante llega al shell de la app (redirect o
  conmutación por sesión — la mecánica de route groups se decide en el paso
  de implementación preservando dos condiciones conocidas: `/`
  prerenderizada, y el shell con `useSearchParams()` dentro de su límite
  `<Suspense>` — limitación de 10-U2, `AGENTS.md` §5).
- Secciones: propuesta de valor · capturas **reales** del producto ·
  tabla Free/Pro/Family · CTAs (`Crear cuenta` → registro, `Iniciar
  sesión` → `/login`, `Ver demo` → §6.3).
- **Facturación fuera de alcance:** no hay pasarela de pago en esta ola.
  La tabla de planes informa; los CTAs llevan a registro (real). Un botón
  «Comprar Pro» sin pasarela detrás **viola la política de §6.1**.

### Demo sin login (decisión Q6 — §6.3)

- **Opción A — demo en cliente:** fixtures en código + el store en modo
  demo con **escrituras bloqueadas** (ninguna llamada a la API; estado
  local desechable). Cero coste de servidor, cero estado compartido, cero
  riesgo de contaminación; a cambio, datos de mentira declarados como
  tales y fixtures en el bundle.
- **Opción B — usuario demo de servidor:** cuenta demo sembrada que el
  visitante usa con login puente. Experiencia real end-to-end; a cambio,
  **estado compartido entre visitantes** (uno contamina a otros),
  credenciales/expresión en el cliente o puente server-side, y necesidad
  de purga/reinicio periódico.
- **La decisión es de Edwin (Q6).** Ninguna opción se implementa hasta que
  quede registrada; hasta entonces el CTA «Ver demo» **no se publica**
  (política de §6.1).

### Páginas legales (`/privacy`, `/terms`, `/support`)

- Rutas estáticas, server-renderizadas, con **contenido real redactado por
  el dueño** (no lorem, no plantillas genéricas sin adaptar): qué datos se
  tratan (correo, nombre, datos financieros), dónde viven (Turso), con qué
  proveedores (Vercel, email transaccional pendiente — Q-OLA2-1 de
  `docs/specs/auth-hardening.md`), derechos ARCO (acceso, rectificación,
   cancelación y oposición) reales, y el
  canal de soporte (hoy el `mailto:` de `src/components/auth/auth-form.tsx`
  — publicarlo en `/support` es decisión del dueño).
- Contenido bilingüe **es + en** vía i18n (convención 2) o páginas
  paralelas por locale — el paso de implementación elige y documenta.

### Metadata/SEO

- Metadata routes de Next: `robots.ts` (permite indexar landing y legales;
  excluye app autenticada y `/api/**`) y `sitemap.ts` (`/`, `/privacy`,
  `/terms`, `/support`).
- Metadatos por ruta (title/description/OG) con `generateMetadata`/
  `metadata`; imagen OG **real** (captura o arte de marca existente, p. ej.
  el logo de `public/brand/` usado hoy en el auth form).
- `src/app/manifest.ts` (PWA) se conserva; la landing no lo rompe.

## 3. Contrato de salida

- **Sin API nueva:** no hay endpoints, ni body, ni códigos de error de
  negocio. Las páginas son HTML estático/SSG servido por Next.
- Errores de render: los boundaries existentes (`src/app/error.tsx`,
  `src/app/global-error.tsx`) contienen fallos; **no** se añaden estados
  financieros vacíos ni datos de relleno a estas páginas.
- 404: la app maneja rutas inexistentes con el 404 de Next (sin páginas
  fake).
- La demo (si se aprueba) **no** emite asientos: en opción A no hay API;
  en opción B las escrituras del visitante van a la cuenta demo con su
  propio scoping (nunca a datos de otros usuarios).

## 4. Errores

No hay códigos de error de negocio (no hay API). Superficie de errores de
esta feature:

| Caso | Comportamiento |
|---|---|
| Fallo de render de una página pública | boundary de ruta (`src/app/error.tsx`) — mensaje genérico i18n + reintento, sin datos crudos |
| `robots.ts`/`sitemap.ts` mal configurados | lo detecta el build/typecheck (`bun run verify`) |
| Enlace legal roto (CTA a `/terms` inexistente) | lo detecta el contract-scan estático (§8) antes del deploy |

## 5. Doble entrada y efecto en el patrimonio

**No aplica** a la superficie pública: la landing y las legales no tocan
BD. La demo **solo** podría crear asientos en la opción B, y entonces
respeta la convención real ↔ `x_<categoryId>` por construcción (usa los
servicios existentes — `docs/specs/double-entry.md`); en la opción A no
existe escritura alguna. El net worth de los usuarios reales jamás se ve
afectado por visitantes anónimos.

## 6. Reglas de dominio

1. **Política de «sin placeholders» (innegociable, AGENTS.md §5/§7):** si
   una feature no es real, no se muestra como acción. Prohibido en la
   landing: «Comprar» sin pasarela, capturas inventadas, KPIs falsos
   («+0%», sparklines sin datos), testimonios fabricados, contadores de
   usuarios inflados. Si algo no existe todavía, o se etiqueta como
   «próximamente» **sin CTA activo**, o no se muestra.
2. **Legales con contenido real:** `/privacy` y `/terms` describen el
   tratamiento real de datos (no plantillas sin adaptar); su redacción
   final la aporta el dueño. `/support` expone un canal real (el mailto
   actual o el que Edwin decida publicar).
3. **Q6 (demo) pendiente:** hasta la decisión del dueño, el CTA demo no se
   publica. Las opciones y sus trade-offs están en §2; ninguna se
   implementa por defecto.
4. **Idioma:** la landing sigue el locale del visitante (i18n es/en);
   `<html lang>` correcto por ruta (convención de
   `docs/specs/design-system-i18n.md`).
5. **Tokens y tema:** solo tokens semánticos (`bg-surface`,
   `text-muted-foreground`, `var(--income)`/`var(--expense)`…); la landing
   respeta dark mode y las preferencias del store (misma fuente de tema
   que el resto de la app — sin duplicar estado).
6. **Límite conocido:** sin pasarela de pago, los planes Free/Pro/Family
   son **informativos**; la activación de Pro/Family es una ola futura.
   Declarado para que nadie lea la tabla como «ya se puede comprar».

## 7. i18n y a11y

- **Toda string visible** de la landing, la demo y las legales vive en
  `src/lib/finzen/i18n.ts` (es + en), consumida con `translations[locale]`
  — nada de texto suelto bilingüe en componentes (convención 2).
- a11y: jerarquía de encabezados correcta (un `h1` por página), landmarks
  (`header`/`main`/`footer`), `alt` en capturas (descripción real, no
  vacía), CTAs con target ≥ 44 px, enlaces legales alcanzables por teclado
  y con foco visible; la tabla de planes es una `<table>` real (o
  `role="table"` con encabezados), no divs sueltos.
- Sin `aria-hidden` sobre contenido informativo; los decorados (fondos,
  blur) sí llevan `aria-hidden`.

## 8. Verificación

| Qué | Dónde |
|---|---|
| **Contract-scan estático:** patrón prohibido en componentes públicos (placeholder/lorem/CTAs mock/datos falsos) y enlaces internos resueltos (`/privacy`, `/terms`, `/support` existen) | test Vitest nuevo en `tests/` (patrón de escaneo estático de `src/lib/auth/__tests__/v1-contract.test.ts`) |
| Prerender de la landing (HTML en el build) | `bun run build` + revisión del output |
| robots/sitemap | verificación manual post-deploy (URLs reales) |
| Legales: contenido revisado por el dueño | criterio manual (pendiente del dueño) |
| Demo (si se aprueba Q6): escrituras bloqueadas en opción A / scoping en opción B | tests de la opción elegida |
| Barrera de calidad | `bun run verify` (lint + typecheck + test + build) |

## 9. Skills y specs relacionadas

**Skills de apoyo (verificación; no se alta ninguna skill nueva):**
`verify_quality` (barrera + contract-scan), `unit_test` (tests del escaneo
estático), `error_boundary` (fallos de render contenidos, sin estados
financieros fake).

**Specs relacionadas:**

- `docs/specs/auth-hardening.md` — el consentimiento al registrarse
  enlaza a `/terms` y `/privacy`; la demo y el registro comparten la
  política de «sin placeholders».
- `docs/specs/onboarding-profile.md` — spec hermana de la Ola 2: la
  activación del usuario registrado empieza donde termina la conversión
  de la landing.
- `docs/specs/design-system-i18n.md` — tokens semánticos, dark mode,
  i18n y a11y que hereda la superficie pública.
- `docs/specs/api-v1.md` — la superficie pública **no** toca el contrato
  v1 (ni MCP): las páginas no consumen API key.