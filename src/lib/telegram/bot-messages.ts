/**
 * Textos del bot del piloto Telegram (Incremento C7).
 * ---------------------------------------------------------------------------
 * Spec canónica: `docs/specs/telegram-agent.md` — §3.3 (preview con botones),
 * §3.4 (respuesta tras la confirmación), §4 (códigos in-band), §6.9 (el bot
 * habla en el `preferredLang` del usuario). Módulo **PURO**: cero React,
 * cero Next, cero Prisma, cero red, cero BD — lo consume
 * `src/lib/services/telegram-webhook-service.ts` (C7) y los tests.
 *
 * Decisión de alcance (C7): el diccionario de la UI (`src/lib/finzen/i18n.ts`)
 * es superficie de C8; este módulo es la ÚNICA fuente de los textos del CANAL
 * (es + en con paridad garantizada por el tipo
 * `Record<BotTextKey, Record<Locale, string>>`). C8 puede absorber estas
 * claves si la UI las necesita; el canal no duplica textos con la UI.
 *
 * Reglas:
 * - **Nada crudo:** todo texto visible pasa por aquí; los códigos internos
 *   (`draft_dependency_missing`, `confirmation_unknown`, `update_not_found`)
 *   se proyectan a mensajes SANEADOS — jamás viajan verbatim al usuario.
 * - **Sin PII inventada:** el preview muestra SOLO los datos validados del
 *   borrador (monto, cuenta, categoría, fecha, descripción) — sin score ni
 *   `confidence` (§6.3), sin saldos, sin ids técnicos.
 * - **Dinero localizado:** `formatMoney` (la utilidad canónica del repo).
 * - **`callback_data` de los botones:** construidos con
 *   `buildDraftCallbackData` (contratos C3) — nunca a mano.
 */

import {
  buildDraftCallbackData,
  type TelegramInlineKeyboardMarkup,
} from '@/lib/telegram/contracts';
import type { Locale } from '@/lib/finzen/currency';
import { formatMoney } from '@/lib/finzen/currency';
import type { TelegramDraftPreview } from '@/lib/services/telegram-draft-service';
import type {
  CancelTelegramDraftResult,
  ConfirmTelegramDraftResult,
  TelegramConfirmationFailureCode,
} from '@/lib/services/telegram-confirmation-service';
import type { TelegramInBandCode } from '@/lib/telegram/contracts';

// ─────────────────────────────────────────────────────────────────────────────
// Locale del usuario (§6.9 — `preferredLang`)
// ─────────────────────────────────────────────────────────────────────────────

/** Idioma del bot: `preferredLang` del usuario; `es` por defecto (§6.9). */
export function resolveBotLocale(preferredLang: string | null | undefined): Locale {
  return preferredLang === 'en' ? 'en' : 'es';
}

// ─────────────────────────────────────────────────────────────────────────────
// Diccionario base — paridad es/en garantizada por el tipo
// ─────────────────────────────────────────────────────────────────────────────

export type BotTextKey =
  // Errores in-band de §4 (los propios + los compartidos)
  | 'invalid_link_code'
  | 'link_code_expired'
  | 'telegram_not_linked'
  | 'unsupported_content'
  | 'text_too_long'
  | 'multiple_operations'
  | 'invalid_direction'
  | 'invalid_description'
  | 'llm_not_configured'
  | 'llm_unavailable'
  | 'llm_timeout'
  | 'llm_invalid_tool'
  | 'draft_not_found'
  | 'draft_expired'
  | 'draft_already_used'
  | 'draft_pending'
  | 'invalid_amount'
  | 'invalid_currency'
  | 'invalid_date'
  | 'account_not_found'
  | 'category_not_found'
  // Códigos internos proyectados a texto SANEADO (jamás verbatim)
  | 'draft_dependency_missing'
  | 'confirmation_unknown'
  // Vínculo (§6.1)
  | 'link_success'
  | 'telegram_already_linked'
  // Resultados de la confirmación/cancelación (§3.4)
  | 'confirm_success'
  | 'confirm_already'
  | 'cancel_success'
  | 'cancel_already'
  // Acuse corto del callback (`answerCallbackQuery`)
  | 'callback_answer_confirmed'
  | 'callback_answer_cancelled'
  | 'callback_answer_error'
  // Botones del preview (§3.3)
  | 'button_confirm'
  | 'button_cancel'
  // Etiquetas del preview
  | 'preview_title_expense'
  | 'preview_title_income'
  | 'preview_amount'
  | 'preview_account'
  | 'preview_category'
  | 'preview_category_new'
  | 'preview_date'
  | 'preview_description'
  | 'preview_window';

