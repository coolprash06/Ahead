// Tiny markdown renderer for tutor answers: paragraphs, bullet/numbered
// lists, headings, **bold**, *italic*, `code`, ``` blocks, and [n] citation markers.

import { Fragment } from "react";

function inline(text: string, onCite?: (n: number) => void): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[\d{1,2}\]|\*[^*\s][^*]*\*)/g);
  return parts.map((p, i) => {
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (/^`[^`]+`$/.test(p)) return <code key={i} className="rounded bg-zinc-100 px-1 text-[0.9em]">{p.slice(1, -1)}</code>;
    if (onCite && /^\[\d{1,2}\]$/.test(p)) {
      const n = Number(p.slice(1, -1));
      return (
        <button key={i} type="button" onClick={() => onCite(n)} className="mx-0.5 rounded bg-indigo-50 px-1 align-super text-[0.7em] font-semibold text-indigo-700 hover:bg-indigo-100">
          {n}
        </button>
      );
    }
    if (/^\*[^*\s][^*]*\*$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
    return <Fragment key={i}>{p}</Fragment>;
  });
}

export function Markdown({ text, onCite }: { text: string; onCite?: (n: number) => void }) {
  const blocks = text.replace(/\r\n/g, "\n").split(/```/);
  return (
    <div className="space-y-2 leading-relaxed">
      {blocks.map((b, bi) => {
        if (bi % 2 === 1) {
          const code = b.replace(/^[a-z]*\n/, "");
          return (
            <pre key={bi} className="overflow-x-auto rounded-lg bg-zinc-900 p-3 text-xs text-zinc-100">
              <code>{code.trimEnd()}</code>
            </pre>
          );
        }
        return b
          .split(/\n{2,}/)
          .map((para) => para.trim())
          .filter(Boolean)
          .map((para, pi) => {
            const lines = para.split("\n");
            const key = `${bi}-${pi}`;
            if (lines.every((l) => /^\s*([-*]|\d+[.)])\s+/.test(l))) {
              const ordered = /^\s*\d/.test(lines[0]!);
              const items = lines.map((l, li) => <li key={li}>{inline(l.replace(/^\s*([-*]|\d+[.)])\s+/, ""), onCite)}</li>);
              return ordered ? <ol key={key} className="list-decimal space-y-1 pl-5">{items}</ol> : <ul key={key} className="list-disc space-y-1 pl-5">{items}</ul>;
            }
            if (/^#{1,4}\s/.test(para)) return <p key={key} className="font-semibold">{inline(para.replace(/^#+\s*/, ""), onCite)}</p>;
            return (
              <p key={key}>
                {lines.map((l, li) => (
                  <Fragment key={li}>
                    {li > 0 && <br />}
                    {inline(l, onCite)}
                  </Fragment>
                ))}
              </p>
            );
          });
      })}
    </div>
  );
}
