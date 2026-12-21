# Auditoría de dependencias — 2026-12-14 (Incremento B0)

> **Qué es este documento:** la **evidencia real** de dependencias del
> Incremento B (hardening). No es una spec: el contrato del incremento vive en
> `docs/specs/security-hardening.md`; este fichero es la matriz que el
> Coordinador e Implementador consumen al ejecutar el bloque de dependencias.
>
> - **Estado:** evidencia viva del 14-dic-2026 (B0, especificación).
>   **B1 ejecutado el 15-dic-2026** (§6): tally final **2 vulnerabilidades
>   (2 high)** — solo `deepmerge-ts` y el ReDoS de `effect`; los 70 avisos
>   abordables quedaron en **0**.
> - **Spec del incremento:** `docs/specs/security-hardening.md`
> - **Índice de specs:** `SDD.md` §8
>
> **Regla de lectura:** «versión mínima parcheada» es la primera versión que
> queda **fuera de todos los rangos** de los advisories reportados para ese
> paquete (evidencia: salida de `bun audit` + registry). **No se afirma
> exploitabilidad** en ningún caso: la columna «reachability» describe solo la
> **superficie por la que el paquete se ejercita** en Shikin.

## 1. Método y alcance

| Campo | Valor |
|---|---|
| Comando | `bun audit --production` (bun **1.4.4**) — **solo lectura**; **no** se ejecutó `bun audit fix` |
| Fecha | 14-dic-2026 |
| Resultado | exit `1` — **72 vulnerabilidades (6 critical · 34 high · 28 moderate · 4 low)** sobre 15 paquetes |
| Re-ejecución B1 | 15-dic-2026, `bun audit --production` (bun **1.4.5**) — solo lectura: **2 vulnerabilidades (2 high)**, ver §6 |
| Alcance | solo `dependencies` de `package.json` (producción); `devDependencies` fuera de alcance para B |
| Registry | consultas de solo lectura (`registry.npmjs.org`) para versiones latest y rangos de consumidores; lockfile (`bun.lock`) como fuente de las **versiones efectivas** y de los **rangos declarados** de los consumidores |
| Árbol | HEAD `d991bb7`, limpio |

## 2. Resumen — qué se aborda en B y qué no

| Grupo | Paquetes (avisos) | Vía de corrección | ¿En B? |
|---|---|---|---|
| Directos críticos | `next` (45), `next-auth` (3) | bump de dependencia directa, compatible semver con los rangos declarados (`^16.1.1`, `^4.24.11`) | **Sí** — prioridad 1 |
| Directos | `sharp` (3), `zod` (1) | `sharp` exige cambio de rango en `package.json` (caret en 0.x no cruza minor); `zod` es bump dentro de rango | **Sí** — prioridad 2 |
| Transitivos corregibles con `bun update` dentro del lockfile | `cross-spawn` (3), `nanoid` (3), `postcss` raíz (4), `source-map-js` (1), `lodash` (2), `ws` (1), `defu` (1), `baseline-browser-mapping` (1) | rangos de los consumidores lo permiten (verificado en `bun.lock`) | **Sí** — prioridad 3 |
| Transitivo arreglado por rebote | `uuid` (1) | `next-auth@4.24.15` declara `uuid ^11.1.1` (el actual `4.24.13` declara `^8.3.2`) | **Sí** — rebote del bump de next-auth |
| Posterior (decisión aparte) | `deepmerge-ts` (1), `effect` ReDoS (1) | pin **exacto** de `@prisma/config` (no movible con `bun update`); exige major de prisma (7.x) o `overrides`; prisma 7.10.1 aún pinnea `effect 3.20.0` (dentro del rango del ReDoS ≤ 3.22.0) | **No** — decisión posterior documentada |

**Cobertura: 70 de 72 avisos abordables en B; 2 quedan en decisión posterior**
(ambos bajo `prisma > @prisma/config`, superficie de build del CLI de prisma).

> **Ejecutado (B1, 15-dic-2026):** los 70 abordables quedaron en **0** —
> tally final `2 vulnerabilities (2 high)`, evidencia completa en §6.

