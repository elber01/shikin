/**
 * POST /api/mcp — servidor MCP de Shikin (Fase 3 · spec `docs/specs/mcp-server.md`).
 * ---------------------------------------------------------------------------
 * Transporte **stateless**: `POST` solamente. `GET`/`DELETE`/`OPTIONS` ⇒ **405**
 * (`method_not_allowed`): un SSE abierto pinnearía la lambda y no hay
 * sesiones que cerrar (el servidor nunca emite `Mcp-Session-Id`).
 *
 * Este handler es un **adaptador delgado** (AGENTS.md §5 — convención 12/14):
 * `auth → permiso → parseo del transporte → servicio → status + forma del body`.
 * NINGUNA regla de negocio vive aquí: las tools invocan la capa de servicios
 * (`src/lib/services/`) y los errores de negocio los devuelve el servicio
 * (verbatim, el mismo código que REST).
 *
 * - Runtime **Node** (Prisma + libSQL no corren en Edge).
 * - `maxDuration = 30` acota el coste de una petición colgada.
 * - Fuera de `/api/v1/**` ⇒ **no toca** el contrato v1 (ni su lock).
 * - **Límites del transporte** (spec §2.3-bis): body ≤ **4 MiB** (⇒ **413**
 *   `payload_too_large`), *batch* ≤ **100** mensajes (⇒ **400**
 *   `invalid_request`) y `MCP-Protocol-Version` validada contra la soportada
 *   por el SDK (⇒ **400** `invalid_request`; si **falta**, se ignora).
 */

import { NextResponse } from 'next/server';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { authenticateMcpRequest } from '@/lib/auth/mcp-api';
import { mcpErrorResponse, type McpTransportErrorCode } from '@/lib/mcp/errors';
import {
  MCP_MAX_BODY_BYTES,
  calledToolName,
  dispatchMcpMessage,
  isSupportedProtocolVersion,
  messageId,
  parseMcpPayload,
  readMcpBody,
} from '@/lib/mcp/dispatch';
import { findMcpTool } from '@/lib/mcp/tools';

export const runtime = 'nodejs';
export const maxDuration = 30;
export const dynamic = 'force-dynamic';

/**
 * Error de transporte: status + envelope JSON-RPC con `data.error`.
 *
 * `message` permite **detallar** el motivo (p. ej. el batch que excede el
 * tope o la versión de protocolo no soportada) sin salir del vocabulario.
 */
function transportError(
  code: McpTransportErrorCode,
  id: string | number | null = null,
  headers?: Record<string, string>,
  message?: string
): NextResponse {
  const response = mcpErrorResponse(code, { id, headers, message });
  return NextResponse.json(response.body, {
    status: response.status,
    headers: response.headers,
  });
}

/** ¿El cliente acepta SSE? (escape hatch por variable de entorno). */
function wantsSse(): boolean {
  return process.env.FINZEN_MCP_RESPONSE === 'sse';
}

export async function POST(req: Request): Promise<NextResponse> {
  // ── 1. Transporte: Content-Type ────────────────────────────────────────
  const contentType = req.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return transportError('unsupported_media_type');
  }

  // ── 2. Transporte: Accept (JSON + SSE, como exige el protocolo MCP) ────
  const accept = req.headers.get('accept') ?? '';
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    return transportError('not_acceptable');
  }

  // ── 3. Transporte: versión del protocolo (opcional, se valida si viene) ─
  // La lista sale del SDK (`SUPPORTED_PROTOCOL_VERSIONS`): no se hardcodea.
  const protocolVersion = req.headers.get('mcp-protocol-version');
  if (protocolVersion !== null && !isSupportedProtocolVersion(protocolVersion)) {
    return transportError(
      'invalid_request',
      null,
      undefined,
      `Unsupported MCP-Protocol-Version: ${protocolVersion}`
    );
  }

  // ── 4. Transporte: tamaño del body declarado (`content-length`) ─────────
  // Rechazo INMEDIATO (413) sin leer el cuerpo: es la primera barrera y no
  // toca ni la BD ni el cubeto de rate limit.
  const declaredLength = Number.parseInt(req.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > MCP_MAX_BODY_BYTES) {
    return transportError('payload_too_large');
  }

  // ── 5. Auth (ApiKey del usuario + cubeto `mcp:<sha256>`, strict) ───────
  const auth = await authenticateMcpRequest(req);
  if (!auth.ok) {
    return transportError(auth.code, null, auth.headers);
  }

  // ── 6. Lectura ACOTADA del cuerpo + parseo (JSON-RPC 2.0) ──────────────
  // El tope (4 MiB) se aplica sobre los bytes REALES: el stream se cancela
  // en cuanto se supera ⇒ el resto del cuerpo no llega a memoria.
  const rawBody = await readMcpBody(req);
  if (!rawBody.ok) {
    return transportError(rawBody.code);
  }

  const payload = parseMcpPayload(rawBody.text);
  if (!payload.ok) {
    return transportError(payload.code, null, undefined, payload.message);
  }

  // ── 7. Permiso por tool (ANTES de ejecutar el handler) ─────────────────
  const ctx = { userId: auth.user.userId, permissions: auth.user.permissions };
  for (const message of payload.messages) {
    const toolName = calledToolName(message);
    if (!toolName) continue;
    const tool = findMcpTool(toolName);
    if (!tool) continue; // El SDK responde "Tool X not found" (error de protocolo).
    if (!ctx.permissions.includes(tool.permission)) {
      return transportError('forbidden', messageId(message));
    }
  }

  // ── 8. Despacho (servidor MCP *stateless*: uno por petición) ───────────
  const responses: JSONRPCMessage[] = [];
  for (const message of payload.messages) {
    const response = await dispatchMcpMessage(message, ctx);
    if (response) responses.push(response);
  }

  // ── 9. Forma de la respuesta ───────────────────────────────────────────
  if (responses.length === 0) {
    // Sólo notificaciones ⇒ 202 Accepted (sin cuerpo), como pide el protocolo.
    return new NextResponse(null, { status: 202 });
  }

  const body = payload.messages.length === 1 ? responses[0] : responses;

  if (wantsSse()) {
    const events = (Array.isArray(body) ? body : [body])
      .map((message) => `event: message\ndata: ${JSON.stringify(message)}\n\n`)
      .join('');
    return new NextResponse(events, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  return new NextResponse(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** `GET` ⇒ 405: en modo *stateless* abriría un SSE *forever* (pinnearía la lambda). */
export async function GET(): Promise<NextResponse> {
  return transportError('method_not_allowed');
}

/** `DELETE` ⇒ 405: no hay sesiones que cerrar (el servidor es *stateless*). */
export async function DELETE(): Promise<NextResponse> {
  return transportError('method_not_allowed');
}

/** `OPTIONS` ⇒ 405: el MCP no es un endpoint público de navegador (sin CORS). */
export async function OPTIONS(): Promise<NextResponse> {
  return transportError('method_not_allowed');
}
