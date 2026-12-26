# Spec — Paginación real (Ola 3)

> Documentación canónica de la **paginación real** de transacciones: el
> límite duro de 1,000 filas de `loadData` frente a users con historiales
> grandes. Cursor opaco sobre el orden estable, acumulación incremental en el
> store y tope de página. **La API v1 no se toca** (su `limit ≤ 200` está
> congelado; un cursor v1 sería cambio de contrato — decisión del dueño).
> Índice: `SDD.md` §8.8 · Catálogo: `skills.md` §1 (`list_transactions`).

- **Estado:** `borrador` (Ola 3 · Paso 0 spec-first — diseño completo; el
  código llega en los pasos siguientes)
- **Skills:** `list_transactions`
- **Rutas:** `src/app/api/transactions/route.ts` (interna — existe; gana
  paginación por cursor de forma **aditiva**). **Sin ruta v1** (Nota Ola 3 de
  `docs/specs/api-v1.md` §1).
- **Servicio:** `src/lib/services/transactions-service.ts`
  (`listInternalTransactionsForUser` — existe; se amplía de forma aditiva)
- **Cliente:** `src/store/finzen-store.ts` (`loadData` + acción de
  «cargar más» — existe; se amplía)
- **Última actualización:** `2026-12-26`

## 1. Objetivo

`loadData` pide `/api/transactions` con `limit` default **1,000**
(`src/app/api/transactions/route.ts`). Para un usuario con >1,000 movimientos:

1. **Datos truncados en silencio**: las transacciones más antiguas nunca
   llegan al cliente — reportes, filtros y export mienten por omisión.
2. **Todo-o-nada**: cada recarga baja el historial completo otra vez
   (peso + latencia crecen con el historial).
3. **Export incompleto**: `exportTransactionsCsv/Json`
   (`src/lib/finzen/export.ts`) solo exporta lo cargado en memoria.

La Ola 3 introduce **paginación real** en la frontera interna:

- **Cursor opaco** sobre un **orden estable** (`occurredOn desc`, desempate
  `id desc`) — paginar por offset se corrompe con escrituras concurrentes
  (filas saltan o se duplican entre páginas); el cursor por clave no.
- **Acumulación incremental** en el store: la vista sigue teniendo todo lo
  cargado; «cargar más» añade la página siguiente (sin reemplazar).
- **Tope de página** acotado (propuesto: 500) para que una petición nunca
  baje un historial entero de golpe.

**Fuera de alcance (con razón):** la API pública v1. `GET /api/v1/expenses`
y `GET /api/v1/incomes` conservan `limit` (def 50, máx 200) **exactamente
como hoy** — cambiar su paginación es un cambio de contrato público
congelado (Q-OLA3-PAG-1).

## 2. Contrato de entrada

### `GET /api/transactions` (interna — aditivo)

- Query actual: `limit?` (def 1,000) — **se conserva** (compatibilidad con
  clientes que no paginan).
- Query nueva: `cursor?` (string opaco — ver §6.2). Ausente ⇒ primera
  página.
- Combinación: `cursor` tiene prioridad sobre `limit`… no: `limit` sigue
  acotando el tamaño de página (def 500 cuando hay cursor; el default 1,000
  solo se aplica **sin** cursor, preservando el comportamiento de hoy).
- `cursor` malformado o de otro orden ⇒ `400 invalid_cursor` (se rechaza, no
  se ignora en silencio — convención 12: params inválidos de contrato nuevo
  se rechazan).

### Cliente (store)

- `loadData` pide la **primera página** (sin cursor).
- Nueva acción `loadMoreTransactions()`: pide la página siguiente con el
  cursor de la última y **acumula** (append), deduplicando por `id` (una
  escritura concurrente puede hacer que una fila ya cargada reaparezca al
  borde).
- Las vistas y el drill-down (`docs/specs/` — filtros en URL, 10-U4) siguen
  leyendo `transactions` del store: **no cambian de contrato**. Los filtros
  (`q`, `category`, …) se aplican sobre lo cargado (límite declarado en §6).

## 3. Contrato de salida

### `GET /api/transactions` — 200 (cambio **aditivo**)

Hoy devuelve un **array** de filas. Con paginación:

```json
{ "items": [ { "…fila…": "…" } ],
  "nextCursor": "eyJvIjoiMjAyNi0xMi0yNlQxMjowMDowMC4wMDBaIiwiaSI6ImN1aTFeIn0=",
  "hasMore": true }
```

- **Compatibilidad**: para no romper a `loadData` (que espera array), la
  ruta adopta el envelope **en el mismo cambio** que el store (frontera
  interna, mismo deploy): `loadData` lee `items`. El shape array queda
  obsoleto en la frontera interna — **no es contrato v1** (documentado en
  `docs/specs/client-data-model.md`).
- `nextCursor: null` + `hasMore: false` ⇒ última página.
- `total?`: **no se incluye** en Fase 0 (un `COUNT(*)` por carga encarece la
  consulta; Q-OLA3-PAG-2 decide si se añade).

### Export y reportes

- El export (`src/lib/finzen/export.ts`) exporta **todo lo cargado**; si hay
  páginas sin cargar, el export lo advierte (texto i18n — §7) en vez de
  mentir con un «completo» falso.

## 4. Errores

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión (ruta interna, hoy) |
| `invalid_cursor` | 400 | `cursor` malformado (no es base64url del payload esperado) o con orden distinto al vigente |

- Un cursor de **otro usuario** no existe por construcción: el cursor solo
  lleva `(occurredOn, id)` y la consulta mantiene `where: { userId }` — un
  cursor válido de otro usuario simplemente no devuelve filas ajenas (no se
  filtra por userId dentro del cursor: menos superficie, mismo resultado).

