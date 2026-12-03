/**
 * Guard del cubeto `mcp:<sha256>` para el transporte `stdio` (spec §2.6).
 * ---------------------------------------------------------------------------
 * En HTTP el cubeto se consume una vez por petición (`authenticateMcpRequest`);
 * por `stdio` no hay peticiones HTTP ⇒ se consume **una vez por invocación de
 * tool** (hook `beforeTool`).
 *
 * Garantías:
 * - El cubeto es el **mismo** (`mcp:<sha256>`) ⇒ el límite es el mismo, y el
 *   cubeto REST (`key:<sha256>`) NO se toca.
 * - El `failMode` es `strict` **fijo**: si el almacén compartido no responde
 *   ⇒ `rate_limit_unavailable` (nunca degradación a memoria).
 * - La key cruda **nunca** aparece en el scope ni en el error.
 */

import { describe, expect, it } from 'vitest';
import { createMcpRateLimitGuard } from '@/lib/auth/mcp-api';
import { McpRateLimitError } from '@/lib/mcp/errors';
import {
  type RateLimitScope,
  type RateLimitStore,
  type RateLimitWindowState,
} from '@/lib/services/rate-limit';

/** Store fake: registra los scopes y puede simular una caída. */
class FakeStore implements RateLimitStore {
  readonly scopes: RateLimitScope[] = [];

  constructor(
    private readonly options: { fail?: boolean } = {}
  ) {}

  async hit(scope: RateLimitScope, nowMs: number, windowMs: number): Promise<RateLimitWindowState> {
    if (this.options.fail) {
      throw new Error('no such table: RateLimitBucket');
    }
    this.scopes.push(scope);
    const hits = this.scopes.filter((s) => s === scope).length;
    return { hits, windowStartMs: nowMs, expiresAtMs: nowMs + windowMs };
  }
}

const HASH = 'a'.repeat(64);

describe('MCP — guard del cubeto `mcp:<sha256>` (transporte stdio)', () => {
  it('consume UN hit por invocación, en el scope `mcp:<hash>`', async () => {
    const store = new FakeStore();
    const guard = createMcpRateLimitGuard(HASH, { store, policy: { limit: 60, windowMs: 60_000 } });

    await guard();
    await guard();

    expect(store.scopes).toEqual([`mcp:${HASH}`, `mcp:${HASH}`]);
    expect(store.scopes[0]).not.toContain('fz_');
  });

  it('al superar el límite lanza `McpRateLimitError(rate_limited)`', async () => {
    const store = new FakeStore();
    const guard = createMcpRateLimitGuard(HASH, { store, policy: { limit: 1, windowMs: 60_000 } });

    await guard(); // 1er hit: OK
    await expect(guard()).rejects.toBeInstanceOf(McpRateLimitError);

    try {
      await guard();
      throw new Error('debería haber lanzado');
    } catch (error) {
      expect(error).toBeInstanceOf(McpRateLimitError);
      expect((error as McpRateLimitError).code).toBe('rate_limited');
      expect((error as McpRateLimitError).message).toMatch(/too many requests/i);
    }
  });

  it('si el almacén compartido falla ⇒ `rate_limit_unavailable` (nunca memoria)', async () => {
    const store = new FakeStore({ fail: true });
    const guard = createMcpRateLimitGuard(HASH, { store });

    await expect(guard()).rejects.toBeInstanceOf(McpRateLimitError);
    try {
      await guard();
      throw new Error('debería haber lanzado');
    } catch (error) {
      expect((error as McpRateLimitError).code).toBe('rate_limit_unavailable');
    }
  });

  it('el guard NO toca el cubeto REST (`key:<hash>`)', async () => {
    const store = new FakeStore();
    const guard = createMcpRateLimitGuard(HASH, { store });

    await guard();

    expect(store.scopes.some((scope) => scope.startsWith('key:'))).toBe(false);
  });
});
