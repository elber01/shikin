import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { __setAuthRateLimitStoreForTests } from '@/lib/auth/auth-rate-limit';
import { InMemoryRateLimitStore } from '@/lib/services/rate-limit';
import type { SendPasswordResetEmailInput } from '@/lib/mailer/email';

/**
 * Ola 2 · Paso 3 — contrato de `POST /api/auth/forgot-password`
 * (spec `docs/specs/auth-hardening.md` §2/§3/§4).
 *
 * La BD es la temporal real del harness (nunca `db/custom.db` ni Turso) con
 * `ensureDb` como no-op (patrón `db-types.db.test.ts`); el mailer se mockea
 * (fake que registra llamadas) y el cubeto usa un store en memoria inyectado
 * (`__setAuthRateLimitStoreForTests`) para que las políticas sean
 * deterministas.
 *
 * Contrato central: **SIEMPRE 200 `{ success: true }`** — también para emails
 * inexistentes, bodies no-JSON y emails sin campo (anti-enumeración). Los
 * únicos caminos no-200 son 429 (cubetos) y 500 (fallo inesperado).
 */

type FakeMailerOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_configured' | 'http_error' | 'network_error' | 'timeout' | 'invalid_request';
    };

const mailerState = vi.hoisted((): {
  calls: Array<{ to: string; resetUrl: string; locale: string }>;
  outcome: FakeMailerOutcome;
} => ({
  calls: [],
  outcome: { ok: true },
}));

vi.mock('@/lib/mailer/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mailer/email')>();
  return {
    ...actual,
    sendPasswordResetEmail: vi.fn(
      async (input: SendPasswordResetEmailInput): Promise<FakeMailerOutcome> => {
        mailerState.calls.push({
          to: input.to,
          resetUrl: input.resetUrl,
          locale: input.locale,
        });
        return mailerState.outcome;
      }
    ),
  };
});

// La BD sigue siendo la temporal real; solo se sustituye el bootstrap.
vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return { ...actual, ensureDb: async () => {} };
});

const { POST } = await import('@/app/api/auth/forgot-password/route');

const USER_ID = 'forgot-route-user';
const USER_EMAIL = 'forgot-route@example.invalid';
const USER_BUCKET_ID = 'forgot-route-bucket-user';
const USER_BUCKET_EMAIL = 'forgot-route-bucket@example.invalid';
const USER_SENDFAIL_ID = 'forgot-route-sendfail-user';
const USER_SENDFAIL_EMAIL = 'forgot-route-sendfail@example.invalid';
const ALL_USER_IDS = [USER_ID, USER_BUCKET_ID, USER_SENDFAIL_ID] as const;

function request(emailBody: unknown, ip = '203.0.113.7'): Request {
  return new Request('http://localhost/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: typeof emailBody === 'string' ? emailBody : JSON.stringify(emailBody),
  });
}

/**
 * Hermeticidad de entorno: el route resuelve `process.env.NEXTAUTH_URL?.trim()
 * || origin`. El `.env` local de desarrollo define NEXTAUTH_URL (y Vitest
 * carga los `.env` del proyecto), lo que rompía el caso documentado
 * «sin NEXTAUTH_URL ⇒ el origin de la petición». Se elimina antes de cada
 * test y se restaura al final (cada archivo de test vive en su propio worker,
 * pero restaurar es la conducta correcta).
 */
const ORIGINAL_NEXTAUTH_URL = process.env.NEXTAUTH_URL;

beforeEach(() => {
  delete process.env.NEXTAUTH_URL;
  __setAuthRateLimitStoreForTests(new InMemoryRateLimitStore());
  mailerState.calls.length = 0;
  mailerState.outcome = { ok: true };
});

afterEach(() => {
  __setAuthRateLimitStoreForTests(null);
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (ORIGINAL_NEXTAUTH_URL !== undefined) {
    process.env.NEXTAUTH_URL = ORIGINAL_NEXTAUTH_URL;
  }
  await db.user.deleteMany({ where: { id: { in: [...ALL_USER_IDS] } } });
  await db.$disconnect();
  Reflect.deleteProperty(globalThis, 'prisma');
});

