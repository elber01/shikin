import { describe, expect, it } from 'vitest';
import {
  botText,
  callbackAnswerText,
  draftActionResultText,
  draftPreviewKeyboard,
  draftPreviewText,
  inBandErrorText,
  linkResultText,
  resolveBotLocale,
} from '@/lib/telegram/bot-messages';
import { DRAFT_CALLBACK_PREFIX, parseCallbackData } from '@/lib/telegram/contracts';
import type { TelegramDraftPreview } from '@/lib/services/telegram-draft-service';
import type { ConfirmTelegramDraftResult } from '@/lib/services/telegram-confirmation-service';

/**
 * Incremento C7 — textos del bot (módulo PURO). Spec §3.3/§4/§6.9.
 * Cubierto: locale por `preferredLang` (default es), paridad es/en TOTAL del
 * diccionario (toda clave definida y no vacía en ambos idiomas), textos
 * in-band para TODOS los códigos §4 (nada `undefined` ni crudo), códigos
 * internos proyectados a texto SANEADO, preview con datos validados y botones
 * con `callback_data` parseable (contrato C3), y resultados de
 * confirmación/cancelación (éxito, idempotente, fallo).
 */

const LOCALES = ['es', 'en'] as const;

function previewFixture(overrides?: Partial<TelegramDraftPreview>): TelegramDraftPreview {
  return {
    draftId: 'tgm1draftid01',
    userId: 'tgm1-user',
    connectionId: 'tgm1-conn',
    updateId: 'tgm1-update',
    status: 'pending',
    confirmBy: '2026-12-18T12:15:00.000Z',
    direction: 'expense',
    amount: 250,
    currency: 'DOP',
    accountId: 'tgm1-acc',
    accountName: 'Efectivo',
    accountCurrency: 'DOP',
    category: { mode: 'existing', categoryId: 'tgm1-cat', name: 'Comida', nameEs: 'Comida', nameEn: 'Food' },
    occurredOn: '2026-12-18',
    description: 'Almuerzo',
    ...overrides,
  };
}

describe('resolveBotLocale (§6.9 — preferredLang del usuario)', () => {
  it('mapea preferredLang a locale con es por defecto', () => {
    expect(resolveBotLocale('es')).toBe('es');
    expect(resolveBotLocale('en')).toBe('en');
    expect(resolveBotLocale(null)).toBe('es');
    expect(resolveBotLocale(undefined)).toBe('es');
    expect(resolveBotLocale('fr')).toBe('es');
  });
});

