// GET: download a file made by the export_notes tool (kept in memory, see lib/agents/notes.ts).

import { readFileById } from "@/lib/agents/notes";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const file = readFileById((await params).id);
  if (!file) return Response.json({ error: "This file is no longer on the server. Export the notes again." }, { status: 404 });
  return new Response(new Uint8Array(file.data), {
    headers: { "content-type": file.type, "content-disposition": `attachment; filename="${file.name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
