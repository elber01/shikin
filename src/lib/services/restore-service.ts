/**
 * Restore service — importación masiva idempotente de respaldos.
 * ------------------------------------------------------------------
 * Fase 1 (convención 12 — SDD §5): la lógica de `POST /api/restore` (que
 * vivía inline en el route handler) vive AQUÍ. El handler queda como
 * adaptador delgado (sesión → parseo → servicio → status + body).
 *
 * Reglas (IDÉNTICAS a las del handler previo a la Fase 1):
 * 1. **Idempotencia por id** — una cuenta/transacción cuyo id ya existe NO
 *    se vuelve a escribir (el respaldo se puede reimportar sin duplicar).
 * 2. **Preservación de ids** — se respeta el id del respaldo (compatibilidad
 *    con `POST /api/undo` y con los exports de Ajustes/Importar).
 * 3. **`userId` forzado** — siempre el de la sesión; el respaldo NUNCA puede
 *    reasignar datos a otro usuario.
 * 4. **SIN defaults inventados** — los campos obligatorios del schema
 *    (`id`, `name`, `type`, `fromAccountId`, `toAccountId`, `occurredOn`) NO
 *    se rellenan con valores inventados: una fila malformada hace que Prisma
 *    la rechace y la fila **se omite** (no se cuenta en el resultado).
 * 5. **Shape de respuesta intacto** — `{ success, restoredAccounts,
 *    restoredTransactions }`.
 */

import { db } from '@/lib/db';
import { validateTransactionReferencesForUser } from '@/lib/services/reference-ownership';

/**
 * Cuenta de un respaldo (tal y como llega del JSON).
 *
 * Los campos OBLIGATORIOS del schema se declaran obligatorios, pero el JSON
 * puede no traerlos: en ese caso el valor llega `undefined` en runtime y
 * Prisma rechaza la fila (que se omite). NO hay defaults inventados.
 */
interface RestoreAccountInput {
  id: string;
  name: string;
  accountType?: string;
  subType?: string;
  currency?: string;
  currentBalance?: number;
  institution?: string | null;
}

/**
 * Transacción de un respaldo (tal y como llega del JSON).
 *
 * Igual que arriba: `id`, `type`, `fromAccountId`, `toAccountId` y
 * `occurredOn` son obligatorios en el schema y NO se inventan.
 */
interface RestoreTransactionInput {
  id: string;
  type: string;
  amount: number | string;
  currency?: string;
  fromAccountId: string;
  toAccountId: string;
  categoryId?: string | null;
  description?: string | null;
  occurredOn: string;
  tags?: string | string[];
  importSource?: string | null;
}

export interface RestorePayload {
  transactions?: unknown;
  accounts?: unknown;
}

export interface RestoreResult {
  restoredAccounts: number;
  restoredTransactions: number;
}

/**
 * Restaura cuentas y transacciones de un respaldo JSON.
 *
 * Las cuentas se restauran PRIMERO (las transacciones apuntan a ellas).
 *
 * COMPORTAMIENTO IDÉNTICO al handler previo a la Fase 1:
 * - una cuenta o transacción cuyo `id` ya existe NO se reescribe,
 * - una fila malformada (sin campo obligatorio) hace que Prisma la rechace:
 *   las TRANSACCIONES se omiten (el `catch` las salta y NO se cuentan) y las
 *   CUENTAS propagan el error (igual que antes: el import aborta),
 * - `userId` es SIEMPRE el de la sesión.
 */
export async function restoreForUser(
  userId: string,
  payload: RestorePayload
): Promise<RestoreResult> {
  let restoredAccounts = 0;
  let restoredTransactions = 0;

  // ── Cuentas ──
  if (Array.isArray(payload.accounts)) {
    for (const raw of payload.accounts) {
      const a = raw as RestoreAccountInput;

      const existing = await db.account.findUnique({ where: { id: a.id } });
      if (!existing) {
        await db.account.create({
          data: {
            id: a.id,
            userId,
            name: a.name,
            accountType: a.accountType || 'asset',
            subType: a.subType || 'checking',
            currency: a.currency || 'USD',
            currentBalance: a.currentBalance || 0,
            institution: a.institution || null,
          },
        });
        restoredAccounts++;
      }
    }
  }

  // ── Transacciones ──
  if (Array.isArray(payload.transactions)) {
    for (const raw of payload.transactions) {
      const t = raw as RestoreTransactionInput;

      const existing = await db.transaction.findUnique({ where: { id: t.id } });
      if (!existing) {
        try {
          const references = await validateTransactionReferencesForUser(userId, {
            fromAccountId: t.fromAccountId,
            toAccountId: t.toAccountId,
            categoryId: t.categoryId,
          });
          if (!references.ok) continue;

          await db.transaction.create({
            data: {
              id: t.id,
              userId,
              type: t.type,
              amount: Number(t.amount),
              currency: t.currency || 'DOP',
              fromAccountId: t.fromAccountId,
              toAccountId: t.toAccountId,
              categoryId: t.categoryId || null,
              description: t.description || '',
              occurredOn: new Date(t.occurredOn),
              tags:
                typeof t.tags === 'string'
                  ? t.tags
                  : Array.isArray(t.tags)
                    ? t.tags.join(',')
                    : '',
              importSource: t.importSource || 'csv',
            },
          });
          restoredTransactions++;
        } catch {
          // Se omiten las transacciones con referencias inválidas.
        }
      }
    }
  }

  return { restoredAccounts, restoredTransactions };
}
