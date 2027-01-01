/**
 * `speckeeper mcp`: the requirements of a person's projects for a coding agent, as a Model
 * Context Protocol server over stdio. The agent lists what is left to build,
 * reads the rules for the code it is about to touch, adds a requirement the
 * user asked for and marks one implemented, each with one tool call.
 *
 * The transport is written by hand (`protocol.ts`) instead of on the official
 * TypeScript SDK. The server offers tools only, over stdio only, and the
 * current revision of the protocol (2026-07-28) is stateless: a request, its
 * `_meta`, a result. That is a few hundred lines, serves the handshake of
 * older clients as well, validates input with the Zod schemas the rest of the
 * tool uses, and adds no dependency.
 *
 * - Nothing is written to stdout but protocol messages. Logs go to stderr.
 * - Every mutation goes through the run lifecycle, as a run named after the
 *   tool (`mcp.add_requirement`, `mcp.write_document`, ...), so it shows in
 *   `speckeeper runs` and the workspace's activity.
 * - How to document a project is told once, in the playbook (`../guide`):
 *   the `instructions` point at the tool `document_project`, which returns
 *   it, and `prompts/get` gives the same text as a task.
 * - No tool calls a model (PRV-02) or executes anything it is given (PRV-03).
 */
import { z } from "zod";
import { PLAYBOOK_POINTER, PLAYBOOK_TOOL, WORKFLOW_POINTER, playbookTask } from "../guide/index.ts";
import { INVALID_PARAMS, METHOD_NOT_FOUND, McpEndpoint, ProtocolError, serveStdio } from "./protocol.ts";
import type { Json, JsonObject, RequestContext, StdioStreams } from "./protocol.ts";
import { knownProjects } from "../projects/index.ts";
import { TOOLS, asToolError } from "./tools.ts";
import type { Tool, ToolContext } from "./tools.ts";

export { LEGACY_VERSIONS, MAX_MESSAGE_BYTES, MODERN_VERSIONS, McpEndpoint, ProtocolError, SUPPORTED_VERSIONS, serveStdio } from "./protocol.ts";
export type { JsonObject, RequestContext, StdioStreams } from "./protocol.ts";
export { TOOLS, ToolError } from "./tools.ts";
export type { Tool, ToolContext, ToolErrorKind } from "./tools.ts";

export const SERVER_NAME = "speckeeper";
export const SERVER_VERSION = "0.7.0";

export const INSTRUCTIONS =
  `${PLAYBOOK_POINTER} ${WORKFLOW_POINTER} ` +
  "SpecKeeper keeps the specification of each of the user's projects: rules with examples, each labeled confirmed (a person's decision), observed (what the code did) or disputed, and each with an implementation status. " +
  "Call list_requirements to see what is not implemented yet, and get_context before changing code to read the rules that cover it. " +
  "Call add_requirement only for a requirement the user asked for or agreed to, and mark_implemented once the code (and ideally a test) is written. " +
  "To write the specification itself there are write_document, add_requirements, move_requirements, record_domain, record_decisions, adopt_edits (after editing spec files directly) and check_spec; what the code does is recorded as observed, never as confirmed. " +
  "Requirements can carry tags such as feature; summarize_requirements counts what is left per tag and tag_requirements sets them. " +
  "Every tool acts on the default project, the one the session's folder is in or the one named with --project when the server was registered, unless its project argument names another; list_projects shows which there are and which is the default. add_project sets up a folder, such as a fresh copy of a repository, and adds it to the list the user sees in the workspace: call it when asked to work on a project that is not listed. Nothing is remembered between calls: when working across projects, pass project explicitly in every call that writes. " +
  "Confirming observed rules, settling disputes and removing rules are the user's decisions and are not offered here.";

/** The one prompt: the playbook as a task. For clients that show prompts to the person; the tool of the same name serves agents. */
const PROMPTS: JsonObject[] = [
  {
    name: PLAYBOOK_TOOL,
    title: "Document this project",
    description: "Write or rework this project's specification so that it could be rebuilt from it: purpose, feature areas, architecture, implementation, decisions and open questions.",
    arguments: [{ name: "focus", description: "Optional: what to pay particular attention to, or a part of the project to keep to.", required: false }],
  },
];

