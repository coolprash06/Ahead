"use client";

// First visit: the student tells the tutor how to teach them, or skips.

import { PRIVACY_NOTE } from "@/lib/brand";
import { COURSE } from "@/lib/course";
import { update } from "@/lib/store";
import { saveInstructions } from "@/lib/twin";
import { InstructionsFlow } from "./InstructionsFlow";
import { Card } from "./ui";

export function Onboarding() {
  return (
    <Card className="mx-auto max-w-2xl">
      <h1 className="font-pixel text-base">Tell your tutor how to teach you</h1>
      <p className="mt-2 mb-4 text-sm text-zinc-600">
        Describe your situation and how {COURSE.title} should be explained to you. The tutor follows these instructions in every chat, and you can change them any time.
      </p>
      <InstructionsFlow
        onSave={(text, rules, learning) => update((s) => ({ onboarded: true, twin: saveInstructions(s.twin, text, rules, learning) }))}
        exit={{ label: "Skip", onClick: () => update((s) => ({ ...s, onboarded: true })) }}
      />
      <p className="mt-4 text-[11px] leading-snug text-zinc-500">{PRIVACY_NOTE}</p>
    </Card>
  );
}
