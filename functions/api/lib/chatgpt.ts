// "Sign in with ChatGPT" as a routing provider: a user's own ChatGPT plan, used only by that user's own apps.
// Device-code sign-in as in OpenAI's open-source Codex CLI (Apache-2.0): the user enters a code at
// auth.openai.com/codex/device; verxl stores the resulting tokens encrypted on the user's provider row and
// refreshes them itself. Requests are translated from chat.completions to ChatGPT's Responses API and back.

export const CHATGPT_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";   // Codex CLI's public OAuth client id
const ISSUER = "https://auth.openai.com";
const API = "https://chatgpt.com/backend-api/codex/responses";
export const CHATGPT_MODELS = ["gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra"];
export const CHATGPT_VERIFY_URL = `${ISSUER}/codex/device`;

export type ChatGPTTokens = { access_token: string; refresh_token: string; id_token?: string; account_id?: string | null };

export class ChatGPTError extends Error {
  constructor(public status: number, detail: string) { super(`HTTP ${status} ${detail.slice(0, 160)}`); }
}

function jwtPayload(token: string | undefined): any {
  try {
    const part = (token || "").split(".")[1];
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4)));
  } catch { return {}; }
}
export function accountIdOf(t: { id_token?: string; access_token?: string }): string | null {
  for (const tok of [t.id_token, t.access_token]) {
    const p = jwtPayload(tok);
    const id = p?.["https://api.openai.com/auth"]?.chatgpt_account_id || p?.chatgpt_account_id;
    if (id) return String(id);
  }
  return null;
}
export const emailOf = (t: { id_token?: string }) => String(jwtPayload(t.id_token)?.email || "");

// ---------------------------------------------------------------- device-code sign-in
export async function startDeviceLogin(): Promise<{ device_auth_id: string; user_code: string; interval: number; verify_url: string }> {
  const r = await fetch(`${ISSUER}/api/accounts/deviceauth/usercode`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: CHATGPT_CLIENT_ID }),
  });
  const text = await r.text();
  if (!r.ok) throw new ChatGPTError(r.status, r.status === 404 ? "device code sign-in is not available" : text);
  const j = JSON.parse(text);
  return { device_auth_id: j.device_auth_id, user_code: j.user_code || j.usercode, interval: Number(j.interval) || 5, verify_url: CHATGPT_VERIFY_URL };
}