## 3. Matriz priorizada

Versión efectiva = la resuelta en `bun.lock` hoy. «Consumidores (rangos)» son
los rangos declarados que constriñen el bump — verificados contra `bun.lock` y
registry.

### 3.1 `next` — 45 avisos (4 critical · 15 high · 22 moderate · 4 low) — prioridad 1

| Campo | Evidencia |
|---|---|
| Efectiva | `next@16.1.3` (directa; declarada `^16.1.1`; también pedida por `next-auth` como peer) |
| Mínimo parcheado | **16.4.5** (el advisory más restrictivo cubre `<=16.4.4`) |
| Latest disponible | **16.5.1** (recomendado: fija además `postcss 8.5.23` exacto y `sharp ^0.35.6` opcional) |
| Compatibilidad | `^16.1.1` permite 16.5.x ⇒ bump de rango, sin cambio de major. Actualizar **junto con** `eslint-config-next` (misma línea 16.x). Cambio de dependencia directa en `package.json` **no** necesario (el rango ya lo permite) — solo lockfile |
| Reachability | runtime del servidor (App Router, RSC/Server Actions, Image Optimization con `sharp`). **Shikin no usa `middleware`/`proxy`** (no existe fichero de middleware) ⇒ la familia de bypass de Middleware/Proxy es superficie de configuración no ejercida. Sin claims de exploitabilidad |

Los 45 advisories agrupados por la versión que los fija (GHSA · severidad):

| Fijado con ≥ | Advisories |
|---|---|
| 16.1.5 | GHSA-9g9p-9gw9-jx7f (moderate) · GHSA-h25m-26qc-wcjf (high) |
| 16.1.7 | GHSA-ggv3-7p47-pfv8 (moderate) · GHSA-3x4c-7xq6-9pq8 (moderate) · GHSA-h27x-g6w4-24gq (moderate) · GHSA-mq59-m269-xvcx (moderate) · GHSA-jcc7-9wpm-mj36 (low) · GHSA-5f7q-jpqc-wp7h (moderate) |
| 16.2.3 | GHSA-q4gf-8mx6-v5v3 (high) |
| 16.2.5 | GHSA-8h8q-6873-q5fj (high) · GHSA-3g8h-86w9-wvmq (low) · GHSA-ffhc-5mcf-pf4q (moderate) · GHSA-vfv6-92ff-j949 (low) · GHSA-gx5p-jg67-6x7h (moderate) · GHSA-mg66-mrh9-m8jx (high) · GHSA-h64f-5h5j-jqjh (moderate) · GHSA-c4j6-fc7j-m34r (high) · GHSA-492v-c6pp-mqqv (high) · GHSA-wfc6-r584-vfw7 (moderate) · GHSA-267c-6grr-h53f (high) · GHSA-36qx-fr4f-26g5 (high) |
| 16.2.6 | GHSA-26hh-7cqf-hhc6 (high, *incomplete-fix follow-up*) |
| 16.2.11 | GHSA-89xv-2m56-2m9x (high) · GHSA-68g3-v927-f742 (moderate) · GHSA-6gpp-xcg3-4w24 (high) · GHSA-m99w-x7hq-7vfj (high) · GHSA-4633-3j49-mh5q (moderate) · GHSA-4c39-4ccg-62r3 (moderate) · GHSA-p9j2-gv94-2wf4 (high) · GHSA-q8wf-6r8g-63ch (moderate) · GHSA-955p-x3mx-jcvp (moderate) |
| 16.3.3 | **GHSA-p293-qw3h-jr36 (critical: RCE no autenticado en servidores windows-hosted)** · **GHSA-2xp9-vwfh-vxw4 (critical: RCE en Image Optimization con AVIF)** |
| 16.3.8 | GHSA-cjq9-62q9-8jv4 (high) · GHSA-f87g-xv8r-7p7x (moderate) · GHSA-mcj8-r9mp-w47p (moderate) · GHSA-4jqv-mc3x-m676 (moderate) · GHSA-39w2-rjm5-chcv (low) |
| 16.4.1 | GHSA-p3m5-59mp-jv5r (high) · **GHSA-2464-fhr4-w9xw (critical: RCE Image Optimization con SVG)** · **GHSA-673q-mjm6-r5xr (critical: RCE en `use cache` con typed arrays)** |
| 16.4.5 | GHSA-7qx7-33qx-rqx2 (moderate) · GHSA-f3mh-rxg3-f5g2 (moderate) · GHSA-pc58-hwjq-p385 (moderate) · GHSA-rhh4-g77r-r9qj (moderate) |

