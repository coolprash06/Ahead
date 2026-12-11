import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Originals in data/ are for local use only: never bundle them into the deployed functions.
  outputFileTracingExcludes: { "/api/**": ["./data/**/*"] },
  // LangGraph relies on Node's AsyncLocalStorage, and the MCP client starts a child process: load them as normal packages, not bundled.
  serverExternalPackages: ["@langchain/langgraph", "@langchain/core", "@modelcontextprotocol/sdk"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