describe('diccionario — paridad es/en total', () => {
  it('toda clave existe y no es vacía en AMBOS idiomas', async () => {
    const { BOT_TEXT } = await import('@/lib/telegram/bot-messages');
    for (const [key, values] of Object.entries(BOT_TEXT)) {
      for (const locale of LOCALES) {
        expect(typeof values[locale], `clave ${key}/${locale}`).toBe('string');
        expect((values[locale] as string).length, `clave ${key}/${locale}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('inBandErrorText (§4 — códigos → texto saneado)', () => {
  it('cubre TODOS los códigos in-band de la spec sin undefined ni texto crudo', async () => {
    const { TELEGRAM_IN_BAND_CODES } = await import('@/lib/telegram/contracts');
    for (const code of TELEGRAM_IN_BAND_CODES) {
      for (const locale of LOCALES) {
        const text = inBandErrorText(locale, code);
        expect(text.length, `${code}/${locale}`).toBeGreaterThan(0);
        expect(text, `${code}/${locale}`).not.toContain(code); // nada verbatim
      }
    }
  });

  it('proyecta códigos INTERNOS a texto SANEADO (jamás verbatim)', () => {
    for (const internal of ['draft_dependency_missing', 'confirmation_unknown', 'update_not_found', 'invalid_callback']) {
      const text = inBandErrorText('es', internal);
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain(internal);
      expect(text).not.toContain('_'); // snake_case interno nunca viaja al usuario
    }
  });

  it('código desconocido ⇒ texto total (llm_unavailable), nunca undefined', () => {
    expect(inBandErrorText('en', 'codigo_inexistente')).toBe(inBandErrorText('en', 'llm_unavailable'));
  });
});

describe('preview del borrador (§3.3 — datos validados + botones)', () => {
  it('texto del preview con monto formateado, cuenta, categoría, fecha y descripción', () => {
    const es = draftPreviewText('es', previewFixture());
    expect(es).toContain('250');
    expect(es).toContain('RD$');
    expect(es).toContain('Efectivo');
    expect(es).toContain('Comida');
    expect(es).toContain('2026-12-18');
    expect(es).toContain('Almuerzo');
    expect(es).not.toContain('tgm1-acc'); // sin ids técnicos
    expect(es).not.toContain('tgm1-cat');
    expect(es.toLowerCase()).not.toContain('confidence');

    const en = draftPreviewText('en', previewFixture());
    expect(en).toContain('Amount');
    expect(en).toContain('Account');
  });

  it('categoría create se muestra como nueva (sin id) y dirección income cambia el título', () => {
    const created = draftPreviewText('es', previewFixture({
      direction: 'income',
      category: { mode: 'create', name: 'Proyecto X' },
    }));
    expect(created).toContain('Proyecto X');
    expect(created).toContain('nueva');
    expect(created).not.toContain('Comida');
  });

  it('teclado: dos botones con callback_data parseable confirm/cancel (contrato C3)', () => {
    const draftId = 'tgm1draftid01';
    const es = draftPreviewKeyboard('es', draftId);
    const en = draftPreviewKeyboard('en', draftId);
    expect(es.inline_keyboard).toHaveLength(1);
    expect(es.inline_keyboard[0]).toHaveLength(2);

    const [confirmEs, cancelEs] = es.inline_keyboard[0];
    expect(parseCallbackData(confirmEs.callback_data)).toEqual({ ok: true, action: 'confirm', draftId });
    expect(parseCallbackData(cancelEs.callback_data)).toEqual({ ok: true, action: 'cancel', draftId });
    expect(confirmEs.callback_data.startsWith(DRAFT_CALLBACK_PREFIX)).toBe(true);

    // El callback_data es idéntico entre idiomas (contrato Bot API); solo el texto cambia.
    expect(confirmEs.callback_data).toBe(draftPreviewKeyboard('en', draftId).inline_keyboard[0][0].callback_data);
    expect(confirmEs.text).not.toBe(en.inline_keyboard[0][0].text);
  });
});

describe('resultados de confirmación/cancelación (§3.4)', () => {
  const transaction = {
    id: 'tx-1',
    amount: 250,
    currency: 'DOP',
    category: 'Comida',
    merchant: null,
    description: 'Almuerzo',
    date: '2026-12-18',
    account: { id: 'tgm1-acc', name: 'Efectivo', currency: 'DOP' },
    account_source: 'account_id',
  } as const;

  it('confirmed ⇒ éxito con monto; already_confirmed ⇒ idempotente sin "nuevo"', () => {
    const success: ConfirmTelegramDraftResult = { ok: true, outcome: 'confirmed', transactionId: 'tx-1', transaction };
    const es = draftActionResultText('es', success);
    expect(es).toContain('250');
    expect(es).toContain('Registrado');

    const already: ConfirmTelegramDraftResult = { ok: true, outcome: 'already_confirmed', transactionId: 'tx-1', transaction };
    expect(draftActionResultText('en', already)).toContain('already');
  });

  it('cancelado / ya cancelado ⇒ textos idempotentes; fallo ⇒ texto saneado del código', () => {
    expect(draftActionResultText('es', { ok: true, outcome: 'cancelled' })).toContain('cancelado');
    expect(draftActionResultText('es', { ok: true, outcome: 'already_cancelled' })).toContain('ya estaba cancelado');
    const failure = draftActionResultText('es', { ok: false, code: 'draft_expired', message: 'x' });
    expect(failure).toContain('expiró');
    expect(failure).not.toContain('draft_expired');
  });

  it('acuse corto del callback: confirmado/cancelado/error', () => {
    expect(callbackAnswerText('es', { ok: true, outcome: 'confirmed', transactionId: 'tx-1', transaction })).toBe('Confirmado');
    expect(callbackAnswerText('es', { ok: true, outcome: 'cancelled' })).toBe('Cancelado');
    expect(callbackAnswerText('en', { ok: false, code: 'draft_already_used', message: 'x' })).toBe('Could not complete');
  });
});

describe('vínculo (§6.1) y textos simples', () => {
  it('resultados del vínculo en ambos idiomas', () => {
    expect(linkResultText('es', 'link_success')).toContain('vinculado');
    expect(linkResultText('en', 'link_success')).toContain('linked');
    expect(linkResultText('es', 'invalid_link_code')).toContain('código');
    expect(linkResultText('es', 'telegram_already_linked')).toContain('ya está vinculado');
    expect(linkResultText('es', 'telegram_not_linked')).toContain('/start');
  });

  it('botText expone el diccionario simple', () => {
    expect(botText('es', 'button_confirm')).toContain('Confirmar');
    expect(botText('en', 'button_confirm')).toContain('Confirm');
  });
});