> Los 4 **critical** son RCE en Image Optimization/`use cache`/servidor
> windows-hosted: se eliminan con ≥16.4.1; el objetivo de B es la **16.5.1**
> (latest) que además limpia las instancias transitivas de `postcss` y `sharp`
> que hoy fija `next@16.1.3` (`postcss 8.4.31` **exacto**; `sharp ^0.34.4`
> opcional).

### 3.2 `next-auth` — 3 avisos (1 critical · 1 high · 1 moderate) — prioridad 1

| Campo | Evidencia |
|---|---|
| Efectiva | `next-auth@4.24.13` (directa; declarada `^4.24.11`) |
| Mínimo parcheado | **4.24.15** (los tres rangos terminan en `<4.24.15`/`<=4.24.14`) |
| Latest disponible | 4.24.15 (última de la línea 4.x) |
| Advisories | GHSA-7rqj-j65f-68wh (**critical**: el normalizador de email valida antes de la normalización Unicode ⇒ bypass homoglifo `@`; rango `>=4.10.3 <4.24.15`) · GHSA-xmf8-cvqr-rfgj (high: `getToken()` lanza excepción no capturada con header `Authorization: Bearer` malformado; `>=4.0.6 <=4.24.14`) · GHSA-x445-f3h2-j279 (moderate: cookies de estado/nonce/PKCE no atadas al proveedor; `<=4.24.14`) |
| Compatibilidad | `^4.24.11` permite 4.24.15 ⇒ solo lockfile. **Nota Credentials:** Shikin usa Credentials + JWT (sin OAuth providers ni email flows) ⇒ el critical (homoglifo en email) y el moderate (cookies OAuth) tienen superficie no ejercida hoy; el high (`getToken`) aplica a rutas que lean ese header. Sin claims de exploitabilidad |
| Rebote | `4.24.15` declara `uuid ^11.1.1` (antes `^8.3.2`) ⇒ **arregla también el aviso de `uuid`** |

### 3.3 `sharp` — 3 avisos (3 high) — prioridad 2

| Campo | Evidencia |
|---|---|
| Efectiva | `sharp@0.34.5` (directa declarada `^0.34.3`; también opcional de `next@16.1.3` como `^0.34.4`) |
| Mínimo parcheado | **0.35.5** (GHSA-wq5f-xc86-pv6w cubre `<0.35.5`) |
| Latest disponible | 0.35.6 |
| Advisories | GHSA-f88m-g3jw-g9cj (high: CVE heredadas de libvips — CVE-2026-33327/33328/35590/35591; `<0.35.0`) · GHSA-rgj7-g3m4-5g8c (high: libheif — GHSA-g89c-p67h-r497, GHSA-2jg2-4ch7-h545; `<0.35.4`) · GHSA-wq5f-xc86-pv6w (high: librsvg — CVE-2026-96889; `<0.35.5`) |
| Compatibilidad | **Requiere cambio de rango en `package.json`**: `^0.34.3` no cruza minor en 0.x (semver) ⇒ pasar a `^0.35.5`. `next@16.5.1` ya declara `sharp ^0.35.6` opcional ⇒ una sola instancia 0.35.x en el árbol |
| Reachability | la usa la optimización de imágenes de `next/image` (procesa píxeles de imágenes remotas/subidas). Superficie de **ingesta de imágenes**: los advisories son vulnerabilidades heredadas de librerías nativas (libvips/libheif/librsvg). Sin claims de exploitabilidad |

### 3.4 `zod` — 1 aviso (1 high) — prioridad 2

