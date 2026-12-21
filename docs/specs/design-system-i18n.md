# Spec — Design system, i18n y estados de UI (Incremento A)

> Documentación canónica del paquete UI/UX aprobado por Edwin dentro de la
> secuencia **B→A→C**. No es un rediseño: conserva el shell, los tokens, el
> dark mode, la navegación y la identidad visual existentes.
> Índice: `SDD.md` §8 · Frontera relacionada: `docs/specs/client-data-model.md`.

- **Estado:** `vigente` (implementado, verificado y revisado el 18-dic-2026)
- **Skills:** `error_boundary`, `keyboard_shortcuts`, `verify_quality`, `unit_test`
- **Rutas:** sin rutas nuevas; se reutilizan `GET/PATCH /api/me` y las lecturas internas existentes
- **Servicio:** `src/store/finzen-store.ts`, componentes de `src/components/finzen/` y wrappers de overlay del design system propio
- **Última actualización:** `2026-12-18` (cierre A; revisor APRUEBA; 569 tests / 47 ficheros)

## 1. Objetivo

Corregir problemas visibles y de accesibilidad sin cambiar la arquitectura ni
la identidad del producto: preferencias que se pierden al recargar, errores de
carga que parecen ausencia de datos, deltas contra el mes incorrecto,
validaciones incompletas del formulario, labels desconectados, idioma del
documento estático, texto de cierre no localizado y controles táctiles
pequeños.

El Incremento A es deliberadamente **quirúrgico**. Conserva tokens semánticos,
dark mode, i18n, skeletons, empty states reales, reduced motion, deep links,
responsive stats y los contratos v1/MCP. No añade OCR real, Telegram, CI,
Playwright/jsdom, schema ni dependencias.

## 2. Contrato de entrada

No hay endpoints ni payloads nuevos.

- **Preferencias:** `PATCH /api/me` con el subconjunto existente
  `{ preferredLang?: 'es'|'en', baseCurrency?: CurrencyCode }`. El `userId`
  sigue saliendo de la sesión. El tema continúa gestionado por `next-themes`;
  A no crea una segunda fuente de verdad para tema.
- **Carga inicial/refresco:** las cinco lecturas existentes de `loadData`:
  `/api/accounts`, `/api/transactions`, `/api/categories`, `/api/budgets` y
  `/api/me`.
- **Formularios:** mismos campos actuales; un gasto exige `categoryId` además
  de `fromAccountId`. Las tarjetas `credit_card` son seleccionables también
  con `currentBalance === 0`.
- **Accesibilidad:** labels asociados con `htmlFor`/`id` o `aria-labelledby`
  estable; selectores de idioma/tema/rango usan `aria-pressed` cuando representan
  una selección, no una acción momentánea.

## 3. Contrato de salida

### Estado de carga del store

Se conserva `loading: boolean` y se añaden dos campos mínimos:

```ts
hasLoaded: boolean       // hubo al menos una carga completa exitosa
loadError: 'load_failed' | null
```

Transiciones obligatorias:

| Situación | `loading` | `hasLoaded` | `loadError` | Datos previos |
|---|---:|---:|---|---|
| Inicio/reintento | `true` | valor previo | `null` | conservados |
| Éxito, incluso con colecciones vacías | `false` | `true` | `null` | sustituidos por la respuesta |
| Fallo antes del primer éxito | `false` | `false` | `'load_failed'` | vacíos, sin presentarlos como estado financiero vacío |
| Fallo de refresco tras un éxito | `false` | `true` | `'load_failed'` | **conservados** |

- Error inicial: AppShell muestra mensaje i18n + acción **Reintentar**; no
  renderiza el empty state financiero.
- Error de refresco: se muestran los datos previos y un aviso no destructivo
  con `role="alert"` y acción de reintento.
- `loadData()` conserva su retorno booleano actual para no romper consumidores.

### Preferencias

