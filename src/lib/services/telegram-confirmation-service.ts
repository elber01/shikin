import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import {
  parsePersistedDraftPayload,
} from '@/lib/services/telegram-draft-service';
import {
  ResolvedReferenceMissingError,
  recordExpenseForUser,
  recordIncomeForUser,
  type ApiTransactionErrorCode,
  type ApiTransactionShape,
  type RecordTransactionOptions,
  type RecordTransactionPayload,
} from '@/lib/services/transactions-service';
import type { DraftProposalData } from '@/lib/telegram/contracts';

/**
 * Servicio de CONFIRMACIÓN/CANCELACIÓN de borradores del piloto Telegram
 * (Incremento C6).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` — §3.4 (shape del servicio),
 * §4 (códigos in-band), §5 (la confirmación es la ÚNICA escritura), §6.2
 * (dedup/idempotencia), §6.4 (confirmación atómica en UNA transacción de
 * Prisma), §6.5 (executor compartido con opciones aditivas de C2).
 *
 * El webhook (C7) reclama el update del callback (dedup por `update_id`/
 * `callbackId`, `telegram-update-service.ts`) y llama aquí con la identidad
 * derivada del servidor (`userId` de la conexión activa + `connectionId`).
 * Este servicio NO habla con Telegram ni con el LLM: no envía mensajes, no
 * responde callbacks y no abre red — solo resuelve estado y escribe la única
 * `Transaction` vía el executor compartido.
 *
 * Reglas que este servicio garantiza:
 * - **Una transacción de Prisma (§6.4):** reclamo condicional → referencias
 *   re-leídas con el client de la tx → única `Transaction` → marcado final →
 *   commit. El resultado solo se devuelve DESPUÉS del commit; cualquier fallo
 *   (incluido el marcado final o la categoría nueva) lanza y revoca TODO:
 *   reclamo, categoría creada y asiento (§6.4.5 — cero escrituras parciales).
 * - **Reclamo condicional (§6.4.1):** `updateMany({ where: { id, userId,
 *   connectionId, status: 'pending', confirmBy > ahora, connection: {
 *   status: 'connected' } }, data: { status: 'confirming' } })`. `count === 0`
 *   ⇒ re-lectura para clasificar `draft_not_found` / `draft_expired` /
 *   `draft_already_used` / `telegram_not_linked` — cero escrituras en todo
 *   camino de error. Dos taps simultáneos producen EXACTAMENTE una
 *   `Transaction` (§6.2); el perdedor recibe `draft_already_used` o, si llega
 *   tras el commit, el resultado idempotente con el MISMO `transactionId`
 *   (conciliación por el draft persistido — sin crear otra fila jamás).
 * - **Executor compartido (§6.4.3/§6.5):** `recordExpenseForUser`/
 *   `recordIncomeForUser` con `{ client: tx, metadata: { tags: 'telegram',
 *   importSource: 'telegram' }, resolved }`. `resolved.categoryId` solo para
 *   `category.mode === 'existing'`; para `create` se pasa el nombre validado
 *   en el payload y la categoría nace DENTRO de la tx (fuzzy match +
 *   autocreación del executor). Una referencia desaparecida entre preview y
 *   confirmación lanza `ResolvedReferenceMissingError` (C2) ⇒ rollback
 *   completo ⇒ in-band `account_not_found` / `category_not_found` (§4).
 * - **Marcado final (§6.4.4):** draft → `confirmed` + `confirmedAt` +
 *   `transactionId` (unique ⇒ 1:1) y el update ASOCIADO AL DRAFT (su origen)
 *   → `processed` con `updateMany` condicional (nunca degrada un estado
 *   final). El lease del CALLBACK es del webhook (C7) — aquí no se toca.
 * - **Cancelación idempotente y atómica:** un único `updateMany` condicional
 *   `pending → cancelled` (sin filtro de ventana: cancelar tarde sigue
 *   comunicando «no quiero esto»). JAMÁS toca `Transaction`. Repetirla — o
 *   llegar tras el commit de una confirmación — devuelve un resultado
 *   idempotente (`already_cancelled`) o `draft_already_used`, sin reescribir.
 * - **Resultado indeterminado sin reintento ciego:** una excepción desconocida
 *   deja el outcome del commit sin demostrar ⇒ se concilia con EVIDENCIA
 *   (re-lectura del draft persistido): `confirmed` + `transactionId` ⇒ éxito
 *   idempotente con el mismo id; sin evidencia de éxito ⇒ `internal_error`
 *   (saneado); evidencia ilegible ⇒ `confirmation_unknown`. Ningún camino
 *   reintenta la escritura por su cuenta.
 * - **Códigos §4 verbatim + dos códigos INTERNOS:** `draft_dependency_missing`
 *   (el draft referencia datos inservibles: payload corrupto, update ausente o
 *   transacción ya no disponible) y `confirmation_unknown` (outcome sin
 *   evidencia) NO están en §4 — son del contrato interno del servicio y C7 los
 *   proyecta a un mensaje in-band seguro, igual que `update_not_found` en C5.
 * - **Sin PII ni secretos en logs:** este módulo no escribe en consola; los
 *   resultados llevan códigos snake_case y shapes estructurados — jamás
 *   chatIds, tokens, textos crudos del usuario ni metadatos de filas ajenas.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Contratos del servicio
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Códigos de fallo del servicio. Los de §4 viajan verbatim;
 * `draft_dependency_missing` y `confirmation_unknown` son INTERNOS (C7 los
 * proyecta a un texto in-band seguro, nunca verbatim al usuario).
 */
