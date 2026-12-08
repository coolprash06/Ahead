// GET -> MaterialPreview: how to show one resource (original, indexed text, or unavailable).

import { previewMaterial } from "@/lib/rag/preview";

export async function GET(_request: Request, ctx: RouteContext<"/api/material/[key]">) {
  const { key } = await ctx.params;
  const preview = await previewMaterial(key);
  return preview ? Response.json(preview) : Response.json({ error: "No such resource." }, { status: 404 });
}
