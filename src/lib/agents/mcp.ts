// MCP client: starts the web-search MCP server as a child process (stdio) and offers its tools to the Web Validator.
// The agent sees whatever tools the server lists, so another server can be used without touching the code:
// MCP_WEB_SERVER="uvx duckduckgo-mcp-server". Default: mcp/web-search-server.mjs, which needs no API key.

import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import type { ToolSpec } from "../llm";
import { failIfForced } from "./failures";
import type { WebResult } from "./types";

const TIMEOUT_MS = 20_000;
const MAX_RESULTS = 5;

const shared = globalThis as typeof globalThis & { aheadMcp?: Promise<Client> };

async function connect(): Promise<Client> {
  const custom = process.env.MCP_WEB_SERVER?.trim();
  const [command, ...args] = custom ? custom.split(/\s+/) : [process.execPath, path.join(/*turbopackIgnore: true*/ process.cwd(), "mcp", "web-search-server.mjs")];
  const client = new Client({ name: "ahead-web-validator", version: "1.0.0" });
  // Without an explicit env the SDK passes on only a few safe variables: the server never sees the API keys.
  await client.connect(new StdioClientTransport({ command: command!, args, stderr: "ignore" }), { timeout: TIMEOUT_MS });
  client.onclose = () => {
    shared.aheadMcp = undefined;
  };
  return client;
}

/** The running connection, or a new one. A failed start is not remembered, so a retry starts the server again. */
function mcp(): Promise<Client> {
  shared.aheadMcp ??= connect().catch((err) => {
    shared.aheadMcp = undefined;
    throw new Error(`The web-search MCP server couldn't be started: ${err instanceof Error ? err.message : err}`);
  });
  return shared.aheadMcp;
}

/** The server's search tools (the ones that take a query), as function-calling tools for the LLM. */
export async function mcpTools(): Promise<ToolSpec[]> {
  failIfForced("mcp");
  const { tools } = await (await mcp()).listTools(undefined, { timeout: TIMEOUT_MS });
  const search = tools.filter((t) => t.inputSchema.properties && "query" in t.inputSchema.properties);
  if (!search.length) throw new Error("The MCP server offers no search tool.");
  return search.map((t) => ({ name: t.name, description: t.description ?? t.name, schema: z.fromJSONSchema(t.inputSchema as Parameters<typeof z.fromJSONSchema>[0]) }));
}

const Structured = z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() })) });

/** Results of servers that only answer in text: a title line, an address, and the text around it. */
function parseText(text: string): WebResult[] {
  return text.split(/\n\s*\n|\n(?=\d+\.\s)/).flatMap((block) => {
    const url = /https?:\/\/[^\s)>\]]+/.exec(block)?.[0];
    const lines = block.split("\n").map((l) => l.replace(/^\s*(\d+\.|[-*]|(title|url|link|summary|snippet|description)\s*:)\s*/i, "").trim()).filter((l) => l && !l.startsWith("http"));
    return url && lines.length > 1 ? [{ title: lines[0]!, url, snippet: lines.slice(1).join(" ") }] : [];
  });
}

export async function callMcpTool(name: string, args: Record<string, unknown>): Promise<WebResult[]> {
  failIfForced(name);
  const res = await (await mcp()).callTool({ name, arguments: args }, undefined, { timeout: TIMEOUT_MS });
  const text = (res.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
  if (res.isError) throw new Error(text.slice(0, 300) || `${name} failed.`);
  const structured = Structured.safeParse(res.structuredContent);
  return (structured.success ? structured.data.results : parseText(text)).filter((r) => /^https?:\/\//.test(r.url) && URL.canParse(r.url)).slice(0, MAX_RESULTS);
}

/** For scripts: stops the server so the process can end. */
export async function closeMcp() {
  const client = await shared.aheadMcp?.catch(() => null);
  await client?.close();
}
