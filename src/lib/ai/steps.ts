// AI step breakdown: turns an assignment title + brief into 4-7 concrete,
// ordered work steps with effort shares. Used live after handout upload and
// offline (eval/gen-seed-steps.mts) to cache steps for the demo seed.
//
// Only public course info (title, assignment name, brief) is sent.

import { z } from "zod";
import { extractJson, type StatusFn } from "../llm";
import type { PlanStep } from "../types";

export const StepsSchema = z.object({
  steps: z
    .array(
      z.object({
        title: z.string().describe("Imperative, specific, at most 60 characters, e.g. 'Implement FCFS and SJF'"),
        share: z.number().describe("Percent of total effort for this step; all shares sum to 100"),
      }),
    )
    .describe("4 to 7 steps in the order they should be done"),
});

const SYSTEM = `You plan university coursework for a student.
Break the given assignment into 4 to 7 concrete steps, in the order they should be done.
Rules:
- Each title is imperative and specific to THIS assignment (name the actual algorithms, features, proofs or parts), at most 60 characters.
- Never use generic titles like "Build the core", "Finish remaining parts" or "Work on assignment".
- The first step sets up or understands the problem; the last step is testing/checking and submission.
- share = percent of total effort; shares sum to 100; the heaviest implementation/proof steps get the most.`;

export async function generateSteps(input: {
  courseTitle: string;
  assignmentName: string;
  brief?: string;
  estHours: number;
}, onStatus?: StatusFn): Promise<{ steps: PlanStep[]; model: string }> {
  const user = [
    `Course: ${input.courseTitle}`,
    `Assignment: ${input.assignmentName}`,
    input.brief ? `Description: ${input.brief}` : "",
    `Expected effort: about ${input.estHours} hours`,
  ]
    .filter(Boolean)
    .join("\n");

  const r = await extractJson({ schema: StepsSchema, schemaName: "assignment_steps", system: SYSTEM, user, onStatus });
  return { steps: normalizeSteps(r.data.steps), model: r.model };
}

/** Clamp to 4-7 steps, trim titles, and make shares sum to 100. */
export function normalizeSteps(steps: PlanStep[]): PlanStep[] {
  const s = steps.slice(0, 7).map((x) => ({ title: x.title.trim().slice(0, 60), share: Math.max(1, x.share) }));
  const total = s.reduce((a, x) => a + x.share, 0) || 1;
  return s.map((x) => ({ ...x, share: Math.round((x.share / total) * 1000) / 10 }));
}
