import { describe, expect, it } from 'vitest';
import { translations } from '@/lib/finzen/i18n';
import {
  TELEGRAM_ERROR_CODES,
  TELEGRAM_ERROR_FALLBACK_KEY,
  TelegramProtocolError,
  formatTelegramCountdown,
  parseTelegramConnectionResponse,
  parseTelegramLinkCodeResponse,
  resolveTelegramConnectionState,
  telegramCodeRemainingMs,
  telegramErrorCodeOf,
  telegramErrorI18nKey,
  telegramMaskedChatId,
} from '@/lib/telegram/ui-state';

/**
 * Incremento C8 — máquina de estados UI del piloto Telegram (spec
 * `docs/specs/telegram-agent.md` §3.1/§3.2/§4/§6.8). Módulo PURO, test Node
 * sin jsdom: el `TelegramManager` consume exactamente estas funciones.
 */

const CONNECTED_WIRE = {
  externalIdSuffix: '1801',
  status: 'connected',
  linkedAt: '2026-12-19T10:00:00.000Z',
  revokedAt: null,
  botConfigured: true,
  enabled: true,
} as const;

const REVOKED_WIRE = {
  ...CONNECTED_WIRE,
  status: 'revoked',
  revokedAt: '2026-12-20T09:00:00.000Z',
} as const;

describe('resolveTelegramConnectionState — los 6 estados honestos (§6.8)', () => {
  it('connection null ⇒ desconectado', () => {
    expect(resolveTelegramConnectionState(null)).toBe('disconnected');
  });

  it('enabled=false ⇒ no configurado — NUNCA desconectado (instrucción C8)', () => {
    // Con vínculo revocado y el piloto apagado NO se ofrece un CTA de vínculo
    // falso: el env ausente gana sobre el `status` de la fila.
    expect(resolveTelegramConnectionState({ ...REVOKED_WIRE, enabled: false })).toBe(
      'not_configured'
    );
    expect(resolveTelegramConnectionState({ ...CONNECTED_WIRE, enabled: false })).toBe(
      'not_configured'
    );
  });

  it('botConfigured=false ⇒ no configurado (sin token no hay bot que consuma el código)', () => {
    expect(resolveTelegramConnectionState({ ...CONNECTED_WIRE, botConfigured: false })).toBe(
      'not_configured'
    );
  });

  it('piloto activo ⇒ gana el status de la fila', () => {
    expect(resolveTelegramConnectionState(CONNECTED_WIRE)).toBe('connected');
    expect(resolveTelegramConnectionState(REVOKED_WIRE)).toBe('revoked');
  });
});

describe('parseTelegramConnectionResponse — shape §3.1, sin casts a ciegas', () => {
  it('acepta connection null (sin vínculo)', () => {
    expect(parseTelegramConnectionResponse({ success: true, connection: null })).toBeNull();
  });

  it('acepta el shape §3.1 completo (conectado y revocado)', () => {
    expect(parseTelegramConnectionResponse({ success: true, connection: CONNECTED_WIRE })).toEqual(
      CONNECTED_WIRE
    );
    expect(parseTelegramConnectionResponse({ success: true, connection: REVOKED_WIRE })).toEqual(
      REVOKED_WIRE
    );
  });

  it.each([
    ['sin success', { connection: null }],
    ['success false', { success: false, connection: null }],
    ['connection ausente', { success: true }],
    ['status fuera de enum', { success: true, connection: { ...CONNECTED_WIRE, status: 'pending' } }],
    ['chatId completo en vez de sufijo', { success: true, connection: { ...CONNECTED_WIRE, externalIdSuffix: '' } }],
    ['linkedAt no ISO', { success: true, connection: { ...CONNECTED_WIRE, linkedAt: 'ayer' } }],
    ['revokedAt no ISO', { success: true, connection: { ...REVOKED_WIRE, revokedAt: 'mañana' } }],
    ['flag no booleana', { success: true, connection: { ...CONNECTED_WIRE, enabled: '1' } }],
    ['connection no objeto', { success: true, connection: 42 }],
  ])('rechaza %s con TelegramProtocolError', (_name, body) => {
    expect(() => parseTelegramConnectionResponse(body)).toThrow(TelegramProtocolError);
  });
});

