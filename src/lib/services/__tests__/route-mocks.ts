import type { ApiKeyUser } from '@/lib/auth/api-key';

/**
 * Mocks compartidos por los tests de ROUTA (nivel HTTP) de la Fase 1.
 *
 * Los handlers se prueban contra la BD REAL (SQLite temporal) pero con la
 * AUTH simulada: así el test no depende de la tabla `ApiKey` ni del limitador
 * compartido (que en test escribiría filas en la BD temporal).
 *
 * El mock de auth REPRODUCE el comportamiento observable de
 * `authenticateV1Request`: sin key → 401 `missing_api_key`; con key → el
 * usuario de prueba.
 */

export interface AuthMockState {
  userId: string;
  email: string;
  name: string;
  permissions: string[];
}

/** Sustituye `@/lib/auth/v1-api` en un test de ruta. */
export function createV1AuthMock(state: AuthMockState) {
  return {
    authenticateV1Request: async (req: Request) => {
      const key = req.headers.get('x-api-key') ?? req.headers.get('authorization');
      if (!key) {
        const { NextResponse } = await import('next/server');
        return {
          ok: false,
          response: NextResponse.json(
            {
              success: false,
              error: 'missing_api_key',
              message: 'Provide an API key via X-API-Key or Authorization: Bearer',
            },
            { status: 401 }
          ),
        };
      }

      const user: ApiKeyUser = {
        userId: state.userId,
        email: state.email,
        name: state.name,
        permissions: state.permissions,
      };
      return { ok: true, user, keyHash: 'hash-de-prueba-nunca-real' };
    },
    hasPermission: (user: ApiKeyUser | null, permission: string): boolean =>
      !!user && user.permissions.includes(permission),
  };
}

/** Petición con la key de prueba (la key NUNCA se loguea). */
export function requestWithKey(url: string): Request {
  return new Request(url, { headers: { 'x-api-key': 'fz_test_key_de_prueba' } });
}
