// A draft as numbered sentences, so that the Verifier can judge each one and take single ones out again.

interface Line {
  /** List marker, heading marks, or nothing. */
  prefix: string;
  units: number[];
  /** Copied as it is: blank lines, headings, code fences. */
  raw: string | null;
}
export interface Sentences {
  lines: Line[];
  /** Index = sentence number - 1. */
  texts: string[];
}

const ABBREVIATION = /(?:\b(?:e\.g|i\.e|vs|cf|etc|approx|fig|p|pp|no)\.)$/i;

export function splitDraft(markdown: string): Sentences {
  const texts: string[] = [];
  const lines: Line[] = [];
  const add = (text: string) => texts.push(text);
  let code: string[] | null = null;
  for (const raw of markdown.split("\n")) {
    if (/^\s*```/.test(raw)) {
      // A code block is one unit: it stays or goes as a whole.
      if (code) lines.push({ prefix: "", units: [add([...code, raw].join("\n"))], raw: null });
      code = code ? null : [raw];
    } else if (code) code.push(raw);
    else if (!raw.trim() || /^\s*#{1,6}\s/.test(raw) || /^\s*[-*_]{3,}\s*$/.test(raw)) lines.push({ prefix: "", units: [], raw });
    else {
      const prefix = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(raw)?.[0] ?? "";
      const units: number[] = [];
      let sentence = "";
      // Ends of sentences, with the citations behind them; the next one starts with a capital, a digit, a quote or markup.
      for (const part of raw.slice(prefix.length).split(/(?<=[.!?][)"”’*]*(?:\s?\[\d+\])*)\s+(?=[\p{Lu}\d"“*`(])/u)) {
        sentence += (sentence ? " " : "") + part;
        if (ABBREVIATION.test(sentence)) continue;
        units.push(add(sentence.trim()));
        sentence = "";
      }
      if (sentence.trim()) units.push(add(sentence.trim()));
      lines.push({ prefix, units, raw: null });
    }
  }
  if (code) lines.push({ prefix: "", units: [add([...code, "```"].join("\n"))], raw: null });
  return { lines, texts };
}

/** The draft without the sentences in `drop`, and without list items and lead-ins that are left empty. */
export function joinDraft({ lines }: Sentences, texts: string[], drop: Set<number>): string {
  const out: string[] = [];
  for (const line of lines) {
    if (line.raw !== null) out.push(line.raw.trimEnd());
    else {
      const kept = line.units.filter((n) => !drop.has(n)).map((n) => texts[n - 1]!);
      if (kept.length) out.push(line.prefix + kept.join(" "));
    }
  }
  const filled = out.filter((l, i) => {
    const next = out.slice(i + 1).find((x) => x.trim());
    const isHeading = /^\s*#{1,6}\s/.test(l);
    // "These are the parts:" or a heading with nothing after it.
    if (isHeading) return !!next && !/^\s*#{1,6}\s/.test(next);
    return !(/:\**\s*$/.test(l) && !next);
  });
  return filled.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
