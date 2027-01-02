// Server-side compaction for a route step whose model can't hold the conversation (e.g. a 1M model went down and the
// next step is 256k). Only when it doesn't fit: the older messages are cut into pieces that fit the smaller model,
// each piece is summarized by that model, the summaries are merged in one more turn if needed, and the request goes on
// with the system prompt, that summary and the most recent messages. Requests that fit are untouched.
import { contextOf } from "./context";

type Msg = { role: string; content: any; [k: string]: any };
export type Summarize = (text: string, maxTokens: number) => Promise<string>;

/** Fast zero-allocation approximate JSON character length (avoids stringifying 150KB+ prompts). */
export function approxJsonChars(v: any, depth = 0): number {
  if (v == null) return 4;
  const t = typeof v;
  if (t === "string") {
    // Base64 image data URIs cost ~1-2k tokens, not hundreds of thousands of text tokens.
    if (v.length > 512 && v.startsWith("data:image/")) return 4000;
    return v.length + 2;
  }
  if (t === "number" || t === "boolean") return 8;
  if (depth > 8) return 16;
  if (Array.isArray(v)) {
    let n = 2;
    for (let i = 0; i < v.length; i++) n += approxJsonChars(v[i], depth + 1) + 1;
    return n;
  }
  if (t === "object") {
    let n = 2;
    for (const k in v) n += k.length + 4 + approxJsonChars(v[k], depth + 1);
    return n;
  }
  return 0;
}

const textOf = (c: any): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (typeof b === "string" ? b : b?.text || (b?.type === "image_url" ? "[image]" : ""))).join("") : c ? JSON.stringify(c) : "";
/** Rough token count: ~4 characters per token, plus tool calls. */
const tok = (m: Msg) => Math.ceil((approxJsonChars(m.content) + (m.tool_calls ? approxJsonChars(m.tool_calls) : 0)) / 4) + 8;
const line = (m: Msg) => `${m.role}${m.name ? ` (${m.name})` : ""}: ${textOf(m.content)}${m.tool_calls ? `\n[tool calls] ${JSON.stringify(m.tool_calls)}` : ""}`;

export async function fitContext(body: any, model: string, summarize: Summarize): Promise<{ body: any; compacted: boolean }> {
  const msgs: Msg[] = Array.isArray(body?.messages) ? body.messages : [];
  if (msgs.length < 3) return { body, compacted: false };
  const ctx = contextOf(model);
  const reserve = Math.min(Number(body?.max_tokens || body?.max_completion_tokens) || 8192, Math.floor(ctx / 4));
  const budget = Math.floor(ctx * 0.9) - reserve;
  let total = 0;
  for (let i = 0; i < msgs.length; i++) total += tok(msgs[i]);
  if (total <= budget) return { body, compacted: false };

  // keep system messages and the newest messages (up to ~40% of the window); everything older gets summarized
  const system = msgs.filter((m) => m.role === "system");
  const rest = msgs.filter((m) => m.role !== "system");
  const keep: Msg[] = [];
  let kept = system.reduce((n, m) => n + tok(m), 0);
  for (let i = rest.length - 1; i >= 0; i--) {
    const t = tok(rest[i]);
    if (kept + t > budget * 0.4 && keep.length > 0) break;
    keep.unshift(rest[i]); kept += t;
  }
  while (keep.length && keep[0].role === "tool") keep.shift(); // a tool result can't open the kept part
  const old = rest.slice(0, rest.length - keep.length);
  if (!old.length) return { body, compacted: false };

  // pieces that each fit the model with room to answer
  const pieceMax = Math.floor(ctx * 0.6);
  const pieces: string[] = [];
  let cur = "", curTok = 0;
  for (const m of old) {
    let l = line(m);
    if (Math.ceil(l.length / 4) > pieceMax) l = l.slice(0, pieceMax * 4);
    const t = Math.ceil(l.length / 4);
    if (curTok + t > pieceMax && cur) { pieces.push(cur); cur = ""; curTok = 0; }
    cur += (cur ? "\n\n" : "") + l; curTok += t;
  }
  if (cur) pieces.push(cur);

  const each = Math.max(512, Math.min(4096, Math.floor((budget * 0.4) / pieces.length)));
  const parts: string[] = [];
  for (let i = 0; i < pieces.length; i++) parts.push(await summarize(`Part ${i + 1} of ${pieces.length} of an earlier conversation:\n\n${pieces[i]}`, each));
  let summary = parts.join("\n\n");
  if (parts.length > 1 && Math.ceil(summary.length / 4) > budget * 0.4) summary = await summarize(`Merge these summaries of consecutive parts of one conversation into one:\n\n${summary}`, Math.min(8192, Math.floor(budget * 0.4)));

  const note = { role: "system", content: `Summary of the earlier conversation (compacted to fit this model's context):\n${summary}` };
  return { body: { ...body, messages: [...system, note, ...keep] }, compacted: true };
}

export const SUMMARY_PROMPT =
  "Summarize this part of a conversation so it can continue without the original. Keep every fact, decision, constraint, open task, file path, command, code snippet and number that may matter later. Write it compactly, no preamble.";