/**
 * Diccionario completo (es + en). Exportado SOLO para su verificación por
 * tests (paridad total); el resto del código consume `botText` y los
 * compositores — jamás el mapa directamente.
 */
export const BOT_TEXT: Record<BotTextKey, Record<Locale, string>> = {
  // ── Errores in-band (§4) ──────────────────────────────────────────────────
  invalid_link_code: {
    es: '❌ El código de vínculo no es válido o ya fue usado. Genera uno nuevo en Shikin → Ajustes.',
    en: '❌ That link code is invalid or has already been used. Generate a new one in Shikin → Settings.',
  },
  link_code_expired: {
    es: '⌛ El código de vínculo expiró (10 minutos). Genera uno nuevo en Shikin → Ajustes.',
    en: '⌛ The link code expired (10 minutes). Generate a new one in Shikin → Settings.',
  },
  telegram_not_linked: {
    es: '🔒 Este chat no está vinculado a Shikin. Genera un código en Ajustes y envía /start <código>.',
    en: '🔒 This chat is not linked to Shikin. Generate a code in Settings and send /start <code>.',
  },
  unsupported_content: {
    es: '🚫 El piloto solo acepta mensajes de texto. Envía tu gasto o ingreso por escrito.',
    en: '🚫 The pilot only accepts text messages. Type your expense or income instead.',
  },
  text_too_long: {
    es: '✂️ El mensaje es demasiado largo (máximo 500 caracteres). Resume tu operación.',
    en: '✂️ That message is too long (500 characters max). Shorten your request.',
  },
  multiple_operations: {
    es: '✋ Una operación por mensaje: dime un solo gasto o ingreso y lo proceso.',
    en: '✋ One operation per message: tell me a single expense or income and I will process it.',
  },
  invalid_direction: {
    es: '🤔 No entendí si es gasto o ingreso. Reformúlalo (p. ej. «gasto 250 DOP comida»).',
    en: '🤔 I could not tell whether that is an expense or an income. Please rephrase it.',
  },
  invalid_description: {
    es: '✏️ La descripción propuesta es demasiado larga (máximo 200 caracteres).',
    en: '✏️ The proposed description is too long (200 characters max).',
  },
  llm_not_configured: {
    es: '🛠️ El asistente no está configurado todavía en el servidor. Intenta más tarde.',
    en: '🛠️ The assistant is not configured on the server yet. Please try again later.',
  },
  llm_unavailable: {
    es: '⚠️ El asistente no respondió bien esta vez. Reformula tu mensaje e intenta de nuevo.',
    en: '⚠️ The assistant returned an unusable response. Please rephrase and try again.',
  },
  llm_timeout: {
    es: '⏱️ El asistente tardó demasiado. Reformula tu mensaje e intenta de nuevo.',
    en: '⏱️ The assistant took too long. Please rephrase and try again.',
  },
  llm_invalid_tool: {
    es: '🚧 El asistente intentó una acción no permitida y la detuve. Reformula tu mensaje.',
    en: '🚧 The assistant tried a disallowed action and I stopped it. Please rephrase your message.',
  },
  draft_not_found: {
    es: '🔎 No encontré ese borrador. Vuelve a enviar tu gasto para generar uno nuevo.',
    en: '🔎 I could not find that draft. Send your expense again to create a new one.',
  },
  draft_expired: {
    es: '⌛ El borrador expiró (15 minutos). Envía tu gasto de nuevo para uno nuevo.',
    en: '⌛ The draft expired (15 minutes). Send your expense again for a new one.',
  },
  draft_already_used: {
    es: '☑️ Este borrador ya fue usado (confirmado o cancelado). No se puede repetir.',
    en: '☑️ This draft was already used (confirmed or cancelled). It cannot be repeated.',
  },
  draft_pending: {
    es: '☑️ Ya hay un borrador pendiente de este mensaje. Puedes confirmarlo o cancelarlo aquí abajo.',
    en: '☑️ There is already a pending draft for this message. Confirm or cancel it below.',
  },
  invalid_amount: {
    es: '🔢 El monto propuesto no es válido (debe ser un número mayor que 0).',
    en: '🔢 The proposed amount is not valid (it must be a number greater than 0).',
  },
  invalid_currency: {
    es: '💱 Solo DOP y USD están disponibles en el piloto. Reformula con una de esas monedas.',
    en: '💱 Only DOP and USD are available in the pilot. Please rephrase using one of them.',
  },
  invalid_date: {
    es: '📅 La fecha propuesta no es válida. Usa el formato AAAA-MM-DD o pide hoy.',
    en: '📅 The proposed date is not valid. Use YYYY-MM-DD, or ask for today.',
  },
  account_not_found: {
    es: '🏦 La cuenta indicada no existe o no está disponible. Revisa tus cuentas en Shikin.',
    en: '🏦 The account mentioned does not exist or is not available. Check your accounts in Shikin.',
  },
  category_not_found: {
    es: '🏷️ La categoría indicada no existe o no encaja con la operación.',
    en: '🏷️ The category mentioned does not exist or does not fit the operation.',
  },
  // ── Internos proyectados (saneados, sin detalle técnico) ──────────────────
  draft_dependency_missing: {
    es: '⚠️ El borrador hace referencia a datos que ya no están disponibles. Envía tu gasto de nuevo.',
    en: '⚠️ The draft references data that is no longer available. Please send your expense again.',
  },
  confirmation_unknown: {
    es: '⚠️ No se pudo confirmar el resultado y NO se reintentó nada. Revisa tus transacciones en Shikin.',
    en: '⚠️ The outcome could not be confirmed and nothing was retried. Check your transactions in Shikin.',
  },
  // ── Vínculo (§6.1) ────────────────────────────────────────────────────────
  link_success: {
    es: '🔗 ¡Chat vinculado a Shikin! Ya puedes escribir tus gastos: p. ej. «gasto 250 DOP comida».',
    en: '🔗 Chat linked to Shikin! You can now type your expenses, e.g. “expense 250 DOP food”.',
  },
  telegram_already_linked: {
    es: 'ℹ️ Este chat ya está vinculado a Shikin. No hace falta vincularlo de nuevo.',
    en: 'ℹ️ This chat is already linked to Shikin. There is no need to link it again.',
  },
  // ── Resultados (§3.4) — texto neutro: el shape público del executor no
  //    distingue gasto/ingreso y NO se relee el draft solo por redacción ────
  confirm_success: {
    es: '✅ Registrado: {amount}. Ya aparece en Shikin.',
    en: '✅ Recorded: {amount}. It is now in Shikin.',
  },
  confirm_already: {
    es: '☑️ Este borrador ya estaba confirmado: {amount}. No se creó nada nuevo.',
    en: '☑️ This draft was already confirmed: {amount}. Nothing new was created.',
  },
  cancel_success: {
    es: '🗑️ Borrador cancelado. No se registró nada.',
    en: '🗑️ Draft cancelled. Nothing was recorded.',
  },
  cancel_already: {
    es: '☑️ Este borrador ya estaba cancelado.',
    en: '☑️ This draft was already cancelled.',
  },
  // ── Acuse corto del callback ──────────────────────────────────────────────
  callback_answer_confirmed: {
    es: 'Confirmado',
    en: 'Confirmed',
  },
  callback_answer_cancelled: {
    es: 'Cancelado',
    en: 'Cancelled',
  },
  callback_answer_error: {
    es: 'No se pudo completar',
    en: 'Could not complete',
  },
  // ── Botones del preview (§3.3) ────────────────────────────────────────────
  button_confirm: {
    es: '✅ Confirmar',
    en: '✅ Confirm',
  },
  button_cancel: {
    es: '✕ Cancelar',
    en: '✕ Cancel',
  },
  // ── Etiquetas del preview ─────────────────────────────────────────────────
  preview_title_expense: {
    es: '🧾 Nuevo gasto para confirmar',
    en: '🧾 New expense to confirm',
  },
  preview_title_income: {
    es: '🧾 Nuevo ingreso para confirmar',
    en: '🧾 New income to confirm',
  },
  preview_amount: {
    es: 'Monto',
    en: 'Amount',
  },
  preview_account: {
    es: 'Cuenta',
    en: 'Account',
  },
  preview_category: {
    es: 'Categoría',
    en: 'Category',
  },
  preview_category_new: {
    es: '{name} (nueva)',
    en: '{name} (new)',
  },
  preview_date: {
    es: 'Fecha',
    en: 'Date',
  },
  preview_description: {
    es: 'Descripción',
    en: 'Description',
  },
  preview_window: {
    es: 'Tienes 15 minutos para confirmar.',
    en: 'You have 15 minutes to confirm.',
  },
};