export type TelegramConfirmationFailureCode =
  // §4 — borradores
  | 'draft_not_found'
  | 'draft_expired'
  | 'draft_already_used'
  // §4 — conexión del chat ya no activa (revocada entre preview y callback)
  | 'telegram_not_linked'
  // §4 — mapeo de `ResolvedReferenceMissingError` (C2) y del executor
  | 'account_not_found'
  | 'category_not_found'
  | 'invalid_amount'
  | 'invalid_date'
  // Internos — jamás verbatim al usuario (C7 proyecta)
  | 'draft_dependency_missing'
  | 'confirmation_unknown'
  // §4 — excepción no esperada, saneada
  | 'internal_error';

/** Mensajes estáticos y saneados (sin ids, sin contenido del usuario). */
const FAILURE_MESSAGES: Record<TelegramConfirmationFailureCode, string> = {
  draft_not_found: 'Draft not found or not owned by this connection',
  draft_expired: 'The draft confirmation window has expired',
  draft_already_used: 'The draft has already been used',
  telegram_not_linked: 'The Telegram chat is no longer linked',
  account_not_found:
    'The account referenced by the draft no longer exists or is not available for this user',
  category_not_found:
    'The category referenced by the draft no longer exists or is not available for this user',
  invalid_amount: 'The draft amount is no longer valid',
  invalid_date: 'The draft date is no longer valid',
  draft_dependency_missing: 'The draft references data that is no longer available',
  confirmation_unknown:
    'The confirmation outcome could not be determined; nothing was retried',
  internal_error: 'Unexpected error while processing the draft',
};

/** Entrada común de confirmación/cancelación — identidad SIEMPRE del servidor. */
export interface TelegramDraftActionInput {
  /** Del reclamo del update (conexión activa) — jamás del texto o el callback. */
  userId: string;
  /** Conexión activa que posee el draft (scope obligatorio). */
  connectionId: string;
  /** `callback_data: draft:<id>` / `draft:cancel:<id>` (§3.3). */
  draftId: string;
}

