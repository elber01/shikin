/**
 * Validador DETERMINISTA del `DraftProposal` del piloto Telegram.
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` (§3.3 — «la app lo valida con
 * `zod` (.strict()) y reglas deterministas en el módulo puro
 * `src/lib/telegram/draft-contract.ts`»; §4 códigos; §6.3 «unknown sin
 * reintento ciego»). Módulo **PURO**: cero React, cero Next, cero Prisma,
 * cero red, cero BD. Lo consume `telegram-draft-service.ts` (C5) y los tests.
 *
 * Dos capas, en este orden:
 *
 * 1. `classifyDraftProposalArguments(rawArgumentsJson)` — clasifica el JSON
 *    EN CRUDO de una tool-call `propose_transaction_draft` que NO pasó el
 *    schema (`parseLlmToolCall` ⇒ `invalid_arguments`) y produce el CÓDIGO
 *    in-band de §4 más preciso (`invalid_currency`, `invalid_direction`, …)
 *    en orden determinista. EUR/USDT/BTC ⇒ `invalid_currency` — NUNCA
 *    coerción (§1: el piloto solo DOP/USD).
 * 2. `validateDraftProposalDeterministic(proposal)` — reglas que el schema de
 *    forma NO cubre, sobre una propuesta ya parseada: `amount` FINITO > 0
 *    (el JSON no transporta ±Infinity pero `JSON.parse('1e999')` ⇒ Infinity),
 *    `occurredOn` fecha REAL de calendario (`2026-02-30` ⇒ `invalid_date`,
 *    más estricto que el parser histórico de v1) y nombre `create` no vacío
 *    tras recortar. Devuelve los datos NORMALIZADOS que se persisten en
 *    `TelegramDraft.payload`.
 *
 * El texto del modelo y del usuario son DATOS: los resultados solo llevan
 * códigos snake_case de §4 — jamás contenido, ids ni metadatos de la fila.
 * No existe `confidence` (§3.3: no se inventa ni se muestra).
 */

import {
  TELEGRAM_LIMITS,
  type DraftProposal,
  type DraftProposalData,
} from '@/lib/telegram/contracts';

// ─────────────────────────────────────────────────────────────────────────────
// Códigos de validación determinista (todos del vocabulario §4)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Códigos que la clasificación de argumentos en crudo puede producir. Todos
 * son códigos in-band de §4 (o `llm_unavailable`, que §4 define como
 * «respuesta no parseable» — un proposal irreconocible lo es).
 */
export type DraftArgumentErrorCode =
  | 'invalid_direction'
  | 'invalid_currency'
  | 'invalid_amount'
  | 'invalid_date'
  | 'invalid_description'
  | 'category_not_found'
  | 'account_not_found'
  | 'llm_unavailable';

/** Códigos de las reglas deterministas sobre una propuesta YA parseada. */
export type DraftDeterministicErrorCode = 'invalid_amount' | 'invalid_date' | 'category_not_found';

// ─────────────────────────────────────────────────────────────────────────────
// Fecha real de calendario (§3.3: «YYYY-MM-DD (fecha válida)»)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ¿Es una fecha REAL del calendario gregoriano en forma `YYYY-MM-DD`?
 * Más estricta que `new Date(valor)`: `2026-02-30` rueda a marzo en JS y aquí
 * se rechaza (`invalid_date`). Solo UTC: sin zonas horarias en el canal.
 */