## 5. Doble entrada y efecto en el patrimonio

- La paginación es **puramente de lectura/transporte**: no crea, modifica ni
  borra asientos. La doble entrada real ↔ `x_<categoryId>` y el net worth no
  se ven afectados.
- Efecto indirecto **positivo y honesto**: los agregados de la UI (reportes,
  export) dejan de truncarse a 1,000 filas cuando el usuario carga todo —
  las cifras pasan a ser completas en vez de aproximadas por omisión.

## 6. Reglas de dominio

1. **Orden estable obligatorio**: `occurredOn desc, id desc`. Sin desempate
   determinista el cursor puede saltar o duplicar filas (dos transacciones
   con el mismo `occurredOn` — mediiodía en imports — son la regla, no la
   excepción).
2. **Cursor opaco**: base64url de `{ o: occurredOn ISO, i: id }`. El cliente
   lo trata como opaco (no lo interpreta ni lo construye); el servidor lo
   valida y lo rechaza si no casa.
3. **Comparación por clave**: la página siguiente es
   `occurredOn < o OR (occurredOn = o AND id < i)` — estrictamente menor,
   sin solapamientos ni huecos.
4. **Acumulación con dedup**: el store appendeae por `id` (una escritura
   concurrente entre páginas puede reordenar bordes; el dedup evita dobles
   filas y el orden se re-estabiliza en la próxima recarga).
5. **Tope de página**: 500 (propuesto). Una petición nunca devuelve más que
   una página, ni aunque `limit` lo pida (clamp servidor).
6. **Filtros sobre lo cargado (límite declarado)**: los filtros de URL (10-U4)
   operan sobre `transactions` del store; con historiales paginados, un
   filtro puede no cubrir páginas sin cargar. La UI lo indica (contador de
   páginas pendientes); la búsqueda server-side completa es fuera de alcance
   de la Ola 3 (Q-OLA3-PAG-3).
7. **v1 congelado**: `GET /api/v1/expenses|incomes` conservan `limit` def 50
   máx 200 **sin cursor**. Cualquier ampliación v1 exige decisión del dueño
   + `SDD.md` §2 + spec (Q-OLA3-PAG-1).

### Decisiones pendientes del dueño (visibles, no silenciosas)

- **Q-OLA3-PAG-1**: ¿cursor también en v1 (`GET /api/v1/expenses|incomes`)?
  Sería cambio de contrato congelado ⇒ solo con decisión explícita.
- **Q-OLA3-PAG-2**: ¿`total` exacto en el envelope? (coste: `COUNT(*)` por
  carga; beneficio: «X de Y» en la UI). La spec lo deja fuera por defecto.
- **Q-OLA3-PAG-3**: ¿búsqueda/filtrado server-side sobre el historial
  completo? (hoy los filtros son del store). Fuera de alcance de la Ola 3.

### Límites conocidos (documentados, no se arreglan aquí)

| Límite | Consecuencia |
|---|---|
| Filtros del store sobre páginas sin cargar | un `q` puede no encontrar filas antiguas hasta cargarlas |
| Sin `total` (Q-OLA3-PAG-2) | la UI no puede mostrar «X de Y» exacto |
| Dedup por `id` en append | una fila editada entre páginas se ve con su versión vieja hasta recargar |

## 7. i18n y a11y

- Claves propuestas en `src/lib/finzen/i18n.ts` (es + en):
  `pagination.loadMore`, `pagination.loading`, `pagination.allLoaded`,
  `pagination.pendingPages`, `pagination.exportIncomplete`,
  `pagination.error`.
- **Accesibilidad**: «cargar más» es un `<button>` real (target ≥44 px) con
  `aria-label` i18n; la carga usa `aria-busy` en la lista y el feedback de
  «todo cargado» es `role="status"` (no color solo). Los errores de página
  son toast (acción del usuario), nunca pantalla completa (10-U3).
- Estados de carga con `Skeleton` (las filas que llegan); sin datos falsos:
  el contador de páginas pendientes refleja solo datos reales.

## 8. Verificación

| Qué | Dónde |
|---|---|
| Cursor: primera página, continuación, última, orden estable con empates de `occurredOn` | test BD temporal contra `listInternalTransactionsForUser` ampliado (patrón `tests/global-setup.ts`) |
| `invalid_cursor` (malformado) ⇒ 400 y 0 escrituras | test de ruta (mock de sesión, patrón `db-types.db.test.ts`) |
| Acumulación + dedup del store | test del store (helpers de `src/store/__tests__/`) |
| Contrato v1 intacto (`limit` def 50 máx 200, sin cursor) | `src/lib/services/__tests__/v1-endpoints.db.test.ts` + lock de códigos |
| Export avisa cuando hay páginas pendientes | test unitario de `src/lib/finzen/export.ts` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `list_transactions` (la capacidad — su contrato v1
**no cambia**; la paginación vive en la ruta interna + store),
`backup_restore` (el export/restore consume lo cargado).

**Specs relacionadas:**

- `docs/specs/api-v1.md` — Nota Ola 3: v1 congelada (Q-OLA3-PAG-1).
- `docs/specs/client-data-model.md` — el envelope de la ruta interna y el
  estado acumulado del store.
- Los filtros en URL (10-U4) viven en `src/lib/finzen/transaction-filters.ts`
  y en la convención 10 de `SDD.md` §5 — la paginación no los cambia.
- `SDD.md` §6.1 (Ola 3 — «Paginación real»).