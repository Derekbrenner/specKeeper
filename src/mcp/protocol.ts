/**
 * The Model Context Protocol over stdio, for a server that offers tools and
 * nothing else. Written by hand rather than on the SDK: see `index.ts`.
 *
 * Two eras of the protocol are served from one process (a "dual-era" server
 * in the words of revision 2026-07-28):
 *
 * - Modern (2026-07-28): stateless. Every request carries its protocol
 *   version and the client's capabilities in `_meta`; there is no handshake;
 *   `server/discover` says what the server speaks; every result carries
 *   `resultType`.
 * - Legacy (2025-11-25 and earlier): the client opens with `initialize` and
 *   the version agreed there holds for the process.
 *
 * Framing is the same for both: one JSON-RPC message per line on stdin and
 * stdout, no embedded newlines, and nothing on stdout that is not a message.
 * This module never writes anywhere but through `write`.
 */

export const MODERN_VERSIONS = ["2026-07-28"] as const;
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

export const META_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CLIENT = "io.modelcontextprotocol/clientInfo";
export const META_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const META_SERVER = "io.modelcontextprotocol/serverInfo";

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/** One message may be this long. A longer line is refused without being parsed. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export type RequestId = string | number;

/** A failure of the protocol itself, answered as a JSON-RPC error. A tool's own failure is a result with `isError`. */
export class ProtocolError extends Error {
  readonly code: number;
  readonly data: Json | undefined;

  constructor(code: number, message: string, data?: Json) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** What a request said about itself and its sender. */
export interface RequestContext {
  /** True when the request carried its protocol version in `_meta` (2026-07-28 and later). */
  readonly modern: boolean;
  /** The client's name and version, as it gave them; null when it gave none. Not verified. */
  readonly client: string | null;
}

export type RequestHandler = (method: string, params: JsonObject, context: RequestContext) => Promise<JsonObject>;

export interface ServerIdentity {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
  /** Guidance for the model on how to use the server. */
  readonly instructions?: string;
  readonly capabilities: JsonObject;
}

const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

/** A client's name for an audit trail: one line, bounded, without control characters. */
function clientName(info: unknown): string | null {
  if (!isObject(info) || typeof info["name"] !== "string") return null;
  const version = typeof info["version"] === "string" ? ` ${info["version"]}` : "";
  const text = `${info["name"]}${version}`.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, 100);
  return text === "" ? null : text;
}

/**
 * The protocol half of a server: takes one line and gives the line to answer
 * with, or null when none is due. `handle` gets every method that is not the
 * protocol's own.
 */
export class McpEndpoint {
  readonly #identity: ServerIdentity;
  readonly #handle: RequestHandler;
  /** Legacy only: who opened with `initialize`. The modern protocol keeps nothing between requests. */
  #legacyClient: string | null = null;

  constructor(identity: ServerIdentity, handle: RequestHandler) {
    this.#identity = identity;
    this.#handle = handle;
  }

  get #serverInfo(): JsonObject {
    return { name: this.#identity.name, version: this.#identity.version, ...(this.#identity.title === undefined ? {} : { title: this.#identity.title }) };
  }