| Campo | Evidencia |
|---|---|
| Efectiva | `zod@4.3.5` (directa declarada `^4.0.2`) |
| Mínimo parcheado | **4.6.6** |
| Latest disponible | 4.6.7 |
| Advisory | GHSA-mrhx-c7xc-m3w5 (high: agotamiento de memoria al validar colecciones acotadas sobredimensionadas; `<4.6.6`) |
| Compatibilidad | `^4.0.2` permite 4.6.x; los consumidores que la exigen como peer (`@modelcontextprotocol/sdk`: `^3.25 \|\| ^4.0`; `eslint-plugin-react-hooks`: `^3.25.0 \|\| ^4.0.0`) la aceptan ⇒ solo lockfile |
| Reachability | valida el **input de las tools MCP** (`src/lib/mcp/`) y el body del transporte: superficie de entrada de agentes. El advisory exige colecciones acotadas sobredimensionadas en el schema; sin claims de exploitabilidad |

### 3.5 Transitivos corregibles con `bun update` (dentro del lockfile)

| Paquete@efectiva | Avisos (severidad · GHSA · rango) | Mín. parcheado (latest) | Consumidores (rango — permite el bump) | Reachability |
|---|---|---|---|---|
| `cross-spawn@7.0.6` | 1 critical (GHSA-ghv9-86vm-4v8m, `>=7.0.0 <7.1.0`) + 2 high (GHSA-m6qr-m48x-3xhh `>=7.0.4 <7.1.0`; GHSA-w3gc-668g-rf8f `>=7.0.0 <7.1.1`) | 7.1.1 (8.0.0 es la línea nueva) | `@modelcontextprotocol/sdk` `^7.0.5`; `eslint` `^7.0.6` | inyección de comandos **específica de Windows** al spawnear `.bat`/`.cmd`; en Shikin el path ejercido es dev/ops (lint, spawn del stdio del MCP en local) |
| `nanoid@3.3.11` | 3 high (GHSA-28wg-ghj8-5hjv `<3.3.16`; GHSA-2v37-7h3g-55p8 `<3.3.18`; GHSA-xwg4-73v4-xw9w `<3.3.12`) | 3.3.18 (3.3.20 en la línea 3.x) | `postcss` raíz `^3.3.11`; `next/postcss` `^3.3.6` (la instancia de `vite` ya resuelve 3.3.20) | build-time (generación de ids en PostCSS) |
| `postcss@8.4.31` (fijado exacto por `next@16.1.3`) + `postcss@8.5.6` (raíz, vía `@tailwindcss/postcss`) | 2 high (GHSA-6g55-p6wh-862q `<=8.5.11`; GHSA-r28c-9q8g-f849 `<=8.5.17`) + 2 moderate (GHSA-qx2v-qp2m-jg93 `<8.5.10`; GHSA-fxqj-rqcc-2cmp `<=8.5.22`) | 8.5.23 (latest 8.5.35) | raíz: `@tailwindcss/postcss` `^8.4.41` y `vite` `^8.5.32` ⇒ `bun update postcss` OK; la instancia de `next` está **pinneda exacta** (`postcss: 8.4.31`) ⇒ solo cambia actualizando `next` (16.5.1 fija 8.5.23) | build-time (Tailwind/Next CSS) |
| `source-map-js@1.2.1` | 1 high (GHSA-68fv-2mgg-jv7q, `>=1.0.0 <1.2.2`) | 1.2.2 (latest 1.3.0) | `postcss` raíz `^1.2.1`; `@tailwindcss/node` `^1.2.1`; `next/postcss` `^1.0.2` | build-time (source maps) |
| `lodash@4.17.21` | 1 high (GHSA-r5fr-rjxr-66jc, `>=4.0.0 <=4.17.23`) + 1 moderate (GHSA-xxjr-mmjv-4gpg, `>=4.0.0 <=4.17.22`) | **4.18.0** (no existe 4.17.24; latest 4.18.1) | `recharts@2.15.4` declara `^4.17.21` ⇒ 4.18.1 satisface | cliente (gráficos de recharts renderizan datos propios del usuario); el high es inyección vía `_.template` — Shikin no llama `_.template` con input de terceros |
| `ws@8.22.0` | 1 high (GHSA-37g9-w4hg-h9qr, `>=8.0.0 <8.23.0`) | 8.23.0 (latest 8.23.2) | `@libsql/isomorphic-ws@0.1.5` declara `ws ^8.13.0` ⇒ bump OK | **runtime de producción**: la conexión a Turso (`libsql://`) usa el protocolo hrana sobre WebSocket vía `@libsql/client` ⇒ el paquete se ejercita en cada despliegue con BD hosted. DoS por pongs automáticos ilimitados; sin claims de exploitabilidad |
| `defu@6.1.4` | 1 high (GHSA-737v-mqg7-c878, `<=6.1.4`) | 6.1.5 (latest 6.1.7) | `c12@3.1.0`, `giget`, `rc9` — todos `^6.1.4` | build-time (carga de config del CLI de prisma) |
| `baseline-browser-mapping@2.9.15` | 1 moderate (GHSA-w5vr-8v7q-w6rv, `>=2.0.0 <2.11.0`) | 2.11.0 (latest 2.11.44) | `browserslist@4.28.1` `^2.9.0`; `next@16.1.3` `^2.8.3` (16.5.1 pide `^2.9.19`) | build-time (targets de browserslist) |

