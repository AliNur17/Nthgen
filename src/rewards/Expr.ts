// Tiny safe expression language for custom reward formulas. No eval / new Function: imported
// projects come from other people, so formulas are parsed into a closure over a whitelist.
//   numbers, variables, + - * / ^ %, unary -, comparisons (< > <= >= == !=), parentheses,
//   functions: abs min max sqrt exp log sin cos clamp(x,a,b) step(x) sign(x); min and max take one value or more

type Node = (vars: Record<string, number>) => number;
const FN: Record<string, (...a: number[]) => number> = {
  abs: Math.abs, min: Math.min, max: Math.max, sqrt: Math.sqrt, exp: Math.exp, log: Math.log, sin: Math.sin, cos: Math.cos,
  clamp: (x, a, b) => Math.min(b, Math.max(a, x)), step: x => (x > 0 ? 1 : 0), sign: Math.sign,
};

export class ExprError extends Error {}

export function compileExpr(src: string, allowed?: Set<string>): Node {
  const toks = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_]\w*|<=|>=|==|!=|[-+*/^%(),<>]|\S/g) ?? [];
  let i = 0;
  const peek = () => toks[i], eat = (t?: string) => { const x = toks[i++]; if (t && x !== t) throw new ExprError(`Expected "${t}" but found "${x ?? 'end'}".`); return x; };
  const cmp = (): Node => {
    let l = add();
    while (['<', '>', '<=', '>=', '==', '!='].includes(peek())) {
      const op = eat(), a = l, b = add();
      l = op === '<' ? v => +(a(v) < b(v)) : op === '>' ? v => +(a(v) > b(v)) : op === '<=' ? v => +(a(v) <= b(v)) : op === '>=' ? v => +(a(v) >= b(v)) : op === '==' ? v => +(a(v) === b(v)) : v => { const x = a(v), y = b(v); return +(x < y || x > y); }; // not true for a missing target either
    }
    return l;
  };
  const add = (): Node => { let l = mul(); while (peek() === '+' || peek() === '-') { const op = eat(), a = l, b = mul(); l = op === '+' ? v => a(v) + b(v) : v => a(v) - b(v); } return l; };
  const mul = (): Node => { let l = unary(); while (['*', '/', '%'].includes(peek())) { const op = eat(), a = l, b = unary(); l = op === '*' ? v => a(v) * b(v) : op === '/' ? v => { const d = b(v); return d === 0 ? 0 : a(v) / d; } : v => a(v) % b(v); } return l; };
  const unary = (): Node => { if (peek() === '-') { eat(); const a = unary(); return v => -a(v); } if (peek() === '+') { eat(); return unary(); } return pow(); };
  const pow = (): Node => { const a = atom(); if (peek() === '^') { eat(); const b = unary(); return v => Math.pow(a(v), b(v)); } return a; }; // -x^2 = -(x^2)
  const atom = (): Node => {
    const t = eat();
    if (t === undefined) throw new ExprError('The formula ended unexpectedly.');
    if (t === '(') { const e = cmp(); eat(')'); return e; }
    if (/^[\d.]/.test(t)) { const n = parseFloat(t); return () => n; }
    if (/^[A-Za-z_]/.test(t)) {
      if (peek() === '(') {
        const f = Object.hasOwn(FN, t) ? FN[t] : null; if (!f) throw new ExprError(`Unknown function "${t}". Available: ${Object.keys(FN).join(', ')}.`);
        eat('('); const args: Node[] = [];
        if (peek() !== ')') { args.push(cmp()); while (peek() === ',') { eat(); args.push(cmp()); } }
        eat(')');
        const many = t === 'min' || t === 'max', n = many ? 1 : f.length;
        if (many ? args.length < 1 : args.length !== n) throw new ExprError(`${t}() needs ${many ? 'at least ' : ''}${n === 1 ? 'one value' : n + ' values'}, but has ${args.length || 'none'}.`);
        return v => f(...args.map(a => a(v)));
      }
      if (allowed && !allowed.has(t)) throw new ExprError(`Unknown variable "${t}". Available: ${[...allowed].join(', ')}.`);
      return v => v[t] ?? 0;
    }
    throw new ExprError(`Unexpected "${t}".`);
  };
  if (!toks.length) throw new ExprError('The formula is empty.');
  const root = cmp();
  if (i < toks.length) throw new ExprError(`Unexpected "${toks[i]}".`);
  return v => { const r = root(v); return Number.isFinite(r) ? r : 0; };
}

/** The names a formula uses. */
export const namesIn = (src: string) => [...new Set(src.match(/[A-Za-z_]\w*/g))];

export const FORMULA_VARS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'speed', 'height', 'upright', 'energy', 't', 'dt', 'dist', 'progress', 'contacts', 'collisions'];
/** What a rule can also ask about its measured body and its target. Worked out only when a formula names it. */
export const RULE_VARS: Record<string, string> = {
  gap: 'meters from the measured body to the surface of the target', touch: '1 while the measured body (or, if none is chosen, any body) touches the target (without one: anything, the floor too)',
  held: '1 while two or more bodies of the agent touch the target and nothing else does', lift: 'meters the target has risen since the start',
  targetHeight: 'height of the middle of the target', targetSpeed: 'speed of the target in m/s', spin: 'how fast the measured body turns, in rad/s',
  turnX: 'full turns the measured body has made about its own X axis since the start', turnY: 'the same about its Y axis', turnZ: 'the same about its Z axis',
  targetUpright: 'how upright the target stands, 1 to -1 (0 = on its side); of a team, the least upright of them',
  propellant: 'share of the propellant that is left, 1 to 0 (1 where no thruster has a limit)', damage: 'how badly the agent is damaged: 0 whole, 1 wrecked',
  air: 'seconds since any body of the agent last touched something', airTurnX: 'full turns about its own X axis in that time', airTurnY: 'the same about its Y axis', airTurnZ: 'the same about its Z axis',
};