- `updatePreferences()` solo cambia el store después de un `PATCH` exitoso.
  Si se adopta actualización optimista, debe restaurar el valor previo en
  error; en ambos casos el fallo produce un toast i18n, nunca un mensaje crudo.
- Ajustes, sidebar y barra móvil usan el mismo camino para idioma. La moneda se
  cambia desde Ajustes por el mismo servicio.
- Tras recargar, `/api/me` devuelve los valores guardados y la UI los respeta.

### Correcciones de UI

- Dashboard calcula el mes anterior con **una** ventana de un mes terminada en
  `viewMonth - 1`; diciembre compara contra noviembre y enero contra diciembre
  del año anterior.
- El gasto sin categoría no se guarda y muestra el error i18n existente o una
  clave nueva definida en §7. Las tarjetas de crédito con balance 0 aparecen
  en el selector.
- Labels y controles quedan programáticamente asociados. `<html lang>` sigue al
  locale activo sin convertir el root layout en dinámico.
- Dialog/Sheet cierran con nombre accesible localizado mediante integración o
  wrapper del design system propio, preservando foco y comportamiento Radix.
- Los controles interactivos señalados en Transacciones, Reportes, Dashboard y
  la barra móvil usan objetivo mínimo de 44 px (`h-11 min-h-11`); los badges no
  interactivos no se agrandan.
- Los selects de dos columnas del formulario se apilan en pantallas estrechas
  para evitar campos comprimidos.
- “Adjuntar recibo” queda deshabilitado con indicación **Pronto**, sin apariencia
  de acción disponible. El footer muestra `package.json.version`.

No cambian las respuestas HTTP, DTOs, rutas v1, tools MCP ni el modelo de datos.

## 4. Errores

| Situación | Comportamiento de salida |
|---|---|
| Fallo de `PATCH /api/me` | toast i18n `settings.preferencesSaveFailed`; el store conserva/restaura el valor anterior |
| Fallo de carga antes del primer éxito | pantalla de estado `load_failed` con mensaje y reintento; nunca empty state financiero |
| Fallo de refresco | aviso `role="alert"` con datos previos intactos y reintento |
| Gasto sin categoría | toast i18n de validación; 0 requests de escritura |
| Error de red/servidor | solo se registra tipo/código saneado; nunca texto financiero, email, payload o mensaje SQL en la UI/log nuevo |

No se añaden códigos de error públicos ni cambios de status HTTP.

## 5. Doble entrada y efecto en el patrimonio

- Exigir categoría en un gasto evita crear asientos con cuenta virtual vacía;
  la regla sigue siendo `fromAccountId` real → `x_<categoryId>`.
- Mostrar una tarjeta con balance 0 no cambia su saldo ni el net worth.
- El fix del mes anterior solo corrige la base de comparación de deltas; no
  altera importes persistidos ni conversiones.
- Preferencias y estados de carga no modifican asientos. A no recalcula saldos
  ni cambia la limitación conocida de FX/historia de patrimonio.

## 6. Reglas de dominio

1. **Estado vacío ≠ error:** una respuesta exitosa con cero filas sí usa empty
   states; una carga fallida no.
2. **Datos previos tienen prioridad sobre el error de refresco:** nunca se
   borran colecciones válidas por un fallo posterior.
3. **Una sola vía de persistencia de preferencias:** no se vuelve a los setters
   locales en Ajustes, sidebar o móvil.
4. **Validación cliente y servidor son complementarias:** la categoría requerida
   en el gasto se valida en la hoja; el hardening del servidor del Incremento B
   permanece intacto.
5. **Accesibilidad sin alterar primitivas innecesariamente:** wrappers o
   integración mínima para overlay; no reescribir Radix ni perder
   `FocusScope`, Escape o restauración de foco.
6. **Sin rediseño ni datos falsos:** no se añaden placeholders, KPIs decorativos
   ni funciones de adjuntar recibo disponibles antes de tiempo.
