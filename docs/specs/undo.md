# Spec — Undo (deshacer una eliminación)

> Documentación canónica del **undo** de Shikin: qué se puede deshacer, cómo
> se demuestra que la eliminación fue real (recibo HMAC), qué se restaura y
> qué se rechaza.
> Índice: `SDD.md` §8.1 · Catálogo: `skills.md` §6 (`destructive_undo`).

- **Estado:** `vigente`
- **Skills:** `destructive_undo`
- **Rutas:** `src/app/api/undo/route.ts`, `src/app/api/undo/import-batch-receipt/route.ts`, `src/app/api/transactions/[id]/route.ts` (DELETE), `src/app/api/accounts/[id]/route.ts` (DELETE), `src/app/api/categories/[id]/route.ts` (DELETE), `src/app/api/budgets/[budgetId]/items/[itemId]/route.ts` (DELETE)
- **Servicio:** `src/lib/services/undo-service.ts`, `src/lib/services/undo-receipt.ts`
- **Última actualización:** `2026-12-26` (Ola 3 · F2: `BudgetItemUndoSnapshot` gana `currency` — ver §2)

## 1. Objetivo

Un borrado en la UI es **destructivo**: si el usuario borra la transacción
equivocada, el daño es irreversible (no hay papelera). El undo devuelve esa
seguridad: durante **10 segundos** aparece un toast con "Deshacer" que
restaura la fila **con su id original**.

El problema de seguridad es que el snapshot **viaja desde el cliente**: un
cliente malicioso podría fabricate un snapshot para insertar filas ajenas. La
solución de Shikin es el **recibo firmado**: el servidor firma el snapshot en
el momento del DELETE y `POST /api/undo` **valida esa firma antes de
escribir**. Sin recibo válido no hay restauración.

Este spec fija: qué tipos de borrado se pueden deshacer, el formato del
recibo, las reglas de propiedad, la idempotencia, el undo de importación
masiva (todo o nada) y los **límites** (una sola pila, solo memoria).

## 2. Contrato de entrada

### `POST /api/undo`

- **Auth**: sesión de NextAuth (`getServerSession(authOptions)`). Sin sesión →
  `401 unauthorized`. El `userId` sale **siempre** de la sesión, nunca del
  snapshot.
- **Body**: un `UndoCommand`:

```ts
type UndoCommand =
  | { kind: 'transaction';  snapshot: TransactionUndoSnapshot;  receipt: string }
  | { kind: 'account';      snapshot: AccountUndoSnapshot;      receipt: string }
  | { kind: 'category';     snapshot: CategoryUndoSnapshot;     receipt: string }
  | { kind: 'budget_item';  snapshot: BudgetItemUndoSnapshot;  receipt: string }
  | { kind: 'import_batch'; snapshot: ImportBatchUndoSnapshot;  receipt: string };
```

- **Content-Type**: JSON. Body no parseable → `400 invalid_undo_payload`.

### Los snapshots

Los snapshots están **DERIVADOS** de los DTOs (`src/types/db.ts`) con
`Pick<Dto, …>` sobre exactamente los campos que se conservan:

| Snapshot | Campos |
|---|---|
| `TransactionUndoSnapshot` | `id, type, amount, currency, fromAccountId, toAccountId, categoryId, description, occurredOn, tags, importSource, createdAt, updatedAt` |
| `AccountUndoSnapshot` | `id, name, accountType, subType, currency, currentBalance, institution, lastFour` |
| `CategoryUndoSnapshot` | `id, name, nameEs, nameEn, icon, color, direction, isSystem, sortOrder` |
| `BudgetItemUndoSnapshot` | `id, budgetId, categoryId, plannedAmount, currency, alertThresholdPct` |
| `ImportBatchUndoSnapshot` | `{ batchId, transactions: [{ id, updatedAt, tags, importSource: 'csv'\|'bank' }] }` |

Derivar el snapshot del DTO garantiza que **el hash del recibo no cambia**
(los mismos nombres de campo ⇒ el mismo `stableStringify` ⇒ la misma firma)
y que el snapshot queda atado al schema: si el schema cambia, el snapshot
cambia con él.

⚠️ **Excepción documentada (Ola 3 · F2, 26-dic-2026):**
`BudgetItemUndoSnapshot` ganó `currency` ⇒ el hash del recibo de partida
**cambia de shape**. Los recibos de partida emitidos antes de ese deploy
(5 campos) ya no verifiquen contra el snapshot parseado (6 campos — el
parser aplica el fallback canónico `'USD'` a un `currency` ausente) y fallan
con `invalid_undo_payload` **sin ninguna escritura**. Aceptable por diseño:
la ventana de undo es de **10 segundos** (`UNDO_WINDOW_MS`), así que solo se
pierden restauraciones en vuelo justo en el instante del deploy. Los
demás kinds (`transaction`, `account`, `category`, `import_batch`) conservan
su shape intacto.

### `POST /api/undo/import-batch-receipt`

