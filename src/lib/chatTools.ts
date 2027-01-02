// Safe client-side helpers for Verxl Chat tools (math calculator, MCP tool namespacing, previews).

import type { McpConnectionItem, McpToolItem } from "../components/McpSettingsPanel";

export interface ChatToolCallRecord {
  id: string;
  name: string;
  source: string;
  args: string;
  status: "running" | "done" | "error";
  resultPreview?: string;
  latencyMs?: number;
}

export interface BoundMcpTool {
  wireName: string;
  serverName: string;
  serverUrl: string;
  serverToken?: string;
  toolName: string;
  description: string;
  inputSchema: any;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18) || "mcp";

/** Build OpenAI-compatible function names (max 64 chars, [a-zA-Z0-9_-]) for every enabled MCP server tool. */
export function bindMcpTools(connections: McpConnectionItem[]): BoundMcpTool[] {
  const out: BoundMcpTool[] = [];
  const used = new Set<string>();
  for (const conn of connections) {
    if (conn.enabled === false) continue;
    const tools: McpToolItem[] = Array.isArray(conn.tools) ? conn.tools : [];
    const srvSlug = slug(conn.name || conn.url);
    for (const t of tools) {
      if (!t?.name) continue;
      const toolSlug = t.name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 36);
      let wireName = `mcp__${srvSlug}__${toolSlug}`.slice(0, 64);
      let n = 2;
      while (used.has(wireName)) {
        const suffix = `_${n++}`;
        wireName = `${wireName.slice(0, 64 - suffix.length)}${suffix}`;
      }
      used.add(wireName);
      out.push({
        wireName,
        serverName: conn.name || conn.url,
        serverUrl: conn.url,
        serverToken: conn.token,
        toolName: t.name,
        description: `[MCP: ${conn.name}] ${t.description || t.name}`.slice(0, 400),
        inputSchema:
          t.inputSchema && typeof t.inputSchema === "object" && t.inputSchema.type
            ? t.inputSchema
            : { type: "object", properties: {} },
      });
    }
  }
  return out;
}

/** Safe recursive-descent arithmetic evaluator (no eval/Function). Supports + - * / % ^ ( ) and standard Math constants/functions. */
export function safeCalculate(expression: string): { ok: true; value: number } | { ok: false; error: string } {
  const src = String(expression || "").trim();
  if (!src || src.length > 200) return { ok: false, error: "Expression must be 1–200 characters." };

  const tokens: Array<{ t: "num" | "op" | "id" | "lp" | "rp" | "comma"; v: string }> = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0-9.eE]/.test(src[j])) {
        if ((src[j] === "e" || src[j] === "E") && (src[j + 1] === "+" || src[j + 1] === "-")) j += 2;
        else j++;
      }
      tokens.push({ t: "num", v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j++;
      tokens.push({ t: "id", v: src.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if ("+-*/%^".includes(ch)) { tokens.push({ t: "op", v: ch }); i++; continue; }
    if (ch === "(") { tokens.push({ t: "lp", v: ch }); i++; continue; }
    if (ch === ")") { tokens.push({ t: "rp", v: ch }); i++; continue; }
    if (ch === ",") { tokens.push({ t: "comma", v: ch }); i++; continue; }
    return { ok: false, error: `Unsupported character '${ch}'.` };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];

  const FUNCS: Record<string, (...xs: number[]) => number> = {
    abs: Math.abs,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    round: Math.round,
    floor: Math.floor,
    ceil: Math.ceil,
    ln: Math.log,
    log: Math.log10,
    log2: Math.log2,
    exp: Math.exp,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    min: Math.min,
    max: Math.max,
    pow: Math.pow,
  };
  const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

  function parseExpr(): number {
    let left = parseTerm();
    while (peek()?.t === "op" && (peek().v === "+" || peek().v === "-")) {
      const op = take().v;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePow();
    while (peek()?.t === "op" && (peek().v === "*" || peek().v === "/" || peek().v === "%")) {
      const op = take().v;
      const right = parsePow();
      if (op === "*") left *= right;
      else if (op === "/") left /= right;
      else left %= right;
    }
    return left;
  }

  function parsePow(): number {
    const base = parseUnary();
    if (peek()?.t === "op" && peek().v === "^") {
      take();
      return Math.pow(base, parsePow());
    }
    return base;
  }

  function parseUnary(): number {
    if (peek()?.t === "op" && (peek().v === "+" || peek().v === "-")) {
      const op = take().v;
      const v = parseUnary();
      return op === "-" ? -v : v;
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression.");
    if (tok.t === "num") {
      take();
      const n = Number(tok.v);
      if (!Number.isFinite(n)) throw new Error(`Invalid number '${tok.v}'.`);
      return n;
    }
    if (tok.t === "id") {
      take();
      if (tok.v in CONSTS && peek()?.t !== "lp") return CONSTS[tok.v];
      const fn = FUNCS[tok.v];
      if (!fn) throw new Error(`Unknown function '${tok.v}'.`);
      if (peek()?.t !== "lp") throw new Error(`Expected '(' after '${tok.v}'.`);
      take();
      const args: number[] = [];
      if (peek()?.t !== "rp") {
        args.push(parseExpr());
        while (peek()?.t === "comma") {
          take();
          args.push(parseExpr());
        }
      }
      if (peek()?.t !== "rp") throw new Error("Missing closing ')'.");
      take();
      return fn(...args);
    }
    if (tok.t === "lp") {
      take();
      const v = parseExpr();
      if (peek()?.t !== "rp") throw new Error("Missing closing ')'.");
      take();
      return v;
    }
    throw new Error(`Unexpected token '${tok.v}'.`);
  }

  try {
    const val = parseExpr();
    if (pos !== tokens.length) return { ok: false, error: "Unexpected trailing input." };
    if (!Number.isFinite(val)) return { ok: false, error: "Result is not a finite number." };
    return { ok: true, value: Math.round(val * 1e12) / 1e12 };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || "Invalid expression.") };
  }
}

export function formatArgsBrief(raw: unknown): string {
  if (!raw) return "";
  try {
    const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (obj && typeof obj === "object") {
      const entries = Object.entries(obj).slice(0, 3);
      return entries
        .map(([k, v]) => `${k}: ${typeof v === "string" ? v.slice(0, 48) : JSON.stringify(v).slice(0, 48)}`)
        .join(" · ");
    }
    return String(raw).slice(0, 120);
  } catch {
    return String(raw).slice(0, 120);
  }
}