/** A tool as `tools/list` gives it. The input schema is JSON Schema 2020-12, strict about unknown properties. */
function describe(tool: Tool): JsonObject {
  const { $schema: _, ...schema } = z.toJSONSchema(tool.input, { io: "input" }) as Record<string, Json>;
  return { name: tool.name, title: tool.title, description: tool.description, inputSchema: schema, annotations: { title: tool.title, ...tool.annotations } };
}

export interface McpServerOptions {
  /** The folder whose project is the default, whatever the working directory. */
  readonly projectDir?: string | undefined;
  /** The working directory: without `projectDir`, the project it is in is the default. */
  readonly cwd?: string | undefined;
  /** Where notes for a person go: stderr. Never stdout. */
  readonly log?: ((text: string) => void) | undefined;
  readonly now?: (() => Date) | undefined;
  /** Serve the default project only, without reading the list of tracked projects. */
  readonly only?: boolean | undefined;
  /** The token of a lock the process that started the server holds for the default project, and lends to it. */
  readonly parentLock?: string | undefined;
}

/** The server's protocol endpoint, without a transport: `receive` takes a line and gives the answer. */
export function createMcpEndpoint(options: McpServerOptions): McpEndpoint {
  const listed = TOOLS.map(describe);
  const handle = async (method: string, params: JsonObject, request: RequestContext): Promise<JsonObject> => {
    if (method === "tools/list") return { tools: listed, ...(request.modern ? { ttlMs: 3_600_000, cacheScope: "public" } : {}) };
    if (method === "prompts/list") return { prompts: PROMPTS, ...(request.modern ? { ttlMs: 3_600_000, cacheScope: "public" } : {}) };
    if (method === "prompts/get") {
      if (params["name"] !== PLAYBOOK_TOOL) throw new ProtocolError(INVALID_PARAMS, `Unknown prompt: ${typeof params["name"] === "string" ? params["name"].slice(0, 100) : "(no name)"}`);
      const given = params["arguments"];
      const focus = typeof given === "object" && given !== null && !Array.isArray(given) && typeof given["focus"] === "string" ? given["focus"].replace(/\s+/g, " ").trim().slice(0, 500) : "";
      return {
        description: PROMPTS[0]!["description"]!,
        messages: [{ role: "user", content: { type: "text", text: playbookTask(focus === "" ? "" : `Pay particular attention to: ${focus}`) } }],
      };
    }
    if (method !== "tools/call") throw new ProtocolError(METHOD_NOT_FOUND, `Method not found: ${method}`);

    const { name } = params;
    const tool = typeof name === "string" ? TOOLS.find((t) => t.name === name) : undefined;
    if (!tool) throw new ProtocolError(INVALID_PARAMS, `Unknown tool: ${typeof name === "string" ? name.slice(0, 100) : "(no name)"}`);
    const given = params["arguments"] ?? {};
    const context: ToolContext = { ...request, launch: { projectDir: options.projectDir, cwd: options.cwd, only: options.only }, now: options.now, parentLock: options.parentLock };
    try {
      const input = tool.input.safeParse(given);
      if (!input.success) throw input.error;
      const result = await tool.call(input.data as never, context);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: false };
    } catch (e) {
      // A tool's own failure is a result the agent can read and act on, not a protocol error.
      const error = asToolError(e);
      options.log?.(`speckeeper mcp: ${tool.name}: ${error.kind}: ${error.message}\n`);
      const structured: JsonObject = { ok: false, error: { kind: error.kind, message: error.message, ...error.detail } };
      return { content: [{ type: "text", text: `${error.kind}: ${error.message}` }], structuredContent: structured, isError: true };
    }
  };
  return new McpEndpoint({ name: SERVER_NAME, version: SERVER_VERSION, title: "SpecKeeper", instructions: INSTRUCTIONS, capabilities: { tools: {}, prompts: {} } }, handle);
}

/** Serves over stdio until the input ends. */
export async function serveMcp(options: McpServerOptions, streams: StdioStreams): Promise<void> {
  const start = knownProjects(options).default;
  options.log?.(`speckeeper mcp: serving ${start === null ? "the tracked projects, with no default," : `${start.path} by default, and the tracked projects,`} over stdio\n`);
  await serveStdio(createMcpEndpoint(options), streams);
}