### 3.6 Transitivo arreglado por rebote

| Paquete@efectiva | Aviso | Corrección |
|---|---|---|
| `uuid@8.3.2` | 1 moderate (GHSA-w5hq-g745-h8pq: falta de comprobación de límites del buffer en v3/v5/v6 cuando se pasa `buf`; `<11.1.1`) | **vía `next-auth@4.24.15`** (declara `uuid ^11.1.1`; el `4.24.13` actual declara `^8.3.2`). Sin uso directo de `uuid` en `src/**` (solo `crypto.randomUUID` del navegador en `use-undo.ts`) |

### 3.7 Decisión posterior (NO abordable en B)

| Paquete@efectiva | Aviso | Por qué no entra en B | Superficie |
|---|---|---|---|
| `deepmerge-ts@7.1.5` | 1 high (GHSA-ggr8-5vv4-36mx: agotamiento de stack al mezclar grafos recursivos; `<8.0.0`) | pin **exacto** de `@prisma/config@6.19.2` (dependencia de `prisma ^6.11.1`): `bun update` no lo mueve; la última 6.x de `@prisma/config` (6.19.3) sigue en `7.1.5`. Corregir exige **major de prisma (7.x)** (que ya pinnea `8.0.2`) o `overrides` — decisión de upgrade, no un bump de seguridad | build-time (merge de config del CLI de prisma) |
| `effect@3.18.4` | 2 high: GHSA-38f7-945m-qr2g (`<3.20.0`) y GHSA-7589-6fvf-x4pw (ReDoS en `Schema.TemplateLiteral`, `<=3.22.0`) | mismo pin exacto. Con el bump **en-rango** `prisma 6.19.3`, `@prisma/config` fija `effect 3.21.0` ⇒ la **primera** advisory se limpia en B; la **segunda** exige `≥3.22.1` y hasta prisma 7.10.1 pinnea `3.20.0` ⇒ queda **posterior** (upstream) | build-time (runtime de config del CLI de prisma) |

> **Regla para B:** con `bun update prisma @prisma/client @prisma/adapter-libsql`
> (todo dentro de `^6`), `effect` pasa a 3.21.0 y se elimina 1 aviso high.
> Los 2 avisos restantes (`deepmerge-ts`, `effect` ReDoS) se dejan **visibles**
> en este documento con su superficie (build-time) y su vía de corrección
> (prisma 7.x / upstream), sin proclamar riesgo operativo demostrado.

## 4. Tally por paquete (evidencia cruda del audit)