describe('POST /api/auth/forgot-password — contrato anti-enumeración', () => {
  it('email existente ⇒ 200 { success: true } + token + email enviado', async () => {
    await db.user.create({
      data: {
        id: USER_ID,
        email: USER_EMAIL,
        passwordHash: 'not-a-real-hash',
      },
    });
    // Conteo SCOPED por userId: los ficheros de test comparten la BD temporal
    // (workers en paralelo) y un conteo global sería una carrera.
    const tokensBefore = await db.passwordResetToken.count({ where: { userId: USER_ID } });

    const res = await POST(request({ email: USER_EMAIL }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(await db.passwordResetToken.count({ where: { userId: USER_ID } })).toBe(
      tokensBefore + 1
    );
    expect(mailerState.calls).toHaveLength(1);
    expect(mailerState.calls[0].to).toBe(USER_EMAIL);
    // NEXTAUTH_URL sin definir en tests ⇒ el origin de la petición.
    expect(mailerState.calls[0].resetUrl).toMatch(
      /^http:\/\/localhost\/reset-password\?token=[A-Za-z0-9_-]{43}$/
    );
  });

  it('email inexistente ⇒ la MISMA respuesta 200, sin email ni token', async () => {
    const res = await POST(request({ email: 'nadie-existe@example.invalid' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    // Sin usuario no puede haber token asociado (FK) y no hay envío.
    expect(mailerState.calls).toHaveLength(0);
    expect(
      await db.passwordResetToken.count({
        where: { user: { email: 'nadie-existe@example.invalid' } },
      })
    ).toBe(0);
  });

  it('body mal formado o sin email ⇒ igualmente 200 (nada que revelar)', async () => {
    // Body que no es JSON.
    const notJson = await POST(request('esto-no-es-json{'));
    expect(notJson.status).toBe(200);
    expect(await notJson.json()).toEqual({ success: true });

    // JSON válido sin campo email.
    const noEmail = await POST(request({}));
    expect(noEmail.status).toBe(200);

    // Email con tipo inválido.
    const wrongType = await POST(request({ email: 12345 }));
    expect(wrongType.status).toBe(200);

    expect(mailerState.calls).toHaveLength(0);
  });

  it('cubeto por IP: 10 solicitudes OK y la 11ª ⇒ 429 rate_limited con headers', async () => {
    // Emails distintos: el cubeto por email (3/10min) no interfiere; el de IP
    // (10/10min) sí — mismo IP en las 11 peticiones.
    for (let i = 0; i < 10; i++) {
      const res = await POST(request({ email: `ip-limit-${i}@example.invalid` }));
      expect(res.status).toBe(200);
    }

    const eleventh = await POST(request({ email: 'ip-limit-11@example.invalid' }));
    expect(eleventh.status).toBe(429);
    const body = (await eleventh.json()) as { success: boolean; error: string; message: string };
    expect(body.success).toBe(false);
    expect(body.error).toBe('rate_limited');
    expect(body.error).toMatch(/^[a-z0-9_]+$/);
    // Headers del 429 (mismo shape que v1).
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(eleventh.headers.get('x-ratelimit-limit')).toBe('10');
    // Los 11 emails son inexistentes ⇒ nunca hubo envío (el cubeto de IP
    // bloquea ANTES del servicio; el resto de assuredores del test son los
    // 200/429 y los headers).
    expect(mailerState.calls).toHaveLength(0);
  });

  it('cubeto por email: 3 solicitudes OK y la 4ª ⇒ 429 (aunque cambie la IP)', async () => {
    await db.user.create({
      data: {
        id: USER_BUCKET_ID,
        email: USER_BUCKET_EMAIL,
        passwordHash: 'not-a-real-hash',
      },
    });
    const ip = (i: number) => `198.51.100.${i}`;
    for (let i = 0; i < 3; i++) {
      const res = await POST(request({ email: USER_BUCKET_EMAIL }, ip(i)));
      expect(res.status).toBe(200);
    }
    expect(mailerState.calls).toHaveLength(3);

    // El cubeto es por email NORMALIZADO: la 4ª desde otra IP también cae.
    const fourth = await POST(request({ email: USER_BUCKET_EMAIL.toUpperCase() }, ip(99)));
    expect(fourth.status).toBe(429);
    const body = (await fourth.json()) as { success: boolean; error: string };
    expect(body.error).toBe('rate_limited');
    expect(mailerState.calls).toHaveLength(3);
  });

  it('fallo de entrega ⇒ sigue 200 y el log saneado no lleva email ni token', async () => {
    await db.user.create({
      data: {
        id: USER_SENDFAIL_ID,
        email: USER_SENDFAIL_EMAIL,
        passwordHash: 'not-a-real-hash',
      },
    });
    mailerState.outcome = { ok: false, reason: 'http_error' };
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const res = await POST(request({ email: USER_SENDFAIL_EMAIL }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(logSpy).toHaveBeenCalledWith(
      '[finzen] POST /api/auth/forgot-password email delivery failed',
      { reason: 'send_failed' }
    );
    // El log saneado NUNCA lleva el email, la URL ni el token.
    const logged = logSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(USER_SENDFAIL_EMAIL);
    expect(logged).not.toContain('reset-password?token=');
  });
});