export type ConfirmTelegramDraftResult =
  | {
      ok: true;
      outcome: 'confirmed';
      transactionId: string;
      /** El MISMO shape público del executor de v1 (§3.4). */
      transaction: ApiTransactionShape;
    }
  | {
      ok: true;
      outcome: 'already_confirmed';
      /** El MISMO transactionId del commit conciliado — sin fila nueva. */
      transactionId: string;
      transaction: ApiTransactionShape;
    }
  | { ok: false; code: TelegramConfirmationFailureCode; message: string };

export type CancelTelegramDraftResult =
  | { ok: true; outcome: 'cancelled' }
  | { ok: true; outcome: 'already_cancelled' }
  | { ok: false; code: TelegramConfirmationFailureCode; message: string };

/** Inyectables (los tests SIEMPRE inyectan el reloj cuando importa). */
export interface TelegramConfirmationServiceDeps {
  /** Reloj en epoch-ms; default `Date.now`. */
  now?: () => number;
}

/**
 * Excepción INTERNA del camino de confirmación: aborta la transacción
 * interactiva (rollback completo) y el wrapper público la traduce a
 * `{ ok: false, code }`. Jamás contiene datos de filas ni del usuario.
 */
class TelegramConfirmationAbort extends Error {
  readonly code: TelegramConfirmationFailureCode;

  constructor(code: TelegramConfirmationFailureCode) {
    super(`telegram confirmation aborted: ${code}`);
    this.name = 'TelegramConfirmationAbort';
    this.code = code;
  }
}

function failure(code: TelegramConfirmationFailureCode): {
  ok: false;
  code: TelegramConfirmationFailureCode;
  message: string;
} {
  return { ok: false, code, message: FAILURE_MESSAGES[code] };
}

