// POST { keys } -> NDJSON status lines, then { suggestions, failed } (ai/tags.ts). Nothing is saved:
// confirmed tags go through PATCH /api/resources.

import { z } from "zod";
import { suggestTags } from "@/lib/ai/tags";
import { RouteError, statusStream } from "@/lib/llm";
import { refuseChange } from "@/lib/local";
import { loadManifest } from "@/lib/rag/manifest";
import { isMissingIndex } from "@/lib/rag/qdrant";

const Body = z.object({ keys: z.array(z.string().max(80)).min(1).max(200) });

export async function POST(request: Request) {
  const refused = refuseChange(request);
  if (refused) return refused;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  const { sources } = await loadManifest();
  const picked = sources.filter((s) => parsed.data.keys.includes(s.key));
  if (!picked.length) return Response.json({ error: "No such resource." }, { status: 404 });
  return statusStream(async (status) => {
    try {
      return await suggestTags(picked, status);
    } catch (err) {
      if (isMissingIndex(err)) throw new RouteError("The search index isn't set up for single files yet: run `npm run index-fields` once.", 502);
      if (err instanceof Error && err.message.startsWith("Qdrant")) {
        console.error(err.message);
        throw new RouteError("Couldn't read the search index right now. Try again in a moment.", 502);
      }
      throw err;
    }
  });
}
