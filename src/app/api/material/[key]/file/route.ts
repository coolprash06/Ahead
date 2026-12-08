// GET -> the original PDF of a resource, or ?figure=<name> for an image in a note.
// Local only: data/ is gitignored. Files are looked up by key, never by path (rag/preview.ts).

import { readForBrowser } from "@/lib/rag/preview";

export async function GET(request: Request, ctx: RouteContext<"/api/material/[key]/file">) {
  const { key } = await ctx.params;
  const file = await readForBrowser(key, new URL(request.url).searchParams.get("figure"));
  if (!file) return Response.json({ error: "Original not available." }, { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: { "content-type": file.type, "content-disposition": "inline", "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" },
  });
}
