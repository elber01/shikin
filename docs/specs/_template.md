# Spec — `<feature>`

> **Qué es una spec:** la documentación canónica de **una feature** — por qué
> existe, contratos de entrada/salida, errores, doble entrada, reglas de
> dominio, i18n/a11y y verificación.
>
> - Plantilla: `docs/specs/_template.md`
> - Índice de specs: `SDD.md` §8
> - Catálogo de capacidades: `skills.md`
> - Reglas: un payload de wire vive en **un** sitio; si esta spec y
>   `skills.md` necesitan el mismo shape, la spec lo **define** y `skills.md`
>   lo **resuelve y enlaza**.

- **Estado:** `borrador` · `vigente` · `deprecada`
- **Skills:** `<skill_1>`, `<skill_2>`
- **Rutas:** `src/app/api/<ruta>/route.ts`
- **Servicio:** `src/lib/services/<servicio>.ts`
- **Última actualización:** `YYYY-MM-DD`

## 1. Objetivo

<!-- Por qué existe esta feature y qué problema resuelve. 1–3 párrafos. -->

## 2. Contrato de entrada

<!-- Auth, query params, body, headers. Solo lo que el código REAL acepta. -->

## 3. Contrato de salida

<!-- Status + shape del body. Un payload de wire vive AQUÍ (no se reescribe
     en `skills.md` ni en `SDD.md` §8: solo se referencia). -->

## 4. Errores

<!-- Tabla: código snake_case · status · cuándo ocurre. -->

## 5. Doble entrada y efecto en el patrimonio

<!-- Cómo afecta al modelo contable y al net worth (o por qué no aplica). -->

## 6. Reglas de dominio

<!-- Reglas de negocio, invariantes y LÍMITES CONOCIDOS (bugs latentes
     documentados como límites, nunca como arreglos silenciosos). -->

## 7. i18n y a11y

<!-- Claves i18n (es+en), textos visibles, aria-labels, roles. -->

## 8. Verificación

<!-- Tests (unitario / BD temporal / ruta), E2E y comprobaciones manuales. -->

## 9. Skills y specs relacionadas

<!-- Skills que cubren esta feature + specs hermanas relacionadas. -->