- Auth por sesión. Body: `{ snapshot: ImportBatchUndoSnapshot }`.
- Emite el recibo **después** de comprobar que las filas existen, pertenecen al
  usuario y conservan sus metadatos de importación (`updatedAt`, `tags`,
  `importSource`) y que los `tags` contienen el `batchId`.

### El recibo HMAC

```
<receipt> = base64url(JSON) + "." + base64url(HMAC-SHA256)
```

- **Clave**: `HMAC-SHA256(NEXTAUTH_SECRET, "shikin:undo:v1")` — la clave se
  deriva con un **contexto de dominio** (`RECEIPT_DOMAIN`), de modo que la
  misma firma no vale para otro propósito.
- **Payload**: `{ u: userId, k: kind, i: id, h: sha256(stableStringify(snapshot)) }`
  — liga **usuario**, **tipo**, **id** y **hash canónico** del snapshot.
- `stableStringify` ordena las claves recursivamente y descarta `undefined` ⇒
  el hash no depende del orden de las claves.
- La comparación de la firma usa `timingSafeEqual`.
- Sin `NEXTAUTH_SECRET` ⇒ el servicio **falla rápido** (nunca emite un recibo
  débil).

## 3. Contrato de salida

### Éxito — 200

```json
{ "success": true, "kind": "transaction", "outcome": "restored", "restoredId": "…" }
```

| `kind` | `outcome` | Campos extra |
|---|---|---|
| `transaction` · `account` · `category` · `budget_item` | `restored` \| `already_restored` | `restoredId` |
| `import_batch` | `removed` \| `already_removed` | `deletedCount`, `skippedCount` |

- `already_restored` / `already_removed` ⇒ la fila ya estaba (idempotencia).
- `restoredId` es el **id original** de la fila.

### Error — `{ success: false, error: "<snake_case>", message }`

El `message` es técnico y en inglés. Campos extra opcionales:
`changedCount` (conflictos de lote) y `dependency` (id de la dependencia que
falta).

### El DELETE que emite el recibo

Los DELETE internos devuelven el snapshot y el recibo para que el cliente los
guarde:

```json
{ "success": true, "deleted": { …snapshot… }, "undoReceipt": "…" }
```

## 4. Errores

| Código | Status | Cuándo |
|---|---|---|
| `unauthorized` | 401 | sin sesión válida |
| `invalid_undo_payload` | 400 | body no parseable, `kind` desconocido, snapshot mal formado, **recibo inválido o que no corresponde al snapshot**, lote vacío, lote con ids duplicados, lote que no pertenece al usuario |
| `not_found` | 404 | el snapshot no describe una fila restaurable (reservado) |
| `invalid_transaction` | 422 | el snapshot de transacción no cumple la convención real ↔ virtual, o `x_undefined` |
| `invalid_account` | 422 | snapshot de cuenta mal formado (id vacío, `accountType` desconocido, moneda inválida, id virtual `x_…`) |
| `invalid_category` | 422 | snapshot de categoría mal formado (`isSystem !== false`, dirección desconocida, etc.) |
| `invalid_budget_item` | 422 | snapshot de partida mal formado (umbral fuera de 1..100, monto negativo) |
| `undo_batch_too_large` | 422 | el lote supera `UNDO_MAX_BATCH` (500 filas) |
| `undo_conflict` | 409 | el id ya existe con **contenido distinto** |
| `undo_dependency_missing` | 409 | falta una dependencia (cuenta real, categoría o presupuesto) ⇒ **0 escrituras** |
| `undo_batch_conflict` | 409 | alguna fila del lote cambió tras la importación ⇒ **todo el lote se aborta** |
| `undo_failed` | 500 | fallo inesperado al restaurar (se registra con `reportError`, sin datos personales) |

Todos los caminos de error del undo hacen **0 escrituras** (verificado por los
tests con un fake de BD que cuenta las escrituras).

## 5. Doble entrada y efecto en el patrimonio

- Restaurar una transacción **reintroduce** el asiento: una cuenta real vuelve
  a tener el saldo que tenía antes ⇒ el patrimonio del usuario recupera el
  valor que tenía antes del borrado.
- El servicio **valida la convención** antes de escribir: un gasto debe apuntar
  a `x_<categoryId>` y un ingreso debe **originar** en `x_<categoryId>`; si no,
  `invalid_transaction` y **0 escrituras**.
- Las cuentas virtuales `x_<categoryId>` **nunca** se materializan como filas
  de `Account` al restaurar.
- Una **transferencia** o un **ajuste** deben tener **ambos** extremos en
  cuentas reales ⇒ si alguno empieza por `x_`, `invalid_transaction`.
- Las cuentas y las categorías restauradas **no** tienen efecto directo en el
  patrimonio hasta que el usuario registre movimientos contra ellas; una
  categoría es un eje de clasificación, no un asiento.

## 6. Reglas de dominio

