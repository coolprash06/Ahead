// Writes public/sample-handout.pdf: a PLACEHOLDER course handout (made-up
// data, BITS-style layout) for the demo's "Try a sample handout" button.
// Run: npx tsx eval/make-sample-handout.mts
import { writeFileSync } from "node:fs";

type Cell = [x: number, text: string];
type Line = { y: number; cells: Cell[]; size?: number; bold?: boolean };

const L: Line[] = [];
let y = 800;
const line = (cells: Cell[] | string, opts: { size?: number; bold?: boolean; gap?: number } = {}) => {
  L.push({ y, cells: typeof cells === "string" ? [[50, cells]] : cells, size: opts.size, bold: opts.bold });
  y -= opts.gap ?? 15;
};

line("SAMPLE HANDOUT - placeholder data for the Ahead demo", { size: 9, gap: 22 });
line("First Semester 2026-2027", { size: 10 });
line("Course Handout (Part II)", { bold: true, gap: 22 });
line("In addition to Part I (General Handout for all courses appended to the time table) this portion gives further", { size: 9, gap: 12 });
line("specific details regarding the course.", { size: 9, gap: 20 });
line([[50, "Course No."], [170, ": CS F363"]]);
line([[50, "Course Title"], [170, ": Compiler Construction"]]);
line([[50, "Instructor-in-Charge"], [170, ": Sample Instructor"]], { gap: 22 });

line("1. Scope and Objective of the Course:", { bold: true });
line("The course covers the theory and practice of building a compiler: lexical analysis, parsing, semantic", { size: 9, gap: 12 });
line("analysis, intermediate code, run-time environments and code generation.", { size: 9, gap: 20 });

line("2. Course Plan:", { bold: true });
line([[50, "Lecture No."], [130, "Learning Objectives"], [330, "Topics to be covered"]], { bold: true, size: 9 });
const plan: [string, string, string][] = [
  ["1-5", "Structure of a compiler; scanning", "Lexical analysis, regular expressions, Lex"],
  ["6-11", "Top-down parsing", "CFGs, FIRST/FOLLOW, LL(1) parsing"],
  ["12-17", "Bottom-up parsing", "Shift-reduce, LR(0), SLR, LALR, Yacc"],
  ["18-22", "Attaching meaning to syntax", "Syntax-directed translation"],
  ["23-26", "Checking programs", "Semantic analysis and type checking"],
  ["27-31", "Machine-independent code", "Intermediate code generation, three-address code"],
  ["32-35", "Run-time support", "Run-time environments, activation records"],
  ["36-40", "Producing target code", "Code generation and basic optimisation"],
];
for (const [a, b, c] of plan) line([[50, a], [130, b], [330, c]], { size: 9, gap: 13 });
y -= 8;

line("3. Evaluation Scheme:", { bold: true });
line([[50, "Component"], [230, "Duration"], [300, "Weightage (%)"], [385, "Date & Time"], [490, "Nature"]], { bold: true, size: 9 });
const evalRows: [string, string, string, string, string][] = [
  ["Quiz 1", "30 min", "10", "08/09 (Tue) 5 PM", "Closed Book"],
  ["Mid-Semester Test", "90 min", "30", "07/10 FN", "Closed Book"],
  ["Assignment 1: Lexer for MiniC", "Take home", "10", "20/10", "Open Book"],
  ["Assignment 2: LL(1) parser", "Take home", "15", "15/12", "Open Book"],
  ["Comprehensive Exam", "180 min", "35", "As per AUGSD timetable", "Closed Book"],
];
for (const r of evalRows) line([[50, r[0]], [230, r[1]], [300, r[2]], [385, r[3]], [490, r[4]]], { size: 9, gap: 13 });
y -= 8;
line("Assignment 2: build a recursive-descent / table-driven LL(1) parser for MiniC with error recovery,", { size: 9, gap: 12 });
line("an abstract syntax tree and basic semantic checks (undeclared variables, type mismatches).", { size: 9, gap: 20 });

line("4. Chamber Consultation Hour: To be announced in the class.", { size: 9 });
line("5. Notices: All notices will be posted on the course page.", { size: 9 });
line("6. Make-up Policy: Make-up for tests only on genuine grounds with prior permission.", { size: 9 });

// ---- minimal PDF writer (one page, Helvetica) ----
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const content = L.flatMap((l) =>
  l.cells.map(([x, t]) => `BT /${l.bold ? "F2" : "F1"} ${l.size ?? 11} Tf ${x} ${l.y} Td (${esc(t)}) Tj ET`),
).join("\n");

const objs = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
  `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
];
let pdf = "%PDF-1.4\n";
const offsets: number[] = [];
objs.forEach((o, i) => {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
});
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
writeFileSync("public/sample-handout.pdf", pdf);
console.log("wrote public/sample-handout.pdf", Buffer.byteLength(pdf), "bytes");
