/**
 * Dispatcher del servidor MCP (Fase 3 · spec `docs/specs/mcp-server.md` §2–§4).
 * ---------------------------------------------------------------------------
 * El servidor MCP es **stateless**: cada petición HTTP crea su propio
 * `McpServer`, entrega **un** mensaje JSON-RPC y recoge **una** respuesta.
 * Por eso el transporte es un *one-shot*: no hay sesión, ni `Mcp-Session-Id`,
 * ni estado entre invocaciones (en Vercel no hay afinidad de lambda).
 *
 * El dispatcher es un **adaptador delgado**: parseo del transporte → permiso →
 * validación de forma (la hace el SDK con los schemas) → servicio (lo hace
 * `tools.ts`) → forma del resultado. NINGUNA regla de negocio vive aquí.
 */

import {
  SUPPORTED_PROTOCOL_VERSIONS,
  type MessageExtraInfo,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { createShikinMcpServer } from './server';
import type { McpToolContext } from './tools';

// ─────────────────────────────────────────────────────────────────────────────
// Límites del transporte (spec §2.3 y §2.3-bis)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Tope del **cuerpo** de la petición: **4 MiB** (el valor por defecto del SDK).
 *
 * El SDK lo aplica en su transporte HTTP; nuestro adaptador *one-shot* lo
 * aplica **con el mismo valor** (spec §2.3-bis, consecuencia (a)).
 */
export const MCP_MAX_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Tope de mensajes por *batch*: **100** (el `MAX_BATCH_SIZE` del SDK).
 *
 * Sin este tope, un *batch* de tamaño arbitrario amplificaría el coste de una
 * sola petición (1 hit del cubeto `mcp:` × N tool calls).
 */
export const MCP_MAX_BATCH_SIZE = 100;

/**
 * ¿La versión de protocolo de la cabecera `MCP-Protocol-Version` está
 * soportada?
 *
 * La lista sale **del SDK** (`SUPPORTED_PROTOCOL_VERSIONS`): no se hardcodea
 * ⇒ el servidor acepta exactamente las versiones que el SDK acepta.
 */
export function isSupportedProtocolVersion(version: string): boolean {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(version);
}

/**
 * Transporte *one-shot*: entrega un mensaje y captura la respuesta.
 *
 * El SDK (`Protocol.connect`) **reemplaza** `onmessage`/`onerror`/`onclose`
 * por sus propios manejadores ⇒ hay que entregar el mensaje **después** de
 * `connect()`.
 */
class OneShotTransport implements Transport {
  onmessage?:
    | (<T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => void)
    | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onclose?: (() => void) | undefined;
  sessionId?: string | undefined;

  private resolveResponse: ((message: JSONRPCMessage) => void) | null = null;

  /** Se resuelve con la primera respuesta que el servidor envíe. */
  readonly response: Promise<JSONRPCMessage>;

  constructor() {
    this.response = new Promise<JSONRPCMessage>((resolve) => {
      this.resolveResponse = resolve;
    });
  }

  async start(): Promise<void> {
    // Nada que arrancar: el transporte es de un solo mensaje.
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.resolveResponse?.(message);
  }

  async close(): Promise<void> {
    // El cierre real lo hace `server.close()`.
  }
}

/** ¿Es una notificación JSON-RPC (no lleva `id` ⇒ no hay respuesta)? */
export function isJsonRpcNotification(message: JSONRPCMessage): boolean {
  return 'method' in message && !('id' in message);
}

/**
 * Procesa **un** mensaje JSON-RPC contra el servidor MCP.
 *
 * - Las **notificaciones** no producen respuesta (`undefined`).
 * - Los **requests** producen un mensaje JSON-RPC (resultado o error).
 */
export async function dispatchMcpMessage(
  message: JSONRPCMessage,
  ctx: McpToolContext
): Promise<JSONRPCMessage | undefined> {
  const server = createShikinMcpServer(ctx);
  const transport = new OneShotTransport();

  await server.connect(transport);
  transport.onmessage?.(message);

  if (isJsonRpcNotification(message)) {
    await server.close();
    return undefined;
  }

  const response = await transport.response;
  await server.close();
  return response;
}

/**
 * Nombre de la tool invocada por un mensaje `tools/call` (`null` si el
 * mensaje no es una invocación de tool).
 */
export function calledToolName(message: JSONRPCMessage): string | null {
  if (!('method' in message) || message.method !== 'tools/call') return null;
  const params = (message as { params?: { name?: unknown } }).params;
  const name = params?.name;
  return typeof name === 'string' ? name : null;
}

/** `id` del mensaje JSON-RPC (o `null`). */
export function messageId(message: JSONRPCMessage): string | number | null {
  const id = (message as { id?: unknown }).id;
  if (typeof id === 'string' || typeof id === 'number') return id;
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Lectura acotada del cuerpo (transporte)
// ─────────────────────────────────────────────────────────────────────────────

/** Resultado de la lectura acotada del cuerpo de la petición. */
export type McpBodyResult =
  | { ok: true; text: string; bytes: number }
  | { ok: false; code: 'invalid_json' | 'payload_too_large' };

/** Tamaño en bytes de un texto (UTF-8). */
function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Lee el cuerpo de la petición **acotado** a `maxBytes`.
 *
 * Se lee el `ReadableStream` **por trozos**: en cuanto se supera el tope se
 * **cancela** el stream (el resto del cuerpo no se trae a memoria) y se
 * devuelve `payload_too_large`. El tamaño **real** en bytes se cuenta sobre
 * los bytes recibidos, no sobre una estimación.
 *
 * - Cuerpo que no se puede leer (petición abortada) ⇒ `invalid_json`
 *   (el mensaje nunca sale del servidor).
 * - Cuerpo sin *stream* (p. ej. ya consumido) ⇒ se lee como texto y se
 *   comprueba su tamaño en bytes.
 */
export async function readMcpBody(
  request: Request,
  maxBytes: number = MCP_MAX_BODY_BYTES
): Promise<McpBodyResult> {
  const stream = request.body;

  if (!stream) {
    try {
      const text = await request.text();
      const bytes = utf8ByteLength(text);
      if (bytes > maxBytes) return { ok: false, code: 'payload_too_large' };
      return { ok: true, text, bytes };
    } catch {
      return { ok: false, code: 'invalid_json' };
    }
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let bytes = 0;
  let text = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        // Se corta aquí: el resto del cuerpo no llega a memoria.
        await reader.cancel();
        return { ok: false, code: 'payload_too_large' };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, text, bytes };
  } catch {
    return { ok: false, code: 'invalid_json' };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Parseo del cuerpo (transporte)
// ─────────────────────────────────────────────────────────────────────────────

/** Resultado del parseo del cuerpo de la petición. */
export type McpPayload =
  | { ok: true; messages: JSONRPCMessage[] }
  | { ok: false; code: 'invalid_json' | 'invalid_request'; message?: string };

/**
 * ¿Es un mensaje JSON-RPC 2.0 **válido** (request o notificación)?
 *
 * Se aceptan sólo requests/notificaciones (`method`): una *respuesta* JSON-RPC
 * no tiene sentido en este transporte (el servidor no hace requests al
 * cliente) ⇒ `invalid_request`.
 */
function isJsonRpcMessage(value: unknown): value is JSONRPCMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as { jsonrpc?: unknown; method?: unknown; id?: unknown };
  if (candidate.jsonrpc !== '2.0') return false;
  if (typeof candidate.method !== 'string' || candidate.method.length === 0) return false;
  if (
    candidate.id !== undefined &&
    candidate.id !== null &&
    typeof candidate.id !== 'string' &&
    typeof candidate.id !== 'number'
  ) {
    return false;
  }
  return true;
}

/**
 * Parsea el cuerpo de la petición: un mensaje JSON-RPC 2.0 o un *batch*
 * acotado de ellos.
 *
 * - JSON inválido ⇒ `invalid_json` (400).
 * - JSON válido que no es un mensaje JSON-RPC ⇒ `invalid_request` (400).
 * - *Batch* con más de `MCP_MAX_BATCH_SIZE` mensajes ⇒ `invalid_request`
 *   (400) con un mensaje explícito (nada de un *batch* sin cota).
 */
export function parseMcpPayload(raw: string): McpPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'invalid_json' };
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { ok: false, code: 'invalid_request' };
    if (parsed.length > MCP_MAX_BATCH_SIZE) {
      return {
        ok: false,
        code: 'invalid_request',
        message: `Batch contains ${parsed.length} messages; the maximum is ${MCP_MAX_BATCH_SIZE}`,
      };
    }
    const messages: JSONRPCMessage[] = [];
    for (const item of parsed) {
      if (!isJsonRpcMessage(item)) return { ok: false, code: 'invalid_request' };
      messages.push(item);
    }
    return { ok: true, messages };
  }

  if (!isJsonRpcMessage(parsed)) return { ok: false, code: 'invalid_request' };
  return { ok: true, messages: [parsed] };
}