| Paquete@efectiva | Avisos | Desglose |
|---|---|---|
| `next@16.1.3` | 45 | critical:4 · high:15 · moderate:22 · low:4 |
| `cross-spawn@7.0.6` | 3 | critical:1 · high:2 |
| `nanoid@3.3.11` | 3 | high:3 |
| `postcss@8.4.31` | 4 | high:2 · moderate:2 |
| `sharp@0.34.5` | 3 | high:3 |
| `next-auth@4.24.13` | 3 | critical:1 · high:1 · moderate:1 |
| `effect@3.18.4` | 2 | high:2 |
| `lodash@4.17.21` | 2 | high:1 · moderate:1 |
| `baseline-browser-mapping@2.9.15` | 1 | moderate:1 |
| `deepmerge-ts@7.1.5` | 1 | high:1 |
| `defu@6.1.4` | 1 | high:1 |
| `source-map-js@1.2.1` | 1 | high:1 |
| `uuid@8.3.2` | 1 | moderate:1 |
| `ws@8.22.0` | 1 | high:1 |
| `zod@4.3.5` | 1 | high:1 |
| **Total** | **72** | **critical:6 · high:34 · moderate:28 · low:4** |

> **Tras B1 (15-dic-2026):** total **2** — `effect@3.21.0` (1 high,
> GHSA-7589-6fvf-x4pw, ReDoS) y `deepmerge-ts@7.1.5` (1 high), ambos bajo
> `prisma > @prisma/config` (§6). El high de `effect <3.20.0`
> (GHSA-38f7-945m-qr2g) se eliminó con el bump en-rango de prisma, como
> preveía §3.7.

## 5. Criterios de salida del bloque de dependencias (para el cierre de B)

1. Re-ejecutar `bun audit --production` tras los bumps: objetivo **0 critical,
   0 high, 0 moderate** de los 70 abordables; los **2 restantes**
   (`deepmerge-ts`, `effect` ReDoS) permanecen documentados aquí.
   ✅ Cumplido el 15-dic-2026 (§6).
2. Prohibido `bun audit fix` y prohibido el «big bang» de majors
   (prisma 7, eslint 10, vite upgrades mayores): solo bumps selectivos
   compatibles con los rangos, con `bun run verify` en verde por paso.
   ✅ Cumplido: `bun run verify` en verde tras cada paso (a–e).
3. `sharp` es el único que exige edición de rango en `package.json`
   (`^0.34.3` → `^0.35.5`); todo lo demás es lockfile.
   ✅ Cumplido: el diff final de `package.json` es solo esa línea.
4. No ejecutar contra producción ni acceder a Turso: la verificación es
   local (`bun run verify`) y la evidencia es este documento + la salida del
   audit re-ejecutada. ✅ Cumplido.

## 6. Ejecución B1 — 15-dic-2026 (evidencia real)

**Método:** `bun update <paquetes>` dentro de los rangos declarados
(nunca `bun audit fix`, nunca majors), un paso a la vez con
`bun run verify` (lint + typecheck + test + build) en verde tras cada paso.
`bun install --frozen-lockfile` verificado tras cada paso de lockfile.
Versión de bun: **1.4.5**. Registry latest verificado antes de cada bump
(coincidía con esta matriz: next 16.5.1, next-auth 4.24.15, zod 4.6.7,
sharp 0.35.6).