describe('parseTelegramLinkCodeResponse — shape §3.2 (el código vive SOLO aquí)', () => {
  it('acepta el shape con bot sin configurar (botUsername/deepLink null)', () => {
    const wire = {
      code: 'a'.repeat(32),
      expiresAt: '2026-12-20T10:10:00.000Z',
      ttlSeconds: 600,
      botUsername: null,
      deepLink: null,
    };
    expect(parseTelegramLinkCodeResponse({ success: true, linkCode: wire })).toEqual(wire);
  });

  it('acepta el shape con deep link compuesto', () => {
    const wire = {
      code: 'b'.repeat(32),
      expiresAt: '2026-12-20T10:10:00.000Z',
      ttlSeconds: 600,
      botUsername: 'ShikinTestBot',
      deepLink: `https://t.me/ShikinTestBot?start=${'b'.repeat(32)}`,
    };
    expect(parseTelegramLinkCodeResponse({ success: true, linkCode: wire })).toEqual(wire);
  });

  it.each([
    ['linkCode ausente', { success: true }],
    ['código vacío', { success: true, linkCode: { code: '', ttlSeconds: 600, expiresAt: '2026-12-20T10:10:00.000Z', botUsername: null, deepLink: null } }],
    ['ttl no positivo', { success: true, linkCode: { code: 'x', ttlSeconds: 0, expiresAt: '2026-12-20T10:10:00.000Z', botUsername: null, deepLink: null } }],
    ['botUsername no string/null', { success: true, linkCode: { code: 'x', ttlSeconds: 600, expiresAt: '2026-12-20T10:10:00.000Z', botUsername: 7, deepLink: null } }],
  ])('rechaza %s', (_name, body) => {
    expect(() => parseTelegramLinkCodeResponse(body)).toThrow(TelegramProtocolError);
  });
});

describe('telegramErrorCodeOf — código snake_case del body de error', () => {
  it('extrae el código de { success:false, error }', () => {
    expect(telegramErrorCodeOf({ success: false, error: 'telegram_already_linked' })).toBe(
      'telegram_already_linked'
    );
  });

  it.each([
    [null],
    ['texto plano'],
    [{ error: 'No Snake' }],
    [{ error: 42 }],
    [{}],
  ] as unknown[][])(`devuelve null ante %p`, (body) => {
    expect(telegramErrorCodeOf(body)).toBeNull();
  });
});

describe('telegramErrorI18nKey — errores §4 → i18n (una sola fuente, es+en)', () => {
  it('mapea cada código conocido a telegram.error.<código>', () => {
    for (const code of TELEGRAM_ERROR_CODES) {
      expect(telegramErrorI18nKey(code)).toBe(`telegram.error.${code}`);
    }
  });

  it('código desconocido o ausente ⇒ fallback (jamás texto crudo)', () => {
    expect(telegramErrorI18nKey('codigo_nuevo_imprevisto')).toBe(TELEGRAM_ERROR_FALLBACK_KEY);
    expect(telegramErrorI18nKey(null)).toBe(TELEGRAM_ERROR_FALLBACK_KEY);
    expect(telegramErrorI18nKey(undefined)).toBe(TELEGRAM_ERROR_FALLBACK_KEY);
  });

  it('TODAS las claves de error existen en es y en con texto no vacío', () => {
    for (const code of TELEGRAM_ERROR_CODES) {
      const key = `telegram.error.${code}`;
      expect(translations.es[key].trim().length).toBeGreaterThan(0);
      expect(translations.en[key].trim().length).toBeGreaterThan(0);
    }
    expect(translations.es[TELEGRAM_ERROR_FALLBACK_KEY].trim().length).toBeGreaterThan(0);
    expect(translations.en[TELEGRAM_ERROR_FALLBACK_KEY].trim().length).toBeGreaterThan(0);
  });
});

describe('presentación pura — máscara del chat y countdown (§6.8)', () => {
  it('telegramMaskedChatId nunca muestra el identificador completo', () => {
    expect(telegramMaskedChatId('1801')).toBe('•••• 1801');
    expect(telegramMaskedChatId('a1b2c3d4')).not.toBe('a1b2c3d4');
  });

  it('telegramCodeRemainingMs: nace con el TTL completo y clampa a 0', () => {
    const linkCode = { expiresAt: '2026-12-20T10:10:00.000Z', ttlSeconds: 600 };
    // Sin tick (nowMs null) ⇒ TTL completo, sin salto.
    expect(telegramCodeRemainingMs(linkCode, null)).toBe(600_000);
    expect(telegramCodeRemainingMs(linkCode, Date.parse(linkCode.expiresAt) - 90_500)).toBe(90_500);
    expect(telegramCodeRemainingMs(linkCode, Date.parse(linkCode.expiresAt) + 1)).toBe(0);
    // expiresAt corrupto (defensivo): 0, nunca negativo.
    expect(telegramCodeRemainingMs({ expiresAt: 'no-fecha', ttlSeconds: 600 }, 0)).toBe(0);
  });

  it('formatTelegramCountdown: m:ss, techo por exceso, sin negativos', () => {
    expect(formatTelegramCountdown(600_000)).toBe('10:00');
    expect(formatTelegramCountdown(599_000)).toBe('9:59'); // ceil del segundo en curso
    expect(formatTelegramCountdown(599_001)).toBe('10:00'); // aún un tick de 10:00
    expect(formatTelegramCountdown(59_400)).toBe('1:00'); // ceil: aún un tick de 1:00
    expect(formatTelegramCountdown(59_000)).toBe('0:59');
    expect(formatTelegramCountdown(0)).toBe('0:00');
    expect(formatTelegramCountdown(-5)).toBe('0:00');
  });
});