export function isRealCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const asUtc = new Date(Date.UTC(year, month - 1, day));
  return (
    asUtc.getUTCFullYear() === year &&
    asUtc.getUTCMonth() === month - 1 &&
    asUtc.getUTCDate() === day
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Clasificación de argumentos EN CRUDO (schema rechazó la propuesta)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resultado de la clasificación. SIEMPRE es un fallo: esta función solo se
 * invoca cuando `parseLlmToolCall` (contratos C3) YA rechazó la tool-call —
 * su única responsabilidad es nombrar el campo responsable con un código §4.
 */
export type DraftArgumentClassification = { ok: false; code: DraftArgumentErrorCode };

/** Guard de objeto plano (null/arrays/escalares fuera). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `amount` del JSON en crudo: SOLO número finito > 0 — sin coerción. */
function isValidRawAmount(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Clasifica los argumentos CRUDOS de una tool-call `propose_transaction_draft`
 * cuyo parseo falló (`invalid_arguments`/`unparseable_arguments`), para
 * responder in-band con el código §4 más preciso en lugar de un genérico.
 *
 * Orden DETERMINISTA (el primero que falla gana): dirección → moneda →
 * monto → fecha → descripción → categoría → cuenta. Una propuesta
 * irreconocible (no-JSON, no-objeto, `kind` distinto de `draft` con forma
 * rota, o campos extra que el `.strict()` rechaza sin culpa de un campo)
 * ⇒ `llm_unavailable` (§4: «respuesta no parseable»).
 */
export function classifyDraftProposalArguments(argumentsJson: string): DraftArgumentErrorCode {
  let raw: unknown;
  try {
    raw = JSON.parse(argumentsJson);
  } catch {
    return 'llm_unavailable';
  }
  if (!isPlainObject(raw)) {
    return 'llm_unavailable';
  }

  // Los kinds no-draft (`clarification`/`unsupported`) se parsean por el
  // schema cuando están bien formados: si llegaron AQUÍ rotos, no hay campo
  // responsable que nombrar al usuario.
  if (raw.kind !== 'draft') {
    return 'llm_unavailable';
  }

  if (raw.direction !== 'expense' && raw.direction !== 'income') {
    return 'invalid_direction';
  }

  // EUR/USDT/BTC y cualquier otra moneda ⇒ `invalid_currency`. NUNCA coerción
  // a DOP (el comportamiento histórico de v1 no se replica en este canal).
  if (raw.currency !== 'DOP' && raw.currency !== 'USD') {
    return 'invalid_currency';
  }

  if (!isValidRawAmount(raw.amount)) {
    return 'invalid_amount';
  }

  if (typeof raw.occurredOn !== 'string' || !isRealCalendarDate(raw.occurredOn)) {
    return 'invalid_date';
  }

  if (typeof raw.description !== 'string' || raw.description.length > TELEGRAM_LIMITS.draftDescriptionMaxChars) {
    return 'invalid_description';
  }

  const category = raw.category;
  const categoryOk =
    isPlainObject(category) &&
    ((category.mode === 'existing' && typeof category.categoryId === 'string' && category.categoryId.length > 0) ||
      (category.mode === 'create' &&
        typeof category.name === 'string' &&
        category.name.length >= 1 &&
        category.name.length <= TELEGRAM_LIMITS.draftCategoryNameMaxChars));
  if (!categoryOk) {
    return 'category_not_found';
  }

  if (typeof raw.accountId !== 'string' || raw.accountId.length === 0) {
    return 'account_not_found';
  }

  // Todos los campos visibles pasan pero el schema rechazó (p. ej. claves
  // extra bajo `.strict()`): sin campo responsable ⇒ «respuesta no parseable».
  return 'llm_unavailable';
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Reglas deterministas sobre la propuesta YA parseada + normalización
// ─────────────────────────────────────────────────────────────────────────────

export type DraftDeterministicValidation =
  | { ok: true; data: DraftProposalData }
  | { ok: false; code: DraftDeterministicErrorCode };

/**
 * Valida y NORMALIZA el payload canónico que se persiste en
 * `TelegramDraft.payload` (§3.3/§6.6):
 *
 * - `amount` FINITO > 0 ⇒ `invalid_amount` (el schema de forma no ve
 *   `Infinity`, que `JSON.parse('1e999')` sí produce).
 * - `occurredOn` fecha REAL de calendario ⇒ `invalid_date`.
 * - `category.create.name` recortado: vacío tras recortar ⇒
 *   `category_not_found` (el executor autocrearía una categoría basura).
 * - `description` recortada (el executor recorta igual al confirmar; el
 *   techo de 200 ya lo garantiza el schema de forma y recortar solo acorta).
 *
 * La DIRECCIÓN de la categoría `existing` y la propiedad de cuenta/categoría
 * son reglas con BD: vive en `telegram-draft-service.ts` (C5), no aquí.
 */
export function validateDraftProposalDeterministic(
  proposal: Extract<DraftProposal, { kind: 'draft' }>
): DraftDeterministicValidation {
  if (!Number.isFinite(proposal.amount) || proposal.amount <= 0) {
    return { ok: false, code: 'invalid_amount' };
  }
  if (!isRealCalendarDate(proposal.occurredOn)) {
    return { ok: false, code: 'invalid_date' };
  }

  const description = proposal.description.trim();

  let category: DraftProposalData['category'];
  if (proposal.category.mode === 'existing') {
    category = { mode: 'existing', categoryId: proposal.category.categoryId };
  } else {
    const name = proposal.category.name.trim();
    if (name.length === 0 || name.length > TELEGRAM_LIMITS.draftCategoryNameMaxChars) {
      return { ok: false, code: 'category_not_found' };
    }
    category = { mode: 'create', name };
  }

  return {
    ok: true,
    data: {
      direction: proposal.direction,
      amount: proposal.amount,
      currency: proposal.currency,
      accountId: proposal.accountId,
      category,
      occurredOn: proposal.occurredOn,
      description,
    },
  };
}