/** One poll. Returns null while the user hasn't approved yet; tokens once they have. */
export async function pollDeviceLogin(device_auth_id: string, user_code: string): Promise<ChatGPTTokens | null> {
  const r = await fetch(`${ISSUER}/api/accounts/deviceauth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_auth_id, user_code }),
  });
  if (r.status === 403 || r.status === 404) return null;   // still pending
  const text = await r.text();
  if (!r.ok) throw new ChatGPTError(r.status, text);
  const { authorization_code, code_verifier } = JSON.parse(text);
  const form = new URLSearchParams({
    grant_type: "authorization_code", code: authorization_code, redirect_uri: `${ISSUER}/deviceauth/callback`,
    client_id: CHATGPT_CLIENT_ID, code_verifier,
  });
  const t = await fetch(`${ISSUER}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
  const tt = await t.text();
  if (!t.ok) throw new ChatGPTError(t.status, "token exchange failed: " + tt);
  const tok = JSON.parse(tt);
  return { access_token: tok.access_token, refresh_token: tok.refresh_token, id_token: tok.id_token, account_id: accountIdOf(tok) };
}

/** Fresh tokens if the access token expires within 5 minutes, else null (no change). */
export async function refreshIfNeeded(t: ChatGPTTokens): Promise<ChatGPTTokens | null> {
  const exp = Number(jwtPayload(t.access_token)?.exp || 0);
  if (exp - Date.now() / 1000 > 300) return null;
  const r = await fetch(`${ISSUER}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CHATGPT_CLIENT_ID, grant_type: "refresh_token", refresh_token: t.refresh_token, scope: "openid profile email" }),
  });
  const text = await r.text();
  if (!r.ok) throw new ChatGPTError(r.status, "sign-in expired, sign in again: " + text);
  const n = JSON.parse(text);
  const next = { ...t, access_token: n.access_token || t.access_token, refresh_token: n.refresh_token || t.refresh_token, id_token: n.id_token || t.id_token };
  next.account_id = accountIdOf(next) || t.account_id || null;
  return next;
}

// ---------------------------------------------------------------- chat.completions <-> Responses API
const textOf = (c: any): string => typeof c === "string" ? c : Array.isArray(c)
  ? c.filter((p: any) => p && ["text", "input_text", "output_text"].includes(p.type)).map((p: any) => p.text || "").join("\n") : c == null ? "" : String(c);

const userContentOf = (c: any): any[] => {
  if (typeof c === "string") return [{ type: "input_text", text: c }];
  if (!Array.isArray(c)) return [{ type: "input_text", text: c == null ? "" : String(c) }];
  const out: any[] = [];
  for (const p of c) {
    if (!p) continue;
    if (typeof p === "string") {
      out.push({ type: "input_text", text: p });
    } else if (["text", "input_text", "output_text"].includes(p.type)) {
      out.push({ type: "input_text", text: p.text || "" });
    } else if (p.type === "image_url" || p.type === "input_image") {
      const url = typeof p.image_url === "string" ? p.image_url : p.image_url?.url;
      if (url) {
        const part: any = { type: "input_image", image_url: url };
        const detail = typeof p.image_url === "object" ? p.image_url?.detail : p.detail;
        if (detail && ["low", "high", "auto"].includes(detail)) part.detail = detail;
        out.push(part);
      }
    }
  }
  return out.length ? out : [{ type: "input_text", text: "" }];
};

export function toResponses(req: any, model: string): any {
  const instructions: string[] = [];
  const items: any[] = [];
  for (const m of req.messages || []) {
    if (m.role === "system" || m.role === "developer") instructions.push(textOf(m.content));
    else if (m.role === "user") items.push({ type: "message", role: "user", content: userContentOf(m.content) });
    else if (m.role === "assistant") {
      const t = textOf(m.content);
      if (t) items.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: t }] });
      for (const tc of m.tool_calls || []) {
        items.push({ type: "function_call", call_id: tc.id || `call_${crypto.randomUUID().slice(0, 12)}`, name: tc.function?.name || "", arguments: tc.function?.arguments || "{}" });
      }
    } else if (m.role === "tool") items.push({ type: "function_call_output", call_id: m.tool_call_id || "", output: textOf(m.content) });
  }
  const body: any = { model, instructions: instructions.filter(Boolean).join("\n\n") || "You are a helpful assistant.", input: items, store: false, stream: true, parallel_tool_calls: false };
  const tools = (req.tools || []).filter((t: any) => t?.type === "function" && t.function)
    .map((t: any) => ({ type: "function", name: t.function.name, description: t.function.description || "", parameters: t.function.parameters || { type: "object", properties: {} } }));
  if (tools.length) {
    body.tools = tools;
    const tc = req.tool_choice;
    if (typeof tc === "string" && ["auto", "none", "required"].includes(tc)) body.tool_choice = tc;
    else if (tc?.function?.name) body.tool_choice = { type: "function", name: tc.function.name };
  }
  const rf = req.response_format || {};
  if (rf.type === "json_object") {
    body.text = { format: { type: "json_object" } };
    // ChatGPT wants the word "json" inside the input messages themselves
    if (!JSON.stringify(items).toLowerCase().includes("json")) {
      items.unshift({ type: "message", role: "developer", content: [{ type: "input_text", text: "Answer with a JSON object." }] });
    }
  } else if (rf.type === "json_schema" && rf.json_schema) {
    body.text = { format: { type: "json_schema", name: rf.json_schema.name || "answer", schema: rf.json_schema.schema || {}, strict: Boolean(rf.json_schema.strict) } };
  }
  const ctk = req.chat_template_kwargs || {};
  const off = ctk.enable_thinking === false || ctk.thinking === false || req.think === false || req.think === "off";
  const eff = req.reasoning?.effort || ctk.reasoning_effort || req.reasoning_effort || "low";
  // ChatGPT's current models take none, low, medium, high and xhigh; they reject "minimal"
  const effort = off ? "none" : ({ minimal: "none", off: "none", max: "xhigh" } as any)[eff] || eff;
  body.reasoning = { effort: ["none", "low", "medium", "high", "xhigh"].includes(effort) ? effort : "low" };
  return body;
}

/** Where requests leave from. chatgpt.com blocks Cloudflare Workers, so for accounts on personal routing they go
 *  through a relay (EGRESS_URL base and EGRESS_KEY, both Pages secrets) that only forwards to known providers. */
export type Egress = { url: string; key: string } | null;
export const egressFrom = (env: any): Egress =>
  env?.EGRESS_KEY && env?.EGRESS_URL ? { url: String(env.EGRESS_URL).replace(/\/+$/, "") + "/chatgpt", key: env.EGRESS_KEY } : null;

/** Run one request; resolves to a finished chat.completion object. */
export async function complete(tokens: ChatGPTTokens, req: any, model: string, signal?: AbortSignal, egress: Egress = null,
  viaDevice?: (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Response>): Promise<any> {
  const headers = chatgptHeaders(tokens.access_token, tokens.account_id);
  const body = JSON.stringify(toResponses(req, model));
  let r: Response;
  if (viaDevice) r = await viaDevice(API, { method: "POST", headers, body, signal });   // one of the person's own devices
  else {
    if (egress) headers["X-Egress-Key"] = egress.key;
    r = await fetch(egress ? egress.url : API, { method: "POST", headers, body, signal });
  }
  if (!r.ok) throw new ChatGPTError(r.status, await r.text().catch(() => ""));
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  const acc = newAcc();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let pos = 0;
    let i: number;
    while ((i = buf.indexOf("\n", pos)) >= 0) {
      eat(acc, buf.slice(pos, i));
      pos = i + 1;
    }
    if (pos > 0) buf = buf.slice(pos);
  }
  eat(acc, buf);
  return finish(acc, model);
}

/** The same, from a Responses SSE body that was already read in full (the Verxl app runs the request itself). */
export function fromResponsesSSE(text: string, model: string): any {
  const acc = newAcc();
  for (const line of text.split("\n")) eat(acc, line);
  return finish(acc, model);
}

type Acc = { text: string; usage: any; failed: string | null; calls: any[] };
const newAcc = (): Acc => ({ text: "", usage: {}, failed: null, calls: [] });
function eat(acc: Acc, raw: string) {
  const line = raw.trim();
  if (!line.startsWith("data:")) return;
  // Fast skip: ignore high-volume delta events (reasoning summary, function_call_arguments deltas, etc.)
  // so Cloudflare Workers does not burn 10ms CPU JSON.parsing unused events.
  if (
    !line.includes("response.output_text.delta") &&
    !line.includes("response.output_item.done") &&
    !line.includes("response.completed") &&
    !line.includes("response.failed") &&
    !line.includes('"error"')
  ) return;
  let ev: any;
  try { ev = JSON.parse(line.slice(5)); } catch { return; }
  if (ev.type === "response.output_text.delta") acc.text += ev.delta || "";
  else if (ev.type === "response.output_item.done" && ev.item?.type === "function_call") {
    acc.calls.push({ id: ev.item.call_id || ev.item.id, type: "function", function: { name: ev.item.name || "", arguments: ev.item.arguments || "{}" } });
  } else if (ev.type === "response.completed") acc.usage = ev.response?.usage || {};
  else if (ev.type === "response.failed" || ev.type === "error") acc.failed = JSON.stringify(ev.response?.error || ev.error || ev).slice(0, 200);
}
function finish(acc: Acc, model: string): any {
  if (acc.failed) throw new ChatGPTError(502, acc.failed);
  if (!acc.text && !acc.calls.length) throw new ChatGPTError(502, "empty answer");
  const message: any = { role: "assistant", content: acc.text || null };
  if (acc.calls.length) message.tool_calls = acc.calls;
  const u = acc.usage;
  return {
    id: `chatcmpl-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message, finish_reason: acc.calls.length ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: u.input_tokens || 0, completion_tokens: u.output_tokens || 0, total_tokens: u.total_tokens || 0 },
  };
}

/** Headers for a request to ChatGPT's Responses API with a user's access token. */
export function chatgptHeaders(access_token: string, account_id?: string | null): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${access_token}`, "Content-Type": "application/json", Accept: "text/event-stream",
    "OpenAI-Beta": "responses=experimental", originator: "codex_cli_rs", session_id: crypto.randomUUID(),
  };
  if (account_id) h["chatgpt-account-id"] = account_id;
  return h;
}

/** A finished chat.completion as an OpenAI-style SSE stream. */
export function asSSE(chat: any): string {
  const ch = chat.choices[0];
  const base = { id: chat.id, object: "chat.completion.chunk", created: chat.created, model: chat.model };
  const delta: any = { role: "assistant" };
  if (ch.message.content) delta.content = ch.message.content;
  if (ch.message.tool_calls) delta.tool_calls = ch.message.tool_calls.map((tc: any, i: number) => ({ ...tc, index: i }));
  return [{ ...base, choices: [{ index: 0, delta, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: ch.finish_reason }], usage: chat.usage }]
    .map((o) => `data: ${JSON.stringify(o)}\n\n`).join("") + "data: [DONE]\n\n";
}