1. **El snapshot vive SOLO en memoria**: nunca en `localStorage` ni
   `sessionStorage` (son descripciones y nombres financieros). Recargar,
   cerrar la pestaña o cerrar sesión **descarta** el undo.
2. **Un solo undo pendiente, no una pila**: una eliminación nueva lo reemplaza
   y **descarta el toast anterior** (`toast.dismiss`).
3. **La ventana es de 10 segundos** (`UNDO_WINDOW_MS = 10_000`).
4. **El recibo se valida ANTES de cualquier lectura o escritura** de
   restauración: un snapshot fabricado o alterado no puede crear filas.
5. **El `userId` sale siempre de la sesión**: el snapshot nunca decide a qué
   usuario pertenece la fila restaurada.
6. **Ownership estricto de categorías**: una categoría solo es restaurable si
   es del usuario de la sesión **o** es del sistema global
   (`userId: null` **y** `isSystem: true`). `isSystem: true` con `userId` de
   otra persona **no** autoriza. Un snapshot de categoría con
   `isSystem !== false` se rechaza.
7. **Se preservan el id y los campos de negocio**: la restauración no fabrica
   ids nuevos ni recalcula `createdAt`/`updatedAt`.
8. **Idempotencia**: si la fila ya existe **con el mismo contenido**, el undo
   responde `already_restored` (no es un error). Si existe **con contenido
   distinto**, `undo_conflict`.
9. **Importación masiva = todo o nada**: si una fila del lote cambió, se
   aborta el lote entero (`undo_batch_conflict`, `changedCount`) y **no se
   borra ninguna fila**. La comprobación y el borrado ocurren en una única
   transacción de BD.
10. **Cota de lote**: `UNDO_MAX_BATCH = 500` filas.
11. **Si falta una dependencia** ⇒ `409 undo_dependency_missing` con
    `dependency`, **sin escritura parcial**.
12. **El undo NO toca `/api/v1/*`**: un DELETE por API es físico y no genera
    recibo (el undo es una capacidad de la UI interna).
13. **Logging saneado**: solo tipo, digest y stack. **Nunca** emails,
    descripciones, nombres de cuenta, API keys, headers ni snapshots.

## 7. i18n y a11y

- El feedback del undo es un **toast** de Sonner (región `aria-live="polite"`),
  nunca una pantalla completa: los errores de acciones del usuario son toasts
  (ver `AGENTS.md` §5).
- Claves i18n (es + en) en `src/lib/finzen/i18n.ts`:
  - `undo.action` (etiqueta del botón "Deshacer"),
  - `undo.windowHint` (descripción del toast: "Tienes 10 segundos…"),
  - `undo.deleted.transaction` / `.account` / `.category` / `.budgetItem` /
    `.importBatch` (mensaje de éxito de cada tipo),
  - `undo.restored`, `undo.expired`, `undo.syncFailed`,
  - `undo.error.<code>` — **una clave por código de error**, para que el
    cliente muestre la **causa real traducida** y nunca el `message` crudo del
    servidor.
- El cliente traduce por el **código** (`UNDO_ERROR_MESSAGES`), no por el
  texto del servidor (`src/hooks/use-undo.ts`).
- Si el servidor restauró la fila pero el cliente **no** pudo refrescar, el
  comando queda **re-armado** (idempotente) y se muestra `undo.syncFailed`
  con un botón de reintento.
- El toast de error **descarta** el toast de éxito previo y conserva la
  acción "Deshacer" ⇒ el usuario puede reintentar.

## 8. Verificación

| Qué | Dónde |
|---|---|
| Recibo HMAC: firma, verificación, payload alterado, clave derivada del dominio | `src/lib/services/__tests__/undo-receipt.test.ts` (con secreto **fijado** en el test) |
| Servicio de undo: idempotencia, conflicto, dependencia ausente, **0 escrituras** en los caminos de error | `src/lib/services/__tests__/undo-service.test.ts` |
| Restauración con id original y preservación de campos | `src/lib/services/__tests__/undo-service.test.ts` |
| Lote importado: todo o nada, `undo_batch_conflict`, `changedCount` | `src/lib/services/__tests__/undo-service.test.ts` |
| Los DELETE emiten recibo y snapshot | `src/lib/services/__tests__/services.db.test.ts`, `src/lib/services/__tests__/budgets-service.db.test.ts` |
| Barrera de calidad | `bun run verify` |

## 9. Skills y specs relacionadas

**Skills relacionadas:** `destructive_undo` (la capacidad completa),
`delete_transaction` y `delete_account` (los DELETE que **emiten** el recibo
— pero **no** generan undo desde la API v1).

**Specs relacionadas:**

- `docs/specs/services.md` — `undo-service.ts` como servicio con BD.
- `docs/specs/double-entry.md` — la validación de la convención al restaurar.
- `docs/specs/accounts-categories.md` — los DELETE de cuenta y categoría que
  emiten recibo.
- `docs/specs/budgets.md` — el DELETE de partida de presupuesto.
- `docs/specs/api-v1.md` — por qué v1 **no** tiene undo.