/** Texto simple del diccionario (es/en). */
export function botText(locale: Locale, key: BotTextKey): string {
  return BOT_TEXT[key][locale];
}

// ─────────────────────────────────────────────────────────────────────────────
// Errores in-band (§4) — códigos → texto saneado
// ─────────────────────────────────────────────────────────────────────────────

/** Códigos internos que el webhook proyecta a texto SANEADO (jamás verbatim). */
export type TelegramInternalSafeCode =
  | 'draft_dependency_missing'
  | 'confirmation_unknown'
  | 'update_not_found'
  | 'invalid_callback';

/** Mapa de proyección: código (§4 o interno) → clave de diccionario. */
const IN_BAND_CODE_TO_KEY: Record<string, BotTextKey> = {
  invalid_link_code: 'invalid_link_code',
  link_code_expired: 'link_code_expired',
  telegram_not_linked: 'telegram_not_linked',
  unsupported_content: 'unsupported_content',
  text_too_long: 'text_too_long',
  multiple_operations: 'multiple_operations',
  invalid_direction: 'invalid_direction',
  invalid_description: 'invalid_description',
  llm_not_configured: 'llm_not_configured',
  llm_unavailable: 'llm_unavailable',
  llm_timeout: 'llm_timeout',
  llm_invalid_tool: 'llm_invalid_tool',
  draft_not_found: 'draft_not_found',
  draft_expired: 'draft_expired',
  draft_already_used: 'draft_already_used',
  invalid_amount: 'invalid_amount',
  invalid_currency: 'invalid_currency',
  invalid_date: 'invalid_date',
  account_not_found: 'account_not_found',
  category_not_found: 'category_not_found',
  // Internos → saneados
  draft_dependency_missing: 'draft_dependency_missing',
  confirmation_unknown: 'confirmation_unknown',
  // Internos del executor/orquestación → saneados honestos
  update_not_found: 'llm_unavailable',
  invalid_callback: 'draft_not_found',
};

