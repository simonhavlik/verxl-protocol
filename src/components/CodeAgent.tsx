// Verxl Code: pi (the coding agent) driven from the Verxl page. Pi runs only on the person's own computer, inside the
// Verxl desktop app, in a folder they pick. Nothing runs code on Verxl's servers; in a browser or on a phone, Chat works
// and Code points to the desktop app.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Marked } from "marked";
import { isTempDisabled, TEMP_DISABLED_LABEL } from "../lib/tempModels";

// same look as Chat (markdown, chat-prose), but raw HTML in model output is shown as text, never rendered
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const md = new Marked({ renderer: { html: (t: any) => esc(String(t?.text ?? t ?? "")) } } as any);
const toHtml = (t: string) => { try { return md.parse(t) as string; } catch { return esc(t); } };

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

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [items]);
  useEffect(() => () => link.current?.close(), []);
  // phone / browser: drive Code on one of your own computers through the relay (code runs there, never on a server)
  const [devices, setDevices] = useState<{ id: string; name: string }[] | null>(null);
  const chosen = useRef<string>("");
  const relayWs = useRef<WebSocket | null>(null);
  const ownId = useRef<string>("");
  const [target, setTarget] = useState<string>(() => { try { return localStorage.getItem("vrxl_code_device") || (native() ? "local" : ""); } catch { return native() ? "local" : ""; } });
  const [opts, setOpts] = useState<{ autostart: boolean; background: boolean } | null>(null);
  useEffect(() => {
    if (!token) return;
    let ws: WebSocket | null = null; let dead = false;
    fetch("/api/agent/relay", { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json()).then((j: any) => {
      if (dead || !j?.url) { setDevices([]); return; }
      ws = new WebSocket(j.url);
      const sock = ws;
      sock.onopen = () => sock.send(JSON.stringify({ type: "hello", role: "client", token }));
      sock.onmessage = (ev) => {
        let m: any; try { m = JSON.parse(String(ev.data)); } catch { return; }
        if (m.type === "relay_devices") { setDevices((m.devices || []).filter((d: any) => d.id !== ownId.current)); return; }
        if (m.type === "relay_error") { setErr(m.error); return; }
        if (!m.msg || m.device !== chosen.current) return;
        if (m.msg.type === "host_ready") { setFolder(m.msg.cwd || ""); void afterConnect(); return; }
        onRecord(JSON.stringify(m.msg));
      };
      sock.onclose = () => { if (!dead) { setStatus("idle"); setDevices([]); } };
      relayWs.current = sock;
    }).catch(() => setDevices([]));
    return () => { dead = true; ws?.close(); };
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickDevice = (id: string) => {
    try { localStorage.setItem("vrxl_code_device", id); } catch {}
    link.current?.close(); link.current = null;
    setTarget(id); setItems([]); setErr(null);
    if (id === "local") { chosen.current = ""; void connect(); return; }
    chosen.current = id; setStatus("connecting");
    const sock = relayWs.current;
    link.current = { send: (o: any) => sock?.readyState === 1 && sock.send(JSON.stringify({ to: id, msg: o })), close: () => {} };
    link.current.send({ type: "remote_hello" });
  };
  // the device picked last comes back once it is online
  useEffect(() => {
    if (status !== "idle" || !target || target === "local" || !devices) return;
    if (devices.some((d) => d.id === target)) pickDevice(target);
  }, [devices]); // eslint-disable-line react-hooks/exhaustive-deps
  const [current, setCurrent] = useState("");
  const [showList, setShowList] = useState(false);
  const [past, setPast] = useState<{ path: string; title: string; mtime: number }[]>([]);
  // past sessions live on the computer that runs pi: this one, or the remote one asked through the relay
  const loadPast = async (dir = folder) => {
    if (chosen.current) { link.current?.send({ type: "remote_sessions" }); return; }
    try { setPast((await native()?.sessions?.(dir)) || []); } catch { setPast([]); }
  };
  // coming back to Code: reattach to pi (still running in the app) and show where it was
  useEffect(() => {
    const n = native();
    if (!n || !token) return;
    n.info?.().then((i: any) => {
      ownId.current = i.deviceId; setOpts(i.settings);
      if (!folder) setFolder(i.cwd);
      if (target === "local" || !target) void connect(false, folder || i.cwd);
    }).catch(() => { if (folder) void connect(); });
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const setOpt = async (k: "autostart" | "background", v: boolean) => { const r = await native()?.settings?.({ [k]: v }); if (r) setOpts(r); };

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
    if (r.type === "host_sessions") { setPast(r.sessions || []); return; }
    if (r.type === "host_exit" || r.type === "host_error") { setStatus("error"); setBusy(false); setErr(r.error || "The agent stopped."); return; }
    if (r.type === "agent_start") setBusy(true);
    if (r.type === "agent_settled") { setBusy(false); void loadPast(); }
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
      } else if (r.type === "compaction_start") list.push({ role: "note", blocks: [{ kind: "text", text: "Compacting the conversation to fit the model's context…" }] });
      else if (r.type === "compaction_end") list.push({ role: "note", blocks: [{ kind: "text", text: r.result ? `Context compacted: ${Math.round((r.result.tokensBefore || 0) / 1000)}k → ~${Math.round((r.result.estimatedTokensAfter || 0) / 1000)}k tokens.` : r.aborted ? "Compaction stopped." : `Compaction failed: ${r.errorMessage || ""}` }] });
      else if (r.type === "auto_retry_start") list.push({ role: "note", blocks: [{ kind: "text", text: `Retrying (${r.attempt}/${r.maxAttempts}): ${String(r.errorMessage || "").slice(0, 160)}` }] });
      return list;
    });
  };

  const afterConnect = async () => {
    setStatus("ready");
    void loadPast();
    const st = await call({ type: "get_state" });
    if (st?.data?.model?.id) setModel(st.data.model.id);
    if (st?.data?.thinkingLevel) setThink(st.data.thinkingLevel);
    if (st?.data?.isStreaming) setBusy(true);
    setCurrent(st?.data?.sessionFile || "");
    const ms = await call({ type: "get_messages" });
    setItems(fromMessages(ms?.data?.messages || []));
  };

  const connect = async (restart = false, dir = folder) => {
    if (!token) return;
    link.current?.close(); link.current = null;
    setErr(null); setStatus("connecting");
    try {
      const n = native();
      if (!n) { setStatus("idle"); return; }
      const off = n.onRecord(onRecord);
      link.current = { send: (o: any) => n.send(JSON.stringify(o)), close: () => off() };
      await n.start({ cwd: dir, token, model, restart });
      await afterConnect();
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
  const newSession = async () => { if (status !== "ready") return; await call({ type: "new_session" }); setItems([]); void loadPast(); };
  const openPast = async (p: string) => {
    if (!p || status !== "ready") return;
    await call({ type: "switch_session", sessionPath: p });
    setCurrent(p); setShowList(false);
    const ms = await call({ type: "get_messages" });
    setItems(fromMessages(ms?.data?.messages || []));
  };

  const canLocal = Boolean(native());
  const modelOpts = useMemo(() => (models.some((m) => m.id === model) || !model ? models : [{ id: model, name: model }, ...models]), [models, model]);

  const Switch = (
    <div className="flex shrink-0 border border-white/15 font-mono text-[11px]">
      <button type="button" onClick={onChat} className="px-2.5 py-1 text-[#8b989e] hover:text-white">Chat</button>
      <button type="button" className="bg-[#b8f6dd] px-2.5 py-1 text-[#070a0f]">Code</button>
    </div>
  );
  const ready = status === "ready";
  const runOn = (native() || (devices && devices.length > 0)) ? (
    <select value={target || "local"} onChange={(e) => pickDevice(e.target.value)} className="max-w-[40vw] border border-white/[0.07] bg-[#070a0f] px-2 py-1.5 font-mono text-[11px] text-[#d7e2de] outline-none hover:border-white/20" aria-label="Run on" title="Which computer runs Code">
      {native() && <option value="local">This computer</option>}
      {(devices || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
    </select>
  ) : null;
  const modelSel = (cls: string) => (
    <select value={model} onChange={(e) => pickModel(e.target.value)} className={cls} aria-label="Model">
      {/* TEMPORARY (2026-11-30): only the bulbasaur model runs for now */}
      {modelOpts.map((m) => <option key={m.id} value={m.id} disabled={isTempDisabled(m.id)} className="bg-[#0a0f14] text-white">{m.name}{isTempDisabled(m.id) ? ` (${TEMP_DISABLED_LABEL})` : ""}</option>)}
    </select>
  );

  let body: React.ReactNode;
  if (!canLocal && token && status !== "ready" && devices && devices.length > 0) {
    body = (
      <div className="mx-auto mt-16 w-full max-w-md space-y-3 px-4">
        <h2 className="text-[22px] text-white">Code on your computer</h2>
        <p className="text-[13px] text-[#8b989e]">Pick one of your computers with the Verxl app open in Code. Pi runs there; this screen only drives it.</p>
        {devices.map((d) => (
          <button key={d.id} type="button" onClick={() => pickDevice(d.id)} className="w-full border border-white/15 px-4 py-3 text-left text-[14px] text-white hover:border-[#b8f6dd]/60">{d.name}</button>
        ))}
        {status === "connecting" && <p className="text-[12px] text-[#8b989e]">Connecting…</p>}
        {err && <p className="text-[12px] text-[#d99a9a]">{err}</p>}
      </div>
    );
  } else if (!canLocal && status !== "ready") {
    body = <Center title="Code runs in the Verxl desktop app" text="Code only runs on your own computer, never on our servers. Get the Verxl desktop app, open Code there and pick a folder; your computer then shows up here and you can drive it from this device." action={["Download the desktop app", () => { window.location.href = "/products#downloads"; }]} />;
  } else if (!token) {
    body = <Center title="Sign in to use Code" text="Code is pi, a coding agent that reads, edits and runs code with your Verxl models and routes." action={["Sign in", onSignIn]} />;
  } else if (status !== "ready") {
    body = (
      <div className="mx-auto mt-16 w-full max-w-md space-y-4 px-4">
        <h2 className="text-[22px] text-white">Code with pi</h2>
        <p className="text-[13px] text-[#8b989e]">A coding agent that reads files, edits them and runs commands, using your Verxl models and routes.</p>
        <div className="space-y-2">
          <button type="button" onClick={pickFolder} className="w-full bg-[#b8f6dd] px-4 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">{folder ? "Choose another folder" : "Choose a folder"}</button>
          {folder && <button type="button" onClick={() => connect()} className="w-full border border-white/15 px-4 py-2.5 text-[13px] text-white">Open {folder}</button>}
          <p className="text-[11.5px] text-[#65737b]">Pi runs on this computer only. It can read, change and run anything in that folder, as you.</p>
        </div>
        {status === "connecting" && <p className="text-[12px] text-[#8b989e]">Starting pi…</p>}
        {err && <p className="text-[12px] text-[#d99a9a]">{err}</p>}
      </div>
    );
  } else {
    body = (
      <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-8">
        {items.length === 0 && (
          <div className="mt-16 text-center">
            <h2 className="text-[22px] text-white">What should pi do?</h2>
            <p className="mt-2 font-mono text-[11px] text-[#65737b]">Working in {folder}</p>
          </div>
        )}
        {items.map((it, i) => it.role === "note" ? (
          <div key={i} className="font-mono text-[10.5px] text-[#65737b]">{it.blocks.map((b) => b.text).join(" ")}</div>
        ) : (
          <div key={i} className={`flex flex-col ${it.role === "user" ? "items-end" : "items-start"} space-y-1`}>
            <div className={`select-text text-[13.5px] leading-7 ${it.role === "user" ? "max-w-[85%] whitespace-pre-wrap rounded-[6px] border border-white/[0.07] bg-[#111a17] px-4 py-3 text-[#e8f0ec]" : "w-full space-y-2 text-[#dfe9e4]"}`}>
              {it.blocks.map((b, j) => b.kind === "text" ? (
                it.role === "assistant"
                  ? <div key={j} className="chat-prose select-text" dangerouslySetInnerHTML={{ __html: toHtml(b.text) }} />
                  : <div key={j}>{b.text}</div>
              ) : b.kind === "thinking" ? (
                <details key={j} className="overflow-hidden rounded-[3px] border border-slate-800/80 bg-[#060a0e]">
                  <summary className="cursor-pointer px-3 py-2 font-mono text-[10px] uppercase tracking-[0.1em] text-slate-400">Reasoning</summary>
                  <div className="whitespace-pre-wrap border-t border-slate-800/40 p-3 font-mono text-[11px] italic leading-relaxed text-slate-400">{b.text}</div>
                </details>
              ) : (
                <details key={j} className="overflow-hidden rounded-[3px] border border-white/[0.07] bg-[#060a0e] font-mono text-[11.5px]">
                  <summary className="flex cursor-pointer gap-2 px-3 py-2">
                    <span className={b.status === "err" ? "text-[#d99a9a]" : b.status === "ok" ? "text-[#b8f6dd]" : "text-[#8b989e]"}>{b.status === "run" ? "…" : b.status === "err" ? "✕" : "✓"}</span>
                    <span className="text-white">{b.name}</span><span className="truncate text-[#8b989e]">{brief(b.args)}</span>
                  </summary>
                  {b.out && <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-white/[0.07] px-3 py-2 text-[#c9d3d1]">{b.out.slice(-20000)}</pre>}
                </details>
              ))}
              {it.error && <div className="text-[12px] text-[#d99a9a]">{it.error}</div>}
            </div>
          </div>
        ))}
        {busy && <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.1em] text-[#8b989e]"><span className="h-2 w-2 animate-spin rounded-full border-2 border-[#b8f6dd] border-t-transparent" />pi is working</div>}
        {err && <div className="text-[12px] text-[#d99a9a]">{err} <button type="button" className="underline" onClick={() => connect()}>Reconnect</button></div>}
        <div ref={endRef} />
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 overflow-hidden bg-[#070a0f] font-sans text-slate-100">
      {showList && <button type="button" aria-label="Close sessions" className="absolute inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setShowList(false)} />}
      {ready && (
        <aside className={`${showList ? "flex" : "hidden"} z-40 w-[84vw] max-w-[320px] shrink-0 select-none flex-col overflow-hidden border-r border-white/[0.07] bg-[#080c10] max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:shadow-2xl lg:flex lg:w-[248px]`}>
          <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-white/[0.07] px-3">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-[#8b989e]">Code</span>
              <span className="font-mono text-[8px] text-[#65737b]">{past.length}</span>
            </div>
            <button type="button" onClick={() => setShowList(false)} className="p-1.5 text-[#65737b] transition hover:text-white lg:hidden" aria-label="Hide sessions">×</button>
          </div>
          <div className="border-b border-white/[0.07] p-2">
            <button type="button" onClick={() => { void newSession(); setShowList(false); }} className="flex w-full items-center gap-2 px-2.5 py-2 text-[11px] font-medium text-[#07110d] transition active:scale-[0.99]" style={{ background: "#b8f6dd" }}>
              <span className="text-[13px] leading-none">+</span><span>New session</span>
            </button>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto px-2 py-2 font-mono text-xs">
            <div className="flex items-center justify-between px-2 py-2 font-mono text-[8px] uppercase tracking-[0.14em] text-[#65737b]"><span>Recent</span><span>{past.length}</span></div>
            {past.length === 0 && <p className="px-2.5 py-2 text-[11px] text-[#65737b]">No past sessions yet.</p>}
            {past.map((p) => {
              const on = p.path === current;
              return (
                <button key={p.path} type="button" onClick={() => openPast(p.path)} title={p.title}
                  className={`flex w-full items-center gap-2 border-l-2 px-2.5 py-2 text-left transition ${on ? "border-[#b8f6dd] bg-white/[0.045] text-white" : "border-transparent text-[#8b989e] hover:bg-white/[0.025] hover:text-white"}`}>
                  <span className={`shrink-0 text-[10px] ${on ? "text-[#b8f6dd]" : "text-[#65737b]"}`}>&gt;_</span>
                  <span className="truncate text-[11.5px] font-medium">{p.title}</span>
                  {on && busy && <span className="ml-auto h-2 w-2 shrink-0 animate-spin rounded-full border-2 border-[#b8f6dd] border-t-transparent" />}
                </button>
              );
            })}
          </div>
          <div className="space-y-1 border-t border-white/[0.07] bg-[#070a0f]/90 p-2">
            <div className="flex items-center justify-between gap-2 px-1 py-1">
              <span className="truncate font-mono text-[8px] uppercase tracking-[0.1em] text-[#65737b]" title={folder}>{folder || "No folder"}</span>
              <button type="button" onClick={pickFolder} className="shrink-0 font-mono text-[8px] uppercase tracking-[0.1em] text-[#8b989e] transition hover:text-white">Folder</button>
            </div>
            {opts && (
              <div className="space-y-1 px-1 pb-1 text-[11px] text-[#c9d4d8]">
                <label className="flex items-center gap-2"><input type="checkbox" checked={opts.autostart} onChange={(e) => setOpt("autostart", e.target.checked)} />Start at login, minimized</label>
                <label className="flex items-center gap-2" title="Only pi and the connection stay on, so your other devices can use this computer"><input type="checkbox" checked={opts.background} onChange={(e) => setOpt("background", e.target.checked)} />Keep running when closed</label>
              </div>
            )}
          </div>
        </aside>
      )}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[#070a0f]">
        <header className="z-20 hidden h-[52px] shrink-0 select-none items-center justify-between gap-2 border-b border-white/[0.07] bg-[#070a0f]/85 px-3 backdrop-blur-xl lg:flex">
          <div className="flex min-w-0 items-center gap-2">
            {Switch}
            {ready && modelSel("max-w-[260px] border border-white/[0.07] bg-[#070a0f] px-2.5 py-1.5 text-[11px] text-[#d7e2de] outline-none hover:border-white/20")}
            {ready && (
              <select value={think} onChange={(e) => pickThink(e.target.value)} className="border border-white/[0.07] bg-[#070a0f] px-2 py-1.5 font-mono text-[11px] text-[#d7e2de] outline-none hover:border-white/20" aria-label="Thinking">
                {LEVELS.map((l) => <option key={l} value={l}>think: {l === "xhigh" ? "max" : l}</option>)}
              </select>
            )}
          </div>
          <div className="flex items-center gap-2">{runOn}</div>
        </header>
        <header className="flex h-14 shrink-0 items-center justify-between gap-1 border-b border-white/10 bg-[#070a0f] px-2 lg:hidden">
          {ready ? <button type="button" onClick={() => setShowList(true)} className="p-2.5 text-[18px] leading-none text-[#d7e2de] active:scale-95" aria-label="Open sessions">☰</button> : <span className="w-2" />}
          <button type="button" onClick={onChat} className="shrink-0 border border-white/15 px-2 py-2 font-mono text-[10px] uppercase text-[#b8f6dd]" aria-label="Switch to Chat">Chat</button>
          {ready && (
            <label className="relative mx-1 flex min-w-0 flex-1 items-center border border-white/15 bg-[#0a0f14]">
              <span className="pointer-events-none shrink-0 pl-2 font-mono text-[8px] uppercase tracking-[0.14em] text-[#65737b]">Model</span>
              {modelSel("h-9 min-w-0 flex-1 appearance-none truncate bg-transparent pl-2 pr-2 font-mono text-[12px] font-semibold text-white outline-none")}
            </label>
          )}
          {runOn}
        </header>
        <div className="min-w-0 flex-1 select-text overflow-y-auto px-4 py-6 sm:px-8">{body}</div>
        {ready && (
          <div className="shrink-0 bg-[#070a0f] px-3 pb-[max(12px,env(safe-area-inset-bottom))] pt-2 sm:px-6 sm:pb-4">
            <div className="mx-auto w-full max-w-3xl">
              <div className="relative flex items-end gap-1.5 border border-white/[0.09] bg-[#0d141a] p-1.5 transition focus-within:border-[#b8f6dd]/35 sm:p-2">
                <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={1} placeholder={busy ? "Steer pi while it works…" : "Message pi…"}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
                  className="max-h-44 min-h-[24px] flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13.5px] leading-6 text-[#f3f6f5] placeholder-[#65737b] outline-none" />
                {busy && (
                  <button type="button" onClick={() => call({ type: "abort" })} className="flex h-8 w-8 shrink-0 items-center justify-center bg-[#d99a9a] text-[#2a1313] transition hover:bg-[#e3b8b8]" title="Stop" aria-label="Stop">
                    <span className="block h-3 w-3 bg-current" />
                  </button>
                )}
                <button type="button" onClick={send} disabled={!input.trim()} className={`flex h-8 w-8 shrink-0 items-center justify-center transition ${input.trim() ? "bg-[#b8f6dd] text-[#07110d] hover:bg-[#d7f8ec]" : "bg-white/[0.04] text-[#65737b]"}`} title="Send" aria-label="Send">↑</button>
              </div>
              <div className="mt-1.5 flex items-center justify-between px-1 font-mono text-[8px] uppercase tracking-[0.1em] text-[#65737b]">
                <span className="truncate" title={folder}>{folder}</span>
                <span>{target && target !== "local" ? (devices || []).find((d) => d.id === target)?.name || "Remote" : "This computer"}</span>
              </div>
            </div>
          </div>
        )}
      </main>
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
