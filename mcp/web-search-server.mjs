#!/usr/bin/env node
// A small MCP server (stdio) with two search tools that need no API key. The Web Validator agent starts it as a
// child process and talks to it with the MCP client SDK (src/lib/agents/mcp.ts). Any MCP client can use it:
//   node mcp/web-search-server.mjs
// Only the query leaves this machine. Results are titles, addresses and snippets, never whole pages.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const MAX_RESULTS = 5;
const REQUEST = { headers: { "user-agent": "Mozilla/5.0 (compatible; StudyTutor/1.0)" } };

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const plain = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex, dec, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = hex ? parseInt(hex, 16) : Number(dec);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/\s+/g, " ")
    .trim();

/** The real address behind DuckDuckGo's redirect link; null for ads and anything that isn't a web page. */
function target(href) {
  try {
    const url = new URL(plain(href), "https://duckduckgo.com");
    const real = url.hostname.endsWith("duckduckgo.com") ? url.searchParams.get("uddg") : url.href;
    if (!real) return null;
    const page = new URL(real);
    return /^https?:$/.test(page.protocol) && !page.hostname.endsWith("duckduckgo.com") ? page.href : null;
  } catch {
    return null;
  }
}

async function get(url, service) {
  const res = await fetch(url, { ...REQUEST, signal: AbortSignal.timeout(8000) });
  // DuckDuckGo answers 202 with a "are you a robot" page.
  if (res.status !== 200) throw new Error(`${service} refused the search (${res.status}).`);
  return res;
}

async function duckDuckGo(query) {
  const html = await (await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, "DuckDuckGo")).text();
  return html
    .split(/class="result__title"/)
    .slice(1)
    .flatMap((block) => {
      const link = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
      const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block);
      const url = link && target(link[1]);
      return url && snippet ? [{ title: plain(link[2]), url, snippet: plain(snippet[1]) }] : [];
    });
}

async function wikipedia(query) {
  const body = await (await get(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${MAX_RESULTS}&srsearch=${encodeURIComponent(query)}`, "Wikipedia")).json();
  return (body.query?.search ?? []).map((r) => ({ title: `${r.title} (Wikipedia)`, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`, snippet: plain(r.snippet) }));
}

const server = new McpServer({ name: "ahead-web-search", version: "1.0.0" });
const Results = { results: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() })) };
const tool = (name, description, search) =>
  server.registerTool(name, { description, inputSchema: { query: z.string().min(2).max(200).describe("5-12 search words; nothing about the student") }, outputSchema: Results, annotations: { readOnlyHint: true, openWorldHint: true } }, async ({ query }) => {
    try {
      const results = (await search(query)).filter((r) => r.snippet).slice(0, MAX_RESULTS);
      return { content: [{ type: "text", text: results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`).join("\n\n") || "No results." }], structuredContent: { results } };
    } catch (err) {
      return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
    }
  });

tool("web_search", "Search the public web (DuckDuckGo). Best for current technology, official documentation and product facts.", duckDuckGo);
tool("wikipedia_search", "Search Wikipedia. Best for established concepts and definitions, and a fallback when web_search fails.", wikipedia);

await server.connect(new StdioServerTransport());