  async receive(line: string): Promise<string | null> {
    if (line.trim() === "") return null;
    const fail = (id: RequestId | null, code: number, message: string, data?: Json): string =>
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });
    if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) return fail(null, INVALID_REQUEST, `a message may be at most ${MAX_MESSAGE_BYTES} bytes`);
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return fail(null, PARSE_ERROR, "the line is not JSON");
    }
    if (Array.isArray(message)) return fail(null, INVALID_REQUEST, "batches are not supported; send one message per line");
    if (!isObject(message) || message["jsonrpc"] !== "2.0") return fail(null, INVALID_REQUEST, "not a JSON-RPC 2.0 message");
    const { id, method } = message;
    // A response, which a client does not send to a server: nothing to answer.
    if (typeof method !== "string") return "result" in message || "error" in message ? null : fail(null, INVALID_REQUEST, "the message names no method");
    // A notification is never answered.
    if (id === undefined) return null;
    if (typeof id !== "string" && (typeof id !== "number" || !Number.isInteger(id))) return fail(null, INVALID_REQUEST, "the id must be a string or an integer");
    const params = message["params"] ?? {};
    if (!isObject(params)) return fail(id, INVALID_PARAMS, "params must be an object");

    try {
      const { result, modern } = await this.#dispatch(method, params);
      const meta = modern ? { resultType: "complete", _meta: { [META_SERVER]: this.#serverInfo } } : {};
      return JSON.stringify({ jsonrpc: "2.0", id, result: { ...meta, ...result } });
    } catch (e) {
      if (e instanceof ProtocolError) return fail(id, e.code, e.message, e.data);
      return fail(id, INTERNAL_ERROR, e instanceof Error ? e.message : String(e));
    }
  }

  async #dispatch(method: string, params: JsonObject): Promise<{ result: JsonObject; modern: boolean }> {
    const meta = isObject(params["_meta"]) ? params["_meta"] : {};
    const modern = META_VERSION in meta;
    if (modern) {
      const requested = meta[META_VERSION];
      if (typeof requested !== "string" || !(MODERN_VERSIONS as readonly string[]).includes(requested)) {
        throw new ProtocolError(UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", { supported: [...SUPPORTED_VERSIONS], requested: typeof requested === "string" ? requested : null });
      }
      if (!isObject(meta[META_CAPABILITIES])) throw new ProtocolError(INVALID_PARAMS, `_meta must carry ${META_CAPABILITIES}`);
    }

    if (method === "initialize") {
      // Legacy: the version agreed here holds for the process.
      const requested = params["protocolVersion"];
      this.#legacyClient = clientName(params["clientInfo"]);
      const protocolVersion = typeof requested === "string" && (LEGACY_VERSIONS as readonly string[]).includes(requested) ? requested : LEGACY_VERSIONS[0];
      return {
        modern: false,
        result: {
          protocolVersion,
          capabilities: this.#identity.capabilities,
          serverInfo: this.#serverInfo,
          ...(this.#identity.instructions === undefined ? {} : { instructions: this.#identity.instructions }),
        },
      };
    }
    if (method === "server/discover") {
      return {
        modern: true,
        result: {
          supportedVersions: [...SUPPORTED_VERSIONS],
          capabilities: this.#identity.capabilities,
          ...(this.#identity.instructions === undefined ? {} : { instructions: this.#identity.instructions }),
          ttlMs: 3_600_000,
          cacheScope: "public",
        },
      };
    }
    if (method === "ping") return { modern, result: {} };
    const client = modern ? clientName(meta[META_CLIENT]) : this.#legacyClient;
    return { modern, result: await this.#handle(method, params, { modern, client }) };
  }
}

export interface StdioStreams {
  /** Where requests come from: `process.stdin`. */
  readonly input: AsyncIterable<Buffer | string>;
  /** Writes one message and its newline to stdout. Nothing else is ever written there. */
  readonly write: (line: string) => void;
}

/**
 * Serves until the input ends, which is how a client asks a stdio server to
 * stop. Messages are answered one at a time, in the order they arrived, so
 * two tool calls never write at once.
 */
export async function serveStdio(endpoint: McpEndpoint, streams: StdioStreams): Promise<void> {
  let buffered = "";
  let skipping = false;
  const answer = async (line: string): Promise<void> => {
    const reply = await endpoint.receive(line);
    if (reply !== null) streams.write(`${reply}\n`);
  };
  const decoder = new TextDecoder("utf-8");
  for await (const chunk of streams.input) {
    buffered += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      const line = buffered.slice(0, at).replace(/\r$/, "");
      buffered = buffered.slice(at + 1);
      if (skipping) skipping = false;
      else await answer(line);
    }
    // A line that never ends is cut off here rather than held in memory.
    if (buffered.length > MAX_MESSAGE_BYTES) {
      if (!skipping) await answer(buffered);
      buffered = "";
      skipping = true;
    }
  }
  if (!skipping && buffered.trim() !== "") await answer(buffered);
}