7. **React Compiler/hooks 7:** no se introduce `setState` directo en efectos
   para hidratación; se usa el idiom `useSyncExternalStore` ya presente en el
   repo o una alternativa compatible. No se desactivan reglas globalmente.
8. **Fuera de alcance:** OCR/STT real, Telegram, CI/Playwright/jsdom, schema,
   cambios v1/MCP, rehacer B, revisión de FX/saldos y rediseño de importación.

## 7. i18n y a11y

Toda cadena visible nueva existe en español e inglés en
`src/lib/finzen/i18n.ts` y respeta `TranslationKey` derivado.

Claves previstas (pueden reutilizarse si ya existen con el mismo significado):

| Clave | es | en |
|---|---|---|
| `settings.preferencesSaveFailed` | No se pudieron guardar tus preferencias. Inténtalo de nuevo. | Your preferences could not be saved. Please try again. |
| `settings.preferencesSaved` | Preferencias guardadas. | Preferences saved. |
| `load.failedTitle` | No pudimos cargar tus datos. | We could not load your data. |
| `load.failedBody` | Revisa tu conexión e inténtalo de nuevo. Tus datos no se han eliminado. | Check your connection and try again. Your data has not been deleted. |
| `load.refreshFailed` | No pudimos actualizar los datos. Mostramos la última versión cargada. | We could not refresh your data. Showing the last loaded version. |
| `common.retry` | Reintentar | Retry |
| `tx.selectExpenseCategory` | Selecciona una categoría para el gasto. | Select an expense category. |

- `common.close` se reutiliza para el nombre accesible de Dialog/Sheet.
- Los labels se asocian con `htmlFor`/`id` o `aria-labelledby`; no se añade un
  `aria-label` que oculte el valor seleccionado de un Select.
- Los selectores de idioma, tema y rango exponen estado con `aria-pressed`.
- El aviso de refresco usa `role="alert"`; el fallback inicial usa mensaje +
  acción clara. No se muestra contenido financiero inventado durante errores.
- Verificación manual obligatoria: teclado, foco visible, 360 px, tablet,
  dark/light y es/en. No se afirma prueba de lector de pantalla sin ejecutarla.

## 8. Verificación

| Qué | Cómo |
|---|---|
| Mes anterior, incluidos diciembre/enero | helper puro extraído o prueba estática dirigida + tests de `computeMonthlyFlows`; caso enero explícito |
| Transiciones `loading/hasLoaded/loadError` | reducer/helper puro o mock del store: éxito vacío, fallo inicial y fallo de refresco con datos intactos |
| Persistencia de preferencias | mock `apiFetch`: store solo cambia tras éxito; fallo conserva/restaura y no produce escritura estatal incorrecta |
| Validación de gasto y tarjeta balance 0 | prueba estática del contrato de la hoja o helper puro de candidatos/validación |
| Labels, `aria-pressed`, targets y overlay localizado | tests estáticos de contrato sobre las fuentes; paridad i18n es/en con placeholders |
| Regresiones | `bun run verify` completo; diff vacío en v1/MCP/schema/primitivas salvo integración aprobada |
| Manual | recarga con idioma/moneda; fallo simulado de una de las 5 lecturas; diciembre/enero; gasto sin categoría; tarjeta 0; 360 px/tablet; dark/light; es/en; teclado/foco |

No se añade jsdom ni Playwright en A. Las comprobaciones manuales no ejecutadas
se declaran pendientes; no se presentan como pruebas automatizadas.

## 9. Skills y specs relacionadas

- `error_boundary` — diferencia errores de acción/carga de los boundaries de
  render; no sustituye el fallback inicial de datos.
- `keyboard_shortcuts` — conserva foco, overlays y navegación por teclado.
- `verify_quality` — barrera obligatoria `bun run verify`.
- `unit_test` — pruebas Node, sin jsdom y sin tocar BD de desarrollo/Turso.
- `docs/specs/client-data-model.md` — frontera y estado del store.
- `docs/specs/security-hardening.md` — validación de referencias del servidor
  que A complementa sin reabrir.