/**
 * Texto in-band para un código de §4 (o interno saneado). TOTAL: cualquier
 * código desconocido cae en `llm_unavailable` (nunca `undefined` ni texto
 * crudo de un código no previsto).
 */
export function inBandErrorText(locale: Locale, code: string): string {
  const key = IN_BAND_CODE_TO_KEY[code] ?? 'llm_unavailable';
  return BOT_TEXT[key][locale];
}

/** ¿Tiene este código de confirmación un texto in-band directo de §4? */
export function confirmationFailureText(
  locale: Locale,
  code: TelegramConfirmationFailureCode
): string {
  return inBandErrorText(locale, code);
}

// ─────────────────────────────────────────────────────────────────────────────
// Preview del borrador (§3.3) — texto + teclado con botones
// ─────────────────────────────────────────────────────────────────────────────

/** Texto del preview (datos validados, sin score, §3.3/§6.3). */
export function draftPreviewText(locale: Locale, draft: TelegramDraftPreview): string {
  const lines: string[] = [
    draft.direction === 'expense'
      ? BOT_TEXT.preview_title_expense[locale]
      : BOT_TEXT.preview_title_income[locale],
    '',
    `${BOT_TEXT.preview_amount[locale]}: ${formatMoney(draft.amount, draft.currency, locale)}`,
    `${BOT_TEXT.preview_account[locale]}: ${draft.accountName}`,
  ];

  if (draft.category.mode === 'existing') {
    const name = draft.category.nameEs || draft.category.name;
    lines.push(`${BOT_TEXT.preview_category[locale]}: ${name}`);
  } else {
    const label = BOT_TEXT.preview_category_new[locale].replace('{name}', draft.category.name);
    lines.push(`${BOT_TEXT.preview_category[locale]}: ${label}`);
  }

  lines.push(
    `${BOT_TEXT.preview_date[locale]}: ${draft.occurredOn}`,
    `${BOT_TEXT.preview_description[locale]}: ${draft.description}`,
    '',
    BOT_TEXT.preview_window[locale]
  );
  return lines.join('\n');
}

