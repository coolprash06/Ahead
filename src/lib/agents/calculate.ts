// The calculator behind the `calculate` tool: + - * / ^, brackets and numbers like 7e9. A small parser, no eval().

const LEVELS: Record<string, (a: number, b: number) => number>[] = [
  { "+": (a, b) => a + b, "-": (a, b) => a - b },
  { "*": (a, b) => a * b, "/": (a, b) => a / b },
];

export function evaluate(expression: string): number {
  const text = expression.replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\*\*/g, "^").replace(/(?<=\d),(?=\d{3})/g, "");
  const tokens = text.match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+|[-+*/^()]|\S/gi) ?? [];
  let i = 0;
  const fail = (): never => {
    throw new Error(`"${expression.slice(0, 80)}" is not plain arithmetic.`);
  };
  const atom = (): number => {
    const t = tokens[i++];
    if (t === "-") return -power();
    if (t === "(") {
      const v = binary(0);
      return tokens[i++] === ")" ? v : fail();
    }
    const v = Number(t);
    return t !== undefined && Number.isFinite(v) ? v : fail();
  };
  const power = (): number => {
    const base = atom();
    if (tokens[i] !== "^") return base;
    i++;
    return base ** power();
  };
  const binary = (level: number): number => {
    if (level === LEVELS.length) return power();
    let v = binary(level + 1);
    for (let op = LEVELS[level]![tokens[i] ?? ""]; op; op = LEVELS[level]![tokens[i] ?? ""]) {
      i++;
      v = op(v, binary(level + 1));
    }
    return v;
  };
  const value = binary(0);
  if (i !== tokens.length || !Number.isFinite(value)) fail();
  return Number(value.toPrecision(10));
}
