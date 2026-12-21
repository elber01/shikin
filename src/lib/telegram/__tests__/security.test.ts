import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  TELEGRAM_RATE_LIMIT_POLICY,
  assessTelegramReadiness,
  buildTelegramDeepLink,
  hashLinkCode,
  isChatAllowed,
  isValidLlmBaseUrl,
  maskTelegramChatIdSuffix,
  parseAllowedChatIds,
  readTelegramEnv,
  resolveBotApiBase,
  sha256Hex,
  telegramRateLimitScope,
  verifyWebhookSecret,
  type TelegramEnv,
} from '@/lib/telegram/security';

/**
 * Incremento C3 — seguridad y configuración del piloto Telegram (PURO: sin
 * red, sin BD, sin `process.env` global — la config se inyecta como Record).
 * Spec: `docs/specs/telegram-agent.md` (§1 allowlist, §2.2 webhook, §6.1 hash).
 */

// ─────────────────────────────────────────────────────────────────────────────
// Hashing SHA-256
// ─────────────────────────────────────────────────────────────────────────────

describe('sha256Hex / hashLinkCode — solo hash, nunca el crudo', () => {
  it('produce el SHA-256 hex canónico (vector conocido)', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('hashLinkCode es sha256Hex y NO contiene el código crudo', () => {
    const code = 'tg-link-9f8e7d6c-secret';
    const hash = hashLinkCode(code);
    expect(hash).toBe(sha256Hex(code));
    expect(hash).not.toContain(code);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('es determinista y sensible a la entrada', () => {
    expect(hashLinkCode('a')).toBe(hashLinkCode('a'));
    expect(hashLinkCode('a')).not.toBe(hashLinkCode('b'));
  });
});

describe('telegramRateLimitScope — cubeto telegram:<sha256(chatId)> (§2.2)', () => {
  it('formato telegram:<64 hex> y NUNCA el chatId crudo', () => {
    const chatId = '428711933';
    const scope = telegramRateLimitScope(chatId);
    expect(scope.startsWith('telegram:')).toBe(true);
    expect(scope).toMatch(/^telegram:[0-9a-f]{64}$/);
    expect(scope).not.toContain(chatId);
  });

  it('chatIds distintos ⇒ cubetos distintos', () => {
    expect(telegramRateLimitScope('1')).not.toBe(telegramRateLimitScope('2'));
  });

  it('la política del cubeto es 30/min fija (constante de la feature, no env)', () => {
    expect(TELEGRAM_RATE_LIMIT_POLICY).toEqual({ limit: 30, windowMs: 60_000 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sufijo enmascarado del identificador externo (§3.1) — nunca el chatId completo
// ─────────────────────────────────────────────────────────────────────────────

describe('maskTelegramChatIdSuffix — sufijo enmascarado, nunca el chatId completo (§3.1)', () => {
  it('id largo (≥ 9) ⇒ SOLO los últimos 4 caracteres, jamás el id completo', () => {
    const chatId = '428711933';
    expect(maskTelegramChatIdSuffix(chatId)).toBe('1933');
    expect(maskTelegramChatIdSuffix(chatId)).not.toContain('428711');
    expect(maskTelegramChatIdSuffix('-1001234567890')).toBe('7890');
  });

  it('id corto (< 9) ⇒ hash corto de 8 hex, jamás el id ni fragmentos del crudo', () => {
    const mask = maskTelegramChatIdSuffix('12345');
    expect(mask).toMatch(/^[0-9a-f]{8}$/);
    expect(mask).not.toContain('12345');
    // Nada del id crudo se filtra por el hash de contexto propio.
    expect(mask).not.toBe(sha256Hex('12345').slice(0, 8));
  });

  it('es consistente: el mismo chat produce SIEMPRE el mismo sufijo (estable en re-vínculos)', () => {
    expect(maskTelegramChatIdSuffix('428711933')).toBe(maskTelegramChatIdSuffix('428711933'));
    expect(maskTelegramChatIdSuffix('12345')).toBe(maskTelegramChatIdSuffix('12345'));
  });

  it('no es correlacionable con el cubeto de rate limit (contexto de dominio propio)', () => {
    const chatId = '12345';
    expect(maskTelegramChatIdSuffix(chatId)).not.toBe(telegramRateLimitScope(chatId).slice(-8));
    expect(telegramRateLimitScope(chatId)).not.toContain(maskTelegramChatIdSuffix(chatId));
  });

  it('ids distintos ⇒ máscaras distintas; ningún input devuelve el id completo', () => {
    expect(maskTelegramChatIdSuffix('428711933')).not.toBe(maskTelegramChatIdSuffix('428711934'));
    expect(maskTelegramChatIdSuffix('12345')).not.toBe(maskTelegramChatIdSuffix('12346'));
    for (const chatId of ['12345', '428711933', '-1001234567890']) {
      expect(maskTelegramChatIdSuffix(chatId)).not.toBe(chatId);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Secreto del webhook — timingSafeEqual sobre SHA-256 (§2.2)
// ─────────────────────────────────────────────────────────────────────────────

describe('verifyWebhookSecret', () => {
  const SECRET = 'whsec-test-value-not-production';

  it('acepta el secreto correcto', () => {
    expect(verifyWebhookSecret(SECRET, SECRET)).toBe(true);
  });

  it('rechaza un secreto incorrecto', () => {
    expect(verifyWebhookSecret('otro-secreto', SECRET)).toBe(false);
  });

  it('rechaza valores ausentes o vacíos en cualquiera de las dos partes', () => {
    expect(verifyWebhookSecret(null, SECRET)).toBe(false);
    expect(verifyWebhookSecret(undefined, SECRET)).toBe(false);
    expect(verifyWebhookSecret('', SECRET)).toBe(false);
    expect(verifyWebhookSecret(SECRET, null)).toBe(false);
    expect(verifyWebhookSecret(SECRET, undefined)).toBe(false);
    expect(verifyWebhookSecret(SECRET, '')).toBe(false);
    expect(verifyWebhookSecret(null, null)).toBe(false);
  });

  it('secretos de LONGITUD DISTINTA no lanzan y no filtran cuál existe', () => {
    expect(verifyWebhookSecret('a', 'un-secreto-mucho-mas-largo')).toBe(false);
    expect(verifyWebhookSecret('un-secreto-mucho-mas-largo', 'a')).toBe(false);
  });

  it('es exacto: un byte de diferencia basta (hash)', () => {
    expect(verifyWebhookSecret(`${SECRET}x`, SECRET)).toBe(false);
    expect(verifyWebhookSecret(`${SECRET} `, SECRET)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Allowlist fail-closed (§1/§2.2)
// ─────────────────────────────────────────────────────────────────────────────

describe('parseAllowedChatIds / isChatAllowed', () => {
  it('CSV vacío o ausente ⇒ allowlist VACÍA (fail-closed)', () => {
    expect(parseAllowedChatIds(null)).toEqual([]);
    expect(parseAllowedChatIds(undefined)).toEqual([]);
    expect(parseAllowedChatIds('')).toEqual([]);
    expect(parseAllowedChatIds('   ')).toEqual([]);
  });

  it('parsea CSV con espacios, descarta entradas vacías y de-duplica', () => {
    expect(parseAllowedChatIds('428711933, 555,42')).toEqual(['428711933', '555', '42']);
    expect(parseAllowedChatIds('42,, 42 ,43,')).toEqual(['42', '43']);
  });

  it('isChatAllowed: comparación EXACTA de strings', () => {
    const allowed = ['428711933'];
    expect(isChatAllowed('428711933', allowed)).toBe(true);
    expect(isChatAllowed(' 428711933', allowed)).toBe(false);
    expect(isChatAllowed('428711934', allowed)).toBe(false);
    expect(isChatAllowed('', allowed)).toBe(false);
    expect(isChatAllowed('428711933', [])).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Config / feature flag (§2.2) — lectura inyectable, sin process.env
// ─────────────────────────────────────────────────────────────────────────────

describe('readTelegramEnv', () => {
  it('lee el set completo de env del piloto', () => {
    const env = readTelegramEnv({
      TELEGRAM_AGENT_ENABLED: '1',
      TELEGRAM_BOT_TOKEN: '123456:ABC-token',
      TELEGRAM_WEBHOOK_SECRET: 'whsec-x',
      TELEGRAM_ALLOWED_CHAT_IDS: '42,43',
      TELEGRAM_BOT_USERNAME: 'MyTestBot',
      LLM_BASE_URL: 'https://llm.example.invalid/v1',
      LLM_MODEL: 'test-model',
      LLM_API_KEY: 'sk-test',
    });
    expect(env).toEqual({
      enabled: true,
      botToken: '123456:ABC-token',
      webhookSecret: 'whsec-x',
      allowedChatIds: ['42', '43'],
      botUsername: 'MyTestBot',
      // C7 (aditivo): costura de pruebas locales para la Bot API; ausente ⇒ null.
      botApiBase: null,
      llm: {
        baseUrl: 'https://llm.example.invalid/v1',
        model: 'test-model',
        apiKey: 'sk-test',
      },
    });
  });

  it('el kill switch exige EXACTAMENTE "1" ("true" NO activa — §2.2)', () => {
    expect(readTelegramEnv({ TELEGRAM_AGENT_ENABLED: '1' }).enabled).toBe(true);
    expect(readTelegramEnv({ TELEGRAM_AGENT_ENABLED: 'true' }).enabled).toBe(false);
    expect(readTelegramEnv({ TELEGRAM_AGENT_ENABLED: 'yes' }).enabled).toBe(false);
    expect(readTelegramEnv({ TELEGRAM_AGENT_ENABLED: '0' }).enabled).toBe(false);
    expect(readTelegramEnv({}).enabled).toBe(false);
  });

  it('strings en blanco cuentan como ausentes (null)', () => {
    const env = readTelegramEnv({
      TELEGRAM_BOT_TOKEN: '   ',
      LLM_BASE_URL: '',
      LLM_MODEL: '  ',
      LLM_API_KEY: '',
    });
    expect(env.botToken).toBeNull();
    expect(env.webhookSecret).toBeNull();
    expect(env.llm.baseUrl).toBeNull();
    expect(env.llm.model).toBeNull();
    expect(env.llm.apiKey).toBeNull();
  });

  it('sin env ⇒ todo nulo/vacío y desactivado (nunca lanza)', () => {
    expect(readTelegramEnv({})).toEqual({
      enabled: false,
      botToken: null,
      webhookSecret: null,
      allowedChatIds: [],
      botUsername: null,
      botApiBase: null,
      llm: { baseUrl: null, model: null, apiKey: null },
    });
  });

  it('C7 (aditivo): lee TELEGRAM_BOT_API_BASE con blank ⇒ null', () => {
    expect(readTelegramEnv({ TELEGRAM_BOT_API_BASE: 'http://127.0.0.1:9/v1' }).botApiBase).toBe(
      'http://127.0.0.1:9/v1'
    );
    expect(readTelegramEnv({ TELEGRAM_BOT_API_BASE: '   ' }).botApiBase).toBeNull();
    expect(readTelegramEnv({}).botApiBase).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// resolveBotApiBase (C7 — aditivo): costura de pruebas locales fail-closed
// ─────────────────────────────────────────────────────────────────────────────

describe('resolveBotApiBase — base de la Bot API (C7)', () => {
  const baseEnv: TelegramEnv = makeEnv({});

  it('ausente ⇒ la base oficial (api.telegram.org)', () => {
    expect(resolveBotApiBase(baseEnv)).toEqual({ mode: 'official' });
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: null })).toEqual({ mode: 'official' });
  });

  it('loopback HTTP en dev/test ⇒ custom (mock local del E2E)', () => {
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'http://127.0.0.1:9/v1' }, 'development')).toEqual({
      mode: 'custom',
      base: 'http://127.0.0.1:9/v1',
    });
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'http://localhost:9/v1' }, 'test')).toEqual({
      mode: 'custom',
      base: 'http://localhost:9/v1',
    });
  });

  it('HTTP NO loopback en dev ⇒ disabled (fail-closed, jamás degrada a la API real)', () => {
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'http://evil.example.invalid/v1' })).toEqual({
      mode: 'disabled',
    });
  });

  it('HTTP loopback en PRODUCCIÓN ⇒ disabled (el token jamás viaja en claro)', () => {
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'http://127.0.0.1:9/v1' }, 'production')).toEqual({
      mode: 'disabled',
    });
  });

  it('HTTPS en producción ⇒ custom; basura ⇒ disabled', () => {
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'https://mock.internal/v1' }, 'production')).toEqual({
      mode: 'custom',
      base: 'https://mock.internal/v1',
    });
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'file:///tmp/x' })).toEqual({ mode: 'disabled' });
    expect(resolveBotApiBase({ ...baseEnv, botApiBase: 'not a url' })).toEqual({ mode: 'disabled' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Deep link del vínculo (Incremento C4 — §6.1)
// ─────────────────────────────────────────────────────────────────────────────

describe('buildTelegramDeepLink', () => {
  it('compone https://t.me/<bot>?start=<código> con un username válido', () => {
    expect(buildTelegramDeepLink('MyBot', 'abc123')).toBe(
      'https://t.me/MyBot?start=abc123'
    );
    expect(buildTelegramDeepLink('Bot_1234', 'abc123')).toBe(
      'https://t.me/Bot_1234?start=abc123'
    );
  });

  it('sin username configurado ⇒ null (la UI muestra la instrucción manual)', () => {
    expect(buildTelegramDeepLink(null, 'abc123')).toBeNull();
  });

  it('un username que no cumple el patrón de Telegram ⇒ null (fail-closed)', () => {
    expect(buildTelegramDeepLink('', 'abc123')).toBeNull();
    expect(buildTelegramDeepLink('@MyBot', 'abc123')).toBeNull(); // con @ no
    expect(buildTelegramDeepLink('abc', 'abc123')).toBeNull(); // < 5 chars
    expect(buildTelegramDeepLink('a'.repeat(33), 'abc123')).toBeNull(); // > 32
    expect(buildTelegramDeepLink('my-bot', 'abc123')).toBeNull(); // guion no
    expect(buildTelegramDeepLink('my bot', 'abc123')).toBeNull(); // espacio no
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Readiness (§2.2): kill switch, secreto, LLM
// ─────────────────────────────────────────────────────────────────────────────

function makeEnv(overrides: Partial<TelegramEnv>): TelegramEnv {
  return {
    enabled: true,
    botToken: '123456:ABC-token',
    webhookSecret: 'whsec-x',
    allowedChatIds: ['42'],
    botUsername: null,
    llm: {
      baseUrl: 'https://llm.example.invalid/v1',
      model: 'test-model',
      apiKey: 'sk-test',
    },
    ...overrides,
  };
}

describe('assessTelegramReadiness', () => {
  it('config completa ⇒ activo, con secreto y con LLM', () => {
    const readiness = assessTelegramReadiness(makeEnv({}));
    expect(readiness.agentActive).toBe(true);
    expect(readiness.webhookAuthConfigured).toBe(true);
    expect(readiness.llmConfigured).toBe(true);
  });

  it('kill switch: flag off O token ausente ⇒ agentActive false', () => {
    expect(assessTelegramReadiness(makeEnv({ enabled: false })).agentActive).toBe(false);
    expect(assessTelegramReadiness(makeEnv({ botToken: null })).agentActive).toBe(false);
  });

  it('sin secreto ⇒ webhookAuthConfigured false (toda petición será 401)', () => {
    expect(assessTelegramReadiness(makeEnv({ webhookSecret: null })).webhookAuthConfigured).toBe(
      false
    );
  });

  it('llmConfigured exige los 3 campos Y base URL válida para el entorno', () => {
    expect(
      assessTelegramReadiness(makeEnv({ llm: { baseUrl: null, model: 'm', apiKey: 'k' } }))
        .llmConfigured
    ).toBe(false);
    expect(
      assessTelegramReadiness(makeEnv({ llm: { baseUrl: 'https://x/v1', model: null, apiKey: 'k' } }))
        .llmConfigured
    ).toBe(false);
    expect(
      assessTelegramReadiness(makeEnv({ llm: { baseUrl: 'https://x/v1', model: 'm', apiKey: null } }))
        .llmConfigured
    ).toBe(false);
    // HTTP no-loopback no sirve NI en dev
    expect(
      assessTelegramReadiness(
        makeEnv({ llm: { baseUrl: 'http://llm.example.invalid/v1', model: 'm', apiKey: 'k' } })
      ).llmConfigured
    ).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Base URL del LLM — HTTPS en prod, loopback HTTP solo en dev
// ─────────────────────────────────────────────────────────────────────────────

describe('isValidLlmBaseUrl', () => {
  it('https: siempre válido (prod y dev)', () => {
    expect(isValidLlmBaseUrl('https://llm.example.invalid/v1', 'production')).toBe(true);
    expect(isValidLlmBaseUrl('https://llm.example.invalid/v1', 'development')).toBe(true);
    expect(isValidLlmBaseUrl('https://llm.example.invalid/v1', 'test')).toBe(true);
  });

  it('http: en PRODUCCIÓN siempre se rechaza (loopback incluido)', () => {
    expect(isValidLlmBaseUrl('http://localhost:11434/v1', 'production')).toBe(false);
    expect(isValidLlmBaseUrl('http://127.0.0.1:8080/v1', 'production')).toBe(false);
    expect(isValidLlmBaseUrl('http://llm.example.invalid/v1', 'production')).toBe(false);
  });

  it('http: en dev SOLO loopback (localhost, 127/8, ::1, *.localhost)', () => {
    expect(isValidLlmBaseUrl('http://localhost:11434/v1', 'development')).toBe(true);
    expect(isValidLlmBaseUrl('http://LOCALHOST:11434/v1', 'development')).toBe(true);
    expect(isValidLlmBaseUrl('http://127.0.0.1:8080/v1', 'development')).toBe(true);
    expect(isValidLlmBaseUrl('http://127.10.20.30:8080/v1', 'development')).toBe(true);
    expect(isValidLlmBaseUrl('http://[::1]:9000/v1', 'development')).toBe(true);
    expect(isValidLlmBaseUrl('http://llm.localhost:9000/v1', 'development')).toBe(true);
  });

  it('http: NO-loopback en dev se rechaza (la key no viaja en claro fuera del host)', () => {
    expect(isValidLlmBaseUrl('http://llm.example.invalid/v1', 'development')).toBe(false);
    expect(isValidLlmBaseUrl('http://192.168.1.10:11434/v1', 'development')).toBe(false);
    expect(isValidLlmBaseUrl('http://0.0.0.0:11434/v1', 'development')).toBe(false);
  });

  it('otros esquemas y basura se rechazan siempre (fail-closed)', () => {
    for (const bad of [
      'file:///tmp/llm',
      'data:text/plain,https://x',
      'ftp://llm.example.invalid',
      'llm.example.invalid',
      'no-es-una-url',
      '',
    ]) {
      expect(isValidLlmBaseUrl(bad, 'production')).toBe(false);
      expect(isValidLlmBaseUrl(bad, 'development')).toBe(false);
    }
  });

  it('URLs con credenciales en el userinfo se rechazan (la key va en el header)', () => {
    expect(isValidLlmBaseUrl('https://user:pass@llm.example.invalid/v1', 'production')).toBe(false);
    expect(isValidLlmBaseUrl('https://user@llm.example.invalid/v1', 'development')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sin logs de secretos — los 3 módulos base del piloto no llaman a console
// ─────────────────────────────────────────────────────────────────────────────

describe('higiene de logging — los módulos base nunca escriben a consola', () => {
  const MODULES = ['contracts.ts', 'security.ts', 'clients.ts'] as const;

  for (const file of MODULES) {
    it(`src/lib/telegram/${file} no contiene llamadas a console.*`, () => {
      const source = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8');
      expect(source).not.toMatch(/\bconsole\./);
    });
  }
});
