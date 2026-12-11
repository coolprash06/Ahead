// For tests and the demo. FORCE_TOOL_FAILURE makes tools fail: "mcp" (the whole web-search server), "web_search",
// "wikipedia_search", "knowledge_base_search", "export_notes", or one format only: "export_notes:pdf". Comma-separated.

export function failIfForced(tool: string, variant?: string) {
  const forced = (process.env.FORCE_TOOL_FAILURE ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const hit = [tool, ...(variant ? [`${tool}:${variant}`] : [])].find((x) => forced.includes(x));
  if (hit) throw new Error(`${hit} failed (simulated with FORCE_TOOL_FAILURE).`);
}

/** A false sentence slipped into the Tutor's next draft (INJECT_TUTOR_CLAIM), to show what the Verifier does with it. */
export const injectedClaim = () => process.env.INJECT_TUTOR_CLAIM?.trim() || null;
