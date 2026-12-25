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
 *
 * ── Auditoría de moneda por defecto (T1.6, ola 1 — cierre 24-dic-2026) ──
 * Tabla completa ocurrencia ⇒ clasificación ⇒ acción (Q6 del dueño: los
 * defaults DOP del contrato v1 CONGELADO se mantienen; solo se corrigieron
 * las superficies NO congeladas):
 *
 * | Occurrencia                                | Clasificación        | Acción                          |
 * |--------------------------------------------|----------------------|---------------------------------|
 * | `transactions-service.ts` `parseCurrency`   | v1 congelado (D8/33a)| NO tocar (coerción DOP\|USD)    |
 * |   (DOP\|USD, coerción silenciosa)           |                      |                                 |
 * | `accounts-service.ts` default DOP al crear  | v1 congelado         | NO tocar                        |
 * | `analytics-service.ts` summary fallback DOP | v1 congelado (33b)   | NO tocar (summary no convierte) |
 * | Docs `v1/{accounts,expenses,incomes}`       | v1 congelado         | NO tocar                        |
 * | `db.ts` seed `baseCurrency: 'DOP'`          | solo dev             | NO tocar                        |
 * | `v1-helpers.ts` param `preferredCurrency`   | dead-ish (v1)        | opcional, no urgente            |
 * | **`restore-service.ts` `t.currency\|\|'DOP'`**| **NO congelado**     | **CORREGIDO ⇒ baseCurrency**    |
 * | **`onboarding-wizard.tsx` `useState('DOP')`**| **NO congelado**     | **CORREGIDO ⇒ store.baseCurrency**|
 * | **`ocr.ts` detección de moneda**            | **NO congelado**     | **VERIFICADO: bytes íntegros**  |
 * |   (regex `€` posiblemente corrupto)         |                      | (`\b€\b\|\bEUR\b` OK); el       |
 * |                                            |                      | fallback delega en `baseCurrency`|
 * |                                            |                      | en el call-site (`ocr-flow.tsx`)|
 */

import { db } from '@/lib/db';
import { isCurrencyCode } from '@/lib/finzen/domain';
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

  // T1.6: la moneda de respaldo de una transacción sin `currency` es la
  // `baseCurrency` del usuario (antes se hardcodeaba 'DOP'). Se lee UNA vez
  // por lote; se valida con el guard canónico (`isCurrencyCode`) y una
  // `baseCurrency` inválida/ausente cae al default del schema ('USD'),
  // nunca a 'DOP' (mismo patrón que `loadData` en el store).
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { baseCurrency: true },
  });
  const fallbackCurrency = isCurrencyCode(user?.baseCurrency) ? user.baseCurrency : 'USD';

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
              // T1.6: fallback = baseCurrency del usuario (validada), no 'DOP'.
              currency: t.currency || fallbackCurrency,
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
