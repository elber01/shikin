import type {
  AccountDto,
  BudgetItemDto,
  CategoryDto,
  TransactionDto,
} from '@/types/db';

/** Tipos de eliminación que pueden deshacerse desde la UI. */
export type UndoKind = 'transaction' | 'account' | 'category' | 'budget_item' | 'import_batch';

/** Ventana de deshacer visible para el usuario. */
export const UNDO_WINDOW_MS = 10_000;

/** Cota máxima de filas que puede revertir una importación masiva. */
export const UNDO_MAX_BATCH = 500;

/**
 * Los snapshots de undo se DERIVAN de los DTOs (`src/types/db.ts`) con
 * `Pick<Dto, …>` sobre EXACTAMENTE los mismos campos que antes ⇒
 *
 * - el **hash del recibo HMAC no cambia** (mismos nombres de campo, mismos
 *   valores ⇒ mismo `stableStringify` ⇒ misma firma), y
 * - el snapshot queda atado al DTO: si el schema cambia, el snapshot cambia
 *   con él (nunca se desincroniza).
 *
 * ⚠️ **Excepción documentada (Ola 3 · F2):** `BudgetItemUndoSnapshot` ganó
 * `currency` ⇒ el hash del recibo de partida CAMBIA de shape. Los recibos de
 * partida emitidos antes de ese deploy fallan con `invalid_undo_payload` al
 * verificarse (la ventana de undo es de 10 s — aceptable; documentado en
 * `docs/specs/undo.md`).
 */
export type TransactionUndoSnapshot = Pick<
  TransactionDto,
  | 'id'
  | 'type'
  | 'amount'
  | 'currency'
  | 'fromAccountId'
  | 'toAccountId'
  | 'categoryId'
  | 'description'
  | 'occurredOn'
  | 'tags'
  | 'importSource'
  | 'createdAt'
  | 'updatedAt'
>;

export type AccountUndoSnapshot = Pick<
  AccountDto,
  | 'id'
  | 'name'
  | 'accountType'
  | 'subType'
  | 'currency'
  | 'currentBalance'
  | 'institution'
  | 'lastFour'
>;

export type CategoryUndoSnapshot = Pick<
  CategoryDto,
  | 'id'
  | 'name'
  | 'nameEs'
  | 'nameEn'
  | 'icon'
  | 'color'
  | 'direction'
  | 'isSystem'
  | 'sortOrder'
>;

export type BudgetItemUndoSnapshot = Pick<
  BudgetItemDto,
  'id' | 'budgetId' | 'categoryId' | 'plannedAmount' | 'currency' | 'alertThresholdPct'
>;

/** Fila mínima de un lote importado (para poder revertirla). */
export type ImportBatchUndoRow = Pick<TransactionDto, 'id' | 'updatedAt' | 'tags'> & {
  importSource: 'csv' | 'bank';
};

export interface ImportBatchUndoSnapshot {
  batchId: string;
  transactions: ImportBatchUndoRow[];
}

export type UndoCommand =
  | { kind: 'transaction'; snapshot: TransactionUndoSnapshot; receipt: string }
  | { kind: 'account'; snapshot: AccountUndoSnapshot; receipt: string }
  | { kind: 'category'; snapshot: CategoryUndoSnapshot; receipt: string }
  | { kind: 'budget_item'; snapshot: BudgetItemUndoSnapshot; receipt: string }
  | { kind: 'import_batch'; snapshot: ImportBatchUndoSnapshot; receipt: string };

export interface UndoDeletion<TSnapshot> {
  snapshot: TSnapshot;
  undoReceipt: string;
}

export type UndoErrorCode =
  | 'unauthorized'
  | 'invalid_undo_payload'
  | 'not_found'
  | 'invalid_transaction'
  | 'invalid_account'
  | 'invalid_category'
  | 'invalid_budget_item'
  | 'undo_batch_too_large'
  | 'undo_conflict'
  | 'undo_dependency_missing'
  | 'undo_batch_conflict'
  | 'undo_failed';

export interface UndoEntitySuccessResult {
  success: true;
  kind: 'transaction' | 'account' | 'category' | 'budget_item';
  outcome: 'restored' | 'already_restored';
  restoredId: string;
}

export interface UndoImportBatchSuccessResult {
  success: true;
  kind: 'import_batch';
  outcome: 'removed' | 'already_removed';
  deletedCount: number;
  skippedCount: number;
}

export interface UndoErrorResult {
  success: false;
  error: UndoErrorCode;
  message?: string;
  changedCount?: number;
  dependency?: string;
}

export type UndoServiceResult =
  | UndoEntitySuccessResult
  | UndoImportBatchSuccessResult
  | UndoErrorResult;
