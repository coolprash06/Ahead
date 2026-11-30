// POST { courseTitle, items: [{ id, name, brief, estHours }] } -> { steps: { [id]: PlanStep[] } }
// AI step breakdowns for newly imported assignments. Items that fail are
// simply left out; the planner then uses its generic template for them.

import { z } from "zod";
import { generateSteps } from "@/lib/ai/steps";
import { statusStream } from "@/lib/llm";
import type { PlanStep } from "@/lib/types";

export const maxDuration = 60;

const Body = z.object({
  courseTitle: z.string().max(200),
  items: z
    .array(z.object({ id: z.string().max(100), name: z.string().max(200), brief: z.string().max(1000).nullable().optional(), estHours: z.number() }))
    .max(8),
});

export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad request." }, { status: 400 });
  const { courseTitle, items } = parsed.data;

  // Streams status lines then { steps }. Parallel calls report the same busy
  // message, so each distinct message is sent once.
  return statusStream(async (status) => {
    const seen = new Set<string>();
    const once = (m: string) => {
      if (!seen.has(m)) {
        seen.add(m);
        status(m);
      }
    };
    const results = await Promise.allSettled(
      items.map((it) => generateSteps({ courseTitle, assignmentName: it.name, brief: it.brief ?? undefined, estHours: it.estHours }, once)),
    );
    const steps: Record<string, PlanStep[]> = {};
    results.forEach((r, i) => {
      if (r.status === "fulfilled") steps[items[i]!.id] = r.value.steps;
      else console.error("steps failed:", r.reason instanceof Error ? r.reason.message : r.reason);
    });
    return { steps };
  });
}