/**
 * Teclado inline del preview: Confirmar / Cancelar (§3.3). Los botones se
 * etiquetan en el idioma del usuario; el `callback_data` es idéntico
 * (contrato de la Bot API, §3.3) y lo construye `buildDraftCallbackData` (C3).
 */
export function draftPreviewKeyboard(locale: Locale, draftId: string): TelegramInlineKeyboardMarkup {
  return {
    inline_keyboard: [
      [
        { text: BOT_TEXT.button_confirm[locale], callback_data: buildDraftCallbackData(draftId, 'confirm') },
        { text: BOT_TEXT.button_cancel[locale], callback_data: buildDraftCallbackData(draftId, 'cancel') },
      ],
    ],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Resultados de confirmación / cancelación (§3.4)
// ─────────────────────────────────────────────────────────────────────────────

function formattedAmount(transaction: { amount: number; currency: string }, locale: Locale): string {
  // El piloto solo propone DOP/USD (§3.3) — la narrowing es segura; el default
  // honesto ante un valor inesperado es DOP (jamás un texto roto).
  const currency = transaction.currency === 'USD' ? 'USD' : 'DOP';
  return formatMoney(transaction.amount, currency, locale);
}

/** Unión completa de resultados de confirmación/cancelación (C6). */
export type TelegramDraftActionResult = ConfirmTelegramDraftResult | CancelTelegramDraftResult;

/**
 * Texto del mensaje tras la acción del botón (§3.4): confirmación (éxito o
 * conciliación idempotente §6.2), cancelación (o su idempotente) o fallo
 * (texto SANEADO del código §4/interno). TOTAL: despacha por `outcome`, así
 * el webhook puede llamarlo con el resultado sin correlacionar la acción.
 */
export function draftActionResultText(locale: Locale, result: TelegramDraftActionResult): string {
  if (!result.ok) {
    return confirmationFailureText(locale, result.code);
  }
  switch (result.outcome) {
    case 'confirmed': {
      const amount = formattedAmount(result.transaction, locale);
      return BOT_TEXT.confirm_success[locale].replace('{amount}', amount);
    }
    case 'already_confirmed': {
      const amount = formattedAmount(result.transaction, locale);
      return BOT_TEXT.confirm_already[locale].replace('{amount}', amount);
    }
    case 'cancelled':
      return BOT_TEXT.cancel_success[locale];
    case 'already_cancelled':
      return BOT_TEXT.cancel_already[locale];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Vínculo (§6.1) — resultado de `/start <código>`
// ─────────────────────────────────────────────────────────────────────────────

export type TelegramLinkOutcome =
  | 'link_success'
  | 'invalid_link_code'
  | 'link_code_expired'
  | 'telegram_already_linked'
  | 'telegram_not_linked';

/** Texto del bot para el resultado del vínculo. */
export function linkResultText(locale: Locale, outcome: TelegramLinkOutcome): string {
  return BOT_TEXT[outcome][locale];
}

// ─────────────────────────────────────────────────────────────────────────────
// Acuse corto del callback (`answerCallbackQuery`, §3.4)
// ─────────────────────────────────────────────────────────────────────────────

/** Texto corto del acuse del botón (quita el «cargando» del cliente). */
export function callbackAnswerText(
  locale: Locale,
  result: ConfirmTelegramDraftResult | CancelTelegramDraftResult
): string {
  if (!result.ok) return BOT_TEXT.callback_answer_error[locale];
  if (result.outcome === 'confirmed' || result.outcome === 'already_confirmed') {
    return BOT_TEXT.callback_answer_confirmed[locale];
  }
  return BOT_TEXT.callback_answer_cancelled[locale];
}
