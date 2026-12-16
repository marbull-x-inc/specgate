/**
 * A Model Context Protocol server core: JSON-RPC 2.0 dispatch for the methods a tools-only server
 * needs, without the MCP SDK (specgate keeps two runtime dependencies).
 *
 * @remarks
 * Two generations of the protocol are answered. Up to 2025-11-25 a client opens with `initialize`
 * and the server echoes a version both support. From 2026-07-28 there is no handshake: every
 * request may carry its version in `_meta`, a version the server does not know gets error
 * -32022, and `server/discover` lists the versions. Requests are answered whether or not
 * `initialize` came first, so both kinds of client work against the same loop.
 */

export const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

/** The version `initialize` answers with when the client asks for one this server does not know. */
const HANDSHAKE_FALLBACK = "2025-11-25";

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

export const ERROR_CODES = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unsupportedVersion: -32022,
} as const;

export interface ToolResult {
  /** Text shown to the model; specgate's tools put JSON here. */
  text: string;
  /** A tool-level failure (bad arguments, unknown unit): reported in the result, not as a JSON-RPC error. */
  isError?: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  /** JSON Schema of the `arguments` object. */
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

export interface McpServerInfo {
  name: string;
  version: string;
  /** Guidance for the model, sent in `initialize` and `server/discover`. */
  instructions?: string;
  tools: McpTool[];
}

type RequestId = string | number;

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: RequestId | null; result: Record<string, unknown> }
  | { jsonrpc: "2.0"; id: RequestId | null; error: { code: number; message: string; data?: unknown } };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === "string" || typeof value === "number";
}

function isKnownVersion(value: string): boolean {
  return PROTOCOL_VERSIONS.some((v) => v === value);
}

function errorResponse(id: RequestId | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

/**
 * Builds the handler for one decoded JSON-RPC message.
 *
 * @param server - name, version, instructions and tools of the server
 * @returns a function that answers a request with a response, and a notification (no `id`) with
 *   `undefined`; it never throws, a failing tool becomes a result with `isError: true`
 */
export function createMcpHandler(server: McpServerInfo): (message: unknown) => Promise<JsonRpcResponse | undefined> {
  const serverInfo = { name: server.name, version: server.version };
  const capabilities = { tools: { listChanged: false } };
  const tools = new Map(server.tools.map((t) => [t.name, t]));
  const ok = (id: RequestId, result: Record<string, unknown>): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id,
    result: { resultType: "complete", ...result, _meta: { [META_SERVER_INFO]: serverInfo } },
  });

  return async (message) => {
    if (!isRecord(message) || message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string") {
      const id = isRecord(message) && isRequestId(message["id"]) ? message["id"] : null;
      return errorResponse(id, ERROR_CODES.invalidRequest, "Invalid Request");
    }
    const method = message["method"];
    const rawId = message["id"];
    // A notification gets no response, whatever it is (`notifications/initialized`, a cancel, …).
    if (rawId === undefined) return undefined;
    if (!isRequestId(rawId)) return errorResponse(null, ERROR_CODES.invalidRequest, "Invalid Request: bad id");
    const id = rawId;
    const params = isRecord(message["params"]) ? message["params"] : {};

    const meta = isRecord(params["_meta"]) ? params["_meta"] : {};
    const requested = meta[META_VERSION];
    if (typeof requested === "string" && !isKnownVersion(requested))
      return errorResponse(id, ERROR_CODES.unsupportedVersion, "Unsupported protocol version", {
        supported: [...PROTOCOL_VERSIONS],
        requested,
      });

    switch (method) {
      case "initialize": {
        const asked = params["protocolVersion"];
        const protocolVersion = typeof asked === "string" && isKnownVersion(asked) ? asked : HANDSHAKE_FALLBACK;
        return ok(id, {
          protocolVersion,
          capabilities,
          serverInfo,
          ...(server.instructions !== undefined ? { instructions: server.instructions } : {}),
        });
      }
      case "server/discover":
        return ok(id, {
          supportedVersions: [...PROTOCOL_VERSIONS],
          capabilities,
          ...(server.instructions !== undefined ? { instructions: server.instructions } : {}),
          ttlMs: 0,
          cacheScope: "private",
        });
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, {
          tools: server.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        });
      case "tools/call": {
        const name = params["name"];
        if (typeof name !== "string") return errorResponse(id, ERROR_CODES.invalidParams, "tools/call needs a name");
        const tool = tools.get(name);
        if (!tool) return errorResponse(id, ERROR_CODES.invalidParams, `Unknown tool: ${name}`);
        const args = isRecord(params["arguments"]) ? params["arguments"] : {};
        let result: ToolResult;
        try {
          result = await tool.run(args);
        } catch (error) {
          result = { text: error instanceof Error ? error.message : String(error), isError: true };
        }
        return ok(id, { content: [{ type: "text", text: result.text }], isError: result.isError === true });
      }
      default:
        return errorResponse(id, ERROR_CODES.methodNotFound, `Method not found: ${method}`);
    }
  };
}

/**
 * Decodes one line of the stdio transport and answers it.
 *
 * @param line - one newline-delimited message, without the newline
 * @returns the response to write, or `undefined` for a notification or a blank line; a line that
 *   is not JSON gets a parse error (JSON-RPC batches are not part of MCP and get Invalid Request)
 */
export async function answerLine(
  handle: (message: unknown) => Promise<JsonRpcResponse | undefined>,
  line: string,
): Promise<JsonRpcResponse | undefined> {
  if (line.trim() === "") return undefined;
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return errorResponse(null, ERROR_CODES.parse, "Parse error");
  }
  return handle(message);
}
