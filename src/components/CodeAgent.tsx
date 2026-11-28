// Verxl Code: pi (the coding agent) driven from the Verxl page. In the desktop app pi runs on this computer in a
// folder you pick; in a browser or the phone app it runs in a Verxl sandbox for the people who have one.
import React, { useEffect, useMemo, useRef, useState } from "react";

type Block = { kind: "text" | "thinking" | "tool"; text: string; id?: string; name?: string; args?: any; out?: string; status?: "run" | "ok" | "err" };
type Item = { role: "user" | "assistant" | "note"; blocks: Block[]; error?: string };
type Link = { send: (o: any) => void; close: () => void };

const native = (): any => (typeof window !== "undefined" ? (window as any).verxlNative?.agent : null);
const LEVELS = ["off", "low", "medium", "high", "xhigh"];

function textOf(c: any): string {
  if (typeof c === "string") return c;
  return (c || []).map((b: any) => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : "")).join("");
}
const brief = (args: any) => {
  if (!args) return "";
  return String(args.command ?? args.path ?? args.pattern ?? JSON.stringify(args)).slice(0, 160);
};

export const CodeAgent: React.FC<{ token: string | null; models: { id: string; name: string }[]; onChat: () => void; onSignIn: () => void }> = ({ token, models, onChat, onSignIn }) => {
  const [access, setAccess] = useState<{ remote: { allowed: boolean; url: string | null } } | null>(null);
  const [where, setWhere] = useState<"local" | "sandbox">(native() ? "local" : "sandbox");
  const [folder, setFolder] = useState<string>(() => { try { return localStorage.getItem("vrxl_code_folder") || ""; } catch { return ""; } });
  const [status, setStatus] = useState<"idle" | "connecting" | "ready" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [model, setModel] = useState<string>(() => { try { return localStorage.getItem("vrxl_code_model") || ""; } catch { return ""; } });
  const [think, setThink] = useState<string>("medium");
  const link = useRef<Link | null>(null);
  const pending = useRef<Map<string, (r: any) => void>>(new Map());
  const endRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!token) return;
    fetch("/api/agent/access", { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json()).then((j: any) => setAccess(j)).catch(() => setAccess(null));
  }, [token]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [items]);
  useEffect(() => () => link.current?.close(), []);

  const call = (o: any) => new Promise<any>((resolve) => {
    const id = `c${++seq.current}`;
    pending.current.set(id, resolve);
    link.current?.send({ ...o, id });
    setTimeout(() => { if (pending.current.delete(id)) resolve({ success: false, error: "timeout" }); }, 30000);
  });

  const lastAssistant = (list: Item[]) => {
    const l = list[list.length - 1];
    if (l && l.role === "assistant") return l;
    const n: Item = { role: "assistant", blocks: [] };
    list.push(n);
    return n;
  };
  const toolBlock = (list: Item[], id: string) => {
    for (let i = list.length - 1; i >= 0; i--) for (const b of list[i].blocks) if (b.kind === "tool" && b.id === id) return b;
    return null;
  };

  const fromMessages = (msgs: any[]) => {
    const list: Item[] = [];
    for (const m of msgs || []) {
      if (m.role === "user") list.push({ role: "user", blocks: [{ kind: "text", text: textOf(m.content) }] });
      else if (m.role === "assistant") {
        const a = lastAssistant(list);
        for (const b of m.content || []) {
          if (b.type === "text" && b.text) a.blocks.push({ kind: "text", text: b.text });
          else if (b.type === "thinking" && b.thinking) a.blocks.push({ kind: "thinking", text: b.thinking });
          else if (b.type === "toolCall") a.blocks.push({ kind: "tool", text: "", id: b.id, name: b.name, args: b.arguments, status: "run" });
        }
        if (m.stopReason === "error" && m.errorMessage) a.error = m.errorMessage;
      } else if (m.role === "toolResult") {
        const t = toolBlock(list, m.toolCallId);
        if (t) { t.out = textOf(m.content); t.status = m.isError ? "err" : "ok"; }
      }
    }
    return list;
  };

  const onRecord = (line: string) => {
    let r: any; try { r = JSON.parse(line); } catch { return; }
    if (r.type === "response" && r.id && pending.current.has(r.id)) { pending.current.get(r.id)!(r); pending.current.delete(r.id); return; }
    if (r.type === "host_exit" || r.type === "host_error") { setStatus("error"); setBusy(false); setErr(r.error || "The agent stopped."); return; }
    if (r.type === "agent_start") setBusy(true);
    if (r.type === "agent_settled") setBusy(false);
    setItems((prev) => {
      const list = prev.map((it) => ({ ...it, blocks: it.blocks.map((b) => ({ ...b })) }));
      if (r.type === "message_start" && r.message?.role === "assistant") list.push({ role: "assistant", blocks: [] });
      else if (r.type === "message_update") {
        const e = r.assistantMessageEvent || {};
        const a = lastAssistant(list);
        const k = e.contentIndex ?? 0;
        (a as any)._idx = (a as any)._idx || {};
        const at = (kind: Block["kind"]) => {
          let bi = (a as any)._idx[k];
          if (bi === undefined) { a.blocks.push({ kind, text: "" }); bi = a.blocks.length - 1; (a as any)._idx[k] = bi; }
          return a.blocks[bi];
        };
        if (e.type === "text_delta") at("text").text += e.delta;
        else if (e.type === "thinking_delta") at("thinking").text += e.delta;
        else if (e.type === "toolcall_start") Object.assign(at("tool"), { id: e.id, name: e.toolName, status: "run" });
        else if (e.type === "toolcall_end") Object.assign(at("tool"), { id: e.toolCall.id, name: e.toolCall.name, args: e.toolCall.arguments });
      } else if (r.type === "message_end" && r.message?.role === "assistant") {
        const a = lastAssistant(list);
        if (r.message.stopReason === "error" && r.message.errorMessage) a.error = r.message.errorMessage;
      } else if (r.type === "message_end" && r.message?.role === "user") {
        const l = list[list.length - 1];
        if (!(l && l.role === "user")) list.push({ role: "user", blocks: [{ kind: "text", text: textOf(r.message.content) }] });
      } else if (r.type === "tool_execution_update" || r.type === "tool_execution_end") {
        const t = toolBlock(list, r.toolCallId);
        const res = r.result || r.partialResult;
        if (t) { t.out = textOf(res?.content); if (r.type === "tool_execution_end") t.status = r.isError ? "err" : "ok"; }
      } else if (r.type === "auto_retry_start") list.push({ role: "note", blocks: [{ kind: "text", text: `Retrying (${r.attempt}/${r.maxAttempts}): ${String(r.errorMessage || "").slice(0, 160)}` }] });
      return list;
    });
  };

  const afterConnect = async () => {
    setStatus("ready");
    const st = await call({ type: "get_state" });
    if (st?.data?.model?.id) setModel(st.data.model.id);
    if (st?.data?.thinkingLevel) setThink(st.data.thinkingLevel);
    if (st?.data?.isStreaming) setBusy(true);
    const ms = await call({ type: "get_messages" });
    setItems(fromMessages(ms?.data?.messages || []));
  };

  const connect = async (restart = false, dir = folder) => {
    if (!token) return;
    link.current?.close(); link.current = null;
    setErr(null); setStatus("connecting");
    try {
      if (where === "local") {
        const n = native();
        if (!dir) { setStatus("idle"); return; }
        const off = n.onRecord(onRecord);
        link.current = { send: (o: any) => n.send(JSON.stringify(o)), close: () => off() };
        await n.start({ cwd: dir, token, model, restart });
        await afterConnect();
      } else {
        const url = access?.remote?.url;
        if (!url) throw new Error("No sandbox for this account.");
        const ws = new WebSocket(url);
        link.current = { send: (o: any) => ws.readyState === 1 && ws.send(JSON.stringify(o)), close: () => ws.close() };
        ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token, model }));
        ws.onmessage = (ev) => {
          const line = String(ev.data);
          if (line.includes('"host_ready"')) { void afterConnect(); return; }
          onRecord(line);
        };
        ws.onclose = () => { if (link.current?.close === undefined) return; setStatus((s) => (s === "ready" ? "error" : s)); setErr((e) => e || "Disconnected. Reconnect to pick up where you left off."); };
      }
    } catch (e: any) { setStatus("error"); setErr(String(e?.message || e)); }
  };

  const pickFolder = async () => {
    const dir = await native()?.pickFolder();
    if (!dir) return;
    setFolder(dir);
    try { localStorage.setItem("vrxl_code_folder", dir); } catch {}
    await connect(true, dir);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || status !== "ready") return;
    setInput("");
    setItems((p) => [...p, { role: "user", blocks: [{ kind: "text", text }] }]);
    const r = await call({ type: "prompt", message: text, ...(busy ? { streamingBehavior: "steer" } : {}) });
    if (r && r.success === false) setItems((p) => [...p, { role: "note", blocks: [{ kind: "text", text: r.error || "Not sent." }] }]);
  };

  const pickModel = async (id: string) => {
    setModel(id);
    try { localStorage.setItem("vrxl_code_model", id); } catch {}
    if (status === "ready") await call({ type: "set_model", provider: "verxl", modelId: id });
  };
  const pickThink = async (l: string) => { setThink(l); if (status === "ready") await call({ type: "set_thinking_level", level: l }); };
  const newSession = async () => { if (status !== "ready") return; await call({ type: "new_session" }); setItems([]); };

  const canLocal = Boolean(native());
  const canRemote = Boolean(access?.remote?.allowed);
  const modelOpts = useMemo(() => (models.some((m) => m.id === model) || !model ? models : [{ id: model, name: model }, ...models]), [models, model]);

  const Switch = (
    <div className="flex border border-white/15 font-mono text-[11px]">
      <button type="button" onClick={onChat} className="px-3 py-1.5 text-[#8b989e] hover:text-white">Chat</button>
      <button type="button" className="bg-[#b8f6dd] px-3 py-1.5 text-[#070a0f]">Code</button>
    </div>
  );

  let body: React.ReactNode;
  if (!token) {
    body = <Center title="Sign in to use Code" text="Code is pi, a coding agent that reads, edits and runs code with your Verxl models and routes." action={["Sign in", onSignIn]} />;
  } else if (!canLocal && !canRemote) {
    body = <Center title="Code runs in the Verxl desktop app" text="Open the Verxl desktop app on your computer and switch to Code. Pi then works in a folder you choose there, on your own machine, with your Verxl models and routes." />;
  } else if (status !== "ready") {
    body = (
      <div className="mx-auto mt-16 w-full max-w-md space-y-4 px-4">
        <h2 className="text-[22px] text-white">Code with pi</h2>
        <p className="text-[13px] text-[#8b989e]">A coding agent that reads files, edits them and runs commands, using your Verxl models and routes.</p>
        {canLocal && canRemote && (
          <div className="flex gap-2 text-[12px]">
            {(["local", "sandbox"] as const).map((w) => (
              <button key={w} type="button" onClick={() => setWhere(w)} className={`border px-3 py-1.5 ${where === w ? "border-[#b8f6dd] text-white" : "border-white/15 text-[#8b989e]"}`}>
                {w === "local" ? "On this computer" : "Verxl sandbox"}
              </button>
            ))}
          </div>
        )}
        {where === "local" ? (
          <div className="space-y-2">
            <button type="button" onClick={pickFolder} className="w-full bg-[#b8f6dd] px-4 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">{folder ? "Choose another folder" : "Choose a folder"}</button>
            {folder && <button type="button" onClick={() => connect()} className="w-full border border-white/15 px-4 py-2.5 text-[13px] text-white">Open {folder}</button>}
            <p className="text-[11.5px] text-[#65737b]">Pi can read, change and run anything in that folder, as you.</p>
          </div>
        ) : (
          <div className="space-y-2">
            <button type="button" onClick={() => connect()} className="w-full bg-[#b8f6dd] px-4 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">Open my sandbox</button>
            <p className="text-[11.5px] text-[#65737b]">A private Linux workspace that keeps your files between visits. Use git to bring code in and out.</p>
          </div>
        )}
        {status === "connecting" && <p className="text-[12px] text-[#8b989e]">Starting pi…</p>}
        {err && <p className="text-[12px] text-[#d99a9a]">{err}</p>}
      </div>
    );
  } else {
    body = (
      <div className="mx-auto w-full max-w-3xl space-y-4 px-3 py-4 sm:px-6">
        {items.length === 0 && <p className="mt-10 text-center text-[13px] text-[#65737b]">Ask pi to build, fix or explain something in {where === "local" ? folder : "your sandbox"}.</p>}
        {items.map((it, i) => (
          <div key={i} className={it.role === "user" ? "ml-auto max-w-[85%] border border-white/10 bg-[#0a0f14] px-3 py-2 text-[14px] text-white whitespace-pre-wrap" : it.role === "note" ? "font-mono text-[11px] text-[#8b989e]" : "space-y-2"}>
            {it.blocks.map((b, j) => b.kind === "text" ? (
              <div key={j} className={it.role === "assistant" ? "whitespace-pre-wrap text-[14px] leading-relaxed text-[#d7e2de]" : ""}>{b.text}</div>
            ) : b.kind === "thinking" ? (
              <details key={j} className="text-[12px] text-[#65737b]"><summary className="cursor-pointer">Thinking</summary><div className="whitespace-pre-wrap">{b.text}</div></details>
            ) : (
              <details key={j} className="border border-white/10 bg-[#070a0f] font-mono text-[11.5px]">
                <summary className="flex cursor-pointer gap-2 px-2 py-1.5">
                  <span className={b.status === "err" ? "text-[#d99a9a]" : b.status === "ok" ? "text-[#b8f6dd]" : "text-[#8b989e]"}>{b.status === "run" ? "…" : b.status === "err" ? "✕" : "✓"}</span>
                  <span className="text-white">{b.name}</span><span className="truncate text-[#8b989e]">{brief(b.args)}</span>
                </summary>
                {b.out && <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-white/10 px-2 py-1.5 text-[#c9d3d1]">{b.out.slice(-20000)}</pre>}
              </details>
            ))}
            {it.error && <div className="text-[12px] text-[#d99a9a]">{it.error}</div>}
          </div>
        ))}
        {busy && <div className="font-mono text-[11px] text-[#8b989e]">pi is working…</div>}
        {err && <div className="text-[12px] text-[#d99a9a]">{err} <button type="button" className="underline" onClick={() => connect()}>Reconnect</button></div>}
        <div ref={endRef} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#070a0f]">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2">
        {Switch}
        {status === "ready" && (
          <>
            <select value={model} onChange={(e) => pickModel(e.target.value)} className="max-w-[45vw] border border-white/15 bg-[#0a0f14] px-2 py-1.5 font-mono text-[11px] text-white" aria-label="Model">
              {modelOpts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <select value={think} onChange={(e) => pickThink(e.target.value)} className="border border-white/15 bg-[#0a0f14] px-2 py-1.5 font-mono text-[11px] text-white" aria-label="Thinking">
              {LEVELS.map((l) => <option key={l} value={l}>think: {l === "xhigh" ? "max" : l}</option>)}
            </select>
            <span className="hidden truncate font-mono text-[10.5px] text-[#65737b] sm:inline">{where === "local" ? folder : "sandbox · /workspace"}</span>
            <div className="ml-auto flex gap-2">
              {where === "local" && <button type="button" onClick={pickFolder} className="border border-white/15 px-2 py-1.5 text-[11px] text-[#8b989e] hover:text-white">Folder</button>}
              <button type="button" onClick={newSession} className="border border-white/15 px-2 py-1.5 text-[11px] text-[#8b989e] hover:text-white">New</button>
            </div>
          </>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
      {status === "ready" && (
        <div className="shrink-0 border-t border-white/10 p-2 sm:p-3">
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={2} placeholder={busy ? "Steer pi while it works…" : "What should pi do?"}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
              className="min-h-[44px] flex-1 resize-none border border-white/15 bg-[#0a0f14] px-3 py-2 text-[14px] text-white outline-none focus:border-[#b8f6dd]/60" />
            {busy && <button type="button" onClick={() => call({ type: "abort" })} className="border border-[#d99a9a]/50 px-3 py-2.5 text-[13px] text-[#d99a9a]">Stop</button>}
            <button type="button" onClick={send} className="bg-[#b8f6dd] px-4 py-2.5 text-[13px] font-medium text-[#070a0f] hover:bg-white">Send</button>
          </div>
        </div>
      )}
    </div>
  );
};

const Center: React.FC<{ title: string; text: string; action?: [string, () => void] }> = ({ title, text, action }) => (
  <div className="mx-auto mt-20 max-w-md space-y-3 px-4 text-center">
    <h2 className="text-[22px] text-white">{title}</h2>
    <p className="text-[13.5px] text-[#8b989e]">{text}</p>
    {action && <button type="button" onClick={action[1]} className="bg-[#b8f6dd] px-5 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">{action[0]}</button>}
  </div>
);
