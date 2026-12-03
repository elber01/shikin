import { NextResponse } from 'next/server';
import type { ApiTransactionErrorCode } from '@/lib/services/transactions-service';

/**
 * Errores v1 de transacciones — traducción de TRANSPORTE (Fase 2 · paso 10).
 * ---------------------------------------------------------------------------
 * `transactionErrorResponse` estaba **duplicado** en las cuatro rutas v1 de
 * transacciones (`/api/v1/expenses`, `/api/v1/incomes` y sus `[id]`). Esta
 * extracción es **PRESERVADORA**: los status, los códigos y el body v1
 * (`{ success: false, error, message }`) son **exactamente** los mismos.
 *
 * Aquí NO hay reglas de negocio: el código lo decide el servicio
 * (`src/lib/services/transactions-service.ts`) y aquí solo se traduce a
 * status + body (AGENTS.md §5 — "adaptadores delgados").
 */

/** Status HTTP de cada código de error del servicio de transacciones. */
const TRANSACTION_ERROR_STATUS: Record<ApiTransactionErrorCode, number> = {
  not_found: 404,
  invalid_amount: 422,
  invalid_currency: 422,
  invalid_date: 422,
  account_not_found: 422,
  no_account: 422,
};

/**
 * Traduce el código del SERVICIO al status HTTP y al body v1 canónico
 * (`{ success: false, error, message }`).
 */
export function transactionErrorResponse(
  code: ApiTransactionErrorCode,
  msg: string
): NextResponse {
  return NextResponse.json(
    { success: false, error: code, message: msg },
    { status: TRANSACTION_ERROR_STATUS[code] }
  );
}