/** El executor con `resolved` solo puede fallar por payload o por referencia. */
function abortCodeFromExecutor(code: ApiTransactionErrorCode): TelegramConfirmationFailureCode {
  switch (code) {
    case 'invalid_amount':
      return 'invalid_amount';
    case 'invalid_date':
      return 'invalid_date';
    case 'account_not_found':
      return 'account_not_found';
    // `no_account`/`not_found` son inalcanzables con `resolved` (la cuenta
    // llega por id y la validación de la referencia es la excepción C2).
    default:
      return 'internal_error';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Proyección del asiento persistido (conciliación idempotente, §3.4)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Proyecta la `Transaction` YA confirmada al shape público del executor (el
 * mismo que habría devuelto la confirmación fresca). Read-only y scoped por
 * `userId`. `merchant` no se persiste por separado (el executor lo fusiona en
 * `description`) ⇒ `null` — jamás se inventa. La cuenta real es el lado NO
 * virtual de la doble entrada según el tipo del asiento.
 */
async function projectConfirmedTransaction(
  client: Prisma.TransactionClient,
  userId: string,
  transactionId: string
): Promise<ApiTransactionShape | null> {
  const row = await client.transaction.findFirst({
    where: { id: transactionId, userId },
    select: {
      id: true,
      type: true,
      amount: true,
      currency: true,
      fromAccountId: true,
      toAccountId: true,
      description: true,
      occurredOn: true,
      category: { select: { name: true, nameEs: true } },
    },
  });
  if (!row) return null;

  const realAccountId = row.type === 'income' ? row.toAccountId : row.fromAccountId;
  const account = await client.account.findFirst({
    where: { id: realAccountId, userId },
    select: { id: true, name: true, currency: true },
  });

  return {
    id: row.id,
    amount: row.amount,
    currency: row.currency,
    category: row.category ? row.category.nameEs || row.category.name : null,
    merchant: null,
    description: row.description,
    date: row.occurredOn.toISOString().split('T')[0],
    account: account ? { id: account.id, name: account.name, currency: account.currency } : null,
    account_source: 'account_id',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Clasificación de un reclamo perdido (§6.4.1 — cero escrituras)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Re-lectura para clasificar por qué el reclamo condicional no pudo marcar
 * `confirming`. NO escribe nada: solo lee y devuelve el código §4 — o el
 * resultado idempotente cuando el draft ya está confirmado (conciliación: el
 * callback perdedor, o un reintento tras un commit, ve el MISMO
 * `transactionId` sin crear fila nueva).
 */
async function classifyUnclaimedDraft(
  tx: Prisma.TransactionClient,
  input: TelegramDraftActionInput,
  nowDate: Date
): Promise<ConfirmTelegramDraftResult> {
  const fresh = await tx.telegramDraft.findFirst({
    where: { id: input.draftId, userId: input.userId, connectionId: input.connectionId },
    select: { id: true, status: true, transactionId: true, confirmBy: true },
  });
  if (!fresh) {
    return failure('draft_not_found');
  }

  // Ya confirmado: conciliación idempotente — el mismo asiento, sin escribir.
  if (fresh.status === 'confirmed') {
    if (fresh.transactionId) {
      const transaction = await projectConfirmedTransaction(tx, input.userId, fresh.transactionId);
      if (transaction) {
        return {
          ok: true,
          outcome: 'already_confirmed',
          transactionId: fresh.transactionId,
          transaction,
        };
      }
    }
    // `confirmed` sin transacción disponible: la referencia 1:1 ya no existe.
    return failure('draft_dependency_missing');
  }

  // `confirming` (otra confirmación en curso), `cancelled`, `expired` o
  // `failed`: el draft ya se usó o es inservible — estado seguro, sin
  // escritura y sin reintento (§6.2: el perdedor recibe `draft_already_used`).
  if (fresh.status !== 'pending') {
    return failure('draft_already_used');
  }

  // Aún `pending`: el reclamo falló por la conexión o por la ventana.
  const connection = await tx.telegramConnection.findFirst({
    where: { id: input.connectionId, userId: input.userId, status: 'connected' },
    select: { id: true },
  });
  if (!connection) {
    return failure('telegram_not_linked');
  }
  if (fresh.confirmBy.getTime() <= nowDate.getTime()) {
    return failure('draft_expired');
  }
  // Estado nominalmente reclamable cuyo reclamo falló: paradoja de carrera —
  // se responde con el código de carrera de §4 sin reintentar la escritura.
  return failure('draft_already_used');
}

// ─────────────────────────────────────────────────────────────────────────────
// Cuerpo de la confirmación DENTRO de la transacción (§6.4)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cuerpo transaccional de la confirmación (§6.4): TODO usa el client de la
 * transacción — nada escapa al `db` global. Resuelve o LANZA
 * (`TelegramConfirmationAbort`, `ResolvedReferenceMissingError` u otra
 * excepción): lanzar revoca TODO el asiento, la categoría nueva y el reclamo.
 * Exportado como costura interna para los tests de rollback (y reutilizable
 * por C7 si algún día compone confirmaciones dentro de su propia tx); el
 * webhook usa `confirmTelegramDraft`.
 */
export async function confirmTelegramDraftInTx(
  tx: Prisma.TransactionClient,
  input: TelegramDraftActionInput,
  deps: TelegramConfirmationServiceDeps = {}
): Promise<ConfirmTelegramDraftResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowDate = new Date(nowMs);
  const { userId, connectionId, draftId } = input;

  // 1. Reclamo condicional (§6.4.1): pending + ventana viva + conexión activa.
  //    El filtro de relación deja la carrera con la revocación determinista:
  //    si la conexión ya no está activa, el reclamo falla sin escribir.
  const claim = await tx.telegramDraft.updateMany({
    where: {
      id: draftId,
      userId,
      connectionId,
      status: 'pending',
      confirmBy: { gt: nowDate },
      connection: { status: 'connected' },
    },
    data: { status: 'confirming' },
  });

  if (claim.count === 0) {
    // Cero escrituras: se clasifica leyendo, jamás reintentando.
    return classifyUnclaimedDraft(tx, input, nowDate);
  }

  // 2. Lectura del draft YA reclamado (scope defensivo idéntico al reclamo).
  const draft = await tx.telegramDraft.findFirst({
    where: { id: draftId, userId, connectionId },
    select: {
      id: true,
      payload: true,
      updateId: true,
      update: { select: { id: true } },
    },
  });
  if (!draft || !draft.update) {
    throw new TelegramConfirmationAbort('draft_dependency_missing');
  }

  // 3. Payload canónico re-validado con el MISMO schema del preview (§3.3).
  const parsed: DraftProposalData | null = parsePersistedDraftPayload(draft.payload);
  if (!parsed) {
    throw new TelegramConfirmationAbort('draft_dependency_missing');
  }

  // 4. Única Transaction vía el executor compartido (§6.4.3/§6.5) — doble
  //    entrada real ↔ `x_<categoryId>` con metadata Telegram. `existing` viaja
  //    como referencia plana re-leída estrictamente con el client; `create`
  //    viaja como nombre validado y la categoría nace DENTRO de esta tx.
  const options: RecordTransactionOptions = {
    client: tx,
    metadata: { tags: 'telegram', importSource: 'telegram' },
    resolved: {
      accountId: parsed.accountId,
      ...(parsed.category.mode === 'existing' ? { categoryId: parsed.category.categoryId } : {}),
    },
  };
  const payload: RecordTransactionPayload = {
    amount: parsed.amount,
    currency: parsed.currency,
    ...(parsed.category.mode === 'create' ? { category: parsed.category.name } : {}),
    description: parsed.description,
    date: parsed.occurredOn,
  };

  const recordResult =
    parsed.direction === 'expense'
      ? await recordExpenseForUser(userId, payload, options)
      : await recordIncomeForUser(userId, payload, options);

  if (!recordResult.ok) {
    throw new TelegramConfirmationAbort(abortCodeFromExecutor(recordResult.code));
  }

  // 5. Marcado final (§6.4.4): draft → confirmed + transactionId (unique ⇒
  //    1:1) y el update ASOCIADO AL DRAFT → processed (updateMany condicional:
  //    solo finaliza un lease `received`, jamás reescribe un estado final).
  //    El lease del CALLBACK es del webhook (C7).
  await tx.telegramDraft.update({
    where: { id: draft.id },
    data: { status: 'confirmed', confirmedAt: nowDate, transactionId: recordResult.id },
  });
  await tx.telegramUpdate.updateMany({
    where: { id: draft.updateId, connectionId, status: 'received' },
    data: { status: 'processed' },
  });

  // 6. Resultado devuelto DESPUÉS del commit (Prisma commit al resolver).
  return {
    ok: true,
    outcome: 'confirmed',
    transactionId: recordResult.id,
    transaction: recordResult.transaction,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Evidencia tras una excepción desconocida (sin reintento ciego)
// ─────────────────────────────────────────────────────────────────────────────

type CommitEvidence =
  | { kind: 'confirmed'; result: ConfirmTelegramDraftResult }
  | { kind: 'not_confirmed' }
  | { kind: 'unreadable' };

/**
 * Concilia el resultado de un commit indeterminado con EVIDENCIA del draft
 * persistido (read-only, scope del usuario). `confirmed` + `transactionId`
 * ⇒ el commit ganó: éxito idempotente con el MISMO id, sin fila nueva. Draft
 * legible sin evidencia de éxito ⇒ `not_confirmed` (el rollback pasó).
 * Cualquier fallo de lectura ⇒ `unreadable` (⇒ `confirmation_unknown`).
 */
async function readCommitEvidence(
  input: TelegramDraftActionInput
): Promise<CommitEvidence> {
  try {
    const fresh = await db.telegramDraft.findFirst({
      where: { id: input.draftId, userId: input.userId, connectionId: input.connectionId },
      select: { id: true, status: true, transactionId: true },
    });
    if (!fresh) return { kind: 'not_confirmed' };
    if (fresh.status === 'confirmed' && fresh.transactionId) {
      const transaction = await projectConfirmedTransaction(db, input.userId, fresh.transactionId);
      if (transaction) {
        return {
          kind: 'confirmed',
          result: {
            ok: true,
            outcome: 'already_confirmed',
            transactionId: fresh.transactionId,
            transaction,
          },
        };
      }
    }
    return { kind: 'not_confirmed' };
  } catch {
    return { kind: 'unreadable' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Confirmación pública (§3.4) — resultado solo tras commit
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Confirma un borrador (§3.4/§6.4) en UNA transacción de Prisma. El resultado
 * se devuelve solo tras el commit; todo fallo revoca completo y devuelve
 * `{ ok: false, code, message }` con cero escrituras. Jamás llama a Telegram
 * ni al LLM.
 */
export async function confirmTelegramDraft(
  input: TelegramDraftActionInput,
  deps: TelegramConfirmationServiceDeps = {}
): Promise<ConfirmTelegramDraftResult> {
  if (typeof input.draftId !== 'string' || input.draftId.length === 0) {
    return failure('draft_not_found');
  }

  try {
    return await db.$transaction((tx) => confirmTelegramDraftInTx(tx, input, deps));
  } catch (error) {
    // Abortos determinados: rollback completo ya ejecutado por Prisma.
    if (error instanceof TelegramConfirmationAbort) {
      return failure(error.code);
    }
    // Referencia desaparecida entre preview y escritura (C2) — §4 in-band.
    if (error instanceof ResolvedReferenceMissingError) {
      return failure(error.reference === 'account' ? 'account_not_found' : 'category_not_found');
    }
    // Excepción desconocida: el outcome del commit NO está demostrado — se
    // concilia con evidencia; jamás se reintenta la escritura por su cuenta.
    const evidence = await readCommitEvidence(input);
    if (evidence.kind === 'confirmed') return evidence.result;
    if (evidence.kind === 'unreadable') return failure('confirmation_unknown');
    return failure('internal_error');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Cancelación (§3.3/§6.2) — idempotente, atómica, sin tocar Transaction
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cancela un borrador pendiente (§3.3 botón Cancelar / §3.5). UN solo
 * `updateMany` condicional `pending → cancelled`: atómico por construcción,
 * idempotente y SIN ventana (cancelar tarde sigue siendo «no lo quiero»).
 * JAMÁS crea ni toca `Transaction`. Llamadas posteriores devuelven el
 * resultado idempotente `already_cancelled`; sobre un draft ya usado
 * (confirmado, en curso, expirado o fallido) devuelven `draft_already_used`
 * sin reescribir nada.
 */
export async function cancelTelegramDraft(
  input: TelegramDraftActionInput
): Promise<CancelTelegramDraftResult> {
  if (typeof input.draftId !== 'string' || input.draftId.length === 0) {
    return failure('draft_not_found');
  }

  const claim = await db.telegramDraft.updateMany({
    where: {
      id: input.draftId,
      userId: input.userId,
      connectionId: input.connectionId,
      status: 'pending',
    },
    data: { status: 'cancelled' },
  });
  if (claim.count === 1) {
    return { ok: true, outcome: 'cancelled' };
  }

  // Clasificación read-only (cero escrituras): ya cancelada ⇒ idempotente;
  // cualquier otro estado terminal/en-curso ⇒ ya usada.
  const fresh = await db.telegramDraft.findFirst({
    where: { id: input.draftId, userId: input.userId, connectionId: input.connectionId },
    select: { id: true, status: true },
  });
  if (!fresh) {
    return failure('draft_not_found');
  }
  if (fresh.status === 'cancelled') {
    return { ok: true, outcome: 'already_cancelled' };
  }
  return failure('draft_already_used');
}
