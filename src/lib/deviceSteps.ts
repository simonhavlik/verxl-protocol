// App-only route steps: providers that must be called from the user's own device rather than verxl's servers
// (ChatGPT blocks cloud servers; the admin can also move any provider here). The server answers 409 client_step with
// the step; we run it here and report how it went. ChatGPT only accepts browser calls from its own site, so it needs
// the Verxl desktop or Android app, whose native networking isn't bound by the browser's cross-site rules.
import { asSSE, chatgptHeaders, fromResponsesSSE, toResponses } from "../../functions/api/lib/chatgpt";
import { thinkFor } from "../../functions/api/lib/think";

export type ClientStep = {
  id: string; label: string; route: string; kind: "chatgpt" | "openai"; preset?: string; model: string; url: string;
  access_token?: string; account_id?: string | null; api_key?: string | null;
};
type Raw = { status: number; text: string };
type Bridge = { via: string; request: (r: { url: string; headers: Record<string, string>; body: string }) => Promise<Raw> };

/** The Verxl desktop (Electron) or Android (Capacitor) app's native request, or null in a plain browser. */
export function deviceBridge(): Bridge | null {
  const w = window as any;
  if (w.verxlNative?.request) return { via: "desktop app", request: (r) => w.verxlNative.request(r) };
  const http = w.Capacitor?.isNativePlatform?.() && w.Capacitor?.Plugins?.CapacitorHttp;
  if (http) {
    return {
      via: "android app",
      request: async (r) => {
        const res = await http.request({ url: r.url, method: "POST", headers: r.headers, data: JSON.parse(r.body), responseType: "text", connectTimeout: 30000, readTimeout: 180000 });
        return { status: Number(res.status), text: typeof res.data === "string" ? res.data : JSON.stringify(res.data) };
      },
    };
  }
  return null;
}
export const clientKind = () => (deviceBridge() ? "native" : "browser");

export type StepResult = { ok: true; sse: string; ms: number; via: string } | { ok: false; outcome: string; status: number | null; detail: string; ms: number; via: string };

export async function runClientStep(step: ClientStep, reqIn: any): Promise<StepResult> {
  const req = thinkFor(reqIn, step.preset || (step.kind === "chatgpt" ? "chatgpt" : "custom"), step.model).body;
  const bridge = deviceBridge();
  const via = bridge ? bridge.via : "browser";
  const t0 = performance.now();
  const fail = (outcome: string, status: number | null, detail: string): StepResult => ({ ok: false, outcome, status, detail: detail.slice(0, 160), ms: performance.now() - t0, via });
  try {
    let raw: Raw;
    if (step.kind === "chatgpt") {
      if (!bridge) return fail("blocked", null, "ChatGPT needs the Verxl desktop or Android app");
      raw = await bridge.request({ url: step.url, headers: chatgptHeaders(step.access_token || "", step.account_id), body: JSON.stringify(toResponses(req, step.model)) });
    } else {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (step.api_key) headers.Authorization = `Bearer ${step.api_key}`;
      const body = JSON.stringify({ ...req, model: step.model, stream: false });
      if (bridge) raw = await bridge.request({ url: step.url, headers, body });
      else {
        const r = await fetch(step.url, { method: "POST", headers, body });
        raw = { status: r.status, text: await r.text() };
      }
    }
    if (raw.status === 429) return fail("rate_limited", 429, raw.text);
    if (raw.status === 401 || raw.status === 403) return fail("auth", raw.status, raw.text);
    if (raw.status < 200 || raw.status >= 300) return fail("error", raw.status, raw.text);
    let chat: any;
    if (step.kind === "chatgpt") chat = fromResponsesSSE(raw.text, step.model);
    else {
      chat = JSON.parse(raw.text);
      const m = chat?.choices?.[0]?.message;
      if (!m || (!m.content && !m.tool_calls?.length)) return fail("bad_answer", raw.status, raw.text);
      chat.choices[0].finish_reason ||= m.tool_calls?.length ? "tool_calls" : "stop";
    }
    return { ok: true, sse: asSSE(chat), ms: performance.now() - t0, via };
  } catch (e: any) {
    // a plain-browser call the provider refuses cross-site shows up as a TypeError
    return fail(e?.name === "TypeError" && !bridge ? "blocked" : "error", null, String(e?.message || e));
  }
}

export function reportStep(token: string, step: ClientStep, r: StepResult) {
  void fetch("/api/routing/report", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Title": "verxl chat" },
    body: JSON.stringify({ id: step.id, route: step.route, outcome: r.ok ? "ok" : r.outcome, status: r.ok ? 200 : r.status, latency_ms: r.ms, via: r.via, detail: r.ok ? "" : r.detail }),
  }).catch(() => {});
}
