/**
 * Servicio de transacciones recurrentes (Ola 3 · F6 — spec
 * `docs/specs/recurring.md`).
 *
 * Tres responsabilidades (convención 12 — la lógica vive AQUÍ, los handlers de
 * `src/app/api/recurring/**` son adaptadores delgados):
 *
 * 1. **CRUD** de reglas (`list`/`create`/`update`/`delete`) con scoping por
 *    `userId` (Incremento B) y validación de referencias ANTES de escribir
 *    (0 escrituras en los caminos de error).
 * 2. **Motor perezoso** (`runDueRecurringForUser`): materializa los
 *    vencimientos `nextRunAt <= now` de las reglas `active`. No hay cron en
 *    serverless: el motor corre al cargar datos (store) y bajo demanda
 *    explícita (`POST /api/recurring/run-due`).
 * 3. **Idempotencia** por `@@unique([ruleId, scheduledFor])`: el reclamo del
 *    run ocurre DENTRO de la transacción interactiva que materializa el
 *    asiento, de modo que reintentos, dobles cargas y dos lambdas
 *    concurrentes nunca duplican un vencimiento (patrón dedup del piloto
 *    Telegram, `docs/specs/telegram-agent.md` §6).
 *
 * **El executor manda** (spec §6 regla 1): cada vencimiento materializado es
 * exactamente UNA `Transaction` escrita por el executor compartido de
 * `transactions-service.ts` (`recordTransactionForUser` para expense/income,
 * `recordTransferForUser` —aditivo— para transfer). Las recurrencias NUNCA
 * escriben `Transaction` por su cuenta: la doble entrada real ↔ `x_<categoryId>`
 * y el stamp `fxRateUsd` los garantiza el executor.
 *
 * **Borrar una regla NO borra transacciones** (spec §6 regla 7): los asientos
 * ya son realidad contable; el cascade borra solo los `RecurringRun`
 * (historial de ejecuciones). El undo de una transacción recurrente es el undo
 * normal de una transacción (10-U3).
 */

import { Prisma, type RecurringRule } from '@prisma/client';
import { db } from '@/lib/db';
import { isCurrencyCode, type CurrencyCode } from '@/lib/finzen/domain';
import {
  DEFAULT_CATCH_UP_CAP,
  dateKeyToUtcNoon,
  dueDates,
  hasMoreDueDates,
  isRecurrenceFrequency,
  isRecurrenceStatus,
  isRecurringType,
  isValidDateKey,
  nextOccurrence,
  occurrenceOnOrAfter,
  utcDateKey,
  type RecurrenceFrequency,
  type RecurringType,
} from '@/lib/finzen/recurring';
import {
  findAvailableCategoryForUser,
  findRealAccountForUser,
} from '@/lib/services/reference-ownership';
import {
  ResolvedReferenceMissingError,
  recordTransactionForUser,
  recordTransferForUser,
} from '@/lib/services/transactions-service';
import type {
  RecurringRuleDto,
  RecurringRuleInput,
  RecurringRulePatch,
} from '@/types/db';

// ─────────────────────────────────────────────────────────────────────────────
// Códigos de error (snake_case; ruta interna — NO es contrato v1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Códigos del servicio de recurrencias. Siguen la spec §4 (granulares) +
 * `invalid_payload` (estructural: nombre ausente / estado inválido), mismo
 * código ya usado por `createInternalTransactionForUser`. La ruta los traduce
 * a status + `{ success: false, error, message }`.
 */
export type RecurringErrorCode =
  | 'not_found'
  | 'invalid_payload'
  | 'invalid_amount'
  | 'invalid_currency'
  | 'invalid_type'
  | 'invalid_frequency'
  | 'invalid_date'
  | 'invalid_category'
  | 'account_not_found';

export type RecurringServiceFailure = {
  ok: false;
  code: RecurringErrorCode;
  message: string;
};

export type MutateRecurringResult =
  | { ok: true; rule: RecurringRuleDto }
  | RecurringServiceFailure;

export type DeleteRecurringResult =
  | { ok: true; id: string }
  | RecurringServiceFailure;