| Paso | Paquete | Efectiva antes → después | Cómo |
|---|---|---|---|
| a | `next` | 16.1.3 → **16.5.1** | lockfile (`bun update`; rango `^16.1.1` intacto) |
| a | `eslint-config-next` | 16.1.3 → **16.5.1** | lockfile (misma línea 16.x) |
| b | `next-auth` | 4.24.13 → **4.24.15** | lockfile (rango `^4.24.11` intacto) |
| b | `uuid` (rebote) | 8.3.2 → **11.1.1** | next-auth 4.24.15 declara `^11.1.1` (§3.6) |
| c | `zod` | 4.3.5 → **4.6.7** | lockfile (rango `^4.0.2` intacto) |
| d | `sharp` | 0.34.5 → **0.35.6** | **único cambio de rango** en `package.json` (`^0.34.3` → `^0.35.5`); las instancias de `next` y la directa quedaron **unificadas en una sola 0.35.6** |
| e | `cross-spawn` | 7.0.6 → **7.1.2** | `bun update` (la matriz apuntaba mínimo 7.1.1; el registry movió el latest de la línea 7.x) |
| e | `nanoid` | 3.3.11 → **3.3.20** | `bun update` (todas las instancias) |
| e | `postcss` (raíz) | 8.5.6 → **8.5.35** | `bun update`; la instancia pinneda por `next` pasó de 8.4.31 a **8.5.23** con el bump de next (§3.5) |
| e | `source-map-js` | 1.2.1 → **1.3.0** | `bun update` |
| e | `lodash` | 4.17.21 → **4.18.1** | `bun update` |
| e | `ws` | 8.22.0 → **8.23.2** | `bun update` |
| e | `defu` | 6.1.4 → **6.1.7** | `bun update` |
| e | `baseline-browser-mapping` | 2.9.15 → **2.11.44** | `bun update` (la instancia vía `next` ya había subido con el paso a) |
| e | `prisma` | 6.19.2 → **6.19.3** | `bun update` dentro de `^6` (v8.0.0-rc **no** tomada) |
| e | `@prisma/client` | 6.19.2 → **6.19.3** | ídem |
| e | `@prisma/adapter-libsql` | 6.19.3 → 6.19.3 (sin cambio; ya era la última 6.x) | — |
| e | `@prisma/config` (rebote) | 6.19.2 → **6.19.3** | subgrafo de prisma |
| e | `effect` (rebote) | 3.18.4 → **3.21.0** | como preveía §3.7: limpia GHSA-38f7-945m-qr2g; el ReDoS (`<=3.22.0`) permanece |

**Efectos colaterales verificados (todos dentro de los rangos declarados de
sus consumidores, sin majors manuales):** subgrafo de `eslint-config-next`
(`typescript-eslint` 8.53.0 → 8.76.0, `eslint-plugin-react-hooks` 7.0.1 →
7.1.1, `@swc/helpers` 0.5.15 → 0.5.24 — solo tooling de lint/build),
binarios `@next/swc-*` y `@next/safe-image-optimization` (deps propias de
next 16.5.1), subgrafo prisma (engines 6.19.3) y deduplicaciones de
instancias scoped (`vite/postcss`, `next/postcss/nanoid`) al permitir los
rangos las nuevas versiones. `next-env.d.ts` se regeneró con el typegen de
16.5.1 (archivo auto-generado por next).

**Nota de verificación:** el nuevo `eslint-plugin-react-hooks@7.1.1` trajo
reglas más estrictas que marcaron código preexistente en
`src/components/finzen/settings-view.tsx` (11 errores: componentes definidos
durante el render y `setState` en efecto). Corregido con el idiom ya
existente en el repo (`useSyncExternalStore` como en `global-error.tsx` /
`platform.ts` y hoisting de los componentes) — sin cambio de comportamiento
ni de UI. Un warning nuevo de `@next/next/no-location-assign-relative-destination`
en `global-error.tsx` no bloquea el lint (solo warning).

**Resultado final:** `bun audit --production` (bun 1.4.5, 15-dic-2026) →
**2 vulnerabilities (2 high)**, exactamente las 2 de decisión posterior:

| Paquete@efectiva | Aviso | Por qué permanece |
|---|---|---|
| `deepmerge-ts@7.1.5` | 1 high (GHSA-ggr8-5vv4-36mx) | pin **exacto** de `@prisma/config@6.19.3`: exige major de prisma (7.x) o `overrides` — decisión de upgrade, no un bump de seguridad |
| `effect@3.21.0` | 1 high (GHSA-7589-6fvf-x4pw, ReDoS en `Schema.TemplateLiteral`, `<=3.22.0`) | mismo pin exacto; hasta prisma 7.10.1 sigue pinneando effect ≤ 3.22.0 — upstream |

**Barreras:** `bun run verify` verde tras cada paso y al cierre;
`bun install --frozen-lockfile` consistente; diff de `package.json` = solo
la línea de `sharp`.