// ─────────────────────────────────────────────────────────────────────────────
// Proyección fila → DTO (Date → ISO; moneda con fallback canónico)
// ─────────────────────────────────────────────────────────────────────────────

function toRuleDto(rule: RecurringRule): RecurringRuleDto {
  return {
    id: rule.id,
    userId: rule.userId,
    name: rule.name,
    type: rule.type,
    amount: rule.amount,
    currency: isCurrencyCode(rule.currency) ? rule.currency : 'USD',
    categoryId: rule.categoryId,
    fromAccountId: rule.fromAccountId,
    toAccountId: rule.toAccountId,
    description: rule.description,
    frequency: rule.frequency,
    anchorDate: rule.anchorDate,
    endDate: rule.endDate,
    nextRunAt: rule.nextRunAt.toISOString(),
    lastRunAt: rule.lastRunAt ? rule.lastRunAt.toISOString() : null,
    status: rule.status,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Validación ( Scalars + referencias — ambas ANTES de escribir )
// ─────────────────────────────────────────────────────────────────────────────

/** Campos escalares de una regla ya tipados (post-validación). */
interface ValidatedRuleFields {
  name: string;
  type: RecurringType;
  amount: number;
  currency: CurrencyCode;
  categoryId: string | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  description: string | null;
  frequency: RecurrenceFrequency;
  anchorDate: string;
  endDate: string | null;
  status: 'active' | 'paused';
}

/**
 * Campos crudos de una regla (entradas parciales): TODOS opcionales porque el
 * alta llega de un payload del cliente (campos ausentes) y la edición de un
 * `patch` parcial. `validateRuleFields` aplica los defaults y rechaza lo que
 * falte — por eso el tipo es permisivo y la validación es la que estricta.
 */
interface RawRuleFields {
  name?: unknown;
  type?: unknown;
  amount?: unknown;
  currency?: unknown;
  categoryId?: unknown;
  fromAccountId?: unknown;
  toAccountId?: unknown;
  description?: unknown;
  frequency?: unknown;
  anchorDate?: unknown;
  endDate?: unknown;
  status?: unknown;
}

function optId(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function optText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Valida los campos escalares de una regla. TOTAL: devuelve la unión
 * discriminada; nunca lanza. El orden de validación es estable (mismo código
 * para la misma entrada inválida).
 */
function validateRuleFields(
  raw: RawRuleFields
): { ok: true; value: ValidatedRuleFields } | { ok: false; code: RecurringErrorCode; message: string } {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length === 0) {
    return { ok: false, code: 'invalid_payload', message: 'name is required' };
  }
  if (name.length > 200) {
    return { ok: false, code: 'invalid_payload', message: 'name is too long (max 200)' };
  }

  if (!isRecurringType(raw.type)) {
    return { ok: false, code: 'invalid_type', message: 'type must be income, expense or transfer' };
  }
  const type = raw.type;

  const amount = Number(raw.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, code: 'invalid_amount', message: 'amount must be a positive number' };
  }

  const currencyRaw = raw.currency === undefined || raw.currency === null ? 'USD' : raw.currency;
  if (!isCurrencyCode(currencyRaw)) {
    return { ok: false, code: 'invalid_currency', message: 'currency is not supported' };
  }
  const currency = currencyRaw;

  if (!isRecurrenceFrequency(raw.frequency)) {
    return { ok: false, code: 'invalid_frequency', message: 'frequency is not supported' };
  }
  const frequency = raw.frequency;

  if (!isValidDateKey(raw.anchorDate)) {
    return { ok: false, code: 'invalid_date', message: 'anchorDate must be a valid YYYY-MM-DD date' };
  }
  const anchorDate = raw.anchorDate;

  let endDate: string | null = null;
  const rawEnd = raw.endDate;
  if (rawEnd !== undefined && rawEnd !== null && rawEnd !== '') {
    if (!isValidDateKey(rawEnd)) {
      return { ok: false, code: 'invalid_date', message: 'endDate must be a valid YYYY-MM-DD date' };
    }
    if (rawEnd < anchorDate) {
      return { ok: false, code: 'invalid_date', message: 'endDate must be on or after anchorDate' };
    }
    endDate = rawEnd;
  }

  const statusRaw = raw.status === undefined ? 'active' : raw.status;
  if (!isRecurrenceStatus(statusRaw)) {
    return { ok: false, code: 'invalid_payload', message: 'status must be active or paused' };
  }
  const status = statusRaw;

  return {
    ok: true,
    value: {
      name,
      type,
      amount,
      currency,
      categoryId: optId(raw.categoryId),
      fromAccountId: optId(raw.fromAccountId),
      toAccountId: optId(raw.toAccountId),
      description: optText(raw.description),
      frequency,
      anchorDate,
      endDate,
      status,
    },
  };
}

/**
 * Normaliza las cuentas según el tipo (convención explícita, UI la sigue):
 * - `expense`: la cuenta real es el ORIGEN (`fromAccountId`); `toAccountId` se
 *   fuerza `null` (el executor calcula el lado virtual `x_<categoryId>`).
 * - `income`: la cuenta real es el DESTINO (`toAccountId`); `fromAccountId` se
 *   fuerza `null`.
 * - `transfer`: ambas cuentas reales (diferentes).
 */
function normalizeAccountsByType(v: ValidatedRuleFields): ValidatedRuleFields {
  if (v.type === 'expense') return { ...v, toAccountId: null };
  if (v.type === 'income') return { ...v, fromAccountId: null };
  return v;
}

/** Referencias resueltas y validadas para materializar un vencimiento. */
interface ResolvedRuleRefs {
  /** Cuenta real (expense: origen · income: destino). `''` en transfer. */
  accountId: string;
  /** Categoría (expense/income). `null` en transfer. */
  categoryId: string | null;
}

/**
 * Valida (y resuelve) las referencias de una regla. Corre ANTES de cualquier
 * escritura (creación/edición) y antes de materializar vencimientos. Una
 * categoría ajena/inexistente o una cuenta ajena/inexistente ⇒ código 422 con
 * 0 escrituras (convención 15 / Incremento B).
 */
async function validateRuleReferences(
  userId: string,
  v: ValidatedRuleFields
): Promise<{ ok: true } | { ok: false; code: RecurringErrorCode; message: string }> {
  if (v.type === 'transfer') {
    if (!v.fromAccountId || !v.toAccountId) {
      return { ok: false, code: 'account_not_found', message: 'A transfer requires two accounts' };
    }
    if (v.fromAccountId === v.toAccountId) {
      return {
        ok: false,
        code: 'account_not_found',
        message: 'A transfer requires two different accounts',
      };
    }
    const [from, to] = await Promise.all([
      findRealAccountForUser({ id: v.fromAccountId, userId }),
      findRealAccountForUser({ id: v.toAccountId, userId }),
    ]);
    if (!from || !to) {
      return {
        ok: false,
        code: 'account_not_found',
        message: "One of the accounts doesn't exist or doesn't belong to your user",
      };
    }
    return { ok: true };
  }

  // expense / income: categoría obligatoria + UNA cuenta real.
  if (!v.categoryId) {
    return { ok: false, code: 'invalid_category', message: 'An income or expense requires a category' };
  }
  const category = await findAvailableCategoryForUser({ id: v.categoryId, userId });
  if (!category) {
    return {
      ok: false,
      code: 'invalid_category',
      message: "The category doesn't exist or isn't available for your user",
    };
  }
  const accountId = v.type === 'expense' ? v.fromAccountId : v.toAccountId;
  if (!accountId) {
    return {
      ok: false,
      code: 'account_not_found',
      message: v.type === 'expense' ? 'An expense requires a source account' : 'An income requires a destination account',
    };
  }
  const account = await findRealAccountForUser({ id: accountId, userId });
  if (!account) {
    return {
      ok: false,
      code: 'account_not_found',
      message: "The account doesn't exist or doesn't belong to your user",
    };
  }
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// CRUD
// ─────────────────────────────────────────────────────────────────────────────

/** Lista las reglas del usuario (scope estricto; activas primero). */
export async function listRecurringForUser(userId: string): Promise<RecurringRuleDto[]> {
  const rules = await db.recurringRule.findMany({
    where: { userId },
    orderBy: [{ status: 'asc' }, { nextRunAt: 'asc' }, { createdAt: 'asc' }],
  });
  return rules.map(toRuleDto);
}

/** Crea una regla recurrente. `nextRunAt` = el ancla (primer vencimiento). */
export async function createRecurringForUser(
  userId: string,
  input: RecurringRuleInput
): Promise<MutateRecurringResult> {
  const scalars = validateRuleFields({ ...input, status: 'active' });
  if (!scalars.ok) return scalars;

  const fields = normalizeAccountsByType(scalars.value);
  const refs = await validateRuleReferences(userId, fields);
  if (!refs.ok) return refs;

  // El primer vencimiento es el ancla (si es pasado, el motor lo materializa
  // con catch-up acotado en la siguiente pasada — spec §6 regla 4).
  const rule = await db.recurringRule.create({
    data: {
      userId,
      name: fields.name,
      type: fields.type,
      amount: fields.amount,
      currency: fields.currency,
      categoryId: fields.categoryId,
      fromAccountId: fields.fromAccountId,
      toAccountId: fields.toAccountId,
      description: fields.description,
      frequency: fields.frequency,
      anchorDate: fields.anchorDate,
      endDate: fields.endDate,
      nextRunAt: dateKeyToUtcNoon(fields.anchorDate),
      status: fields.status,
    },
  });

  return { ok: true, rule: toRuleDto(rule) };
}

/**
 * Edita una regla (campos parciales; ausente = no tocar). Incluye pausar /
 * reanudar vía `status` (spec §6 regla 6: pausar conserva `nextRunAt`).
 *
 * Recalculo de `nextRunAt`:
 * - Si cambian `anchorDate` o `frequency`, el calendario se recalcula a la
 *   primera ocurrencia **de hoy en adelante** (editar NO rellena historial).
 * - Si solo cambia `status` a `active` (reanudar), `nextRunAt` se CONSERVA
 *   (los vencimientos atrasados entran por el catch-up del motor).
 * - Cualquier otro cambio conserva `nextRunAt`.
 */
export async function updateRecurringForUser(
  userId: string,
  id: string,
  patch: RecurringRulePatch
): Promise<MutateRecurringResult> {
  const existing = await db.recurringRule.findFirst({ where: { id, userId } });
  if (!existing) {
    return { ok: false, code: 'not_found', message: 'Recurring rule not found' };
  }

  // Campos efectivos (existing + patch).
  const effective: RawRuleFields = {
    name: patch.name !== undefined ? patch.name : existing.name,
    type: patch.type !== undefined ? patch.type : existing.type,
    amount: patch.amount !== undefined ? patch.amount : existing.amount,
    currency: patch.currency !== undefined ? patch.currency : existing.currency,
    categoryId: patch.categoryId !== undefined ? patch.categoryId : existing.categoryId,
    fromAccountId: patch.fromAccountId !== undefined ? patch.fromAccountId : existing.fromAccountId,
    toAccountId: patch.toAccountId !== undefined ? patch.toAccountId : existing.toAccountId,
    description: patch.description !== undefined ? patch.description : existing.description,
    frequency: patch.frequency !== undefined ? patch.frequency : existing.frequency,
    anchorDate: patch.anchorDate !== undefined ? patch.anchorDate : existing.anchorDate,
    endDate: patch.endDate !== undefined ? patch.endDate : existing.endDate,
    status: patch.status !== undefined ? patch.status : existing.status,
  };

  const scalars = validateRuleFields(effective);
  if (!scalars.ok) return scalars;

  const fields = normalizeAccountsByType(scalars.value);
  const refs = await validateRuleReferences(userId, fields);
  if (!refs.ok) return refs;

  // ¿Cambió el calendario? (ancla o frecuencia) ⇒ recalcular nextRunAt.
  const scheduleChanged =
    (patch.anchorDate !== undefined && patch.anchorDate !== existing.anchorDate) ||
    (patch.frequency !== undefined && patch.frequency !== existing.frequency);

  const data: Prisma.RecurringRuleUpdateInput = {
    name: fields.name,
    type: fields.type,
    amount: fields.amount,
    currency: fields.currency,
    categoryId: fields.categoryId,
    fromAccountId: fields.fromAccountId,
    toAccountId: fields.toAccountId,
    description: fields.description,
    frequency: fields.frequency,
    anchorDate: fields.anchorDate,
    endDate: fields.endDate,
    status: fields.status,
  };

  if (scheduleChanged) {
    const nowKey = utcDateKey(new Date());
    const nextKey = occurrenceOnOrAfter(fields.anchorDate, fields.frequency, nowKey);
    if (nextKey) {
      data.nextRunAt = dateKeyToUtcNoon(nextKey);
    }
  }
  // Sin `scheduleChanged` (incluye reanudar de paused): `nextRunAt` se conserva.

  const rule = await db.recurringRule.update({
    where: { id: existing.id },
    data,
  });

  return { ok: true, rule: toRuleDto(rule) };
}

/**
 * Borra una regla. El cascade del schema borra sus `RecurringRun` (historial
 * de ejecuciones); las `Transaction` ya materializadas NO se tocan (son
 * asientos reales — spec §6 regla 7).
 */
export async function deleteRecurringForUser(
  userId: string,
  id: string
): Promise<DeleteRecurringResult> {
  const existing = await db.recurringRule.findFirst({
    where: { id, userId },
    select: { id: true },
  });
  if (!existing) {
    return { ok: false, code: 'not_found', message: 'Recurring rule not found' };
  }

  await db.recurringRule.delete({ where: { id: existing.id } });
  return { ok: true, id: existing.id };
}

// ─────────────────────────────────────────────────────────────────────────────
// Motor perezoso (run-due)
// ─────────────────────────────────────────────────────────────────────────────

/** Resumen de una pasada del motor (contrato de `POST /api/recurring/run-due`). */
export interface RunDueSummary {
  /** Asientos materializados en esta pasada. */
  created: number;
  /** Vencimientos registrados `skipped` (referencia muerta / fin alcanzado). */
  skipped: number;
  /** Reglas procesadas (con vencimientos o no). */
  rulesProcessed: number;
  /**
   * Reglas cuyo catch-up superó el tope por pasada (`DEFAULT_CATCH_UP_CAP`):
   * el excedente NO se consume — la siguiente pasada lo retoma (spec §6
   * regla 4). El resto de vencimientos queda pendiente, no perdido.
   */
  capped: number;
}

/** Resultado interno de procesar UNA regla en una pasada. */
interface ProcessRuleOutcome {
  created: number;
  skipped: number;
  capped: boolean;
}

/** ¿Es un conflicto de unique (reclamo de run ya existente)? */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

/** Razón `skipped` saneada a partir de un código del executor. */
function skipReasonFromCode(code: string): string {
  // Los códigos del executor ya son snake_case saneados (sin ids ni datos de
  // la fila). Se conservan verbatim; el vocabulario esperado por la spec son
  // `account_not_found` / `category_not_found` (los casos reales).
  if (code === 'account_not_found' || code === 'category_not_found') return code;
  return 'internal_error';
}

/**
 * Resuelve las referencias de una regla para materializar (re-lectura estricta
 * por `userId`). Si alguna faltó ⇒ razón `skipped` (la regla sigue viva y el
 * calendario avanza — spec §6 regla 5).
 */
async function resolveRuleRefsForRun(
  userId: string,
  rule: RecurringRule
): Promise<{ ok: true; refs: ResolvedRuleRefs } | { ok: false; reason: string }> {
  if (rule.type === 'transfer') {
    if (!rule.fromAccountId || !rule.toAccountId) return { ok: false, reason: 'account_not_found' };
    const [from, to] = await Promise.all([
      findRealAccountForUser({ id: rule.fromAccountId, userId }),
      findRealAccountForUser({ id: rule.toAccountId, userId }),
    ]);
    if (!from || !to) return { ok: false, reason: 'account_not_found' };
    return { ok: true, refs: { accountId: '', categoryId: null } };
  }

  if (!rule.categoryId) return { ok: false, reason: 'category_not_found' };
  const category = await findAvailableCategoryForUser({ id: rule.categoryId, userId });
  if (!category) return { ok: false, reason: 'category_not_found' };

  const accountId = rule.type === 'expense' ? rule.fromAccountId : rule.toAccountId;
  if (!accountId) return { ok: false, reason: 'account_not_found' };
  const account = await findRealAccountForUser({ id: accountId, userId });
  if (!account) return { ok: false, reason: 'account_not_found' };

  return { ok: true, refs: { accountId, categoryId: rule.categoryId } };
}

/**
 * Registra un run `skipped` (idempotente: un conflicto de unique significa que
 * ya está registrado — lo retorna `false` sin tocar nada).
 */
async function tryRecordSkippedRun(
  userId: string,
  ruleId: string,
  scheduledFor: Date,
  reason: string
): Promise<boolean> {
  try {
    await db.recurringRun.create({
      data: { ruleId, userId, scheduledFor, status: 'skipped', reason },
    });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

type MaterializeOutcome = 'created' | 'skipped' | 'duplicate';

/**
 * Materializa UN vencimiento de forma atómica:
 *
 * 1. **Reclamo** del run (`INSERT` con el unique `[ruleId, scheduledFor]`)
 *    DENTRO de la transacción interactiva. Un conflicto (`P2002`) aborta la tx
 *    ⇒ `duplicate` (idempotente: otro proceso ya lo materializó).
 * 2. **Materialización** por el executor compartido (con `client: tx`):
 *    expense/income vía `recordTransactionForUser` (+ `resolved` estricto),
 *    transfer vía `recordTransferForUser`.
 * 3. El run queda `created` (+`transactionId`) o `skipped` (+`reason`) en la
 *    MISMA tx. Un fallo catastrófico hace rollback completo (el reclamo se
 *    descarta ⇒ la fecha NO se consume ⇒ reintento en la siguiente pasada).
 *
 * Una referencia que desapareció entre la pre-validación y la escritura lanza
 * `ResolvedReferenceMissingError` (la tx hace rollback); se registra el `skipped`
 * fuera (idempotente) para no bloquear el calendario.
 */
async function materializeOccurrence(
  userId: string,
  rule: RecurringRule,
  scheduledFor: Date,
  refs: ResolvedRuleRefs
): Promise<MaterializeOutcome> {
  const description = rule.description ?? rule.name;
  const occurredOn = scheduledFor.toISOString();
  const metadata = { importSource: 'recurring', tags: 'recurring' };

  try {
    const outcome = await db.$transaction(async (tx) => {
      // 1. Reclamo idempotente (P2002 ⇒ la tx aborta ⇒ 'duplicate').
      const run = await tx.recurringRun.create({
        data: {
          ruleId: rule.id,
          userId,
          scheduledFor,
          status: 'skipped',
          reason: null,
        },
        select: { id: true },
      });

      // 2. Materialización por el executor compartido (doble entrada + FX).
      const result =
        rule.type === 'transfer'
          ? await recordTransferForUser(
              userId,
              {
                amount: rule.amount,
                currency: rule.currency,
                fromAccountId: rule.fromAccountId,
                toAccountId: rule.toAccountId,
                description,
                date: occurredOn,
              },
              { client: tx, metadata }
            )
          : await recordTransactionForUser(
              userId,
              {
                amount: rule.amount,
                currency: rule.currency,
                account_id: refs.accountId,
                description,
                date: occurredOn,
              },
              rule.type === 'income' ? 'income' : 'expense',
              {
                client: tx,
                resolved: { accountId: refs.accountId, categoryId: refs.categoryId ?? undefined },
                metadata,
              }
            );

      // 3. Estado final del run (en la misma tx).
      if (result.ok) {
        await tx.recurringRun.update({
          where: { id: run.id },
          data: { status: 'created', transactionId: result.id },
        });
        return 'created' as const;
      }
      await tx.recurringRun.update({
        where: { id: run.id },
        data: { status: 'skipped', reason: skipReasonFromCode(result.code) },
      });
      return 'skipped' as const;
    });
    return outcome;
  } catch (err) {
    if (isUniqueViolation(err)) return 'duplicate';
    if (err instanceof ResolvedReferenceMissingError) {
      // La tx hizo rollback (el reclamo se descartó). Se registra el `skipped`
      // fuera, idempotente: la fecha queda consumida honestamente (la
      // referencia estaba muerta al materializar).
      await tryRecordSkippedRun(
        userId,
        rule.id,
        scheduledFor,
        err.reference === 'account' ? 'account_not_found' : 'category_not_found'
      );
      return 'skipped';
    }
    throw err;
  }
}

/** Procesa UNA regla: materializa sus vencimientos vencidos y avanza el calendario. */
async function processRuleForRun(
  userId: string,
  rule: RecurringRule,
  now: Date
): Promise<ProcessRuleOutcome> {
  const dates = dueDates(rule, now, DEFAULT_CATCH_UP_CAP);
  if (dates.length === 0) {
    // Sin vencimientos (endDate alcanzado, o nextRunAt todavía futuro): la
    // regla queda inerte pero viva (spec: "endDate alcanzado ⇒ deja de
    // materializar, no se borra").
    return { created: 0, skipped: 0, capped: false };
  }

  // Pre-validación de referencias UNA vez por regla (evita N llamadas al
  // executor con una referencia muerta).
  const resolved = await resolveRuleRefsForRun(userId, rule);

  let created = 0;
  let skipped = 0;
  let lastProcessedKey: string | null = null;

  for (const dateKey of dates) {
    const scheduledFor = dateKeyToUtcNoon(dateKey);

    if (!resolved.ok) {
      // Referencia muerta: run `skipped` + el calendario avanza igual (spec
      // §6 regla 5: un vencimiento imposible no bloquea los siguientes).
      const recorded = await tryRecordSkippedRun(userId, rule.id, scheduledFor, resolved.reason);
      if (recorded) skipped++;
      lastProcessedKey = dateKey;
      continue;
    }

    const outcome = await materializeOccurrence(userId, rule, scheduledFor, resolved.refs);
    if (outcome === 'created') created++;
    else if (outcome === 'skipped') skipped++;
    // 'duplicate' (reclamo ya existente de una pasada anterior) no se cuenta.
    lastProcessedKey = dateKey;
  }

  // Avanza el calendario: `nextRunAt` = la ocurrencia siguiente a la última
  // procesada; `lastRunAt` = la última fecha procesada. Si hay excedente más
  // allá del tope, `nextRunAt` queda <= now ⇒ la siguiente pasada lo retoma.
  if (lastProcessedKey !== null) {
    const nextKey = nextOccurrence(rule.anchorDate, rule.frequency, lastProcessedKey);
    const updateData: Prisma.RecurringRuleUpdateInput = {
      lastRunAt: dateKeyToUtcNoon(lastProcessedKey),
    };
    if (nextKey) updateData.nextRunAt = dateKeyToUtcNoon(nextKey);
    await db.recurringRule.update({ where: { id: rule.id }, data: updateData });
  }

  const capped =
    dates.length === DEFAULT_CATCH_UP_CAP &&
    lastProcessedKey !== null &&
    hasMoreDueDates(rule, lastProcessedKey, now);

  return { created, skipped, capped };
}

/**
 * Motor perezoso: materializa los vencimientos `nextRunAt <= now` de las
 * reglas `active` del usuario (catch-up acotado a `DEFAULT_CATCH_UP_CAP` por
 * regla y pasada). Idempotente y seguro ante concurrencia (reclamo atómico del
 * run). `now` es inyectable para tests deterministas.
 */
export async function runDueRecurringForUser(
  userId: string,
  now: Date = new Date()
): Promise<RunDueSummary> {
  const rules = await db.recurringRule.findMany({
    where: { userId, status: 'active', nextRunAt: { lte: now } },
    orderBy: { nextRunAt: 'asc' },
  });

  let created = 0;
  let skipped = 0;
  let capped = 0;

  for (const rule of rules) {
    const outcome = await processRuleForRun(userId, rule, now);
    created += outcome.created;
    skipped += outcome.skipped;
    if (outcome.capped) capped++;
  }

  return { created, skipped, rulesProcessed: rules.length, capped };
}